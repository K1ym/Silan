import type { DatabaseSync } from "node:sqlite";
import type { LifecycleState, MemoryCallerMode } from "../../contracts/src/index.ts";
import { CompartmentShreddedError, MemoryValidationError } from "./types.ts";
import type { MemoryEntryRow } from "./schema.ts";
import { mapMemoryEntryRow } from "./schema.ts";
import type { ProjectedMemoryEntry } from "./types.ts";
import { isCompartmentShreddedInDb } from "./checkpoints.ts";

export interface NormalizedDisclosureAccess {
  callerMode: MemoryCallerMode | null;
  includeArchived: boolean;
  includeAllBots: boolean;
  shareOwnPrivateInSpaces: boolean;
  excludedCompartmentIds: string[] | null;
  excludedBotIds: string[] | null;
  grantedMemoryIds: string[] | null;
  grantedCompartmentIds: string[] | null;
}

export interface ArchiveMemoryResult {
  entry: ProjectedMemoryEntry;
  previousDecayScore: number;
  lifecycleState: LifecycleState;
  archivedAtMs: number | null;
}

export interface BulkLifecycleResult {
  compartmentId: string;
  affectedCount: number;
  lifecycleState: LifecycleState;
  updatedAtMs: number;
}

export function ensureMemoryLifecycleSchema(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(memory_entries)`).all() as Array<{ name: string }>;
  const existing = new Set(cols.map((c) => c.name));
  if (!existing.has("lifecycle_state")) {
    db.exec(`ALTER TABLE memory_entries ADD COLUMN lifecycle_state TEXT NOT NULL DEFAULT 'active'`);
  }
  if (!existing.has("archived_at_ms")) {
    db.exec(`ALTER TABLE memory_entries ADD COLUMN archived_at_ms INTEGER`);
  }
  if (!existing.has("pre_archive_decay_score")) {
    db.exec(`ALTER TABLE memory_entries ADD COLUMN pre_archive_decay_score REAL`);
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_memory_entries_lifecycle_scope
      ON memory_entries(lifecycle_state, scope, bot_id, space_id, is_head);
  `);
}

function dedupeIds(values?: readonly string[]): string[] | null {
  if (!values || values.length === 0) return null;
  const cleaned = [...new Set(values.map((v) => v.trim()).filter(Boolean))];
  return cleaned.length > 0 ? cleaned : null;
}

export function normalizeDisclosureAccess(raw: {
  callerMode?: MemoryCallerMode;
  botId?: string | null;
  includeArchived?: boolean;
  includeAllBots?: boolean;
  shareOwnPrivateInSpaces?: boolean;
  excludedCompartmentIds?: readonly string[];
  excludedBotIds?: readonly string[];
  grantedMemoryIds?: readonly string[];
  grantedCompartmentIds?: readonly string[];
}): NormalizedDisclosureAccess {
  const callerMode = raw.callerMode ?? null;
  if (callerMode === "bot" && !(raw.botId && raw.botId.trim())) {
    throw new MemoryValidationError("callerMode 'bot' requires a non-empty botId");
  }
  return {
    callerMode,
    includeArchived: raw.includeArchived === true,
    includeAllBots: callerMode === "silan_brain" ? raw.includeAllBots !== false : raw.includeAllBots === true,
    shareOwnPrivateInSpaces: raw.shareOwnPrivateInSpaces !== false,
    excludedCompartmentIds: dedupeIds(raw.excludedCompartmentIds),
    excludedBotIds: dedupeIds(raw.excludedBotIds),
    grantedMemoryIds: dedupeIds(raw.grantedMemoryIds),
    grantedCompartmentIds: dedupeIds(raw.grantedCompartmentIds),
  };
}

/**
 * Appends disclosure-governed SQL clauses for:
 *  - All-Knowing Silan Brain (`callerMode='silan_brain'` -> sees all non-excluded bots + spaces)
 *  - Disclosure-Governed Bot (`callerMode='bot'` -> sees own private compartment + current space + explicit Brain grants)
 *  - Formalized Forgetting (`lifecycle_state='active'` unless `includeArchived=true`)
 */
