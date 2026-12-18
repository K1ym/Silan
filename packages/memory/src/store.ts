import { DatabaseSync } from "node:sqlite";
import {
  assembleL0WithinBudget,
  assembleL1CatalogWithinBudget,
  computeMemoryBudgets,
  estimateMemoryTokens,
} from "./budget.ts";
import {
  isCompartmentShreddedInDb,
  linkExistingCheckpointCompartment,
  purgeCompartmentInTx,
  readCheckpoint,
  runStrictWalTruncateAndVacuum,
  saveCheckpointInTx,
} from "./checkpoints.ts";
import {
  getDailyConsolidationSpendUsd,
  listConflictCandidates,
  listConsolidationBatches,
  purgeCompartmentConsolidationInTx,
  resolveConflictCandidate,
  runIdleConsolidationInTx,
  undoConsolidationBatchInTx,
} from "./consolidation.ts";
import { insertMemorySuppression, upsertMemoryEntryInTx } from "./mutations.ts";
import {
  assertValidContext,
  findMatchingSuppression,
  isForeignSpaceEntry,
  listActiveSuppressions,
  queryAccessLogRows,
  recordAccessLogEntry,
  scanVisibleEntriesForBudget,
} from "./query.ts";
import type { NormalizedAccessContext } from "./query.ts";
import { executeMemorySearch } from "./search.ts";
import { initMemorySchema, mapMemoryEntryRow, mapSuppressionRow } from "./schema.ts";
import type { MemoryEntryRow, SuppressionRow } from "./schema.ts";
import { CrossSpaceMemoryAccessError, MemoryValidationError } from "./types.ts";
import type {
  AssembledL0Result,
  AssembledL1Result,
  ConsolidationBatchSummary,
  ConversationCheckpoint,
  IdleConsolidationResult,
  MemoryAccessContext,
  MemoryAccessLogEntry,
  MemoryAccessOperation,
  MemoryConflictCandidate,
  MemoryConflictCandidateStatus,
  MemoryEvidenceResult,
  MemoryLayer,
  MemoryProjectionStoreOptions,
  MemorySuppression,
  MemorySuppressionInput,
  ProjectedMemoryEntry,
  PurgeCompartmentResult,
  RunIdleConsolidationInput,
  SaveCheckpointInput,
  SearchMemoryHit,
  SearchMemoryParams,
  UndoConsolidationResult,
  UpsertMemoryEntryInput,
} from "./types.ts";

/**
 * Ring-1.5 Rebuildable 5-Scope Memory Projection Store.
 * Owns memory_entries (single-head lineage + bitemporal), memory_fts (FTS5 trigram),
 * memory_access_log (real-name L0/L1/L2 & cross-space audit), memory_suppressions,
 * conversation_checkpoints, and atomic Ring-0-coupled compartment purge.
 */
export class MemoryProjectionStore {
  readonly dbPath: string | null;
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly nowMs: () => number;
  private readonly tokenEstimator: (text: string) => number;
  private readonly onPurgeCompartmentInTx?: (compartmentId: string, db: DatabaseSync) => void;
  private closed = false;

  constructor(opts: MemoryProjectionStoreOptions = {}) {
    if (opts.db && opts.dbPath) {
      throw new MemoryValidationError("Provide either 'db' or 'dbPath', not both");
    }
    this.ownsDb = !opts.db;
    this.dbPath = opts.db ? null : (opts.dbPath ?? ":memory:");
    this.db = opts.db ?? new DatabaseSync(this.dbPath!);
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.tokenEstimator = opts.estimateTokens ?? estimateMemoryTokens;
    this.onPurgeCompartmentInTx = opts.onPurgeCompartmentInTx;
    initMemorySchema(this.db);
  }

  getDatabase(): DatabaseSync {
    return this.db;
  }

  private runInTx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private logAccess(params: {
    actorId: string;
    operation: MemoryAccessOperation;
    layer: MemoryLayer;
    callerSpaceId: string | null;
    callerConversationId: string | null;
    targetMemoryId?: string | null;
    targetSpaceId?: string | null;
    targetCompartmentId?: string | null;
    crossSpace: boolean;
    allowed: boolean;
    resultCount: number;
  }): void {
    recordAccessLogEntry(this.db, this.nowMs(), params, (convId, cmpId, ts) => {
      linkExistingCheckpointCompartment(this.db, convId, cmpId, "read", ts, params.callerSpaceId);
    });
  }

