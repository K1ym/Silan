import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  AckWorkstreamInputSchema,
  ContractDigestSchema,
  ContractDriftAlertSchema,
  VerifyHintSchema,
  type AckWorkstreamInput,
  type ContractDiffstat,
  type ContractDigest,
  type ContractDriftAlert,
  type VerifyHint,
  type WorkstreamBinding,
} from "../../../packages/contracts/src/index.ts";
import { CompartmentShreddedError } from "../../../packages/memory/src/index.ts";
import { mapWorkstreamRow, type WorkstreamBindingRow } from "./store-bots-schema.ts";
import { isDaemonCompartmentShreddedInDb, type StoreTxHelpers } from "./store-ext.ts";
import {
  computeCreatedDiffstat,
  computeDeletedDiffstat,
  computeExactOrFallbackDiffstat,
  computeNetDeltaOnlyDiffstat,
  countLines,
  matchWorkstreamGlobs,
} from "./workstream-contracts.ts";

export class SpaceNotFoundError extends Error {
  constructor(spaceId: string) { super(`SpaceNotFound: '${spaceId}'`); this.name = "SpaceNotFoundError"; }
}
export class SpaceArchivedError extends Error {
  constructor(spaceId: string) { super(`SpaceArchived: space '${spaceId}' is archived`); this.name = "SpaceArchivedError"; }
}
export class WorkstreamNotFoundError extends Error {
  constructor(bindingId: string) { super(`WorkstreamNotFound: '${bindingId}'`); this.name = "WorkstreamNotFoundError"; }
}
export class WorkstreamArchivedError extends Error {
  constructor(bindingId: string) { super(`WorkstreamArchived: workstream '${bindingId}' is archived`); this.name = "WorkstreamArchivedError"; }
}
export class GenerationMismatchError extends Error {
  readonly expectedGeneration: number;
  readonly providedGeneration: number;
  constructor(expectedGeneration: number, providedGeneration: number) {
    super(`GenerationMismatch: expected generation ${expectedGeneration}, got ${providedGeneration}`);
    this.name = "GenerationMismatchError";
    this.expectedGeneration = expectedGeneration;
    this.providedGeneration = providedGeneration;
  }
}
export class InvalidAckCursorError extends Error {
  readonly code: "FutureCursorRejected" | "CursorRegression";
  constructor(code: "FutureCursorRejected" | "CursorRegression", detail: string) {
    super(`${code}: ${detail}`);
    this.name = "InvalidAckCursorError";
    this.code = code;
  }
}

interface ContractDigestRow {
  space_id: string;
  mount_id: string;
  rel_path: string;
  compartment_id: string;
  sha256: string;
  line_count: number;
  size_bytes: number;
  last_event_cursor: number;
  last_drift_json: string | null;
  deleted: number;
  updated_at_ms: number;
}

interface SpaceGuardRow {
  id: string;
  compartment_id: string;
  status: string;
  name: string;
  lifecycle_state: string | null;
}

export interface RecordContractChangeInput {
  spaceId: string;
  mountId: string;
  relPath: string;
  authorityEpoch: number;
  prevText?: string | null;
  prevSha256?: string | null;
  nextText: string | null;
  nextSha256: string | null;
  nextSizeBytes: number;
  sourceWorkstreamId?: string | null;
  verifyHint?: VerifyHint | null;
  seedOnlyIfMissing?: boolean;
}

export interface RecordContractChangeResult {
  tracked: boolean;
  seeded: boolean;
  alert: ContractDriftAlert | null;
}