export function buildDisclosureSqlClauses(
  access: {
    spaceId: string | null;
    botId: string | null;
    allowCrossSpace: boolean;
    targetSpaceIds: string[] | null;
    disclosure: NormalizedDisclosureAccess;
  },
  alias: string,
): { extraScopeOrClauses: string[]; extraScopeParams: Array<string | number>; extraAndClauses: string[]; extraAndParams: Array<string | number> } {
  const p = (col: string) => (alias ? `${alias}.${col}` : col);
  const d = access.disclosure;
  const extraScopeOrClauses: string[] = [];
  const extraScopeParams: Array<string | number> = [];
  const extraAndClauses: string[] = [];
  const extraAndParams: Array<string | number> = [];

  if (d.includeAllBots) {
    extraScopeOrClauses.push(`(${p("scope")} = 'bot' AND ${p("space_id")} IS NULL)`);
    if (access.allowCrossSpace) {
      const effectiveSpaces = access.targetSpaceIds
        ? [...new Set([...(access.spaceId ? [access.spaceId] : []), ...access.targetSpaceIds])]
        : null;
      if (effectiveSpaces) {
        const ph = effectiveSpaces.map(() => "?").join(", ");
        extraScopeOrClauses.push(`(${p("scope")} = 'botInSpace' AND ${p("space_id")} IN (${ph}))`);
        extraScopeParams.push(...effectiveSpaces);
      } else {
        extraScopeOrClauses.push(`${p("scope")} = 'botInSpace'`);
      }
    } else if (access.spaceId !== null) {
      extraScopeOrClauses.push(`(${p("scope")} = 'botInSpace' AND ${p("space_id")} = ?)`);
      extraScopeParams.push(access.spaceId);
    }
  }

  if (d.grantedCompartmentIds) {
    const ph = d.grantedCompartmentIds.map(() => "?").join(", ");
    extraScopeOrClauses.push(`${p("compartment_id")} IN (${ph})`);
    extraScopeParams.push(...d.grantedCompartmentIds);
  }
  if (d.grantedMemoryIds) {
    const ph = d.grantedMemoryIds.map(() => "?").join(", ");
    extraScopeOrClauses.push(`${p("id")} IN (${ph})`);
    extraScopeParams.push(...d.grantedMemoryIds);
  }

  if ((d.callerMode === "bot" || access.botId !== null) && !d.shareOwnPrivateInSpaces && access.spaceId !== null && access.botId !== null) {
    const exemptions: string[] = [];
    const exemptParams: Array<string | number> = [];
    if (d.grantedMemoryIds) {
      exemptions.push(`${p("id")} IN (${d.grantedMemoryIds.map(() => "?").join(", ")})`);
      exemptParams.push(...d.grantedMemoryIds);
    }
    if (d.grantedCompartmentIds) {
      exemptions.push(`${p("compartment_id")} IN (${d.grantedCompartmentIds.map(() => "?").join(", ")})`);
      exemptParams.push(...d.grantedCompartmentIds);
    }
    if (exemptions.length > 0) {
      extraAndClauses.push(`(NOT (${p("scope")} = 'bot' AND ${p("bot_id")} = ?) OR ${exemptions.join(" OR ")})`);
      extraAndParams.push(access.botId, ...exemptParams);
    } else {
      extraAndClauses.push(`NOT (${p("scope")} = 'bot' AND ${p("bot_id")} = ?)`);
      extraAndParams.push(access.botId);
    }
  }

  if (d.excludedCompartmentIds) {
    const ph = d.excludedCompartmentIds.map(() => "?").join(", ");
    extraAndClauses.push(`${p("compartment_id")} NOT IN (${ph})`);
    extraAndParams.push(...d.excludedCompartmentIds);
  }
  if (d.excludedBotIds) {
    const ph = d.excludedBotIds.map(() => "?").join(", ");
    extraAndClauses.push(`(${p("bot_id")} IS NULL OR ${p("bot_id")} NOT IN (${ph}))`);
    extraAndParams.push(...d.excludedBotIds);
  }

  if (!d.includeArchived) {
    extraAndClauses.push(`${p("lifecycle_state")} = 'active'`);
  }

  return { extraScopeOrClauses, extraScopeParams, extraAndClauses, extraAndParams };
}