  private auditBatchRead(
    ctx: NormalizedAccessContext,
    operation: MemoryAccessOperation,
    layer: MemoryLayer,
    entries: readonly ProjectedMemoryEntry[],
  ): void {
    const foreignEntries = entries.filter((e) => isForeignSpaceEntry(e, ctx.spaceId));
    const localEntries = entries.filter((e) => !isForeignSpaceEntry(e, ctx.spaceId));

    // Fail-closed defense in depth: foreign-space entries MUST never slip past without allowCrossSpace: true.
    if (!ctx.allowCrossSpace && foreignEntries.length > 0) {
      const offender = foreignEntries[0];
      this.logAccess({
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
      });
      throw new CrossSpaceMemoryAccessError({
        memoryId: offender.id,
        callerSpaceId: ctx.spaceId,
        targetSpaceId: offender.spaceId ?? null,
      });
    }

    if (ctx.allowCrossSpace) {
      if (foreignEntries.length > 0) {
        for (const foreign of foreignEntries) {
          this.logAccess({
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
          });
        }
      } else {
        this.logAccess({
          actorId: ctx.actorId,
          operation,
          layer,
          callerSpaceId: ctx.spaceId,
          callerConversationId: ctx.conversationId,
          crossSpace: true,
          allowed: true,
          resultCount: 0,
        });
      }
    }

    const localCmps = [...new Set(localEntries.map((e) => e.compartmentId))];
    if (localCmps.length === 0 && !ctx.allowCrossSpace) {
      this.logAccess({
        actorId: ctx.actorId,
        operation,
        layer,
        callerSpaceId: ctx.spaceId,
        callerConversationId: ctx.conversationId,
        crossSpace: false,
        allowed: true,
        resultCount: 0,
      });
      return;
    }

    for (const cmp of localCmps) {
      const group = localEntries.filter((e) => e.compartmentId === cmp);
      this.logAccess({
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
      });
    }
  }

  upsertEntry(input: UpsertMemoryEntryInput): ProjectedMemoryEntry {
    return this.runInTx(() => upsertMemoryEntryInTx(this.db, input, this.nowMs()));
  }

  getLineageHistory(lineageId: string): ProjectedMemoryEntry[] {
    const rows = this.db
      .prepare(`SELECT * FROM memory_entries WHERE lineage_id = ? ORDER BY revision ASC`)
      .all(lineageId) as unknown as MemoryEntryRow[];
    return rows.map(mapMemoryEntryRow);
  }

  addSuppression(input: MemorySuppressionInput): MemorySuppression {
    return insertMemorySuppression(this.db, input, this.nowMs());
  }

  listSuppressions(opts?: { includeInactive?: boolean }): MemorySuppression[] {
    if (!opts?.includeInactive) return listActiveSuppressions(this.db);
    const rows = this.db
      .prepare(`SELECT * FROM memory_suppressions ORDER BY created_at_ms ASC`)
      .all() as unknown as SuppressionRow[];
    return rows.map(mapSuppressionRow);
  }

  saveCheckpoint(input: SaveCheckpointInput): ConversationCheckpoint {
    return this.runInTx(() => saveCheckpointInTx(this.db, input, this.nowMs()));
  }

  getCheckpoint(conversationId: string): ConversationCheckpoint | null {
    return readCheckpoint(this.db, conversationId);
  }

  assembleL0(contextWindowTokens: number, rawCtx: MemoryAccessContext): AssembledL0Result {
    const ctx = assertValidContext(rawCtx);
    const asOfMs = rawCtx.asOfMs ?? this.nowMs();
    const { l0BudgetTokens } = computeMemoryBudgets(contextWindowTokens);
    const { entries, totalVisibleCount } = scanVisibleEntriesForBudget(this.db, ctx, asOfMs, {
      layer: "L0",
      budgetTokens: l0BudgetTokens,
      tokenEstimator: this.tokenEstimator,
    });
    const result = assembleL0WithinBudget(entries, l0BudgetTokens, this.tokenEstimator, totalVisibleCount);
    this.auditBatchRead(ctx, "assemble_l0", "L0", result.entries);
    return result;
  }

