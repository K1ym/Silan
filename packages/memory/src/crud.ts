import type { DatabaseSync } from "node:sqlite";
import type { UpdateMemoryInput } from "../../contracts/src/index.ts";
import { IdSchema } from "../../contracts/src/index.ts";
import { isCompartmentShreddedInDb, linkExistingCheckpointCompartment } from "./checkpoints.ts";
import { purgeConflictsAndBatchItemsForEntriesInTx } from "./consolidation-guards.ts";
import { isEntryExplicitlyGranted, isForeignBotEntry } from "./disclosure.ts";
import { upsertMemoryEntryInTx } from "./mutations.ts";
import {
  assertValidContext,
  buildVisibilityWhere,
  isForeignSpaceEntry,
  loadCompiledSuppressions,
  matchesCompiledSuppression,
  RANK_ORDER_SQL,
  recordAccessLogEntry,
  type NormalizedAccessContext,
} from "./query.ts";
import { mapMemoryEntryRow, mapSuppressionRow, type MemoryEntryRow, type SuppressionRow } from "./schema.ts";
import {
  CompartmentShreddedError,
  CrossSpaceMemoryAccessError,
  MemoryArchivedError,
  MemoryValidationError,
  type MemoryAccessContext,
  type MemoryAccessOperation,
  type MemoryLayer,
  type MemoryScope,
  type MemorySuppression,
  type ProjectedMemoryEntry,
} from "./types.ts";

export interface PaginatedMemoriesResult {
  entries: ProjectedMemoryEntry[];
  total: number;
  limit: number;
  offset: number;
}

export interface DeleteMemoryLineageResult {
  lineageId: string;
  compartmentId: string;
  spaceId: string | null;
  deletedRevisions: number;
}

export function auditMemoryBatchReadInDb(
  db: DatabaseSync,
  ctx: NormalizedAccessContext,
  operation: MemoryAccessOperation,
  layer: MemoryLayer,
  entries: readonly ProjectedMemoryEntry[],
  nowMs: number,
): void {
  const linkCp = (convId: string, cmpId: string, ts: number) => {
    linkExistingCheckpointCompartment(db, convId, cmpId, "read", ts, ctx.spaceId);
  };
  const foreignEntries = entries.filter((e) => isForeignSpaceEntry(e, ctx.spaceId) || isForeignBotEntry(e, ctx));
  const localEntries = entries.filter((e) => !isForeignSpaceEntry(e, ctx.spaceId) && !isForeignBotEntry(e, ctx));
  const unauthorizedForeign = foreignEntries.filter((e) => {
    if (isEntryExplicitlyGranted(e, ctx.disclosure)) return false;
    if (isForeignBotEntry(e, ctx)) return true;
    return !ctx.allowCrossSpace;
  });

  if (unauthorizedForeign.length > 0) {
    const offender = unauthorizedForeign[0]!;
    recordAccessLogEntry(
      db,
      nowMs,
      {
        actorId: ctx.actorId,
        operation,
        layer,
        callerSpaceId: ctx.spaceId,
        callerConversationId: ctx.conversationId,
        targetMemoryId: offender.id,
        targetSpaceId: offender.spaceId ?? null,
        targetCompartmentId: offender.compartmentId,
        crossSpace: true,
        allowed: false,
        resultCount: 0,
      },
      linkCp,
    );
    throw new CrossSpaceMemoryAccessError({
      memoryId: offender.id,
      callerSpaceId: ctx.spaceId,
      targetSpaceId: offender.spaceId ?? null,
    });
  }

  if (ctx.allowCrossSpace || foreignEntries.length > 0) {
    if (foreignEntries.length > 0) {
      for (const foreign of foreignEntries) {
        recordAccessLogEntry(
          db,
          nowMs,
          {
            actorId: ctx.actorId,
            operation,
            layer,
            callerSpaceId: ctx.spaceId,
            callerConversationId: ctx.conversationId,
            targetMemoryId: foreign.id,
            targetSpaceId: foreign.spaceId ?? null,
            targetCompartmentId: foreign.compartmentId,
            crossSpace: true,
            allowed: true,
            resultCount: 1,
          },
          linkCp,
        );
      }
    } else {
      recordAccessLogEntry(
        db,
        nowMs,
        {
          actorId: ctx.actorId,
          operation,
          layer,
          callerSpaceId: ctx.spaceId,
          callerConversationId: ctx.conversationId,
          crossSpace: true,
          allowed: true,
          resultCount: 0,
        },
        linkCp,
      );
    }
  }

  const localCmps = [...new Set(localEntries.map((e) => e.compartmentId))];
  if (localCmps.length === 0 && !ctx.allowCrossSpace) {
    recordAccessLogEntry(
      db,
      nowMs,
      {
        actorId: ctx.actorId,
        operation,
        layer,
        callerSpaceId: ctx.spaceId,
        callerConversationId: ctx.conversationId,
        crossSpace: false,
        allowed: true,
        resultCount: 0,
      },
      linkCp,
    );
    return;
  }

  for (const cmp of localCmps) {
    const group = localEntries.filter((e) => e.compartmentId === cmp);
    recordAccessLogEntry(
      db,
      nowMs,
      {
        actorId: ctx.actorId,
        operation,
        layer,
        callerSpaceId: ctx.spaceId,
        callerConversationId: ctx.conversationId,
        targetSpaceId: group[0]?.spaceId ?? null,
        targetCompartmentId: cmp,
        crossSpace: false,
        allowed: true,
        resultCount: group.length,
      },
      linkCp,
    );
  }
}