export function isEntryExcludedByDisclosure(
  entry: Pick<ProjectedMemoryEntry, "compartmentId" | "botId">,
  disclosure: NormalizedDisclosureAccess,
): boolean {
  if (disclosure.excludedCompartmentIds?.includes(entry.compartmentId)) return true;
  if (entry.botId && disclosure.excludedBotIds?.includes(entry.botId)) return true;
  return false;
}

export function isEntryExplicitlyGranted(
  entry: ProjectedMemoryEntry,
  disclosure: NormalizedDisclosureAccess,
): boolean {
  if (isEntryExcludedByDisclosure(entry, disclosure)) return false;
  if (disclosure.grantedMemoryIds?.includes(entry.id)) return true;
  if (disclosure.grantedCompartmentIds?.includes(entry.compartmentId)) return true;
  return false;
}

export function isForeignBotEntry(entry: ProjectedMemoryEntry, ctx: {
  botId: string | null;
  disclosure: NormalizedDisclosureAccess;
}): boolean {
  if (entry.scope !== "bot" && entry.scope !== "botInSpace") return false;
  if (ctx.disclosure.includeAllBots) return false;
  return entry.botId !== ctx.botId;
}

export function archiveMemoryEntryInTx(
  db: DatabaseSync,
  memoryId: string,
  nowMs: number,
  archiveWeight = 0.05,
): ArchiveMemoryResult | null {
  const row = db.prepare(`SELECT * FROM memory_entries WHERE id = ?`).get(memoryId) as MemoryEntryRow | undefined;
  if (!row) return null;
  if (isCompartmentShreddedInDb(db, row.compartment_id)) {
    throw new CompartmentShreddedError(row.compartment_id, "memory_archive");
  }
  const clampedWeight = Math.min(0.5, Math.max(0.01, Number.isFinite(archiveWeight) ? archiveWeight : 0.05));
  const previousDecayScore = row.decay_score;
  db.prepare(
    `UPDATE memory_entries
     SET lifecycle_state = 'archived',
         archived_at_ms = COALESCE(archived_at_ms, ?),
         pre_archive_decay_score = COALESCE(pre_archive_decay_score, decay_score),
         decay_score = MIN(decay_score, ?)
     WHERE lineage_id = ?`,
  ).run(nowMs, clampedWeight, row.lineage_id);
  const updated = db.prepare(`SELECT * FROM memory_entries WHERE id = ?`).get(memoryId) as unknown as MemoryEntryRow;
  return {
    entry: mapMemoryEntryRow(updated),
    previousDecayScore,
    lifecycleState: "archived",
    archivedAtMs: updated.archived_at_ms ?? nowMs,
  };
}

export function wakeMemoryEntryInTx(
  db: DatabaseSync,
  memoryId: string,
  restoreWeight?: number,
): ArchiveMemoryResult | null {
  const row = db.prepare(`SELECT * FROM memory_entries WHERE id = ?`).get(memoryId) as MemoryEntryRow | undefined;
  if (!row) return null;
  if (isCompartmentShreddedInDb(db, row.compartment_id)) {
    throw new CompartmentShreddedError(row.compartment_id, "memory_wake");
  }
  const previousDecayScore = row.decay_score;
  if (restoreWeight !== undefined && Number.isFinite(restoreWeight)) {
    const targetWeight = Math.min(1, Math.max(0.1, restoreWeight));
    db.prepare(
      `UPDATE memory_entries
       SET lifecycle_state = 'active',
           archived_at_ms = NULL,
           decay_score = ?,
           pre_archive_decay_score = NULL
       WHERE lineage_id = ?`,
    ).run(targetWeight, row.lineage_id);
  } else {
    db.prepare(
      `UPDATE memory_entries
       SET lifecycle_state = 'active',
           archived_at_ms = NULL,
           decay_score = COALESCE(pre_archive_decay_score, 1),
           pre_archive_decay_score = NULL
       WHERE lineage_id = ?`,
    ).run(row.lineage_id);
  }
  const updated = db.prepare(`SELECT * FROM memory_entries WHERE id = ?`).get(memoryId) as unknown as MemoryEntryRow;
  return {
    entry: mapMemoryEntryRow(updated),
    previousDecayScore,
    lifecycleState: "active",
    archivedAtMs: null,
  };
}

