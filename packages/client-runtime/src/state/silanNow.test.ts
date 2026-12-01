// @effect-diagnostics globalDate:off -- Unit tests pass explicit local calendar Dates to Now resolution and today-bound helpers.
import { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { SilanBotDecisionId, SilanBotId } from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import { type SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import { applySilanEvent, emptySilanState } from "./silan.ts";
import { summarizeSilanEnvironmentFacts } from "./silanHeader.ts";
import {
  resolveSilanNowState,
  type SilanNowBotDecisionInput,
  type SilanNowBotInput,
  type SilanNowThreadInput,
} from "./silanNow.ts";

function makeThread(overrides: Partial<SilanNowThreadInput> = {}): SilanNowThreadInput {
  return {
    id: ThreadId.make("thread-1"),
    title: "Refactor auth pipeline",
    environmentId: EnvironmentId.make("env-1"),
    deletedAt: null,
    archivedAt: null,
    settledAt: null,
    settledOverride: null,
    snoozedAt: null,
    snoozedUntil: null,
    lastVisitedAt: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make("thread-1"),
    },
    interactionMode: "default",
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingUserInputAt: null,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    latestUserMessageAt: null,
    latestRun: null,
    runtime: null,
    ...overrides,
  };
}

function makeWork(overrides: Partial<SilanWork> = {}): SilanWork {
  return {
    id: SilanWorkId.make("1".repeat(32)),
    environmentId: EnvironmentId.make("env-1"),
    principalId: SilanPrincipalId.make("owner"),
    ownerScope: SilanScopeId.make("owner"),
    conversationId: SilanConversationId.make("conv-1"),
    revision: SilanRevision.make(1),
    title: "Clean up desktop packaging",
    goal: "Clean up desktop packaging",
    categories: ["write"],
    inputs: [],
    executor: { kind: "t3Provider" },
    resource: { kind: "sandboxDirectory", directory: "/tmp/silan-test" },
    status: "proposed",
    budget: 2,
    expiresAt: "2026-11-24T22:00:00.000Z",
    approval: {
      by: "user",
      at: "2026-11-24T14:00:00.000Z",
      parameterHash: "0".repeat(64),
      scope: {
        approval: "user",
        askBefore: [],
        maxAttempts: 2,
        maxMinutes: 15,
        maxConcurrent: 2,
      },
      pendingReasons: ["approvalMode"],
      selectedInstanceId: ProviderInstanceId.make("codex"),
    },
    ...overrides,
  };
}

describe("silanNow", () => {
  it("enforces priority off > wait > err > work > done > idle and deduplicates by workId and threadId", () => {
    const now = new Date(2026, 10, 24, 15, 0, 0);
    const botId = SilanBotId.make("bot-eng");
    const sharedThreadId = ThreadId.make("thread-shared");
    const sharedWorkId = SilanWorkId.make("a".repeat(32));

    const bots: ReadonlyArray<SilanNowBotInput> = [
      {
        id: botId,
        revision: SilanRevision.make(1),
        name: "Lin",
        avatar: { seed: "mod:b03-c03-h00-f05-g05" },
        summary: "Backend companion",
        lifecycle: "active",
        proposal: null,
        holds: [],
        updatedAt: "2026-11-24T13:00:00.000Z",
      },
    ];

    const botDecisions: ReadonlyArray<SilanNowBotDecisionInput> = [
      {
        id: SilanBotDecisionId.make("dec-1"),
        botId,
        threadId: sharedThreadId,
        workId: sharedWorkId,
        kind: "command",
        prompt: "Push release tag to origin?",
        verdict: "pendingUser",
        reason: "Outward git push requires your OK",
        createdAt: "2026-11-24T14:30:00.000Z",
      },
    ];

    const sharedWork = makeWork({
      id: sharedWorkId,
      botId,
      status: "approved",
      delegation: {
        attempt: 1,
        threadId: sharedThreadId,
        sourceRunId: SilanRunId.make("srun-shared"),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        status: "running",
        requestedAt: "2026-11-24T14:00:00.000Z",
        startedAt: "2026-11-24T14:01:00.000Z",
        events: [],
      },
    });

    const failedWork = makeWork({
      id: SilanWorkId.make("b".repeat(32)),
      status: "approved",
      title: "Migrate legacy snapshots",
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("thread-failed"),
        sourceRunId: SilanRunId.make("srun-failed"),
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-sonnet-4-6",
        status: "failed",
        requestedAt: "2026-11-24T13:10:00.000Z",
        finishedAt: "2026-11-24T13:20:00.000Z",
        events: [{ at: "2026-11-24T13:20:00.000Z", type: "failed", text: "SQLite lock busy" }],
      },
    });

    const sharedThread = makeThread({
      id: sharedThreadId,
      hasPendingApprovals: true,
    });

    // Offline wins over everything.
    expect(
      resolveSilanNowState({
        now,
        offline: true,
        lastSyncedAt: "2026-11-24T14:58:00.000Z",
        threads: [sharedThread],
        works: [sharedWork, failedWork],
        bots,
        botDecisions,
      }),
    ).toEqual({
      kind: "off",
      lastSyncedAt: "2026-11-24T14:58:00.000Z",
    });

    // Wait wins over err and work, and deduplicates `sharedWork` + `sharedThread` under `botDecisions`.
    const waitState = resolveSilanNowState({
      now,
      threads: [sharedThread],
      works: [sharedWork, failedWork],
      bots,
      botDecisions,
    });
    expect(waitState.kind).toBe("wait");
    if (waitState.kind === "wait") {
      expect(waitState.items).toHaveLength(1);
      expect(waitState.items[0]?.key).toBe("bot-decision:dec-1");
      expect(waitState.items[0]?.actorName).toBe("Lin");
      expect(waitState.items[0]?.avatar?.seed).toBe("mod:b03-c03-h00-f05-g05");
    }

    // Header facts deduplicate the same shared thread & work so counts stay exact.
    const headerFacts = summarizeSilanEnvironmentFacts({
      now,
      threads: [sharedThread],
      works: [sharedWork, failedWork],
      bots,
      botDecisions,
    });
    expect(headerFacts.waitingCount).toBe(1);
    expect(headerFacts.failedCount).toBe(1);
    expect(headerFacts.workingCount).toBe(0);

    // Without waiting items, `err` wins over `work` and exposes retryAction.
    const errState = resolveSilanNowState({
      now,
      threads: [sharedThread],
      works: [sharedWork, failedWork],
      bots,
    });
    expect(errState.kind).toBe("err");
    if (errState.kind === "err") {
      expect(errState.items).toHaveLength(1);
      expect(errState.items[0]?.taskTitle).toBe("Migrate legacy snapshots");
      expect(errState.items[0]?.retryAction).toMatchObject({
        workId: failedWork.id,
        model: "claude-sonnet-4-6",
      });
    }

    // Without `err`, `work` surfaces `sharedWork` once (not duplicated by `sharedThread`).
    const runningThread = makeThread({
      id: sharedThreadId,
      hasPendingApprovals: false,
      latestRun: {
        runId: RunId.make("run-1"),
        status: "running",
        requestedAt: "2026-11-24T14:00:50.000Z",
        startedAt: "2026-11-24T14:01:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
    });
    const workState = resolveSilanNowState({
      now,
      threads: [runningThread],
      works: [sharedWork],
      bots,
    });
    expect(workState.kind).toBe("work");
    if (workState.kind === "work") {
      expect(workState.items).toHaveLength(1);
      expect(workState.items[0]?.actorName).toBe("Lin");
      expect(workState.items[0]?.avatar.seed).toBe("mod:b03-c03-h00-f05-g05");
    }
  });

  it("surfaces today's completed task in done state and settles to idle once dismissed", () => {
    const now = new Date(2026, 10, 24, 16, 0, 0);
    const finishedTodayIso = new Date(2026, 10, 24, 15, 20, 0).toISOString();
    const completedWork = makeWork({
      id: SilanWorkId.make("c".repeat(32)),
      status: "completed",
      title: "Verify bundle size",
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("thread-done"),
        sourceRunId: SilanRunId.make("srun-done"),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        status: "executed",
        requestedAt: finishedTodayIso,
        finishedAt: finishedTodayIso,
        progress: {
          revision: 1,
          files: ["apps/web/vite.config.ts"],
          tests: { passed: 18, failed: 0, total: 18 },
        },
        result: {
          status: "executed",
          files: [{ path: "apps/web/vite.config.ts", sizeBytes: 120, sha256: "f".repeat(64) }],
          filesTruncated: false,
          finalMessage: "All good",
          checkpoint: null,
          experience: {
            experienceId: SilanExperienceId.make("exp-1"),
            experienceRevision: SilanRevision.make(1),
          },
        },
        events: [],
      },
    });

    const doneState = resolveSilanNowState({
      now,
      threads: [],
      works: [completedWork],
    });
    expect(doneState.kind).toBe("done");
    if (doneState.kind === "done") {
      expect(doneState.item.fact).toEqual({ kind: "tests", passed: 18, total: 18 });

      const afterDismiss = resolveSilanNowState({
        now,
        threads: [],
        works: [completedWork],
        dismissedDoneKeys: new Set([doneState.item.key]),
      });
      expect(afterDismiss).toEqual({ kind: "idle" });
    }
  });

  it("updates botSequence on botsChanged and botActivityChanged stream events", () => {
    const envId = EnvironmentId.make("env-1");
    const ownerScope = SilanScopeId.make("owner");
    const state1 = applySilanEvent(
      emptySilanState,
      {
        type: "botsChanged",
        environmentId: envId,
        ownerScope,
        sequence: 0,
        botIds: [SilanBotId.make("bot-1")],
      },
      envId,
    );
    expect(state1.botSequence).toBe(0);

    const state2 = applySilanEvent(
      state1,
      {
        type: "botActivityChanged",
        environmentId: envId,
        ownerScope,
        sequence: 1,
        botId: SilanBotId.make("bot-1"),
        activity: {
          state: "needsYou",
          threadId: ThreadId.make("thread-1"),
          headline: "Approve outward command",
        },
      },
      envId,
    );
    expect(state2.botSequence).toBe(1);
  });

  it("suppresses done state and completedTodayCount for parent-consumed child work while keeping user-needed items", () => {
    const now = new Date(2026, 10, 24, 16, 0, 0);
    const finishedTodayIso = new Date(2026, 10, 24, 15, 20, 0).toISOString();
    const afterFinishedIso = new Date(2026, 10, 24, 15, 25, 0).toISOString();
    const beforeFinishedIso = new Date(2026, 10, 24, 15, 10, 0).toISOString();
    const botId = SilanBotId.make("bot-helper");
    const parentThreadId = ThreadId.make("thread-lead-parent");
    const childDoneThreadId = ThreadId.make("thread-child-done");
    const topLevelDoneThreadId = ThreadId.make("thread-top-done");
    const childWaitingThreadId = ThreadId.make("thread-child-wait");
    const childFailedThreadId = ThreadId.make("thread-child-fail");

    const completedRun = {
      runId: RunId.make("run-done"),
      status: "completed" as const,
      requestedAt: beforeFinishedIso,
      startedAt: beforeFinishedIso,
      completedAt: finishedTodayIso,
      assistantMessageId: null,
    };

    const childDoneThread = makeThread({
      id: childDoneThreadId,
      title: "Child helper finished",
      latestRun: completedRun,
    });
    const topLevelDoneThread = makeThread({
      id: topLevelDoneThreadId,
      title: "Lead bot finished",
      latestRun: completedRun,
    });
    const childWaitingThread = makeThread({
      id: childWaitingThreadId,
      title: "Child helper needs approval",
      hasPendingApprovals: true,
    });
    const childFailedThread = makeThread({
      id: childFailedThreadId,
      title: "Child helper failed",
      latestRun: {
        runId: RunId.make("run-fail"),
        status: "failed",
        requestedAt: beforeFinishedIso,
        startedAt: beforeFinishedIso,
        completedAt: finishedTodayIso,
        assistantMessageId: null,
      },
    });

    const threadAssignments = [
      {
        threadId: childDoneThreadId,
        botId,
        workId: null,
        conversationId: null,
        headline: "Child helper finished",
        parentThreadId,
      },
      {
        threadId: topLevelDoneThreadId,
        botId,
        workId: null,
        conversationId: null,
        headline: "Lead bot finished",
        parentThreadId: null,
      },
      {
        threadId: childWaitingThreadId,
        botId,
        workId: null,
        conversationId: null,
        headline: "Child helper needs approval",
        parentThreadId,
      },
      {
        threadId: childFailedThreadId,
        botId,
        workId: null,
        conversationId: null,
        headline: "Child helper failed",
        parentThreadId,
      },
    ];

    // Child Bot completion is consumed by its coordinating parent Bot -> idle, 0 completedToday.
    expect(
      resolveSilanNowState({
        now,
        threads: [childDoneThread],
        threadAssignments,
      }),
    ).toEqual({ kind: "idle" });

    expect(
      summarizeSilanEnvironmentFacts({
        now,
        threads: [childDoneThread],
        threadAssignments,
      }).completedTodayCount,
    ).toBe(0);

    // Top-level Bot completion (parentThreadId === null) still surfaces.
    expect(
      resolveSilanNowState({
        now,
        threads: [topLevelDoneThread],
        threadAssignments,
      }).kind,
    ).toBe("done");
    expect(
      summarizeSilanEnvironmentFacts({
        now,
        threads: [topLevelDoneThread],
        threadAssignments,
      }).completedTodayCount,
    ).toBe(1);

    // Child Bot waiting for approval or failed MUST still surface.
    expect(
      resolveSilanNowState({
        now,
        threads: [childWaitingThread],
        threadAssignments,
      }).kind,
    ).toBe("wait");
    expect(
      resolveSilanNowState({
        now,
        threads: [childFailedThread],
        threadAssignments,
      }).kind,
    ).toBe("err");
    const childAttentionFacts = summarizeSilanEnvironmentFacts({
      now,
      threads: [childWaitingThread, childFailedThread],
      threadAssignments,
    });
    expect(childAttentionFacts.waitingCount).toBe(1);
    expect(childAttentionFacts.failedCount).toBe(1);

    // SilanWork consumed by Silan (conversation updated at/after finishedAt) -> suppressed from done & completedToday.
    const convConsumed = SilanConversationId.make("conv-consumed");
    const convUnconsumed = SilanConversationId.make("conv-unconsumed");
    const makeCompletedWork = (
      id: string,
      conversationId: SilanConversationId,
      consumedAt?: string,
    ) =>
      makeWork({
        id: SilanWorkId.make(id),
        conversationId,
        status: "completed",
        title: "Delegated lookup",
        delegation: {
          attempt: 1,
          threadId: ThreadId.make(`thread-${id}`),
          sourceRunId: SilanRunId.make(`srun-${id}`),
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
          status: "executed",
          requestedAt: beforeFinishedIso,
          finishedAt: finishedTodayIso,
          ...(consumedAt === undefined ? {} : { consumedAt }),
          result: {
            status: "executed",
            files: [],
            filesTruncated: false,
            finalMessage: "Done",
            checkpoint: null,
            experience: {
              experienceId: SilanExperienceId.make("exp-consumed"),
              experienceRevision: SilanRevision.make(1),
            },
          },
          events: [],
        },
      });

    const consumedByConversationWork = makeCompletedWork("d".repeat(32), convConsumed);
    const consumedByStampWork = makeCompletedWork("e".repeat(32), convUnconsumed, afterFinishedIso);
    const unconsumedWork = makeCompletedWork("f".repeat(32), convUnconsumed);

    const conversations = [
      { id: convConsumed, updatedAt: afterFinishedIso },
      { id: convUnconsumed, updatedAt: beforeFinishedIso },
    ];

    expect(
      resolveSilanNowState({
        now,
        threads: [],
        works: [consumedByConversationWork, consumedByStampWork],
        conversations,
      }),
    ).toEqual({ kind: "idle" });
    expect(
      summarizeSilanEnvironmentFacts({
        now,
        threads: [],
        works: [consumedByConversationWork, consumedByStampWork],
        conversations,
      }).completedTodayCount,
    ).toBe(0);

    expect(
      resolveSilanNowState({
        now,
        threads: [],
        works: [consumedByConversationWork, unconsumedWork],
        conversations,
      }).kind,
    ).toBe("done");
    expect(
      summarizeSilanEnvironmentFacts({
        now,
        threads: [],
        works: [consumedByConversationWork, unconsumedWork],
        conversations,
      }).completedTodayCount,
    ).toBe(1);
  });
});
