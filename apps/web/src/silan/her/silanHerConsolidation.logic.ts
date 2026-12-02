import type { SilanMemoryId } from "@t3tools/contracts/silan/domain";
import {
  summarizeSilanMemoryBody,
  type SilanMemoryConsolidationBatch,
  type SilanMemoryConsolidationMode,
  type SilanMemoryConsolidationOperation,
  type SilanMemoryConsolidationScope,
  type SilanMemoryEntry,
  type SilanMemoryRestorationId,
  type SilanMemoryRestorationRecord,
} from "@t3tools/contracts/silan/memory";
import type { SilanMemoryConsolidationError } from "@t3tools/contracts/silan/protocol";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";

import type { SilanHerScopeFilter } from "./silanHer.logic";

interface ConsolidationOperationCounts {
  readonly merges: number;
  readonly rewrites: number;
  readonly retireProposals: number;
  readonly dedupes: number;
  readonly conflicts: number;
  readonly pausedExpired: number;
  readonly ftsRepairs: number;
}

export interface ProjectedConsolidationBatch {
  readonly batch: SilanMemoryConsolidationBatch;
  readonly counts: ConsolidationOperationCounts;
  readonly canUndo: boolean;
  readonly hasDetails: boolean;
}

export function countConsolidationOperations(
  operations: ReadonlyArray<SilanMemoryConsolidationOperation>,
): ConsolidationOperationCounts {
  let merges = 0;
  let rewrites = 0;
  let retireProposals = 0;
  let dedupes = 0;
  let conflicts = 0;
  let pausedExpired = 0;
  let ftsRepairs = 0;

  for (const op of operations) {
    switch (op.op) {
      case "merge":
        merges += 1;
        break;
      case "rewrite":
        rewrites += 1;
        break;
      case "proposeRetire":
        retireProposals += 1;
        break;
      case "dedupe":
        dedupes += 1;
        break;
      case "flagConflict":
        conflicts += 1;
        break;
      case "pauseExpired":
        pausedExpired += 1;
        break;
      case "syncFts":
        ftsRepairs += op.repairedCount + op.removedCount;
        break;
    }
  }

  return {
    merges,
    rewrites,
    retireProposals,
    dedupes,
    conflicts,
    pausedExpired,
    ftsRepairs,
  };
}

export function projectConsolidationBatches(input: {
  readonly batches: ReadonlyArray<SilanMemoryConsolidationBatch>;
  readonly extraBatches?: ReadonlyArray<SilanMemoryConsolidationBatch> | undefined;
}): ReadonlyArray<ProjectedConsolidationBatch> {
  const byId = new Map<string, SilanMemoryConsolidationBatch>();
  for (const batch of input.batches) {
    byId.set(batch.batchId, batch);
  }
  if (input.extraBatches) {
    for (const batch of input.extraBatches) {
      if (!byId.has(batch.batchId)) {
        byId.set(batch.batchId, batch);
      }
    }
  }

  return [...byId.values()]
    .toSorted((a, b) => b.position - a.position)
    .map((batch) => {
      const counts = countConsolidationOperations(batch.operations);
      const canUndo =
        batch.status === "applied" && batch.undoneAt === null && batch.touchedMemoryIds.length > 0;
      return {
        batch,
        counts,
        canUndo,
        hasDetails: batch.operations.length > 0,
      };
    });
}

export interface ProjectedMemoryRestorations {
  readonly all: ReadonlyArray<SilanMemoryRestorationRecord>;
  readonly unacknowledged: ReadonlyArray<SilanMemoryRestorationRecord>;
  readonly acknowledged: ReadonlyArray<SilanMemoryRestorationRecord>;
  readonly hasUnacknowledged: boolean;
  readonly latestUnacknowledged: SilanMemoryRestorationRecord | null;
  readonly restoredMemoryIds: ReadonlySet<SilanMemoryId>;
}

export function projectMemoryRestorations(input: {
  readonly restorations: ReadonlyArray<SilanMemoryRestorationRecord>;
  readonly acknowledgedIds?: ReadonlySet<SilanMemoryRestorationId> | undefined;
}): ProjectedMemoryRestorations {
  const byId = new Map<SilanMemoryRestorationId, SilanMemoryRestorationRecord>();
  for (const item of input.restorations) {
    if (!byId.has(item.restorationId)) {
      byId.set(item.restorationId, item);
    }
  }

  const all = [...byId.values()].toSorted((a, b) => b.position - a.position);
  const unacknowledged: SilanMemoryRestorationRecord[] = [];
  const acknowledged: SilanMemoryRestorationRecord[] = [];
  const restoredMemoryIds = new Set<SilanMemoryId>();

  for (const item of all) {
    restoredMemoryIds.add(item.memoryId);
    const isAcked =
      item.acknowledgedAt !== null || (input.acknowledgedIds?.has(item.restorationId) ?? false);
    if (isAcked) {
      acknowledged.push(item);
    } else {
      unacknowledged.push(item);
    }
  }

  return {
    all,
    unacknowledged,
    acknowledged,
    hasUnacknowledged: unacknowledged.length > 0,
    latestUnacknowledged: unacknowledged[0] ?? null,
    restoredMemoryIds,
  };
}