export function archiveCompartmentMemoriesInTx(
  db: DatabaseSync,
  compartmentId: string,
  nowMs: number,
  archiveWeight = 0.05,
): BulkLifecycleResult {
  if (isCompartmentShreddedInDb(db, compartmentId)) {
    throw new CompartmentShreddedError(compartmentId, "compartment_archive");
  }
  const clampedWeight = Math.min(0.5, Math.max(0.01, Number.isFinite(archiveWeight) ? archiveWeight : 0.05));
  const headCountRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM memory_entries WHERE compartment_id = ? AND is_head = 1 AND lifecycle_state = 'active'`)
    .get(compartmentId) as { cnt: number };
  db.prepare(
    `UPDATE memory_entries
     SET lifecycle_state = 'archived',
         archived_at_ms = COALESCE(archived_at_ms, ?),
         pre_archive_decay_score = COALESCE(pre_archive_decay_score, decay_score),
         decay_score = MIN(decay_score, ?)
     WHERE compartment_id = ? AND lifecycle_state = 'active'`,
  ).run(nowMs, clampedWeight, compartmentId);
  return {
    compartmentId,
    affectedCount: Number(headCountRow.cnt),
    lifecycleState: "archived",
    updatedAtMs: nowMs,
  };
}

export function wakeCompartmentMemoriesInTx(
  db: DatabaseSync,
  compartmentId: string,
  nowMs: number,
  restoreWeight?: number,
  excludeArchivedBotIds?: readonly string[],
): BulkLifecycleResult {
  if (isCompartmentShreddedInDb(db, compartmentId)) {
    throw new CompartmentShreddedError(compartmentId, "compartment_wake");
  }
  const excludedBots = excludeArchivedBotIds?.filter(Boolean) ?? [];
  const botFilterSql =
    excludedBots.length > 0
      ? ` AND NOT (scope = 'botInSpace' AND bot_id IN (${excludedBots.map(() => "?").join(", ")}))`
      : "";
  const headCountRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM memory_entries
       WHERE compartment_id = ? AND is_head = 1 AND lifecycle_state = 'archived'${botFilterSql}`,
    )
    .get(compartmentId, ...excludedBots) as { cnt: number };
  if (restoreWeight !== undefined && Number.isFinite(restoreWeight)) {
    db.prepare(
      `UPDATE memory_entries
       SET lifecycle_state = 'active',
           archived_at_ms = NULL,
           decay_score = ?,
           pre_archive_decay_score = NULL
       WHERE compartment_id = ? AND lifecycle_state = 'archived'${botFilterSql}`,
    ).run(Math.min(1, Math.max(0.1, restoreWeight)), compartmentId, ...excludedBots);
  } else {
    db.prepare(
      `UPDATE memory_entries
       SET lifecycle_state = 'active',
           archived_at_ms = NULL,
           decay_score = COALESCE(pre_archive_decay_score, 1),
           pre_archive_decay_score = NULL
       WHERE compartment_id = ? AND lifecycle_state = 'archived'${botFilterSql}`,
    ).run(compartmentId, ...excludedBots);
  }
  return {
    compartmentId,
    affectedCount: Number(headCountRow.cnt),
    lifecycleState: "active",
    updatedAtMs: nowMs,
  };
}

export function listArchivedMemoryRows(
  db: DatabaseSync,
  opts?: { compartmentId?: string; spaceId?: string; botId?: string; limit?: number },
): ProjectedMemoryEntry[] {
  const where = [`is_head = 1`, `lifecycle_state = 'archived'`];
  const params: Array<string | number> = [];
  if (opts?.compartmentId) {
    where.push(`compartment_id = ?`);
    params.push(opts.compartmentId);
  }
  if (opts?.spaceId) {
    where.push(`space_id = ?`);
    params.push(opts.spaceId);
  }
  if (opts?.botId) {
    where.push(`bot_id = ?`);
    params.push(opts.botId);
  }
  const limit = Math.min(200, Math.max(1, Math.floor(opts?.limit ?? 50)));
  const rows = db
    .prepare(
      `SELECT * FROM memory_entries WHERE ${where.join(" AND ")} ORDER BY archived_at_ms DESC, recorded_at DESC LIMIT ?`,
    )
    .all(...params, limit) as unknown as MemoryEntryRow[];
  return rows.map(mapMemoryEntryRow);
}

