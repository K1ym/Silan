import type { DatabaseSync } from "node:sqlite";
import {
  IdSchema,
  IsolatedRunMetaSchema,
  type IsolatedRunMeta,
  type IsolatedRunStatus,
} from "../../../packages/contracts/src/index.ts";
import { runStrictWalTruncateAndVacuum } from "../../../packages/memory/src/index.ts";
import type { StoreTxHelpers } from "./store-ext.ts";

interface SealedRunRow {
  id: string;
  space_id: string | null;
  source_compartment_id: string | null;
  isolated_compartment_id: string;
  recipe_tag: string | null;
  status: IsolatedRunStatus;
  seal_before_reveal: number;
  retain_input_on_reveal: number;
  retain_until_ms: number | null;
  input_record_id: string;
  manifest_record_id: string;
  output_record_id: string | null;
  output_sha256: string | null;
  input_shredded: number;
  manifest_shredded: number;
  authority_epoch: number;
  created_at_ms: number;
  executed_at_ms: number | null;
  revealed_at_ms: number | null;
  shredded_at_ms: number | null;
}

export function initIsolatedRunsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sealed_runs (
      id TEXT PRIMARY KEY,
      space_id TEXT REFERENCES spaces(id) ON DELETE SET NULL,
      source_compartment_id TEXT,
      isolated_compartment_id TEXT NOT NULL UNIQUE,
      recipe_tag TEXT,
      status TEXT NOT NULL CHECK(status IN ('created', 'running', 'executed', 'revealed', 'shred_pending', 'shredded')),
      seal_before_reveal INTEGER NOT NULL DEFAULT 1,
      retain_input_on_reveal INTEGER NOT NULL DEFAULT 0,
      retain_until_ms INTEGER,
      input_record_id TEXT NOT NULL,
      manifest_record_id TEXT NOT NULL,
      output_record_id TEXT,
      output_sha256 TEXT,
      input_shredded INTEGER NOT NULL DEFAULT 0,
      manifest_shredded INTEGER NOT NULL DEFAULT 0,
      authority_epoch INTEGER NOT NULL,
      created_at_ms INTEGER NOT NULL,
      executed_at_ms INTEGER,
      revealed_at_ms INTEGER,
      shredded_at_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_sealed_runs_space ON sealed_runs(space_id, status);
    CREATE INDEX IF NOT EXISTS idx_sealed_runs_src_cmp ON sealed_runs(source_compartment_id, status);
    CREATE INDEX IF NOT EXISTS idx_sealed_runs_cmp ON sealed_runs(isolated_compartment_id);
  `);
}

function mapSealedRunRow(r: SealedRunRow): IsolatedRunMeta {
  return IsolatedRunMetaSchema.parse({
    id: r.id,
    spaceId: r.space_id,
    sourceCompartmentId: r.source_compartment_id,
    isolatedCompartmentId: r.isolated_compartment_id,
    recipeTag: r.recipe_tag,
    status: r.status,
    sealBeforeReveal: r.seal_before_reveal === 1,
    retainInputOnReveal: r.retain_input_on_reveal === 1,
    retainUntilMs: r.retain_until_ms,
    inputRecordId: r.input_record_id,
    manifestRecordId: r.manifest_record_id,
    outputRecordId: r.output_record_id,
    outputSha256: r.output_sha256,
    inputShredded: r.input_shredded === 1,
    manifestShredded: r.manifest_shredded === 1,
    authorityEpoch: r.authority_epoch,
    createdAtMs: r.created_at_ms,
    executedAtMs: r.executed_at_ms,
    revealedAtMs: r.revealed_at_ms,
    shreddedAtMs: r.shredded_at_ms,
  });
}

export interface CreateSealedRunRecordInput {
  id: string;
  spaceId: string | null;
  sourceCompartmentId: string | null;
  isolatedCompartmentId: string;
  recipeTag: string | null;
  sealBeforeReveal: boolean;
  retainInputOnReveal: boolean;
  retainUntilMs: number | null;
  inputRecordId: string;
  manifestRecordId: string;
  authorityEpoch: number;
  artifactCount: number;
}

/**
 * Zero-plaintext persistence layer for clean-room isolated runs (`sealed_runs`).
 * All sensitive blobs (`input`, `manifest`, `output`) live exclusively in Ring-0 encrypted
 * compartments (`cmp_isolated_*`) with `sensitive: true, indexInFts: false`.
 */
export class IsolatedRunStore {
  private readonly h: StoreTxHelpers;

  constructor(helpers: StoreTxHelpers) {
    this.h = helpers;
    initIsolatedRunsSchema(this.h.db);
  }

  createRun(input: CreateSealedRunRecordInput): IsolatedRunMeta {
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      this.h.db
        .prepare(
          `INSERT INTO sealed_runs(
             id, space_id, source_compartment_id, isolated_compartment_id, recipe_tag,
             status, seal_before_reveal, retain_input_on_reveal, retain_until_ms,
             input_record_id, manifest_record_id, output_record_id, output_sha256,
             input_shredded, manifest_shredded, authority_epoch, created_at_ms,
             executed_at_ms, revealed_at_ms, shredded_at_ms
           ) VALUES (?, ?, ?, ?, ?, 'created', ?, ?, ?, ?, ?, NULL, NULL, 0, 0, ?, ?, NULL, NULL, NULL)`,
        )
        .run(
          input.id,
          input.spaceId,
          input.sourceCompartmentId,
          input.isolatedCompartmentId,
          input.recipeTag,
          input.sealBeforeReveal ? 1 : 0,
          input.retainInputOnReveal ? 1 : 0,
          input.retainInputOnReveal ? input.retainUntilMs : null,
          input.inputRecordId,
          input.manifestRecordId,
          input.authorityEpoch,
          now,
        );
      const run = mapSealedRunRow(
        this.h.db.prepare(`SELECT * FROM sealed_runs WHERE id = ?`).get(input.id) as unknown as SealedRunRow,
      );
      const ev = this.h.insertEventInTx({
        type: "isolated_run.created",
        spaceId: run.spaceId,
        entityId: run.id,
        authorityEpoch: run.authorityEpoch,
        payload: {
          runId: run.id,
          isolatedCompartmentId: run.isolatedCompartmentId,
          recipeTag: run.recipeTag,
          sealBeforeReveal: run.sealBeforeReveal,
          retainInputOnReveal: run.retainInputOnReveal,
          retainUntilMs: run.retainUntilMs,
          artifactCount: input.artifactCount,
        },
      });
      return { result: run, events: [ev] };
    });
  }

  getRun(id: string): IsolatedRunMeta | undefined {
    const row = this.h.db.prepare(`SELECT * FROM sealed_runs WHERE id = ?`).get(id) as SealedRunRow | undefined;
    return row ? mapSealedRunRow(row) : undefined;
  }

  getRunByCompartment(isolatedCompartmentId: string): IsolatedRunMeta | undefined {
    const row = this.h.db
      .prepare(`SELECT * FROM sealed_runs WHERE isolated_compartment_id = ?`)
      .get(isolatedCompartmentId) as SealedRunRow | undefined;
    return row ? mapSealedRunRow(row) : undefined;
  }

  listRuns(opts?: { spaceId?: string | null; status?: IsolatedRunStatus }): IsolatedRunMeta[] {
    const clauses: string[] = [];
    const args: Array<string> = [];
    if (opts?.spaceId !== undefined) {
      if (opts.spaceId === null) clauses.push(`space_id IS NULL`);
      else {
        clauses.push(`space_id = ?`);
        args.push(opts.spaceId);
      }
    }
    if (opts?.status !== undefined) {
      clauses.push(`status = ?`);
      args.push(opts.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.h.db
      .prepare(`SELECT * FROM sealed_runs ${where} ORDER BY created_at_ms ASC`)
      .all(...args) as unknown as SealedRunRow[];
    return rows.map(mapSealedRunRow);
  }

  listNonShreddedBySourceCompartment(sourceCompartmentId: string): IsolatedRunMeta[] {
    const rows = this.h.db
      .prepare(`SELECT * FROM sealed_runs WHERE source_compartment_id = ? AND status != 'shredded' ORDER BY created_at_ms ASC`)
      .all(sourceCompartmentId) as unknown as SealedRunRow[];
    return rows.map(mapSealedRunRow);
  }

  listShredPendingRuns(): IsolatedRunMeta[] {
    const rows = this.h.db
      .prepare(`SELECT * FROM sealed_runs WHERE status = 'shred_pending' ORDER BY created_at_ms ASC`)
      .all() as unknown as SealedRunRow[];
    return rows.map(mapSealedRunRow);
  }

  listExpiredRetainedRuns(nowMs: number): IsolatedRunMeta[] {
    const rows = this.h.db
      .prepare(
        `SELECT * FROM sealed_runs
         WHERE status = 'revealed'
           AND retain_input_on_reveal = 1
           AND retain_until_ms IS NOT NULL
           AND retain_until_ms <= ?
           AND (input_shredded = 0 OR manifest_shredded = 0)
         ORDER BY created_at_ms ASC`,
      )
      .all(nowMs) as unknown as SealedRunRow[];
    return rows.map(mapSealedRunRow);
  }

  listUnfinishedReveals(): IsolatedRunMeta[] {
    const rows = this.h.db
      .prepare(
        `SELECT * FROM sealed_runs
         WHERE status = 'revealed'
           AND retain_input_on_reveal = 0
           AND (input_shredded = 0 OR manifest_shredded = 0)
         ORDER BY created_at_ms ASC`,
      )
      .all() as unknown as SealedRunRow[];
    return rows.map(mapSealedRunRow);
  }

  /** Resets orphan `running` runs (crashed mid-execution with no output) back to `created` on startup. */
  resetOrphanRunningRuns(): number {
    return this.h.runInTx(() => {
      const res = this.h.db
        .prepare(
          `UPDATE sealed_runs
           SET status = 'created'
           WHERE status = 'running'
             AND output_record_id IS NULL
             AND isolated_compartment_id NOT IN (SELECT compartment_id FROM pending_shred_compartments)`,
        )
        .run();
      return { result: Number(res.changes), events: [] };
    });
  }

  /** Atomic CAS transition `WHERE id = ? AND status = ?`. */
  tryTransitionStatus(
    id: string,
    fromStatus: IsolatedRunStatus,
    toStatus: IsolatedRunStatus,
  ): { transitioned: boolean; run?: IsolatedRunMeta } {
    return this.h.runInTx<{ transitioned: boolean; run?: IsolatedRunMeta }>(() => {
      const res = this.h.db
        .prepare(`UPDATE sealed_runs SET status = ? WHERE id = ? AND status = ?`)
        .run(toStatus, id, fromStatus);
      if (Number(res.changes) === 0) {
        return { result: { transitioned: false }, events: [] };
      }
      const run = mapSealedRunRow(
        this.h.db.prepare(`SELECT * FROM sealed_runs WHERE id = ?`).get(id) as unknown as SealedRunRow,
      );
      return { result: { transitioned: true, run }, events: [] };
    });
  }

  /** Atomically freezes any non-shredded run into `shred_pending` (idempotent). */
  markShredPending(id: string): IsolatedRunMeta | undefined {
    return this.h.runInTx(() => {
      const existing = this.h.db.prepare(`SELECT * FROM sealed_runs WHERE id = ?`).get(id) as
        | SealedRunRow
        | undefined;
      if (!existing) return { result: undefined, events: [] };
      if (existing.status !== "shredded" && existing.status !== "shred_pending") {
        this.h.db
          .prepare(`UPDATE sealed_runs SET status = 'shred_pending' WHERE id = ? AND status != 'shredded'`)
          .run(id);
      }
      const updated = mapSealedRunRow(
        this.h.db.prepare(`SELECT * FROM sealed_runs WHERE id = ?`).get(id) as unknown as SealedRunRow,
      );
      return { result: updated, events: [] };
    });
  }

  /** Atomic CAS `running -> executed` storing output record linkage & SHA-256 commitment. */
  finalizeExecution(params: {
    id: string;
    outputRecordId: string;
    outputSha256: string;
    authorityEpoch: number;
  }): { transitioned: boolean; run?: IsolatedRunMeta } {
    const now = this.h.nowMs();
    return this.h.runInTx<{ transitioned: boolean; run?: IsolatedRunMeta }>(() => {
      const res = this.h.db
        .prepare(
          `UPDATE sealed_runs
           SET status = 'executed', output_record_id = ?, output_sha256 = ?, executed_at_ms = ?
           WHERE id = ? AND status = 'running'`,
        )
        .run(params.outputRecordId, params.outputSha256, now, params.id);
      if (Number(res.changes) === 0) {
        return { result: { transitioned: false }, events: [] };
      }
      const run = mapSealedRunRow(
        this.h.db.prepare(`SELECT * FROM sealed_runs WHERE id = ?`).get(params.id) as unknown as SealedRunRow,
      );
      // Zero-plaintext, zero-cost/token lifecycle event (never leaks spend or timing telemetry).
      const ev = this.h.insertEventInTx({
        type: "isolated_run.executed",
        spaceId: run.spaceId,
        entityId: run.id,
        authorityEpoch: params.authorityEpoch,
        payload: {
          runId: run.id,
          isolatedCompartmentId: run.isolatedCompartmentId,
          outputSha256: run.outputSha256,
        },
      });
      return { result: { transitioned: true, run }, events: [ev] };
    });
  }

  /** Atomic CAS `executed -> revealed` recording input/manifest shred flags. */
  finalizeReveal(params: {
    id: string;
    inputShredded: boolean;
    manifestShredded: boolean;
    authorityEpoch: number;
    emitEvent?: boolean;
  }): { transitioned: boolean; run?: IsolatedRunMeta } {
    const now = this.h.nowMs();
    return this.h.runInTx<{ transitioned: boolean; run?: IsolatedRunMeta }>(() => {
      const res = this.h.db
        .prepare(
          `UPDATE sealed_runs
           SET status = 'revealed', input_shredded = ?, manifest_shredded = ?, revealed_at_ms = ?
           WHERE id = ? AND status = 'executed'`,
        )
        .run(params.inputShredded ? 1 : 0, params.manifestShredded ? 1 : 0, now, params.id);
      if (Number(res.changes) === 0) {
        return { result: { transitioned: false }, events: [] };
      }
      const run = mapSealedRunRow(
        this.h.db.prepare(`SELECT * FROM sealed_runs WHERE id = ?`).get(params.id) as unknown as SealedRunRow,
      );
      if (params.emitEvent === false) {
        return { result: { transitioned: true, run }, events: [] };
      }
      const ev = this.h.insertEventInTx({
        type: "isolated_run.revealed",
        spaceId: run.spaceId,
        entityId: run.id,
        authorityEpoch: params.authorityEpoch,
        payload: {
          runId: run.id,
          isolatedCompartmentId: run.isolatedCompartmentId,
          inputShredded: run.inputShredded,
          manifestShredded: run.manifestShredded,
        },
      });
      return { result: { transitioned: true, run }, events: [ev] };
    });
  }

  /** Updates `input_shredded` / `manifest_shredded` after physical Ring-0 shred (optionally emitting `isolated_run.revealed`). */
  updateRevealShredFlags(params: {
    id: string;
    inputShredded: boolean;
    manifestShredded: boolean;
    emitRevealedAuthorityEpoch?: number;
  }): IsolatedRunMeta | undefined {
    return this.h.runInTx(() => {
      const existing = this.h.db.prepare(`SELECT * FROM sealed_runs WHERE id = ?`).get(params.id) as
        | SealedRunRow
        | undefined;
      if (!existing) return { result: undefined, events: [] };
      this.h.db
        .prepare(`UPDATE sealed_runs SET input_shredded = ?, manifest_shredded = ? WHERE id = ?`)
        .run(params.inputShredded ? 1 : 0, params.manifestShredded ? 1 : 0, params.id);
      const run = mapSealedRunRow(
        this.h.db.prepare(`SELECT * FROM sealed_runs WHERE id = ?`).get(params.id) as unknown as SealedRunRow,
      );
      if (params.emitRevealedAuthorityEpoch === undefined) {
        return { result: run, events: [] };
      }
      const ev = this.h.insertEventInTx({
        type: "isolated_run.revealed",
        spaceId: run.spaceId,
        entityId: run.id,
        authorityEpoch: params.emitRevealedAuthorityEpoch,
        payload: {
          runId: run.id,
          isolatedCompartmentId: run.isolatedCompartmentId,
          inputShredded: run.inputShredded,
          manifestShredded: run.manifestShredded,
        },
      });
      return { result: run, events: [ev] };
    });
  }

  vacuumDaemonStore(label: string): void {
    runStrictWalTruncateAndVacuum(this.h.db, label);
  }

  /**
   * Finalizes `sealed_runs` as `shredded`, scrubs all prior `daemon_events` referencing
   * `runId` or `isolatedCompartmentId`, tombstones the compartment in `daemon_meta`,
   * and executes strict WAL TRUNCATE + VACUUM so 0 residual metadata/tags survive in `daemon.sqlite`.
   */
  finalizeShredded(params: {
    id: string;
    isolatedCompartmentId: string;
    authorityEpoch: number;
    emitEvent?: boolean;
  }): { run: IsolatedRunMeta; deletedEvents: number } {
    const validCmp = IdSchema.parse(params.isolatedCompartmentId);
    const now = this.h.nowMs();
    let deletedEvents = 0;

    const run = this.h.runInTx(() => {
      this.h.db
        .prepare(
          `UPDATE sealed_runs
           SET status = 'shredded', space_id = NULL, source_compartment_id = NULL,
               input_shredded = 1, manifest_shredded = 1,
               output_sha256 = NULL, recipe_tag = NULL, shredded_at_ms = COALESCE(shredded_at_ms, ?)
           WHERE id = ?`,
        )
        .run(now, params.id);

      deletedEvents = Number(
        this.h.db
          .prepare(
            `DELETE FROM daemon_events
             WHERE entity_id = ?
                OR entity_id = ?
                OR json_extract(payload_json, '$.runId') = ?
                OR json_extract(payload_json, '$.isolatedCompartmentId') = ?
                OR json_extract(payload_json, '$.compartmentId') = ?`,
          )
          .run(params.id, validCmp, params.id, validCmp, validCmp).changes,
      );

      this.h.db
        .prepare(`INSERT OR REPLACE INTO daemon_meta(key, value) VALUES (?, ?)`)
        .run(`shredded_compartment:${validCmp}`, String(now));

      const updated = mapSealedRunRow(
        this.h.db.prepare(`SELECT * FROM sealed_runs WHERE id = ?`).get(params.id) as unknown as SealedRunRow,
      );
      return { result: updated, events: [] };
    });

    runStrictWalTruncateAndVacuum(this.h.db, `daemon:${validCmp}`);

    if (params.emitEvent) {
      this.h.runInTx(() => {
        const ev = this.h.insertEventInTx({
          type: "isolated_run.shredded",
          spaceId: null,
          entityId: params.id,
          authorityEpoch: params.authorityEpoch,
          payload: { status: "shredded" },
        });
        return { result: undefined, events: [ev] };
      });
    }

    return { run, deletedEvents };
  }
}
