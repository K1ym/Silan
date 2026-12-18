import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type {
  ImeDisconnectRequest,
  ImeDisconnectResponse,
  ImeEventCreateRequest,
  ImeEventCreateResponse,
  ImeEventDeleteRequest,
  ImeEventDeleteResponse,
} from "../../../contracts/src/index.ts";
import {
  ImeDisconnectRequestSchema,
  ImeDisconnectResponseSchema,
  ImeEventCreateRequestSchema,
  ImeEventCreateResponseSchema,
  ImeEventDeleteRequestSchema,
  ImeEventDeleteResponseSchema,
} from "../../../contracts/src/index.ts";
import type { ImeCommitmentCandidate, ImeStoredEvent } from "../../../contracts/src/v03-sovereignty.ts";
import {
  ImeCommitmentCandidateSchema,
  ImeStoredEventSchema,
} from "../../../contracts/src/v03-sovereignty.ts";
import { runStrictWalTruncateAndVacuum } from "../../../memory/src/index.ts";
import type { PreSendSecretScanner } from "../../../secrets/src/index.ts";
import { extractPrimaryImeCommitmentCandidate } from "./commitments.ts";
import type { ImePairingService } from "./pairing.ts";
import { inspectImePayloadSensitivity } from "./sensitive-filter.ts";
import { ImeAuthError } from "./types.ts";
import type { ImeAuthContext, ImeEventIngestOutcome } from "./types.ts";

interface ImeEventRow {
  event_id: string;
  client_event_id: string;
  device_id: string;
  compartment_id: string;
  space_id: string | null;
  type: "typing_capture" | "commitment_candidate" | "voice_memo";
  text: string;
  app_package: string;
  captured_at_ms: number;
  created_at_ms: number;
}

interface ImeCommitmentRow {
  id: string;
  event_id: string;
  device_id: string;
  compartment_id: string;
  space_id: string | null;
  raw_text: string;
  summary: string;
  direction: "owed_by_me" | "owed_to_me";
  due_hint: string | null;
  confidence: number;
  created_at_ms: number;
}

function mapCommitmentRow(r: ImeCommitmentRow): ImeCommitmentCandidate {
  return ImeCommitmentCandidateSchema.parse({
    id: r.id,
    eventId: r.event_id,
    deviceId: r.device_id,
    compartmentId: r.compartment_id,
    spaceId: r.space_id,
    rawText: r.raw_text,
    summary: r.summary,
    direction: r.direction,
    dueHint: r.due_hint,
    confidence: r.confidence,
    createdAtMs: r.created_at_ms,
  });
}

function mapEventRow(r: ImeEventRow, candidate: ImeCommitmentCandidate | null): ImeStoredEvent {
  return ImeStoredEventSchema.parse({
    eventId: r.event_id,
    clientEventId: r.client_event_id,
    deviceId: r.device_id,
    compartmentId: r.compartment_id,
    spaceId: r.space_id,
    type: r.type,
    text: r.text,
    appPackage: r.app_package,
    capturedAtMs: r.captured_at_ms,
    createdAtMs: r.created_at_ms,
    commitmentCandidate: candidate,
  });
}

export interface ImeEventInboxOptions {
  db?: DatabaseSync;
  dbPath?: string;
  pairingService: ImePairingService;
  scanner?: PreSendSecretScanner;
  nowMs?: () => number;
  /** Optional durable shred-intent hook invoked BEFORE revoking device credentials (NB-R4-1). */
  onBeforeRevokeShred?: (compartmentId: string, deviceId: string) => void | Promise<void>;
  /** Optional external compartment shred callback (e.g. Ring-0 + Memory + Notes shred in daemon). */
  onShredCompartment?: (compartmentId: string, deviceId: string) => void | Promise<void>;
  /** When true, `onShredCompartment` owns durable pending-shred tracking & IME purge (R3-B1). */
  onShredCompartmentHandlesImePurge?: boolean;
}

/**
 * Tier-B opt-in IME capture & commitment inbox (F-04.04):
 * - Enforces isSensitiveField === false + server-side defense-in-depth sensitivity blocker (never stores blocked payloads)
 * - Idempotent clientEventId deduplication scoped per device
 * - Strict device-level delete isolation (device A can never delete device B's events)
 * - Deterministic bilingual commitment candidate extraction (never executes external actions)
 * - Instant disconnect revoking session + advancing epoch + optional compartment shred
 */
export class ImeEventInbox {
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly pairingService: ImePairingService;
  private readonly scanner?: PreSendSecretScanner;
  private readonly nowMs: () => number;
  private readonly onBeforeRevokeShred?: (compartmentId: string, deviceId: string) => void | Promise<void>;
  private readonly onShredCompartment?: (compartmentId: string, deviceId: string) => void | Promise<void>;
  private readonly onShredCompartmentHandlesImePurge: boolean;
  private closed = false;