/** Archive all active botInSpace revisions belonging to a Bot across Spaces when the Bot is archived. */
export function archiveBotInSpaceMemoriesInDb(
  db: DatabaseSync,
  botId: string,
  nowMs: number,
  archiveWeight = 0.05,
): number {
  const clamped = Math.min(0.5, Math.max(0.01, Number.isFinite(archiveWeight) ? archiveWeight : 0.05));
  const headCountRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM memory_entries
       WHERE scope = 'botInSpace' AND bot_id = ? AND is_head = 1 AND lifecycle_state = 'active'`,
    )
    .get(botId) as { cnt: number };
  db.prepare(
    `UPDATE memory_entries
     SET lifecycle_state = 'archived',
         archived_at_ms = COALESCE(archived_at_ms, ?),
         pre_archive_decay_score = COALESCE(pre_archive_decay_score, decay_score),
         decay_score = MIN(decay_score, ?)
     WHERE scope = 'botInSpace' AND bot_id = ? AND lifecycle_state = 'active'`,
  ).run(nowMs, clamped, botId);
  return Number(headCountRow.cnt);
}

/** Wake archived botInSpace revisions for a Bot inside active (non-archived) Spaces. */
export function wakeBotInSpaceMemoriesInDb(
  db: DatabaseSync,
  botId: string,
  activeSpaceIds: readonly string[],
  restoreWeight?: number,
): number {
  if (activeSpaceIds.length === 0) return 0;
  const ph = activeSpaceIds.map(() => "?").join(", ");
  const headCountRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM memory_entries
       WHERE scope = 'botInSpace' AND bot_id = ? AND space_id IN (${ph}) AND is_head = 1 AND lifecycle_state = 'archived'`,
    )
    .get(botId, ...activeSpaceIds) as { cnt: number };
  if (restoreWeight !== undefined && Number.isFinite(restoreWeight)) {
    db.prepare(
      `UPDATE memory_entries
       SET lifecycle_state = 'active',
           archived_at_ms = NULL,
           decay_score = ?,
           pre_archive_decay_score = NULL
       WHERE scope = 'botInSpace' AND bot_id = ? AND space_id IN (${ph}) AND lifecycle_state = 'archived'`,
    ).run(Math.min(1, Math.max(0.1, restoreWeight)), botId, ...activeSpaceIds);
  } else {
    db.prepare(
      `UPDATE memory_entries
       SET lifecycle_state = 'active',
           archived_at_ms = NULL,
           decay_score = COALESCE(pre_archive_decay_score, 1),
           pre_archive_decay_score = NULL
       WHERE scope = 'botInSpace' AND bot_id = ? AND space_id IN (${ph}) AND lifecycle_state = 'archived'`,
    ).run(botId, ...activeSpaceIds);
  }
  return Number(headCountRow.cnt);
}

/** Minimal metadata lookup for daemon authorization of memory archive/wake without cross-space throwing. */
export function getMemoryLifecycleTargetMetaInDb(
  db: DatabaseSync,
  memoryId: string,
): { id: string; scope: ProjectedMemoryEntry["scope"]; spaceId: string | null; botId: string | null; compartmentId: string } | null {
  const row = db
    .prepare(`SELECT id, scope, space_id, bot_id, compartment_id FROM memory_entries WHERE id = ?`)
    .get(memoryId) as
    | { id: string; scope: ProjectedMemoryEntry["scope"]; space_id: string | null; bot_id: string | null; compartment_id: string }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    scope: row.scope,
    spaceId: row.space_id,
    botId: row.bot_id,
    compartmentId: row.compartment_id,
  };
}
