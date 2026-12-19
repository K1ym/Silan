import type { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema } from "../../contracts/src/common.ts";
import type { MemoryEntryRow } from "./schema.ts";
import { ConsolidationBatchError } from "./types.ts";

const SQLITE_IN_CHUNK_SIZE = 400;

export interface ConsolidationExclusionOpts {
  excludedCompartmentIds?: readonly string[];
  excludedBotIds?: readonly string[];
}

function chunkArray<T>(items: readonly T[], size = SQLITE_IN_CHUNK_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function dedupeNonEmpty(values?: readonly string[]): string[] {
  if (!values || values.length === 0) return [];
  return [...new Set(values.map((v) => v.trim()).filter(Boolean))];
}

/**
 * Builds SQL AND predicates excluding shredded / Hold-gated `ShredPending` compartments and Bots
 * from idle memory consolidation scans.
 */
export function buildConsolidationExclusionSql(opts?: ConsolidationExclusionOpts): {
  clauses: string[];
  params: string[];
} {
  const clauses: string[] = [];
  const params: string[] = [];
  const cmps = dedupeNonEmpty(opts?.excludedCompartmentIds);
  const bots = dedupeNonEmpty(opts?.excludedBotIds);
  if (cmps.length > 0) {
    clauses.push(`compartment_id NOT IN (${cmps.map(() => "?").join(", ")})`);
    params.push(...cmps);
  }
  if (bots.length > 0) {
    clauses.push(`(bot_id IS NULL OR bot_id NOT IN (${bots.map(() => "?").join(", ")}))`);
    params.push(...bots);
  }
  return { clauses, params };
}

/**
 * Fails closed inside `undoConsolidationBatchInTx` if a batch item or any snapshot row
 * belongs to an excluded (shredded or Hold-gated `ShredPending`) compartment or Bot.
 */
export function assertUndoRowsNotExcluded(
  batchId: string,
  itemCompartmentId: string,
  beforeRows: readonly Pick<MemoryEntryRow, "id" | "compartment_id" | "bot_id">[],
  opts?: ConsolidationExclusionOpts,
): void {
  const excludedCmps = new Set(dedupeNonEmpty(opts?.excludedCompartmentIds));
  const excludedBots = new Set(dedupeNonEmpty(opts?.excludedBotIds));
  if (excludedCmps.size === 0 && excludedBots.size === 0) return;
  if (excludedCmps.has(itemCompartmentId)) {
    throw new ConsolidationBatchError(
      batchId,
      `Compartment '${itemCompartmentId}' is shredded or pending shred; undo aborted`,
    );
  }
  for (const row of beforeRows) {
    if (excludedCmps.has(row.compartment_id)) {
      throw new ConsolidationBatchError(
        batchId,
        `Compartment '${row.compartment_id}' is shredded or pending shred; undo aborted`,
      );
    }
    if (row.bot_id && excludedBots.has(row.bot_id)) {
      throw new ConsolidationBatchError(
        batchId,
        `Bot '${row.bot_id}' is shredded or pending shred; undo aborted`,
      );
    }
  }
}

/**
 * Fails closed for conflict-only undo items if either referenced memory belongs to an excluded Bot.
 */
export function assertConflictUndoNotExcluded(
  db: DatabaseSync,
  batchId: string,
  conflictIds: readonly string[],
  opts?: ConsolidationExclusionOpts,
): void {
  const excludedBots = new Set(dedupeNonEmpty(opts?.excludedBotIds));
  if (excludedBots.size === 0 || conflictIds.length === 0) return;
  for (const cid of conflictIds) {
    const cRow = db
      .prepare(`SELECT entry_a_id, entry_b_id FROM memory_conflict_candidates WHERE id = ?`)
      .get(cid) as { entry_a_id: string; entry_b_id: string } | undefined;
    if (!cRow) continue;
    for (const eid of [cRow.entry_a_id, cRow.entry_b_id]) {
      const mRow = db.prepare(`SELECT bot_id FROM memory_entries WHERE id = ?`).get(eid) as
        | { bot_id: string | null }
        | undefined;
      if (mRow?.bot_id && excludedBots.has(mRow.bot_id)) {
        throw new ConsolidationBatchError(
          batchId,
          `Bot '${mRow.bot_id}' is shredded or pending shred; undo aborted`,
        );
      }
    }
  }
}

/**
 * Same-transaction purge hook invoked during compartment crypto-shred.
 * Wipes all conflict candidates and batch undo snapshots and records a non-resurrection tombstone.
 */
export function purgeCompartmentConsolidationInTx(db: DatabaseSync, compartmentId: string, now: number): void {
  const valid = CompartmentIdSchema.parse(compartmentId);
  db.prepare(`DELETE FROM memory_conflict_candidates WHERE compartment_id = ?`).run(valid);
  db.prepare(`DELETE FROM memory_consolidation_batch_items WHERE compartment_id = ?`).run(valid);
  db.prepare(`DELETE FROM memory_consolidation_batches WHERE compartment_id = ?`).run(valid);
  db.prepare(`INSERT OR REPLACE INTO memory_shredded_compartments(compartment_id, shredded_at_ms) VALUES (?, ?)`).run(
    valid,
    now,
  );
}

/**
 * Atomically deletes `memory_conflict_candidates` and `memory_consolidation_batch_items`
 * referencing any deleted/shredded memory revision IDs, lineage IDs, or Bot ID so deleted
 * memories never leave orphaned conflict metadata or undo-resurrection snapshots behind.
 */
export function purgeConflictsAndBatchItemsForEntriesInTx(
  db: DatabaseSync,
  revIds: readonly string[],
  lineageIds: readonly string[],
  opts?: { botId?: string; skipCompartmentId?: string },
): { deletedConflicts: number; deletedBatchItems: number } {
  const uniqueRevIds = dedupeNonEmpty(revIds);
  const revIdSet = new Set(uniqueRevIds);
  const lineageIdSet = new Set(dedupeNonEmpty(lineageIds));
  const botId = opts?.botId ?? null;
  if (revIdSet.size === 0 && lineageIdSet.size === 0 && !botId) {
    return { deletedConflicts: 0, deletedBatchItems: 0 };
  }

  const deletedConflictIds = new Set<string>();
  let deletedConflicts = 0;
  for (const chunk of chunkArray(uniqueRevIds)) {
    const ph = chunk.map(() => "?").join(", ");
    const cRows = db
      .prepare(`SELECT id FROM memory_conflict_candidates WHERE entry_a_id IN (${ph}) OR entry_b_id IN (${ph})`)
      .all(...chunk, ...chunk) as Array<{ id: string }>;
    for (const r of cRows) deletedConflictIds.add(r.id);
    deletedConflicts += Number(
      db
        .prepare(`DELETE FROM memory_conflict_candidates WHERE entry_a_id IN (${ph}) OR entry_b_id IN (${ph})`)
        .run(...chunk, ...chunk).changes,
    );
  }

  const batchItems = (
    opts?.skipCompartmentId
      ? db
          .prepare(
            `SELECT id, before_rows_json, created_ids_json FROM memory_consolidation_batch_items WHERE compartment_id != ?`,
          )
          .all(opts.skipCompartmentId)
      : db.prepare(`SELECT id, before_rows_json, created_ids_json FROM memory_consolidation_batch_items`).all()
  ) as Array<{ id: number; before_rows_json: string; created_ids_json: string }>;

  const delItemStmt = db.prepare(`DELETE FROM memory_consolidation_batch_items WHERE id = ?`);
  let deletedBatchItems = 0;
  for (const item of batchItems) {
    let touchesTarget = false;
    try {
      const beforeRows = JSON.parse(item.before_rows_json) as Array<{
        id?: unknown;
        lineage_id?: unknown;
        bot_id?: unknown;
      }>;
      if (
        Array.isArray(beforeRows) &&
        beforeRows.some(
          (r) =>
            r &&
            typeof r === "object" &&
            ((botId !== null && r.bot_id === botId) ||
              (typeof r.id === "string" && revIdSet.has(r.id)) ||
              (typeof r.lineage_id === "string" && lineageIdSet.has(r.lineage_id))),
        )
      ) {
        touchesTarget = true;
      }
    } catch {
      // Ignore malformed legacy undo snapshot
    }
    if (!touchesTarget) {
      try {
        const createdIds = JSON.parse(item.created_ids_json) as unknown[];
        if (
          Array.isArray(createdIds) &&
          createdIds.some((id) => typeof id === "string" && (revIdSet.has(id) || deletedConflictIds.has(id)))
        ) {
          touchesTarget = true;
        }
      } catch {
        // Ignore malformed legacy created IDs
      }
    }
    if (touchesTarget) {
      deletedBatchItems += Number(delItemStmt.run(item.id).changes);
    }
  }

  return { deletedConflicts, deletedBatchItems };
}

export function restoreEntryRowInTx(db: DatabaseSync, prev: MemoryEntryRow): void {
  const exists = db.prepare(`SELECT id FROM memory_entries WHERE id = ?`).get(prev.id) as { id: string } | undefined;
  if (exists) {
    db.prepare(
      `UPDATE memory_entries SET is_head = ?, superseded_at = ?, decay_score = ?, lifecycle_state = ?, archived_at_ms = ?, pre_archive_decay_score = ? WHERE id = ?`,
    ).run(
      prev.is_head,
      prev.superseded_at,
      prev.decay_score,
      prev.lifecycle_state ?? "active",
      prev.archived_at_ms ?? null,
      prev.pre_archive_decay_score ?? null,
      prev.id,
    );
  } else {
    db.prepare(
      `INSERT INTO memory_entries(
         id, lineage_id, revision, is_head, compartment_id, scope, space_id, conversation_id, bot_id,
         layer, title, content, valid_from, valid_until, expires_at, recorded_at, superseded_at,
         provenance, world_scope, evidence_quote, source_ref, confidence, pinned, decay_score,
         lifecycle_state, archived_at_ms, pre_archive_decay_score, tags_json, truth_record_id, truth_verified
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      prev.id,
      prev.lineage_id,
      prev.revision,
      prev.is_head,
      prev.compartment_id,
      prev.scope,
      prev.space_id,
      prev.conversation_id,
      prev.bot_id,
      prev.layer,
      prev.title,
      prev.content,
      prev.valid_from,
      prev.valid_until,
      prev.expires_at,
      prev.recorded_at,
      prev.superseded_at,
      prev.provenance,
      prev.world_scope,
      prev.evidence_quote,
      prev.source_ref,
      prev.confidence,
      prev.pinned,
      prev.decay_score,
      prev.lifecycle_state ?? "active",
      prev.archived_at_ms ?? null,
      prev.pre_archive_decay_score ?? null,
      prev.tags_json,
      prev.truth_record_id,
      prev.truth_verified ?? 0,
    );
  }
  db.prepare(`DELETE FROM memory_fts WHERE entry_id = ?`).run(prev.id);
  if (prev.is_head === 1) {
    const tags = JSON.parse(prev.tags_json) as string[];
    db.prepare(
      `INSERT INTO memory_fts(entry_id, compartment_id, title, content, tags, evidence_quote) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(prev.id, prev.compartment_id, prev.title, prev.content, tags.join(" "), prev.evidence_quote);
  }
}