/**
 * Paginates visible memories across L0/L1/L2 under full disclosure/suppression/lifecycle rules
 * and logs real-name batch read entries into `memory_access_log`.
 */
export function listVisibleMemoriesPaginatedInDb(
  db: DatabaseSync,
  rawCtx: MemoryAccessContext,
  asOfMs: number,
  opts: {
    layers?: readonly MemoryLayer[];
    scopes?: readonly MemoryScope[];
    includeArchived?: boolean;
    limit?: number;
    offset?: number;
  } = {},
): PaginatedMemoriesResult {
  const ctx = assertValidContext(rawCtx);
  const limit = Math.min(200, Math.max(1, Math.floor(opts.limit ?? 50)));
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const { whereSql, params } = buildVisibilityWhere(ctx, asOfMs, {
    layers: opts.layers,
    scopes: opts.scopes,
    includeArchived: opts.includeArchived,
  });
  const compiledSuppressions = loadCompiledSuppressions(db);
  const rows = db
    .prepare(`SELECT e.* FROM memory_entries e WHERE ${whereSql} ORDER BY ${RANK_ORDER_SQL}`)
    .all(...params) as unknown as MemoryEntryRow[];

  const visible: ProjectedMemoryEntry[] = [];
  for (const row of rows) {
    const entry = mapMemoryEntryRow(row);
    if (matchesCompiledSuppression(compiledSuppressions, entry) === null) {
      visible.push(entry);
    }
  }
  const page = visible.slice(offset, offset + limit);
  const auditLayer: MemoryLayer = opts.layers && opts.layers.length === 1 ? opts.layers[0]! : "L2";
  auditMemoryBatchReadInDb(db, ctx, "list_memory", auditLayer, page, asOfMs);
  return { entries: page, total: visible.length, limit, offset };
}

/**
 * Appends `revision + 1` for a head memory entry inside an atomic transaction without ever mutating
 * prior revisions or Ring-0 records. Resets `truthVerified`/`truthRecordId` and migrates outgoing
 * `entity_provenance_edges` from the superseded head to the new revision ID.
 */
