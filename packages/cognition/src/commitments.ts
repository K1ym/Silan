import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema, IdSchema, SpaceIdSchema } from "../../contracts/src/common.ts";
import {
  CommitmentDirectionSchema,
  CommitmentPostureSchema,
  CommitmentStatusSchema,
} from "../../contracts/src/domain.ts";
import type {
  CommitmentDirection,
  CommitmentPosture,
  CommitmentStatus,
} from "../../contracts/src/domain.ts";
import { LedgerCommitmentSchema } from "../../contracts/src/v03-cognition.ts";
import type {
  CommitmentSurfaceReason,
  LedgerCommitment,
} from "../../contracts/src/v03-cognition.ts";
import { runStrictWalTruncateAndVacuum } from "../../memory/src/index.ts";

export type { CommitmentSurfaceReason, LedgerCommitment };

export const COMMITMENT_VALID_TRANSITIONS: Readonly<Record<CommitmentStatus, readonly CommitmentStatus[]>> = {
  proposed: ["acknowledged", "accepted", "cancelled"],
  acknowledged: ["accepted", "disputed", "cancelled"],
  accepted: ["in_progress", "fulfilled", "released", "disputed", "cancelled"],
  in_progress: ["fulfilled", "released", "disputed", "cancelled"],
  disputed: ["in_progress", "fulfilled", "released", "cancelled"],
  fulfilled: [],
  released: [],
  cancelled: [],
};

const CLOSED_STATUSES = new Set<CommitmentStatus>(["fulfilled", "released", "cancelled"]);
const POSTURE_PRIORITY: Readonly<Record<CommitmentPosture, number>> = {
  drive: 0, prep_to_last_inch: 1, watch: 2, witness_only: 3,
};
const REASON_PRIORITY: Readonly<Record<CommitmentSurfaceReason, number>> = {
  overdue: 0, due_soon: 1, material_change: 2,
};

export class CommitmentValidationError extends Error {
  constructor(message: string) { super(message); this.name = "CommitmentValidationError"; }
}

export class CommitmentNotFoundError extends Error {
  readonly commitmentId: string;
  constructor(commitmentId: string) {
    super(`CommitmentNotFound: '${commitmentId}' does not exist`);
    this.name = "CommitmentNotFoundError";
    this.commitmentId = commitmentId;
  }
}

export class CommitmentBoundaryError extends Error {
  readonly commitmentId: string;
  constructor(commitmentId: string, expectedSpaceId: string, actualSpaceId: string) {
    super(`CommitmentBoundaryViolation: '${commitmentId}' belongs to '${actualSpaceId}', not '${expectedSpaceId}'`);
    this.name = "CommitmentBoundaryError";
    this.commitmentId = commitmentId;
  }
}

export class InvalidCommitmentTransitionError extends Error {
  readonly commitmentId: string;
  readonly fromStatus: CommitmentStatus;
  readonly toStatus: CommitmentStatus;
  constructor(commitmentId: string, fromStatus: CommitmentStatus, toStatus: CommitmentStatus) {
    super(`InvalidCommitmentTransition: '${commitmentId}' cannot transition from '${fromStatus}' to '${toStatus}'`);
    this.name = "InvalidCommitmentTransitionError";
    this.commitmentId = commitmentId;
    this.fromStatus = fromStatus;
    this.toStatus = toStatus;
  }
}

export function canTransitionCommitment(from: CommitmentStatus, to: CommitmentStatus): boolean {
  return COMMITMENT_VALID_TRANSITIONS[from].includes(to);
}

interface CommitmentLedgerRow {
  id: string; space_id: string; compartment_id: string;
  direction: CommitmentDirection; posture: CommitmentPosture; status: CommitmentStatus;
  title: string; counterparty: string | null; description: string | null;
  due_at_ms: number | null; source_ref: string | null;
  revision: number; material_changed_at_ms: number;
  last_surfaced_at_ms: number | null; last_surfaced_revision: number;
  last_surfaced_reason: CommitmentSurfaceReason | null;
  created_at_ms: number; updated_at_ms: number;
}