  assembleL1(contextWindowTokens: number, rawCtx: MemoryAccessContext): AssembledL1Result {
    const ctx = assertValidContext(rawCtx);
    const asOfMs = rawCtx.asOfMs ?? this.nowMs();
    const { l1BudgetTokens } = computeMemoryBudgets(contextWindowTokens);
    const { entries, totalVisibleCount } = scanVisibleEntriesForBudget(this.db, ctx, asOfMs, {
      layer: "L1",
      budgetTokens: l1BudgetTokens,
      tokenEstimator: this.tokenEstimator,
    });
    const result = assembleL1CatalogWithinBudget(entries, l1BudgetTokens, this.tokenEstimator, totalVisibleCount);
    const selectedIds = new Set(result.items.map((i) => i.id));
    this.auditBatchRead(
      ctx,
      "assemble_l1",
      "L1",
      entries.filter((c) => selectedIds.has(c.id)),
    );
    return result;
  }

  isCompartmentShredded(compartmentId: string): boolean {
    return isCompartmentShreddedInDb(this.db, compartmentId);
  }

  private resolveAuthorizedDirectEntry(
    memoryId: string,
    ctx: NormalizedAccessContext,
    asOfMs: number,
    operation: "open_memory" | "read_evidence",
    includeExpired = false,
  ): ProjectedMemoryEntry | null {
    const row = this.db.prepare(`SELECT * FROM memory_entries WHERE id = ?`).get(memoryId) as
      | MemoryEntryRow
      | undefined;
    if (!row) return null;
    const entry = mapMemoryEntryRow(row);
    const foreignSpace = isForeignSpaceEntry(entry, ctx.spaceId);
    const crossSpaceDisallowed =
      foreignSpace &&
      (!ctx.allowCrossSpace || (ctx.targetSpaceIds !== null && !ctx.targetSpaceIds.includes(entry.spaceId!)));

    if (crossSpaceDisallowed) {
      this.logAccess({
        actorId: ctx.actorId,
        operation,
        layer: "L2",
        callerSpaceId: ctx.spaceId,
        callerConversationId: ctx.conversationId,
        targetMemoryId: entry.id,
        targetSpaceId: entry.spaceId ?? null,
        targetCompartmentId: entry.compartmentId,
        crossSpace: true,
        allowed: false,
        resultCount: 0,
      });
      throw new CrossSpaceMemoryAccessError({
        memoryId: entry.id,
        callerSpaceId: ctx.spaceId,
        targetSpaceId: entry.spaceId ?? null,
      });
    }

    const denyScope =
      (entry.scope === "conversation" && entry.conversationId !== ctx.conversationId) ||
      ((entry.scope === "bot" || entry.scope === "botInSpace") && entry.botId !== ctx.botId);

    if (denyScope) {
      this.logAccess({
        actorId: ctx.actorId,
        operation,
        layer: "L2",
        callerSpaceId: ctx.spaceId,
        callerConversationId: ctx.conversationId,
        targetMemoryId: entry.id,
        targetSpaceId: entry.spaceId ?? null,
        targetCompartmentId: entry.compartmentId,
        crossSpace: foreignSpace,
        allowed: false,
        resultCount: 0,
      });
      return null;
    }

    if (!includeExpired) {
      const isActive =
        entry.isHead &&
        entry.supersededAtMs === null &&
        entry.validFromMs <= asOfMs &&
        (entry.validToMs === null || entry.validToMs > asOfMs) &&
        (entry.expiresAtMs === null || entry.expiresAtMs > asOfMs);
      if (!isActive) return null;
    }
    if (findMatchingSuppression(this.db, entry) !== null) {
      return null;
    }

    this.logAccess({
      actorId: ctx.actorId,
      operation,
      layer: "L2",
      callerSpaceId: ctx.spaceId,
      callerConversationId: ctx.conversationId,
      targetMemoryId: entry.id,
      targetSpaceId: entry.spaceId ?? null,
      targetCompartmentId: entry.compartmentId,
      crossSpace: foreignSpace,
      allowed: true,
      resultCount: 1,
    });
    return entry;
  }

