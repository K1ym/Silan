import { EnvironmentId, IsoDateTime } from "@t3tools/contracts";
import {
  SilanMemoryId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanMemoryConsolidationBatchId,
  SilanMemoryRestorationId,
  type SilanMemoryConsolidationBatch,
  type SilanMemoryConsolidationOperation,
  type SilanMemoryRestorationRecord,
} from "@t3tools/contracts/silan/memory";
import { SilanMemoryConsolidationError } from "@t3tools/contracts/silan/protocol";
import * as Cause from "effect/Cause";
import { describe, expect, it } from "vite-plus/test";

import {
  countConsolidationOperations,
  extractSilanConsolidationError,
  projectConsolidationBatches,
  projectMemoryRestorations,
  resolveManualConsolidationRequest,
  resolveUndoConflictMemories,
} from "./silanHerConsolidation.logic";

const ENV_ID = EnvironmentId.make("env-local");
const OWNER_SCOPE = SilanScopeId.make("s".repeat(32));
const SPACE_BILLING = SilanSpaceId.make("b".repeat(32));
const MEM_A = SilanMemoryId.make("a".repeat(32));
const MEM_B = SilanMemoryId.make("b".repeat(32));
const MEM_C = SilanMemoryId.make("c".repeat(32));
const MEM_D = SilanMemoryId.make("d".repeat(32));
const MEM_GONE = SilanMemoryId.make("f".repeat(32));

function makeBatch(
  overrides: Omit<Partial<SilanMemoryConsolidationBatch>, "batchId"> & {
    readonly position: number;
    readonly batchId: string;
  },
): SilanMemoryConsolidationBatch {
  return {
    environmentId: ENV_ID,
    ownerScope: OWNER_SCOPE,
    trigger: "manual",
    mode: "llm",
    status: "applied",
    scope: null,
    conversationId: null,
    summary: "Consolidated memories",
    operations: [],
    touchedMemoryIds: [MEM_A],
    model: "claude-haiku",
    usageDay: "2026-12-02",
    inputTokens: 1200,
    outputTokens: 300,
    costUsd: 0.002,
    createdAt: IsoDateTime.make("2026-12-02T01:00:00.000Z"),
    undoneAt: null,
    ...overrides,
    batchId: SilanMemoryConsolidationBatchId.make(overrides.batchId),
  };
}

function makeRestoration(
  overrides: Omit<Partial<SilanMemoryRestorationRecord>, "restorationId"> & {
    readonly position: number;
    readonly restorationId: string;
    readonly memoryId: SilanMemoryId;
  },
): SilanMemoryRestorationRecord {
  return {
    environmentId: ENV_ID,
    ownerScope: OWNER_SCOPE,
    conversationId: null,
    runId: null,
    lineageId: overrides.memoryId,
    restoredRevision: SilanRevision.make(2),
    previousStatus: "active",
    attemptedAction: "delete",
    reason: "Removed without explicit user forget instruction",
    memorySummary: "Always use shadow tables on billing_ledger",
    memoryBody: "Always use shadow tables on billing_ledger during peak traffic.",
    acknowledgedAt: null,
    createdAt: IsoDateTime.make("2026-12-02T02:00:00.000Z"),
    ...overrides,
    restorationId: SilanMemoryRestorationId.make(overrides.restorationId),
  };
}