export interface CreateLedgerCommitmentInput {
  id?: string; spaceId: string; compartmentId: string;
  direction: CommitmentDirection; posture: CommitmentPosture; status?: CommitmentStatus;
  title: string; counterparty?: string; description?: string;
  dueAtMs?: number; sourceRef?: string; nowMs?: number;
}

export interface UpdateLedgerCommitmentInput {
  spaceId?: string; posture?: CommitmentPosture; title?: string;
  counterparty?: string | null; description?: string | null;
  dueAtMs?: number | null; sourceRef?: string | null; nowMs?: number;
}

export interface SurfacingCommitmentItem {
  commitment: LedgerCommitment;
  reason: CommitmentSurfaceReason;
}

export interface SearchCommitmentsParams {
  query: string; spaceId?: string; allowedSpaceIds?: readonly string[];
  compartmentId?: string; limit?: number;
}

export interface CommitmentSearchHit {
  commitment: LedgerCommitment;
  score: number;
  matchKind: "fts5" | "substring_fallback";
}

function mapLedgerRow(row: CommitmentLedgerRow): LedgerCommitment {
  return LedgerCommitmentSchema.parse({
    id: row.id, spaceId: row.space_id, compartmentId: row.compartment_id,
    direction: row.direction, posture: row.posture, status: row.status, title: row.title,
    ...(row.counterparty !== null ? { counterparty: row.counterparty } : {}),
    ...(row.description !== null ? { description: row.description } : {}),
    ...(row.due_at_ms !== null ? { dueAtMs: row.due_at_ms } : {}),
    ...(row.source_ref !== null ? { sourceRef: row.source_ref } : {}),
    revision: row.revision, materialChangedAtMs: row.material_changed_at_ms,
    lastSurfacedAtMs: row.last_surfaced_at_ms, lastSurfacedRevision: row.last_surfaced_revision,
    lastSurfacedReason: row.last_surfaced_reason, createdAtMs: row.created_at_ms, updatedAtMs: row.updated_at_ms,
  });
}

function extractTokens(query: string): string[] {
  const m = query.match(/[\p{L}\p{N}_]+/gu);
  return m ? [...new Set(m.map((t) => t.trim()).filter(Boolean))] : [];
}

function escapeSqlLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export function initCommitmentLedgerSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS commitment_ledger (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      direction TEXT NOT NULL CHECK(direction IN ('owed_by_me', 'owed_to_me')),
      posture TEXT NOT NULL CHECK(posture IN ('drive', 'watch', 'prep_to_last_inch', 'witness_only')),
      status TEXT NOT NULL CHECK(status IN ('proposed', 'acknowledged', 'accepted', 'in_progress', 'fulfilled', 'released', 'disputed', 'cancelled')),
      title TEXT NOT NULL,
      counterparty TEXT,
      description TEXT,
      due_at_ms INTEGER,
      source_ref TEXT,
      revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
      material_changed_at_ms INTEGER NOT NULL,
      last_surfaced_at_ms INTEGER,
      last_surfaced_revision INTEGER NOT NULL DEFAULT 0,
      last_surfaced_reason TEXT CHECK(last_surfaced_reason IS NULL OR last_surfaced_reason IN ('material_change', 'due_soon', 'overdue')),
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_commitment_ledger_space ON commitment_ledger(space_id, status);
    CREATE INDEX IF NOT EXISTS idx_commitment_ledger_compartment ON commitment_ledger(compartment_id);
    CREATE VIRTUAL TABLE IF NOT EXISTS commitment_fts USING fts5(
      commitment_id UNINDEXED, space_id UNINDEXED, compartment_id UNINDEXED,
      title, counterparty, description, tokenize = 'unicode61'
    );
  `);
}

export function purgeCompartmentCommitments(
  db: DatabaseSync,
  compartmentId: string,
  opts?: { inExistingTx?: boolean; skipVacuum?: boolean },
): { compartmentId: string; deletedCommitments: number; deletedFtsRows: number } {
  const valid = CompartmentIdSchema.parse(compartmentId);
  const runDelete = () => {
    const ftsDel = db.prepare(`DELETE FROM commitment_fts WHERE compartment_id = ?`).run(valid);
    const rowDel = db.prepare(`DELETE FROM commitment_ledger WHERE compartment_id = ?`).run(valid);
    db.exec(`INSERT INTO commitment_fts(commitment_fts) VALUES('optimize')`);
    return { compartmentId: valid, deletedCommitments: Number(rowDel.changes), deletedFtsRows: Number(ftsDel.changes) };
  };
  if (opts?.inExistingTx) return runDelete();

  let res: { compartmentId: string; deletedCommitments: number; deletedFtsRows: number };
  db.exec("BEGIN IMMEDIATE");
  try {
    res = runDelete();
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  runStrictWalTruncateAndVacuum(db, `commitments:${valid}`, { skipVacuum: opts?.skipVacuum });
  return res;
}

/**
 * Ring-1.5 Bidirectional Commitment Ledger (`F-07.01`):
 * enforces strict state-machine transitions, material-change-only surfacing without spam,
 * FTS5 search, and atomic compartment purge.
 */
export class CommitmentStore {
  readonly dbPath: string | null;
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly nowMs: () => number;
  private closed = false;

  constructor(opts: { db?: DatabaseSync; dbPath?: string; nowMs?: () => number } = {}) {
    if (opts.db && opts.dbPath) throw new CommitmentValidationError("Provide either 'db' or 'dbPath', not both");
    this.ownsDb = !opts.db;
    this.dbPath = opts.db ? null : (opts.dbPath ?? ":memory:");
    this.db = opts.db ?? new DatabaseSync(this.dbPath!);
    this.nowMs = opts.nowMs ?? (() => Date.now());
    initCommitmentLedgerSchema(this.db);
  }

  getDatabase(): DatabaseSync { return this.db; }

  private runInTx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const res = fn(); this.db.exec("COMMIT"); return res; }
    catch (err) { this.db.exec("ROLLBACK"); throw err; }
  }

  private syncFtsInTx(c: LedgerCommitment): void {
    this.db.prepare(`DELETE FROM commitment_fts WHERE commitment_id = ?`).run(c.id);
    this.db
      .prepare(`INSERT INTO commitment_fts(commitment_id, space_id, compartment_id, title, counterparty, description) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(c.id, c.spaceId, c.compartmentId, c.title, c.counterparty ?? "", c.description ?? "");
  }

  createCommitment(input: CreateLedgerCommitmentInput): LedgerCommitment {
    const now = input.nowMs ?? this.nowMs();
    const id = input.id ? IdSchema.parse(input.id) : `cmt_${crypto.randomUUID().slice(0, 12)}`;
    const parsed = LedgerCommitmentSchema.parse({
      id,
      spaceId: SpaceIdSchema.parse(input.spaceId),
      compartmentId: CompartmentIdSchema.parse(input.compartmentId),
      direction: CommitmentDirectionSchema.parse(input.direction),
      posture: CommitmentPostureSchema.parse(input.posture),
      status: CommitmentStatusSchema.parse(input.status ?? "proposed"),
      title: input.title,
      ...(input.counterparty !== undefined ? { counterparty: input.counterparty } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.dueAtMs !== undefined ? { dueAtMs: input.dueAtMs } : {}),
      ...(input.sourceRef !== undefined ? { sourceRef: input.sourceRef } : {}),
      revision: 1, materialChangedAtMs: now, lastSurfacedAtMs: null,
      lastSurfacedRevision: 0, lastSurfacedReason: null, createdAtMs: now, updatedAtMs: now,
    });

    return this.runInTx(() => {
      this.db
        .prepare(
          `INSERT INTO commitment_ledger(
             id, space_id, compartment_id, direction, posture, status, title, counterparty, description,
             due_at_ms, source_ref, revision, material_changed_at_ms, last_surfaced_at_ms,
             last_surfaced_revision, last_surfaced_reason, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, 0, NULL, ?, ?)`,
        )
        .run(
          parsed.id, parsed.spaceId, parsed.compartmentId, parsed.direction, parsed.posture, parsed.status,
          parsed.title, parsed.counterparty ?? null, parsed.description ?? null,
          parsed.dueAtMs ?? null, parsed.sourceRef ?? null, now, now, now,
        );
      this.syncFtsInTx(parsed);
      return parsed;
    });
  }

  getCommitment(id: string, opts?: { spaceId?: string }): LedgerCommitment | null {
    const row = this.db.prepare(`SELECT * FROM commitment_ledger WHERE id = ?`).get(id) as CommitmentLedgerRow | undefined;
    if (!row) return null;
    if (opts?.spaceId !== undefined && row.space_id !== opts.spaceId) {
      throw new CommitmentBoundaryError(id, opts.spaceId, row.space_id);
    }
    return mapLedgerRow(row);
  }

  listCommitments(opts?: {
    spaceId?: string; compartmentId?: string; direction?: CommitmentDirection;
    posture?: CommitmentPosture; status?: CommitmentStatus; openOnly?: boolean;
  }): LedgerCommitment[] {
    const where: string[] = [];
    const params: string[] = [];
    if (opts?.spaceId) { where.push(`space_id = ?`); params.push(opts.spaceId); }
    if (opts?.compartmentId) { where.push(`compartment_id = ?`); params.push(opts.compartmentId); }
    if (opts?.direction) { where.push(`direction = ?`); params.push(CommitmentDirectionSchema.parse(opts.direction)); }
    if (opts?.posture) { where.push(`posture = ?`); params.push(CommitmentPostureSchema.parse(opts.posture)); }
    if (opts?.status) { where.push(`status = ?`); params.push(CommitmentStatusSchema.parse(opts.status)); }
    if (opts?.openOnly) { where.push(`status NOT IN ('fulfilled', 'released', 'cancelled')`); }
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM commitment_ledger ${clause} ORDER BY created_at_ms ASC, id ASC`)
      .all(...params) as unknown as CommitmentLedgerRow[];
    return rows.map(mapLedgerRow);
  }

  transitionStatus(id: string, toStatus: CommitmentStatus, opts?: { spaceId?: string; nowMs?: number }): LedgerCommitment {
    const validTarget = CommitmentStatusSchema.parse(toStatus);
    return this.runInTx(() => {
      const row = this.db.prepare(`SELECT * FROM commitment_ledger WHERE id = ?`).get(id) as CommitmentLedgerRow | undefined;
      if (!row) throw new CommitmentNotFoundError(id);
      if (opts?.spaceId !== undefined && row.space_id !== opts.spaceId) {
        throw new CommitmentBoundaryError(id, opts.spaceId, row.space_id);
      }
      if (!canTransitionCommitment(row.status, validTarget)) {
        throw new InvalidCommitmentTransitionError(id, row.status, validTarget);
      }
      const now = Math.max(row.updated_at_ms, opts?.nowMs ?? this.nowMs());
      this.db
        .prepare(`UPDATE commitment_ledger SET status = ?, revision = ?, material_changed_at_ms = ?, updated_at_ms = ? WHERE id = ?`)
        .run(validTarget, row.revision + 1, now, now, id);
      const updated = mapLedgerRow(this.db.prepare(`SELECT * FROM commitment_ledger WHERE id = ?`).get(id) as unknown as CommitmentLedgerRow);
      this.syncFtsInTx(updated);
      return updated;
    });
  }

  updateCommitment(id: string, input: UpdateLedgerCommitmentInput): LedgerCommitment {
    return this.runInTx(() => {
      const row = this.db.prepare(`SELECT * FROM commitment_ledger WHERE id = ?`).get(id) as CommitmentLedgerRow | undefined;
      if (!row) throw new CommitmentNotFoundError(id);
      if (input.spaceId !== undefined && row.space_id !== input.spaceId) {
        throw new CommitmentBoundaryError(id, input.spaceId, row.space_id);
      }
      if (CLOSED_STATUSES.has(row.status)) {
        throw new CommitmentValidationError(`Cannot modify commitment '${id}' in terminal status '${row.status}'`);
      }

      const nextPosture = input.posture ? CommitmentPostureSchema.parse(input.posture) : row.posture;
      const nextTitle = input.title !== undefined ? input.title.trim() : row.title;
      const nextCounterparty = input.counterparty === undefined ? row.counterparty : input.counterparty === null ? null : input.counterparty.trim();
      const nextDescription = input.description === undefined ? row.description : input.description === null ? null : input.description;
      const nextDueAt = input.dueAtMs === undefined ? row.due_at_ms : input.dueAtMs;
      const nextSourceRef = input.sourceRef === undefined ? row.source_ref : input.sourceRef === null ? null : input.sourceRef.trim();

      const changed =
        nextPosture !== row.posture || nextTitle !== row.title || nextCounterparty !== row.counterparty ||
        nextDescription !== row.description || nextDueAt !== row.due_at_ms || nextSourceRef !== row.source_ref;
      if (!changed) return mapLedgerRow(row);

      const now = Math.max(row.updated_at_ms, input.nowMs ?? this.nowMs());
      const nextRev = row.revision + 1;
      const validated = LedgerCommitmentSchema.parse({
        id: row.id, spaceId: row.space_id, compartmentId: row.compartment_id,
        direction: row.direction, posture: nextPosture, status: row.status, title: nextTitle,
        ...(nextCounterparty !== null ? { counterparty: nextCounterparty } : {}),
        ...(nextDescription !== null ? { description: nextDescription } : {}),
        ...(nextDueAt !== null ? { dueAtMs: nextDueAt } : {}),
        ...(nextSourceRef !== null ? { sourceRef: nextSourceRef } : {}),
        revision: nextRev, materialChangedAtMs: now, lastSurfacedAtMs: row.last_surfaced_at_ms,
        lastSurfacedRevision: row.last_surfaced_revision, lastSurfacedReason: row.last_surfaced_reason,
        createdAtMs: row.created_at_ms, updatedAtMs: now,
      });

      this.db
        .prepare(
          `UPDATE commitment_ledger
           SET posture = ?, title = ?, counterparty = ?, description = ?, due_at_ms = ?,
               source_ref = ?, revision = ?, material_changed_at_ms = ?, updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(
          validated.posture, validated.title, validated.counterparty ?? null, validated.description ?? null,
          validated.dueAtMs ?? null, validated.sourceRef ?? null, nextRev, now, now, id,
        );
      this.syncFtsInTx(validated);
      return validated;
    });
  }

  /**
   * Material-Change Surfacing Gate: surfaces open commitments ONLY on real state/revision change,
   * approaching deadline entry, or overdue escalation (zero repetitive reminder spam).
   */
  getSurfacingCommitments(opts?: {
    spaceId?: string; compartmentId?: string; nowMs?: number; dueSoonWindowMs?: number; markSurfaced?: boolean;
  }): SurfacingCommitmentItem[] {
    const now = opts?.nowMs ?? this.nowMs();
    const dueSoonWindowMs = Math.max(0, opts?.dueSoonWindowMs ?? 86_400_000);
    const markSurfaced = opts?.markSurfaced !== false;

    const evaluate = (): SurfacingCommitmentItem[] => {
      const open = this.listCommitments({ spaceId: opts?.spaceId, compartmentId: opts?.compartmentId, openOnly: true });
      const surfaced: SurfacingCommitmentItem[] = [];

      for (const c of open) {
        if (CLOSED_STATUSES.has(c.status)) continue;
        const hasMaterialChange = c.revision > c.lastSurfacedRevision;
        let reason: CommitmentSurfaceReason | null = null;

        if (c.dueAtMs !== undefined && c.dueAtMs <= now) {
          if (c.lastSurfacedReason !== "overdue" || hasMaterialChange) reason = "overdue";
        } else if (c.dueAtMs !== undefined && c.dueAtMs <= now + dueSoonWindowMs) {
          if ((c.lastSurfacedReason !== "due_soon" && c.lastSurfacedReason !== "overdue") || hasMaterialChange) reason = "due_soon";
        } else if (hasMaterialChange) {
          reason = "material_change";
        }
        if (!reason) continue;

        if (markSurfaced) {
          this.db
            .prepare(`UPDATE commitment_ledger SET last_surfaced_at_ms = ?, last_surfaced_revision = ?, last_surfaced_reason = ? WHERE id = ?`)
            .run(now, c.revision, reason, c.id);
          surfaced.push({
            commitment: { ...c, lastSurfacedAtMs: now, lastSurfacedRevision: c.revision, lastSurfacedReason: reason },
            reason,
          });
        } else {
          surfaced.push({ commitment: c, reason });
        }
      }

      surfaced.sort((a, b) => {
        const rDiff = REASON_PRIORITY[a.reason] - REASON_PRIORITY[b.reason];
        if (rDiff !== 0) return rDiff;
        const dDiff = (a.commitment.dueAtMs ?? Number.MAX_SAFE_INTEGER) - (b.commitment.dueAtMs ?? Number.MAX_SAFE_INTEGER);
        if (dDiff !== 0) return dDiff;
        const pDiff = POSTURE_PRIORITY[a.commitment.posture] - POSTURE_PRIORITY[b.commitment.posture];
        return pDiff !== 0 ? pDiff : a.commitment.id.localeCompare(b.commitment.id);
      });
      return surfaced;
    };

    return markSurfaced ? this.runInTx(evaluate) : evaluate();
  }

  searchCommitments(params: SearchCommitmentsParams): CommitmentSearchHit[] {
    const trimmed = params.query.trim();
    if (!trimmed) return [];
    const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 20)));
    const where: string[] = [];
    const sqlParams: Array<string | number> = [];

    if (params.spaceId !== undefined) { where.push(`c.space_id = ?`); sqlParams.push(params.spaceId); }
    if (params.allowedSpaceIds !== undefined) {
      if (params.allowedSpaceIds.length === 0) return [];
      where.push(`c.space_id IN (${params.allowedSpaceIds.map(() => "?").join(", ")})`);
      sqlParams.push(...params.allowedSpaceIds);
    }
    if (params.compartmentId !== undefined) { where.push(`c.compartment_id = ?`); sqlParams.push(params.compartmentId); }

    const extraWhere = where.length > 0 ? `AND ${where.join(" AND ")}` : "";
    const tokens = extractTokens(trimmed);
    const hits: CommitmentSearchHit[] = [];

    const runFts = (expr: string) =>
      this.db
        .prepare(
          `SELECT c.*, bm25(commitment_fts) AS bm25_rank FROM commitment_fts f
           JOIN commitment_ledger c ON c.id = f.commitment_id
           WHERE commitment_fts MATCH ? ${extraWhere}
           ORDER BY bm25_rank ASC, c.updated_at_ms DESC LIMIT ?`,
        )
        .all(expr, ...sqlParams, limit) as unknown as Array<CommitmentLedgerRow & { bm25_rank: number }>;

    if (tokens.length > 0) {
      let rows = runFts(tokens.map((t) => `"${t}"`).join(" "));
      if (rows.length === 0 && tokens.length > 1) rows = runFts(tokens.map((t) => `"${t}"`).join(" OR "));
      for (const r of rows) {
        hits.push({ commitment: mapLedgerRow(r), score: 1 / (1 + Math.exp(r.bm25_rank * 0.5)), matchKind: "fts5" });
      }
    }

    if (hits.length === 0) {
      const likeTerm = `%${escapeSqlLike(trimmed)}%`;
      const baseWhere = where.length > 0 ? `${where.join(" AND ")} AND` : "";
      const rows = this.db
        .prepare(
          `SELECT c.* FROM commitment_ledger c
           WHERE ${baseWhere} (c.title LIKE ? ESCAPE '\\' OR COALESCE(c.counterparty, '') LIKE ? ESCAPE '\\' OR COALESCE(c.description, '') LIKE ? ESCAPE '\\')
           ORDER BY c.updated_at_ms DESC LIMIT ?`,
        )
        .all(...sqlParams, likeTerm, likeTerm, likeTerm, limit) as unknown as CommitmentLedgerRow[];
      for (const r of rows) {
        hits.push({ commitment: mapLedgerRow(r), score: 0.45, matchKind: "substring_fallback" });
      }
    }
    return hits;
  }

  purgeCompartmentCommitments(compartmentId: string, opts?: { inExistingTx?: boolean; skipVacuum?: boolean }) {
    return purgeCompartmentCommitments(this.db, compartmentId, opts);
  }

  close(): void {
    if (this.closed) return;
    if (this.ownsDb) this.db.close();
    this.closed = true;
  }
}