export function updateMemoryEntryRevisionInDb(
  db: DatabaseSync,
  memoryId: string,
  patch: UpdateMemoryInput,
  nowMs: number,
): { entry: ProjectedMemoryEntry; previousMemoryId: string } {
  const validId = IdSchema.parse(memoryId);
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare(`SELECT * FROM memory_entries WHERE id = ?`).get(validId) as MemoryEntryRow | undefined;
    if (!row) {
      throw new MemoryValidationError(`MemoryNotFound: '${validId}'`);
    }
    const source = mapMemoryEntryRow(row);
    if (isCompartmentShreddedInDb(db, source.compartmentId)) {
      throw new CompartmentShreddedError(source.compartmentId, "memory_update");
    }
    if (source.lifecycleState === "archived") {
      throw new MemoryArchivedError(source.lineageId, source.id);
    }
    if (!source.isHead) {
      throw new MemoryValidationError(`MemoryNotHead: '${source.id}' was superseded; edit current head revision`);
    }

    const nextRecordedAtMs = Math.max(nowMs, source.recordedAtMs + 1);
    const nextSourceRef =
      patch.sourceRef === undefined ? source.sourceRef : patch.sourceRef === null ? undefined : patch.sourceRef;

    const updated = upsertMemoryEntryInTx(
      db,
      {
        lineageId: source.lineageId,
        compartmentId: source.compartmentId,
        scope: source.scope,
        spaceId: source.spaceId ?? null,
        conversationId: source.conversationId ?? null,
        botId: source.botId ?? null,
        layer: patch.layer ?? source.layer,
        title: patch.title ?? source.title,
        content: patch.content ?? source.content,
        validFromMs: patch.validFromMs ?? source.validFromMs,
        validToMs: patch.validToMs === undefined ? source.validToMs : patch.validToMs,
        expiresAtMs: patch.expiresAtMs === undefined ? source.expiresAtMs : patch.expiresAtMs,
        recordedAtMs: nextRecordedAtMs,
        provenance: source.provenance,
        worldScope: source.worldScope,
        evidenceQuote: patch.evidenceQuote ?? source.evidenceQuote,
        sourceRef: nextSourceRef,
        confidence: patch.confidence ?? source.confidence,
        pinned: patch.pinned ?? source.pinned,
        decayScore: source.decayScore,
        tags: patch.tags ?? source.tags,
        truthRecordId: undefined,
        truthVerified: false,
      },
      nextRecordedAtMs,
    );

    db.prepare(
      `UPDATE entity_provenance_edges
       SET src_id = ?, truth_record_id = NULL
       WHERE src_kind = 'memory' AND src_id = ?`,
    ).run(updated.id, source.id);

    db.exec("COMMIT");
    return { entry: updated, previousMemoryId: source.id };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * Atomic Ring-1.5 `cognition.sqlite` lineage hard delete (never touches Ring-0 `kernel.sqlite`):
 * removes all revisions in the lineage from `memory_entries` & `memory_fts` (+ optimize),
 * deletes all `entity_provenance_edges` touching any revision in the lineage, and purges
 * `memory_conflict_candidates` & `memory_consolidation_batch_items` referencing any revision/lineage.
 */
export function deleteMemoryLineageInDb(
  db: DatabaseSync,
  memoryId: string,
  _nowMs: number,
): DeleteMemoryLineageResult | null {
  const validId = IdSchema.parse(memoryId);
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db
      .prepare(`SELECT id, lineage_id, compartment_id, space_id FROM memory_entries WHERE id = ?`)
      .get(validId) as { id: string; lineage_id: string; compartment_id: string; space_id: string | null } | undefined;
    if (!row) {
      db.exec("ROLLBACK");
      return null;
    }
    if (isCompartmentShreddedInDb(db, row.compartment_id)) {
      throw new CompartmentShreddedError(row.compartment_id, "memory_delete");
    }

    const revRows = db
      .prepare(`SELECT id FROM memory_entries WHERE lineage_id = ?`)
      .all(row.lineage_id) as Array<{ id: string }>;
    const revIds = revRows.map((r) => r.id);

    if (revIds.length > 0) {
      const ph = revIds.map(() => "?").join(", ");
      db.prepare(`DELETE FROM memory_fts WHERE entry_id IN (${ph})`).run(...revIds);
      db.exec(`INSERT INTO memory_fts(memory_fts) VALUES('optimize')`);
      db.prepare(
        `DELETE FROM entity_provenance_edges
         WHERE src_lineage_id = ? OR src_id IN (${ph}) OR dst_id IN (${ph})`,
      ).run(row.lineage_id, ...revIds, ...revIds);
      purgeConflictsAndBatchItemsForEntriesInTx(db, revIds, [row.lineage_id]);
    }

    const del = db.prepare(`DELETE FROM memory_entries WHERE lineage_id = ?`).run(row.lineage_id);
    db.exec("COMMIT");
    return {
      lineageId: row.lineage_id,
      compartmentId: row.compartment_id,
      spaceId: row.space_id,
      deletedRevisions: Number(del.changes),
    };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function getMemorySuppressionByIdInDb(db: DatabaseSync, suppressionId: string): MemorySuppression | null {
  const validId = IdSchema.parse(suppressionId);
  const row = db.prepare(`SELECT * FROM memory_suppressions WHERE id = ?`).get(validId) as SuppressionRow | undefined;
  return row ? mapSuppressionRow(row) : null;
}

export function deactivateMemorySuppressionInDb(db: DatabaseSync, suppressionId: string): MemorySuppression | null {
  const validId = IdSchema.parse(suppressionId);
  const row = db.prepare(`SELECT * FROM memory_suppressions WHERE id = ?`).get(validId) as SuppressionRow | undefined;
  if (!row) return null;
  if (isCompartmentShreddedInDb(db, row.compartment_id)) {
    throw new CompartmentShreddedError(row.compartment_id, "memory_suppression_delete");
  }
  db.prepare(`UPDATE memory_suppressions SET active = 0 WHERE id = ?`).run(validId);
  const updated = db.prepare(`SELECT * FROM memory_suppressions WHERE id = ?`).get(validId) as unknown as SuppressionRow;
  return mapSuppressionRow(updated);
}