describe("silanHerConsolidation.logic", () => {
  it("projects batches in descending order, deduplicates pages, counts operations, and computes undo eligibility", () => {
    const ops: ReadonlyArray<SilanMemoryConsolidationOperation> = [
      {
        op: "merge",
        sourceIds: [MEM_A, MEM_B],
        keepId: MEM_A,
        createdMemoryId: MEM_C,
        mergedBody: "Combined billing rule",
        mergedSummary: "Combined billing rule",
      },
      {
        op: "rewrite",
        memoryId: MEM_D,
        createdMemoryId: MEM_C,
        previousBody: "Old verbose rule",
        body: "Concise rule",
        summary: "Concise rule",
      },
      { op: "proposeRetire", memoryId: MEM_B, reason: "Outdated release freeze" },
      { op: "dedupe", keepId: MEM_A, supersededIds: [MEM_B], body: "Keep Colab tests" },
      {
        op: "flagConflict",
        memoryId: MEM_A,
        conflictWithId: MEM_D,
        reason: "Conflicting release schedule",
      },
      { op: "pauseExpired", memoryId: MEM_B },
      { op: "syncFts", repairedCount: 2, removedCount: 1 },
    ];

    expect(countConsolidationOperations(ops)).toEqual({
      merges: 1,
      rewrites: 1,
      retireProposals: 1,
      dedupes: 1,
      conflicts: 1,
      pausedExpired: 1,
      ftsRepairs: 3,
    });

    const latest = makeBatch({
      position: 5,
      batchId: "batch-5",
      operations: ops,
      touchedMemoryIds: [MEM_A, MEM_B, MEM_C],
    });
    const ftsOnly = makeBatch({
      position: 4,
      batchId: "batch-4",
      mode: "deterministic",
      operations: [{ op: "syncFts", repairedCount: 1, removedCount: 0 }],
      touchedMemoryIds: [],
    });
    const alreadyUndone = makeBatch({
      position: 3,
      batchId: "batch-3",
      status: "undone",
      undoneAt: IsoDateTime.make("2026-12-02T01:30:00.000Z"),
      touchedMemoryIds: [MEM_A],
    });
    const noopBatch = makeBatch({
      position: 2,
      batchId: "batch-2",
      status: "noop",
      touchedMemoryIds: [],
    });

    const projected = projectConsolidationBatches({
      batches: [alreadyUndone, latest],
      extraBatches: [latest, ftsOnly, noopBatch],
    });

    expect(projected.map((item) => item.batch.batchId)).toEqual([
      "batch-5",
      "batch-4",
      "batch-3",
      "batch-2",
    ]);
    expect(projected[0]?.canUndo).toBe(true);
    expect(projected[0]?.counts).toEqual({
      merges: 1,
      rewrites: 1,
      retireProposals: 1,
      dedupes: 1,
      conflicts: 1,
      pausedExpired: 1,
      ftsRepairs: 3,
    });
    // FTS-only, undone, and noop batches cannot be undone.
    expect(projected[1]?.canUndo).toBe(false);
    expect(projected[2]?.canUndo).toBe(false);
    expect(projected[3]?.canUndo).toBe(false);
  });

  it("projects unacknowledged vs acknowledged host restorations including optimistic acknowledgements", () => {
    const r1 = makeRestoration({ position: 1, restorationId: "rest-1", memoryId: MEM_A });
    const r2 = makeRestoration({ position: 2, restorationId: "rest-2", memoryId: MEM_B });
    const r3 = makeRestoration({
      position: 3,
      restorationId: "rest-3",
      memoryId: MEM_C,
      acknowledgedAt: IsoDateTime.make("2026-12-02T02:10:00.000Z"),
    });

    const initial = projectMemoryRestorations({ restorations: [r1, r3, r2] });
    expect(initial.hasUnacknowledged).toBe(true);
    expect(initial.latestUnacknowledged?.restorationId).toBe("rest-2");
    expect(initial.unacknowledged.map((item) => item.restorationId)).toEqual(["rest-2", "rest-1"]);
    expect(initial.acknowledged.map((item) => item.restorationId)).toEqual(["rest-3"]);
    expect(initial.restoredMemoryIds.has(MEM_A)).toBe(true);

    const afterOptimisticAck = projectMemoryRestorations({
      restorations: [r1, r3, r2],
      acknowledgedIds: new Set([r2.restorationId, r1.restorationId]),
    });
    expect(afterOptimisticAck.hasUnacknowledged).toBe(false);
    expect(afterOptimisticAck.latestUnacknowledged).toBeNull();
    expect(afterOptimisticAck.acknowledged).toHaveLength(3);
  });

  it("extracts typed SilanMemoryConsolidationError from Effect Cause and maps conflicting memories honestly", () => {
    const undoConflict = new SilanMemoryConsolidationError({
      reason: "undoConflict",
      conflictingMemoryIds: [MEM_A, MEM_B, MEM_GONE, MEM_A],
    });
    const parsedFromCause = extractSilanConsolidationError(Cause.fail(undoConflict));
    expect(parsedFromCause).toEqual({
      reason: "undoConflict",
      conflictingMemoryIds: [MEM_A, MEM_B, MEM_GONE, MEM_A],
      detail: undefined,
    });

    const budgetError = new SilanMemoryConsolidationError({
      reason: "budgetExceeded",
      detail: "Daily cap hit",
    });
    expect(extractSilanConsolidationError(budgetError)).toEqual({
      reason: "budgetExceeded",
      conflictingMemoryIds: [],
      detail: "Daily cap hit",
    });
    expect(extractSilanConsolidationError(Cause.fail(new Error("offline")))).toBeNull();

    const entryById = new Map([
      [
        MEM_A,
        {
          id: MEM_A,
          summary: "Lead with conclusion first",
          body: "Lead with conclusion first in technical reviews.",
        },
      ],
    ]);
    const batchOps: ReadonlyArray<SilanMemoryConsolidationOperation> = [
      {
        op: "rewrite",
        memoryId: MEM_B,
        createdMemoryId: MEM_C,
        previousBody: "Always run Vitest in Colab pool",
        body: "Run Vitest in Colab pool",
        summary: "Run Vitest in Colab pool",
      },
    ];

    const conflicts = resolveUndoConflictMemories({
      conflictingMemoryIds: parsedFromCause!.conflictingMemoryIds,
      entryById,
      operations: batchOps,
    });
    expect(conflicts).toEqual([
      {
        memoryId: MEM_A,
        label: "Lead with conclusion first",
        inCurrentList: true,
      },
      {
        memoryId: MEM_B,
        label: "Always run Vitest in Colab pool",
        inCurrentList: false,
      },
      {
        memoryId: MEM_GONE,
        label: MEM_GONE,
        inCurrentList: false,
      },
    ]);
  });

  it("resolves manual consolidation mode and scope from settings and active scope filter", () => {
    expect(
      resolveManualConsolidationRequest({
        llmEnabled: false,
        scopeFilter: { kind: "all" },
      }),
    ).toEqual({ mode: "deterministic" });

    expect(
      resolveManualConsolidationRequest({
        llmEnabled: true,
        scopeFilter: { kind: "space", spaceId: SPACE_BILLING },
      }),
    ).toEqual({
      mode: "llm",
      scope: { kind: "space", spaceId: SPACE_BILLING },
    });

    expect(
      resolveManualConsolidationRequest({
        llmEnabled: false,
        scopeFilter: { kind: "global" },
      }),
    ).toEqual({
      mode: "deterministic",
      scope: { kind: "global" },
    });
  });
});