function sha256HexUtf8(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function deriveContractEntityId(mountId: string, relPath: string): string {
  return `ctr_${crypto.createHash("sha256").update(`${mountId}:${relPath}`, "utf8").digest("hex").slice(0, 24)}`;
}

export function initContractDriftSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workstream_contract_digests (
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      mount_id TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      line_count INTEGER NOT NULL,
      size_bytes INTEGER NOT NULL,
      last_event_cursor INTEGER NOT NULL DEFAULT 0,
      last_drift_json TEXT,
      deleted INTEGER NOT NULL DEFAULT 0,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (space_id, mount_id, rel_path)
    );
    CREATE INDEX IF NOT EXISTS idx_contract_digests_compartment ON workstream_contract_digests(compartment_id);
    CREATE INDEX IF NOT EXISTS idx_contract_digests_space_cursor ON workstream_contract_digests(space_id, last_event_cursor DESC);

    CREATE TABLE IF NOT EXISTS workstream_drift_alerts (
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      workstream_id TEXT NOT NULL REFERENCES workstream_bindings(id) ON DELETE CASCADE,
      mount_id TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      event_cursor INTEGER NOT NULL,
      generation INTEGER NOT NULL,
      alert_json TEXT NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (space_id, workstream_id, mount_id, rel_path)
    );
    CREATE INDEX IF NOT EXISTS idx_drift_alerts_cmp ON workstream_drift_alerts(compartment_id);
    CREATE INDEX IF NOT EXISTS idx_drift_alerts_ws ON workstream_drift_alerts(space_id, workstream_id, event_cursor DESC);
  `);
}

function mapDigestRow(r: ContractDigestRow): ContractDigest {
  return ContractDigestSchema.parse({
    spaceId: r.space_id,
    mountId: r.mount_id,
    relPath: r.rel_path,
    compartmentId: r.compartment_id,
    sha256: r.sha256,
    lineCount: r.line_count,
    sizeBytes: r.size_bytes,
    lastEventCursor: r.last_event_cursor,
    updatedAtMs: r.updated_at_ms,
  });
}

export class ContractDriftStore {
  private readonly h: StoreTxHelpers;

  constructor(helpers: StoreTxHelpers) {
    this.h = helpers;
    initContractDriftSchema(this.h.db);
  }

  private assertSpaceNotShreddedInDb(spaceId: string, op: string): SpaceGuardRow {
    const row = this.h.db
      .prepare(`SELECT id, compartment_id, status, name, lifecycle_state FROM spaces WHERE id = ?`)
      .get(spaceId) as SpaceGuardRow | undefined;
    if (!row) throw new SpaceNotFoundError(spaceId);
    if (
      isDaemonCompartmentShreddedInDb(this.h.db, row.compartment_id) ||
      (row.status === "dropped" && row.name === "[shredded]")
    ) {
      throw new CompartmentShreddedError(row.compartment_id, op);
    }
    return row;
  }

  private listActiveBindingsInDb(spaceId: string): WorkstreamBinding[] {
    const rows = this.h.db
      .prepare(`SELECT * FROM workstream_bindings WHERE space_id = ? AND lifecycle_state = 'active' ORDER BY created_at_ms ASC`)
      .all(spaceId) as unknown as WorkstreamBindingRow[];
    return rows.map(mapWorkstreamRow);
  }

  private getLatestCursorInDb(): number {
    const row = this.h.db.prepare(`SELECT COALESCE(MAX(cursor), 0) AS c FROM daemon_events`).get() as { c: number };
    return Number(row.c);
  }

  private writeBaselineDigestInDb(
    p: {
      spaceId: string;
      mountId: string;
      relPath: string;
      compartmentId: string;
      sha256: string;
      lineCount: number;
      sizeBytes: number;
      now: number;
    },
    insertOnly: boolean,
  ): boolean {
    const conflictClause = insertOnly
      ? "ON CONFLICT(space_id, mount_id, rel_path) DO NOTHING"
      : `ON CONFLICT(space_id, mount_id, rel_path) DO UPDATE SET
           sha256 = excluded.sha256, line_count = excluded.line_count,
           size_bytes = excluded.size_bytes, deleted = 0, updated_at_ms = excluded.updated_at_ms`;
    const res = this.h.db
      .prepare(
        `INSERT INTO workstream_contract_digests(
           space_id, mount_id, rel_path, compartment_id, sha256, line_count, size_bytes,
           last_event_cursor, last_drift_json, deleted, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, 0, ?) ${conflictClause}`,
      )
      .run(p.spaceId, p.mountId, p.relPath, p.compartmentId, p.sha256, p.lineCount, p.sizeBytes, p.now);
    return Number(res.changes) > 0;
  }

  /**
   * Monotonically seeds an unseen contract file baseline in one transaction (0 drift events).
   * Never overwrites an existing row so re-running `seedBaseline: true` cannot swallow drift.
   */
  seedContractBaseline(params: {
    spaceId: string;
    mountId: string;
    relPath: string;
    text: string;
    sha256: string;
    sizeBytes: number;
  }): { tracked: boolean; seeded: boolean } {
    return this.h.runInTx<{ tracked: boolean; seeded: boolean }>(() => {
      const space = this.assertSpaceNotShreddedInDb(params.spaceId, "contract_seed");
      const activeBindings = this.listActiveBindingsInDb(params.spaceId);
      if (!activeBindings.some((b) => matchWorkstreamGlobs(b.contractGlobs, params.relPath, params.mountId))) {
        return { result: { tracked: false, seeded: false }, events: [] };
      }
      const seeded = this.writeBaselineDigestInDb(
        {
          spaceId: params.spaceId,
          mountId: params.mountId,
          relPath: params.relPath,
          compartmentId: space.compartment_id,
          sha256: params.sha256,
          lineCount: countLines(params.text),
          sizeBytes: params.sizeBytes,
          now: this.h.nowMs(),
        },
        true,
      );
      return { result: { tracked: true, seeded }, events: [] };
    });
  }

  /**
   * Atomically evaluates contract drift, bumps affected workstream generations, appends a
   * `contract.changed` daemon event, and upserts `workstream_contract_digests` in ONE
   * `BEGIN IMMEDIATE ... COMMIT` transaction. WsHub broadcasts occur ONLY after COMMIT.
   */
  recordContractChange(input: RecordContractChangeInput): RecordContractChangeResult {
    return this.h.runInTx<RecordContractChangeResult>(() => {
      const space = this.assertSpaceNotShreddedInDb(input.spaceId, "contract_drift");
      const activeBindings = this.listActiveBindingsInDb(input.spaceId);
      if (!activeBindings.some((b) => matchWorkstreamGlobs(b.contractGlobs, input.relPath, input.mountId))) {
        return { result: { tracked: false, seeded: false, alert: null }, events: [] };
      }

      const existing = this.h.db
        .prepare(`SELECT * FROM workstream_contract_digests WHERE space_id = ? AND mount_id = ? AND rel_path = ?`)
        .get(input.spaceId, input.mountId, input.relPath) as ContractDigestRow | undefined;

      const now = this.h.nowMs();
      let isDeleted = false;
      let effectivePrevSha: string | null = null;
      let diffstat: ContractDiffstat;
      let digestSha: string;
      let digestLineCount: number;
      let digestSizeBytes: number;

      if (input.nextSha256 === null || input.nextText === null) {
        isDeleted = true;
        const hadLiveDigest = existing !== undefined && existing.deleted === 0;
        if (!hadLiveDigest && input.prevSha256 == null) {
          return { result: { tracked: true, seeded: false, alert: null }, events: [] };
        }
        effectivePrevSha = input.prevSha256 ?? existing?.sha256 ?? null;
        if (!effectivePrevSha) {
          return { result: { tracked: true, seeded: false, alert: null }, events: [] };
        }
        const prevLines = input.prevText != null ? countLines(input.prevText) : (existing?.line_count ?? 0);
        diffstat = computeDeletedDiffstat(prevLines);
        digestSha = effectivePrevSha;
        digestLineCount = 0;
        digestSizeBytes = 0;
      } else {
        const nextText = input.nextText;
        const nextSha256 = input.nextSha256;
        const nextLineCount = countLines(nextText);
        digestSha = nextSha256;
        digestLineCount = nextLineCount;
        digestSizeBytes = input.nextSizeBytes;

        if (!existing && input.seedOnlyIfMissing) {
          this.writeBaselineDigestInDb(
            { spaceId: input.spaceId, mountId: input.mountId, relPath: input.relPath, compartmentId: space.compartment_id, sha256: nextSha256, lineCount: nextLineCount, sizeBytes: input.nextSizeBytes, now },
            true,
          );
          return { result: { tracked: true, seeded: true, alert: null }, events: [] };
        }

        if (input.prevText !== undefined) {
          if (input.prevText === null) {
            effectivePrevSha = null;
            diffstat = computeCreatedDiffstat(nextLineCount);
          } else {
            const preSha = input.prevSha256 ?? sha256HexUtf8(input.prevText);
            if (preSha === nextSha256) {
              if (!existing || existing.deleted === 1) {
                this.writeBaselineDigestInDb(
                  { spaceId: input.spaceId, mountId: input.mountId, relPath: input.relPath, compartmentId: space.compartment_id, sha256: nextSha256, lineCount: nextLineCount, sizeBytes: input.nextSizeBytes, now },
                  false,
                );
              }
              return { result: { tracked: true, seeded: false, alert: null }, events: [] };
            }
            effectivePrevSha = preSha;
            diffstat = computeExactOrFallbackDiffstat(input.prevText, nextText);
          }
        } else {
          if (existing && existing.deleted === 0 && existing.sha256 === nextSha256) {
            return { result: { tracked: true, seeded: false, alert: null }, events: [] };
          }
          if (!existing || existing.deleted === 1) {
            effectivePrevSha = null;
            diffstat = computeCreatedDiffstat(nextLineCount);
          } else {
            effectivePrevSha = existing.sha256;
            diffstat = computeNetDeltaOnlyDiffstat(existing.line_count, nextLineCount);
          }
        }
      }

      const matchingBindings = activeBindings.filter(
        (b) =>
          matchWorkstreamGlobs(b.watchGlobs, input.relPath, input.mountId) ||
          matchWorkstreamGlobs(b.contractGlobs, input.relPath, input.mountId),
      );
      const sourceWorkstreamId = input.sourceWorkstreamId ?? null;
      const consumersToBump = sourceWorkstreamId
        ? matchingBindings.filter((b) => b.id !== sourceWorkstreamId)
        : matchingBindings;

      const bumpedGenerations: number[] = [];
      const bumpedByWorkstreamId = new Map<string, number>();
      const bumpStmt = this.h.db.prepare(
        `UPDATE workstream_bindings SET generation = generation + 1, updated_at_ms = ? WHERE id = ? AND space_id = ?`,
      );
      for (const consumer of consumersToBump) {
        bumpStmt.run(now, consumer.id, input.spaceId);
        const nextGen = consumer.generation + 1;
        bumpedGenerations.push(nextGen);
        bumpedByWorkstreamId.set(consumer.id, nextGen);
      }

      const alertGeneration = bumpedGenerations.length > 0 ? Math.max(...bumpedGenerations) : 1;
      const affectedWorkstreamIds = consumersToBump.map((b) => b.id);
      const affectedBotIds = [
        ...new Set(consumersToBump.map((b) => b.botId).filter((id): id is string => typeof id === "string" && id.length > 0)),
      ];
      const verifyHint = input.verifyHint == null ? null : VerifyHintSchema.parse(input.verifyHint);
      const ev = this.h.insertEventInTx({
        type: "contract.changed",
        spaceId: input.spaceId,
        entityId: deriveContractEntityId(input.mountId, input.relPath),
        authorityEpoch: input.authorityEpoch,
        payload: {},
      });

      const alert = ContractDriftAlertSchema.parse({
        spaceId: input.spaceId,
        mountId: input.mountId,
        relPath: input.relPath,
        prevSha256: effectivePrevSha,
        nextSha256: isDeleted ? null : input.nextSha256,
        diffstat,
        sourceWorkstreamId,
        affectedWorkstreamIds,
        affectedBotIds,
        eventCursor: ev.cursor,
        generation: alertGeneration,
        verifyHint,
        detectedAtMs: now,
      });

      const alertJson = JSON.stringify(alert);
      this.h.db.prepare(`UPDATE daemon_events SET payload_json = ? WHERE cursor = ?`).run(alertJson, ev.cursor);
      ev.payload = alert as unknown as Record<string, unknown>;

      this.h.db
        .prepare(
          `INSERT INTO workstream_contract_digests(
             space_id, mount_id, rel_path, compartment_id, sha256, line_count, size_bytes,
             last_event_cursor, last_drift_json, deleted, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
           ON CONFLICT(space_id, mount_id, rel_path) DO UPDATE SET
             compartment_id = excluded.compartment_id, sha256 = excluded.sha256,
             line_count = excluded.line_count, size_bytes = excluded.size_bytes,
             last_event_cursor = excluded.last_event_cursor, last_drift_json = NULL,
             deleted = excluded.deleted, updated_at_ms = excluded.updated_at_ms`,
        )
        .run(input.spaceId, input.mountId, input.relPath, space.compartment_id, digestSha, digestLineCount, digestSizeBytes, alert.eventCursor, isDeleted ? 1 : 0, now);

      const upsertAlertStmt = this.h.db.prepare(
        `INSERT INTO workstream_drift_alerts(
           space_id, workstream_id, mount_id, rel_path, compartment_id,
           event_cursor, generation, alert_json, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(space_id, workstream_id, mount_id, rel_path) DO UPDATE SET
           compartment_id = excluded.compartment_id, event_cursor = excluded.event_cursor,
           generation = excluded.generation, alert_json = excluded.alert_json, updated_at_ms = excluded.updated_at_ms`,
      );
      for (const consumer of consumersToBump) {
        upsertAlertStmt.run(
          input.spaceId, consumer.id, input.mountId, input.relPath, space.compartment_id,
          alert.eventCursor, bumpedByWorkstreamId.get(consumer.id) ?? alertGeneration, alertJson, now,
        );
      }

      return { result: { tracked: true, seeded: false, alert }, events: [ev] };
    });
  }

  listActiveDigests(spaceId: string): ContractDigest[] {
    this.assertSpaceNotShreddedInDb(spaceId, "contract_list_digests");
    const rows = this.h.db
      .prepare(`SELECT * FROM workstream_contract_digests WHERE space_id = ? AND deleted = 0 ORDER BY mount_id ASC, rel_path ASC`)
      .all(spaceId) as unknown as ContractDigestRow[];
    return rows.map(mapDigestRow);
  }

  /** Direct per-workstream unacked drift query backed by `workstream_drift_alerts` (zero cross-workstream clobbering). */
  listUnackedDrift(spaceId: string, opts?: { workstreamId?: string }): ContractDriftAlert[] {
    this.assertSpaceNotShreddedInDb(spaceId, "contract_list_drift");

    if (opts?.workstreamId) {
      const binding = this.h.db
        .prepare(`SELECT id, lifecycle_state FROM workstream_bindings WHERE id = ? AND space_id = ?`)
        .get(opts.workstreamId, spaceId) as { id: string; lifecycle_state: string } | undefined;
      if (!binding) throw new WorkstreamNotFoundError(opts.workstreamId);
      if (binding.lifecycle_state !== "active") return [];

      const rows = this.h.db
        .prepare(
          `SELECT wda.alert_json, wda.generation
           FROM workstream_drift_alerts wda
           JOIN workstream_bindings wb
             ON wb.space_id = wda.space_id AND wb.id = wda.workstream_id
           WHERE wda.space_id = ?
             AND wda.workstream_id = ?
             AND wb.lifecycle_state = 'active'
             AND wda.event_cursor > wb.ack_cursor
           ORDER BY wda.event_cursor DESC, wda.mount_id ASC, wda.rel_path ASC`,
        )
        .all(spaceId, opts.workstreamId) as unknown as Array<{ alert_json: string; generation: number }>;

      return rows.map((row) =>
        ContractDriftAlertSchema.parse({
          ...(JSON.parse(row.alert_json) as Record<string, unknown>),
          generation: row.generation,
        }),
      );
    }

    const rows = this.h.db
      .prepare(
        `SELECT wda.event_cursor, wda.mount_id, wda.rel_path, wda.alert_json
         FROM workstream_drift_alerts wda
         JOIN workstream_bindings wb
           ON wb.space_id = wda.space_id AND wb.id = wda.workstream_id
         WHERE wda.space_id = ?
           AND wb.lifecycle_state = 'active'
           AND wda.event_cursor > wb.ack_cursor
         ORDER BY wda.event_cursor DESC, wda.mount_id ASC, wda.rel_path ASC`,
      )
      .all(spaceId) as unknown as Array<{
        event_cursor: number;
        mount_id: string;
        rel_path: string;
        alert_json: string;
      }>;

    const alerts: ContractDriftAlert[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const dedupKey = `${row.event_cursor}\0${row.mount_id}\0${row.rel_path}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      alerts.push(ContractDriftAlertSchema.parse(JSON.parse(row.alert_json)));
    }
    return alerts;
  }

  /** Generation-CAS workstream acknowledgement with strict future-cursor and regression guards. */
  ackWorkstream(
    spaceId: string,
    bindingId: string,
    rawInput: AckWorkstreamInput,
    authorityEpoch: number,
  ): { workstream: WorkstreamBinding; ackedCursor: number } {
    const input = AckWorkstreamInputSchema.parse(rawInput);
    return this.h.runInTx(() => {
      const space = this.assertSpaceNotShreddedInDb(spaceId, "workstream_ack");
      if (space.lifecycle_state === "archived") throw new SpaceArchivedError(spaceId);
      const row = this.h.db
        .prepare(`SELECT * FROM workstream_bindings WHERE id = ? AND space_id = ?`)
        .get(bindingId, spaceId) as WorkstreamBindingRow | undefined;
      if (!row) throw new WorkstreamNotFoundError(bindingId);
      if (row.lifecycle_state !== "active") throw new WorkstreamArchivedError(bindingId);
      if (input.generation !== row.generation) throw new GenerationMismatchError(row.generation, input.generation);

      const latestCursor = this.getLatestCursorInDb();
      if (input.cursor > latestCursor) {
        throw new InvalidAckCursorError("FutureCursorRejected", `cursor ${input.cursor} exceeds latest event cursor ${latestCursor}`);
      }
      if (input.cursor < row.ack_cursor) {
        throw new InvalidAckCursorError("CursorRegression", `cursor ${input.cursor} is less than current ackCursor ${row.ack_cursor}`);
      }

      const now = this.h.nowMs();
      this.h.db
        .prepare(`UPDATE workstream_bindings SET ack_cursor = ?, updated_at_ms = ? WHERE id = ? AND space_id = ? AND generation = ?`)
        .run(input.cursor, now, bindingId, spaceId, input.generation);
      this.h.db
        .prepare(`DELETE FROM workstream_drift_alerts WHERE space_id = ? AND workstream_id = ? AND event_cursor <= ?`)
        .run(spaceId, bindingId, input.cursor);

      const updated = mapWorkstreamRow(
        this.h.db.prepare(`SELECT * FROM workstream_bindings WHERE id = ? AND space_id = ?`).get(bindingId, spaceId) as unknown as WorkstreamBindingRow,
      );
      const ev = this.h.insertEventInTx({
        type: "workstream.acked",
        spaceId,
        entityId: updated.id,
        authorityEpoch,
        payload: {
          bindingId: updated.id,
          generation: updated.generation,
          ackCursor: updated.ackCursor,
          previousAckCursor: row.ack_cursor,
        },
      });
      return { result: { workstream: updated, ackedCursor: updated.ackCursor }, events: [ev] };
    });
  }
}