  constructor(opts: ImeEventInboxOptions) {
    if (opts.db && opts.dbPath) {
      throw new Error("ImeEventInbox: provide either db or dbPath, not both");
    }
    this.ownsDb = !opts.db;
    this.db = opts.db ?? new DatabaseSync(opts.dbPath ?? ":memory:");
    this.pairingService = opts.pairingService;
    this.scanner = opts.scanner;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.onBeforeRevokeShred = opts.onBeforeRevokeShred;
    this.onShredCompartment = opts.onShredCompartment;
    this.onShredCompartmentHandlesImePurge = opts.onShredCompartmentHandlesImePurge === true;
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA secure_delete = ON;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS ime_events (
        event_id TEXT PRIMARY KEY,
        client_event_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        space_id TEXT,
        type TEXT NOT NULL,
        text TEXT NOT NULL,
        app_package TEXT NOT NULL,
        captured_at_ms INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL,
        UNIQUE(device_id, client_event_id)
      );

      CREATE INDEX IF NOT EXISTS idx_ime_events_device ON ime_events(device_id, created_at_ms);
      CREATE INDEX IF NOT EXISTS idx_ime_events_compartment ON ime_events(compartment_id);

      CREATE TABLE IF NOT EXISTS ime_commitment_candidates (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL REFERENCES ime_events(event_id) ON DELETE CASCADE,
        device_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        space_id TEXT,
        raw_text TEXT NOT NULL,
        summary TEXT NOT NULL,
        direction TEXT NOT NULL,
        due_hint TEXT,
        confidence REAL NOT NULL,
        created_at_ms INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ime_commitments_device ON ime_commitment_candidates(device_id, created_at_ms);
      CREATE INDEX IF NOT EXISTS idx_ime_commitments_compartment ON ime_commitment_candidates(compartment_id);
    `);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("ImeEventInboxClosed");
  }

  private assertDeviceScope(auth: ImeAuthContext, required: "ime:memory:write"): void {
    if (!auth.scopes.includes(required)) {
      throw new ImeAuthError("insufficient_scope", `Device lacks required scope '${required}'`, 403);
    }
  }

  /**
   * Ingests a Tier-B opt-in IME event with defense-in-depth sensitive blocking,
   * clientEventId idempotency, and bilingual commitment candidate extraction.
   */
  ingestImeEvent(auth: ImeAuthContext, rawReq: unknown): ImeEventIngestOutcome {
    this.assertOpen();
    this.assertDeviceScope(auth, "ime:memory:write");

    const parsed = ImeEventCreateRequestSchema.parse(rawReq) as ImeEventCreateRequest;
    if (parsed.spaceId && !auth.allowedSpaceIds.includes(parsed.spaceId)) {
      throw new ImeAuthError("space_not_authorized", "IME device is not authorized for the requested space", 403);
    }
    const now = this.nowMs();

    // Server-side defense-in-depth sensitivity filter BEFORE any database write.
    const sensitivity = inspectImePayloadSensitivity({
      isSensitiveField: parsed.isSensitiveField,
      appPackage: parsed.appPackage,
      text: parsed.text,
      scanner: this.scanner,
    });
    if (sensitivity.blocked) {
      return {
        eventId: `blocked_${crypto.randomUUID().slice(0, 12)}`,
        accepted: false,
        deduplicated: false,
        createdAtMs: now,
        blocked: true,
        blockReason: sensitivity.reasonCode,
        commitmentCandidate: null,
      };
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      // Idempotency deduplication scoped strictly per device
      const existing = this.db
        .prepare(`SELECT * FROM ime_events WHERE device_id = ? AND client_event_id = ?`)
        .get(auth.deviceId, parsed.clientEventId) as ImeEventRow | undefined;

      if (existing) {
        const existingCandRow = this.db
          .prepare(`SELECT * FROM ime_commitment_candidates WHERE event_id = ? LIMIT 1`)
          .get(existing.event_id) as ImeCommitmentRow | undefined;
        this.db.exec("COMMIT");
        return {
          eventId: existing.event_id,
          accepted: true,
          deduplicated: true,
          createdAtMs: existing.created_at_ms,
          blocked: false,
          commitmentCandidate: existingCandRow ? mapCommitmentRow(existingCandRow) : null,
        };
      }

      const eventId = `imeev_${crypto.randomUUID()}`;
      this.db
        .prepare(
          `INSERT INTO ime_events(
             event_id, client_event_id, device_id, compartment_id, space_id,
             type, text, app_package, captured_at_ms, created_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          eventId,
          parsed.clientEventId,
          auth.deviceId,
          auth.compartmentId,
          parsed.spaceId ?? null,
          parsed.type,
          parsed.text,
          parsed.appPackage,
          parsed.capturedAtMs,
          now,
        );

      let commitmentCandidate: ImeCommitmentCandidate | null = null;
      const extracted = extractPrimaryImeCommitmentCandidate(parsed.text);
      if (extracted || parsed.type === "commitment_candidate") {
        const candId = `imec_${crypto.randomUUID()}`;
        const summary = extracted?.summary ?? parsed.text.slice(0, 240);
        const direction = extracted?.direction ?? "owed_by_me";
        const dueHint = extracted?.dueHint ?? null;
        const confidence = extracted?.confidence ?? 0.7;

        this.db
          .prepare(
            `INSERT INTO ime_commitment_candidates(
               id, event_id, device_id, compartment_id, space_id,
               raw_text, summary, direction, due_hint, confidence, created_at_ms
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            candId,
            eventId,
            auth.deviceId,
            auth.compartmentId,
            parsed.spaceId ?? null,
            parsed.text,
            summary,
            direction,
            dueHint,
            confidence,
            now,
          );

        commitmentCandidate = ImeCommitmentCandidateSchema.parse({
          id: candId,
          eventId,
          deviceId: auth.deviceId,
          compartmentId: auth.compartmentId,
          spaceId: parsed.spaceId ?? null,
          rawText: parsed.text,
          summary,
          direction,
          dueHint,
          confidence,
          createdAtMs: now,
        });
      }

      this.db.exec("COMMIT");
      return {
        eventId,
        accepted: true,
        deduplicated: false,
        createdAtMs: now,
        blocked: false,
        commitmentCandidate,
      };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Converts an ingest outcome into the strict wire contract for POST /api/ime/events. */
  toCreateResponse(outcome: ImeEventIngestOutcome): ImeEventCreateResponse {
    return ImeEventCreateResponseSchema.parse({
      eventId: outcome.eventId,
      accepted: outcome.accepted,
      deduplicated: outcome.deduplicated,
      createdAtMs: outcome.createdAtMs,
    });
  }

  /**
   * Device-scoped delete: a device may ONLY delete events it uploaded itself.
   * Attempts by device A to delete device B's event return `{ deleted: false }` without touching DB.
   */
  deleteDeviceEvent(auth: ImeAuthContext, rawReq: unknown): ImeEventDeleteResponse {
    this.assertOpen();
    this.assertDeviceScope(auth, "ime:memory:write");

    const parsed = ImeEventDeleteRequestSchema.parse(rawReq) as ImeEventDeleteRequest;
    const res = this.db
      .prepare(`DELETE FROM ime_events WHERE event_id = ? AND device_id = ?`)
      .run(parsed.eventId, auth.deviceId);
    const deleted = Number(res.changes) === 1;
    // NB-R3-3 + NB-R4-2: Run strict WAL truncate unconditionally so a retry after a busy-reader 503
    // still flushes deleted event plaintext from ime.sqlite-wal even when changes === 0.
    runStrictWalTruncateAndVacuum(this.db, `ime:del:${parsed.eventId}`);

    return ImeEventDeleteResponseSchema.parse({
      eventId: parsed.eventId,
      deleted,
    });
  }

  /**
   * Device-scoped range delete (`DELETE /api/ime/events?range=24h|all` for silan-ime Android UI):
   * deletes only events uploaded by `auth.deviceId`, followed by unconditional strict WAL truncate.
   */
  deleteDeviceEventsByRange(
    auth: ImeAuthContext,
    range: "24h" | "all",
  ): { range: "24h" | "all"; deletedCount: number } {
    this.assertOpen();
    this.assertDeviceScope(auth, "ime:memory:write");

    const cutoffMs = range === "24h" ? this.nowMs() - 86_400_000 : null;
    this.db.exec("BEGIN IMMEDIATE");
    let deletedCount = 0;
    try {
      if (cutoffMs !== null) {
        this.db
          .prepare(
            `DELETE FROM ime_commitment_candidates
             WHERE device_id = ? AND event_id IN (
               SELECT event_id FROM ime_events WHERE device_id = ? AND captured_at_ms >= ?
             )`,
          )
          .run(auth.deviceId, auth.deviceId, cutoffMs);
        const res = this.db
          .prepare(`DELETE FROM ime_events WHERE device_id = ? AND captured_at_ms >= ?`)
          .run(auth.deviceId, cutoffMs);
        deletedCount = Number(res.changes);
      } else {
        this.db.prepare(`DELETE FROM ime_commitment_candidates WHERE device_id = ?`).run(auth.deviceId);
        const res = this.db.prepare(`DELETE FROM ime_events WHERE device_id = ?`).run(auth.deviceId);
        deletedCount = Number(res.changes);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    runStrictWalTruncateAndVacuum(this.db, `ime:del-range:${range}:${auth.deviceId}`);
    return { range, deletedCount };
  }

  /**
   * Disconnects a device: records durable shred intent BEFORE revoking credentials (NB-R4-1),
   * revokes its DPoP session + advances epoch, and optionally shreds the device's compartment data.
   */
  async disconnectDevice(
    auth: ImeAuthContext,
    rawReq: unknown,
    opts?: { allowAdminOverride?: boolean; bumpGlobalKernelEpoch?: boolean; signedByHumanPort?: boolean },
  ): Promise<ImeDisconnectResponse> {
    this.assertOpen();
    const parsed = ImeDisconnectRequestSchema.parse(rawReq) as ImeDisconnectRequest;
    if (!opts?.allowAdminOverride && parsed.deviceId !== auth.deviceId) {
      throw new ImeAuthError(
        "cross_device_disconnect_denied",
        "An IME device may only disconnect its own session",
        403,
      );
    }

    if (parsed.shredCompartment && this.onBeforeRevokeShred) {
      const targetSession = this.pairingService.getDeviceSession(parsed.deviceId);
      if (targetSession) {
        await this.onBeforeRevokeShred(targetSession.compartmentId, parsed.deviceId);
      }
    }

    const revoked = this.pairingService.revokeDeviceSession(parsed.deviceId, {
      bumpGlobalKernelEpoch: opts?.bumpGlobalKernelEpoch,
      signedByHumanPort: opts?.signedByHumanPort,
    });

    let shredded = false;
    if (parsed.shredCompartment) {
      // R3-B1: Run external shred orchestrator FIRST (records durable pending_shred_compartments before KEK/DB purge).
      if (this.onShredCompartment) {
        await this.onShredCompartment(revoked.compartmentId, parsed.deviceId);
        if (!this.onShredCompartmentHandlesImePurge) {
          this.purgeCompartmentEvents(revoked.compartmentId);
        }
      } else {
        this.purgeCompartmentEvents(revoked.compartmentId);
      }
      shredded = true;
    }

    return ImeDisconnectResponseSchema.parse({
      disconnected: true,
      revokedEpoch: revoked.revokedEpoch,
      shredded,
    });
  }

  purgeCompartmentEvents(
    compartmentId: string,
    opts?: { spaceId?: string | null },
  ): { deletedEvents: number; deletedCommitments: number } {
    this.assertOpen();
    this.db.exec("BEGIN IMMEDIATE");
    let deletedCommitments = 0;
    let deletedEvents = 0;
    try {
      const spaceId = opts?.spaceId ?? null;
      const cRes = spaceId
        ? this.db
            .prepare(`DELETE FROM ime_commitment_candidates WHERE compartment_id = ? OR space_id = ?`)
            .run(compartmentId, spaceId)
        : this.db.prepare(`DELETE FROM ime_commitment_candidates WHERE compartment_id = ?`).run(compartmentId);
      const eRes = spaceId
        ? this.db
            .prepare(`DELETE FROM ime_events WHERE compartment_id = ? OR space_id = ?`)
            .run(compartmentId, spaceId)
        : this.db.prepare(`DELETE FROM ime_events WHERE compartment_id = ?`).run(compartmentId);
      deletedCommitments = Number(cRes.changes);
      deletedEvents = Number(eRes.changes);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    runStrictWalTruncateAndVacuum(this.db, `ime:${compartmentId}`);
    return { deletedEvents, deletedCommitments };
  }

  listDeviceEvents(deviceId: string, limit = 100): ImeStoredEvent[] {
    this.assertOpen();
    const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .prepare(`SELECT * FROM ime_events WHERE device_id = ? ORDER BY created_at_ms DESC LIMIT ?`)
      .all(deviceId, safeLimit) as unknown as ImeEventRow[];
    return rows.map((r) => {
      const cand = this.db
        .prepare(`SELECT * FROM ime_commitment_candidates WHERE event_id = ? LIMIT 1`)
        .get(r.event_id) as ImeCommitmentRow | undefined;
      return mapEventRow(r, cand ? mapCommitmentRow(cand) : null);
    });
  }

  listCommitmentCandidates(opts?: { deviceId?: string; spaceId?: string; limit?: number }): ImeCommitmentCandidate[] {
    this.assertOpen();
    const limit = Math.min(500, Math.max(1, Math.floor(opts?.limit ?? 100)));
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (opts?.deviceId) {
      where.push("device_id = ?");
      params.push(opts.deviceId);
    }
    if (opts?.spaceId) {
      where.push("space_id = ?");
      params.push(opts.spaceId);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM ime_commitment_candidates ${clause} ORDER BY created_at_ms DESC LIMIT ?`)
      .all(...params, limit) as unknown as ImeCommitmentRow[];
    return rows.map(mapCommitmentRow);
  }

  close(): void {
    if (this.closed) return;
    if (this.ownsDb) this.db.close();
    this.closed = true;
  }
}