interface ParsedConsolidationError {
  readonly reason: SilanMemoryConsolidationError["reason"];
  readonly conflictingMemoryIds: ReadonlyArray<SilanMemoryId>;
  readonly detail: string | undefined;
}

const VALID_CONSOLIDATION_REASONS: ReadonlySet<string> = new Set([
  "batchNotFound",
  "alreadyUndone",
  "notUndoable",
  "undoConflict",
  "budgetExceeded",
  "modelUnavailable",
  "invalidDraft",
  "spaceNotFound",
]);

function unwrapErrorObject(errorOrCause: unknown): unknown {
  if (Cause.isCause(errorOrCause)) {
    const typedFailure = Option.getOrUndefined(Cause.findErrorOption(errorOrCause));
    return typedFailure !== undefined ? typedFailure : Cause.squash(errorOrCause);
  }
  return errorOrCause;
}

export function extractSilanConsolidationError(
  errorOrCause: unknown,
): ParsedConsolidationError | null {
  const raw = unwrapErrorObject(errorOrCause);
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as {
    readonly _tag?: unknown;
    readonly reason?: unknown;
    readonly conflictingMemoryIds?: unknown;
    readonly detail?: unknown;
  };
  if (
    candidate._tag !== "SilanMemoryConsolidationError" ||
    typeof candidate.reason !== "string" ||
    !VALID_CONSOLIDATION_REASONS.has(candidate.reason)
  ) {
    return null;
  }

  const conflictingMemoryIds = Array.isArray(candidate.conflictingMemoryIds)
    ? candidate.conflictingMemoryIds.filter(
        (id): id is SilanMemoryId => typeof id === "string" && id.trim().length > 0,
      )
    : [];

  return {
    reason: candidate.reason as SilanMemoryConsolidationError["reason"],
    conflictingMemoryIds,
    detail: typeof candidate.detail === "string" ? candidate.detail : undefined,
  };
}

export interface UndoConflictMemoryItem {
  readonly memoryId: SilanMemoryId;
  readonly label: string;
  readonly inCurrentList: boolean;
}

function findOperationTextForMemory(
  memoryId: SilanMemoryId,
  operations: ReadonlyArray<SilanMemoryConsolidationOperation>,
): string | null {
  for (const op of operations) {
    switch (op.op) {
      case "merge":
        if (
          op.createdMemoryId === memoryId ||
          op.keepId === memoryId ||
          op.sourceIds.includes(memoryId)
        ) {
          return op.mergedSummary || summarizeSilanMemoryBody(op.mergedBody);
        }
        break;
      case "rewrite":
        if (op.createdMemoryId === memoryId) {
          return op.summary || summarizeSilanMemoryBody(op.body);
        }
        if (op.memoryId === memoryId) {
          return summarizeSilanMemoryBody(op.previousBody);
        }
        break;
      case "dedupe":
        if (op.keepId === memoryId || op.supersededIds.includes(memoryId)) {
          return summarizeSilanMemoryBody(op.body);
        }
        break;
      case "proposeRetire":
      case "flagConflict":
      case "pauseExpired":
      case "syncFts":
        break;
    }
  }
  return null;
}

export function resolveUndoConflictMemories(input: {
  readonly conflictingMemoryIds: ReadonlyArray<SilanMemoryId>;
  readonly entryById: ReadonlyMap<SilanMemoryId, Pick<SilanMemoryEntry, "id" | "summary" | "body">>;
  readonly operations: ReadonlyArray<SilanMemoryConsolidationOperation>;
}): ReadonlyArray<UndoConflictMemoryItem> {
  const seen = new Set<SilanMemoryId>();
  const items: UndoConflictMemoryItem[] = [];

  for (const memoryId of input.conflictingMemoryIds) {
    if (seen.has(memoryId)) continue;
    seen.add(memoryId);

    const entry = input.entryById.get(memoryId);
    if (entry) {
      items.push({
        memoryId,
        label: entry.summary || summarizeSilanMemoryBody(entry.body),
        inCurrentList: true,
      });
      continue;
    }

    const opText = findOperationTextForMemory(memoryId, input.operations);
    items.push({
      memoryId,
      label: opText ?? memoryId,
      inCurrentList: false,
    });
  }

  return items;
}

export function resolveManualConsolidationRequest(input: {
  readonly llmEnabled: boolean;
  readonly scopeFilter: SilanHerScopeFilter;
}): {
  readonly mode: SilanMemoryConsolidationMode;
  readonly scope?: SilanMemoryConsolidationScope;
} {
  const mode: SilanMemoryConsolidationMode = input.llmEnabled ? "llm" : "deterministic";
  if (input.scopeFilter.kind === "space") {
    return { mode, scope: { kind: "space", spaceId: input.scopeFilter.spaceId } };
  }
  if (input.scopeFilter.kind === "global") {
    return { mode, scope: { kind: "global" } };
  }
  return { mode };
}