  openMemory(
    memoryId: string,
    rawCtx: MemoryAccessContext,
    opts?: { includeExpired?: boolean; includeHistory?: boolean },
  ): ProjectedMemoryEntry | null {
    const ctx = assertValidContext(rawCtx);
    return this.resolveAuthorizedDirectEntry(
      memoryId,
      ctx,
      rawCtx.asOfMs ?? this.nowMs(),
      "open_memory",
      Boolean(opts?.includeExpired || opts?.includeHistory),
    );
  }

  readMemoryEvidence(
    memoryId: string,
    rawCtx: MemoryAccessContext,
    opts?: { includeExpired?: boolean; includeHistory?: boolean },
  ): MemoryEvidenceResult | null {
    const ctx = assertValidContext(rawCtx);
    const entry = this.resolveAuthorizedDirectEntry(
      memoryId,
      ctx,
      rawCtx.asOfMs ?? this.nowMs(),
      "read_evidence",
      Boolean(opts?.includeExpired || opts?.includeHistory),
    );
    if (!entry) return null;
    return {
      memoryId: entry.id,
      lineageId: entry.lineageId,
      revision: entry.revision,
      compartmentId: entry.compartmentId,
      scope: entry.scope,
      spaceId: entry.spaceId ?? null,
      provenance: entry.provenance,
      worldScope: entry.worldScope,
      evidenceQuote: entry.evidenceQuote,
      sourceRef: entry.sourceRef,
      validFromMs: entry.validFromMs,
      validToMs: entry.validToMs,
      expiresAtMs: entry.expiresAtMs,
      recordedAtMs: entry.recordedAtMs,
    };
  }

  searchMemory(params: SearchMemoryParams, rawCtx: MemoryAccessContext): SearchMemoryHit[] {
    const ctx = assertValidContext(rawCtx);
    const hits = executeMemorySearch(this.db, params, ctx, rawCtx.asOfMs ?? this.nowMs());
    this.auditBatchRead(
      ctx,
      "search_memory",
      "L2",
      hits.map((h) => h.entry),
    );
    return hits;
  }

  queryAccessLog(opts?: {
    crossSpaceOnly?: boolean;
    actorId?: string;
    layer?: MemoryLayer;
    limit?: number;
  }): MemoryAccessLogEntry[] {
    return queryAccessLogRows(this.db, opts);
  }

  runIdleConsolidation(input: RunIdleConsolidationInput): IdleConsolidationResult {
    const now = input.nowMs ?? this.nowMs();
    return this.runInTx(() => runIdleConsolidationInTx(this.db, input, now));
  }

  undoConsolidationBatch(batchId: string, nowMs?: number): UndoConsolidationResult {
    const now = nowMs ?? this.nowMs();
    return this.runInTx(() => undoConsolidationBatchInTx(this.db, batchId, now));
  }

  listConflictCandidates(opts?: {
    spaceId?: string;
    compartmentId?: string;
    status?: MemoryConflictCandidateStatus;
  }): MemoryConflictCandidate[] {
    return listConflictCandidates(this.db, opts);
  }

  resolveConflictCandidate(
    candidateId: string,
    status: "resolved" | "dismissed",
    nowMs?: number,
  ): MemoryConflictCandidate | null {
    return resolveConflictCandidate(this.db, candidateId, status, nowMs ?? this.nowMs());
  }

  listConsolidationBatches(opts?: { compartmentId?: string; limit?: number }): ConsolidationBatchSummary[] {
    return listConsolidationBatches(this.db, opts);
  }

  getDailyConsolidationSpendUsd(dayKeyOrNowMs?: string | number): number {
    return getDailyConsolidationSpendUsd(this.db, dayKeyOrNowMs ?? this.nowMs());
  }

  purgeCompartmentProjection(
    compartmentId: string,
    opts?: { skipVacuum?: boolean },
  ): PurgeCompartmentResult {
    const now = this.nowMs();
    const txResult = this.runInTx(() =>
      purgeCompartmentInTx(this.db, compartmentId, now, (cmpId, db) => {
        purgeCompartmentConsolidationInTx(db, cmpId, now);
        this.onPurgeCompartmentInTx?.(cmpId, db);
      }),
    );
    runStrictWalTruncateAndVacuum(this.db, `memory:${txResult.compartmentId}`, {
      skipVacuum: opts?.skipVacuum,
    });
    return txResult;
  }

  close(): void {
    if (this.closed) return;
    if (this.ownsDb) this.db.close();
    this.closed = true;
  }
}
