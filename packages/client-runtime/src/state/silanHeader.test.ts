// @effect-diagnostics globalDate:off -- Unit tests pass explicit local calendar Dates to local day-period and today-bound helpers.
import { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { SilanExperienceId, SilanRevision, SilanRunId } from "@t3tools/contracts/silan/domain";
import { SilanWorkId } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import {
  formatSilanChineseCount,
  resolveSilanDayPeriod,
  resolveSilanHeaderState,
  summarizeSilanEnvironmentFacts,
  type SilanHeaderFacts,
  type SilanHeaderThreadInput,
  type SilanHeaderWorkInput,
} from "./silanHeader.ts";

function baseFacts(overrides: Partial<SilanHeaderFacts> = {}): SilanHeaderFacts {
  return {
    period: "afternoon",
    offline: false,
    failedCount: 0,
    waitingCount: 0,
    workingCount: 0,
    selfApprovedTodayCount: 0,
    completedTodayCount: 0,
    ...overrides,
  };
}

function makeThread(overrides: Partial<SilanHeaderThreadInput> = {}): SilanHeaderThreadInput {
  return {
    id: ThreadId.make("thread-1"),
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

function makeWork(overrides: Partial<SilanHeaderWorkInput> = {}): SilanHeaderWorkInput {
  return {
    id: SilanWorkId.make("1".repeat(32)),
    status: "proposed",
    expiresAt: "2026-11-24T18:00:00.000Z",
    ...overrides,
  };
}

describe("silanHeader", () => {
  it("classifies local day periods across all four boundaries", () => {
    expect(resolveSilanDayPeriod(new Date(2026, 10, 24, 4, 59))).toBe("lateNight");
    expect(resolveSilanDayPeriod(new Date(2026, 10, 24, 5, 0))).toBe("morning");
    expect(resolveSilanDayPeriod(new Date(2026, 10, 24, 11, 59))).toBe("morning");
    expect(resolveSilanDayPeriod(new Date(2026, 10, 24, 12, 0))).toBe("afternoon");
    expect(resolveSilanDayPeriod(new Date(2026, 10, 24, 17, 59))).toBe("afternoon");
    expect(resolveSilanDayPeriod(new Date(2026, 10, 24, 18, 0))).toBe("evening");
    expect(resolveSilanDayPeriod(new Date(2026, 10, 24, 22, 59))).toBe("evening");
    expect(resolveSilanDayPeriod(new Date(2026, 10, 24, 23, 0))).toBe("lateNight");
  });

  it("formats Chinese counts 1-10 in characters with 两 for 2 and >10 in Arabic numerals", () => {
    expect(formatSilanChineseCount(1)).toBe("一");
    expect(formatSilanChineseCount(2)).toBe("两");
    expect(formatSilanChineseCount(3)).toBe("三");
    expect(formatSilanChineseCount(10)).toBe("十");
    expect(formatSilanChineseCount(11)).toBe("11");
  });

  it("enforces strict priority: off > err > wait > work > done > idle without mixing flower modes", () => {
    const everything: SilanHeaderFacts = {
      period: "afternoon",
      offline: true,
      lastSyncedAt: "2026-11-24T10:42:00.000Z",
      failedCount: 2,
      waitingCount: 3,
      workingCount: 2,
      selfApprovedTodayCount: 1,
      completedTodayCount: 5,
    };
    const offState = resolveSilanHeaderState(everything);
    expect(offState.kind).toBe("off");
    expect(offState.flower.layers).toEqual([
      { tone: "idleGrey", strokeWidth: 1, opacity: 1, dashed: true },
    ]);
    expect(offState.sentence).toEqual({
      kind: "offline",
      lastSyncedAt: "2026-11-24T10:42:00.000Z",
    });

    const errState = resolveSilanHeaderState({ ...everything, offline: false });
    expect(errState.kind).toBe("err");
    expect(errState.flower.layers).toEqual([
      { tone: "brick", strokeWidth: 1.1, opacity: 1, translate: [-0.035, 0.035] },
      { tone: "errorGrey", strokeWidth: 1.3, opacity: 1 },
    ]);
    expect(errState.sentence).toEqual({ kind: "failed", count: 2 });

    const waitState = resolveSilanHeaderState({ ...everything, offline: false, failedCount: 0 });
    expect(waitState.kind).toBe("wait");
    expect(waitState.sentence).toEqual({ kind: "waiting", count: 3 });
    expect(waitState.flower.layers.every((layer) => layer.translate === undefined)).toBe(true);

    const workState = resolveSilanHeaderState({
      ...everything,
      offline: false,
      failedCount: 0,
      waitingCount: 0,
    });
    expect(workState.kind).toBe("work");
    expect(workState.sentence).toEqual({
      kind: "working",
      count: 2,
      selfApprovedTodayCount: 1,
    });
    expect(workState.flower.layers.every((layer) => layer.scale === undefined)).toBe(true);

    const doneState = resolveSilanHeaderState({
      ...everything,
      offline: false,
      failedCount: 0,
      waitingCount: 0,
      workingCount: 0,
    });
    expect(doneState.kind).toBe("done");
    expect(doneState.flower.layers).toEqual([
      { tone: "ochre", strokeWidth: 1.1, opacity: 0.5, translate: [-0.012, 0.012] },
      { tone: "cobalt", strokeWidth: 1.3, opacity: 1 },
    ]);
    expect(doneState.sentence).toEqual({ kind: "done", count: 5 });

    const idleMorning = resolveSilanHeaderState(baseFacts({ period: "morning" }));
    expect(idleMorning.kind).toBe("idle");
    expect(idleMorning.sentence).toEqual({ kind: "idle", morning: true });

    const idleEvening = resolveSilanHeaderState(baseFacts({ period: "evening" }));
    expect(idleEvening.sentence).toEqual({ kind: "idle", morning: false });
  });

  it("caps wait and work flower layers at 4 while preserving full count in the sentence", () => {
    const wait6 = resolveSilanHeaderState(baseFacts({ waitingCount: 6 }));
    expect(wait6.flower.count).toBe(4);
    expect(wait6.sentence).toEqual({ kind: "waiting", count: 6 });
    expect(wait6.flower.layers).toEqual([
      { tone: "ochre", strokeWidth: 1.1, opacity: 0.4, scale: 1.3 },
      { tone: "ochre", strokeWidth: 1.1, opacity: 0.6, scale: 1.225 },
      { tone: "ochre", strokeWidth: 1.1, opacity: 0.8, scale: 1.15 },
      { tone: "ochre", strokeWidth: 1.1, opacity: 1, scale: 1.075 },
      { tone: "cobalt", strokeWidth: 1.3, opacity: 1 },
    ]);

    const work5 = resolveSilanHeaderState(baseFacts({ workingCount: 5 }));
    expect(work5.flower.count).toBe(4);
    expect(work5.sentence).toEqual({
      kind: "working",
      count: 5,
      selfApprovedTodayCount: 0,
    });
    expect(work5.flower.layers).toEqual([
      {
        tone: "ochre",
        strokeWidth: 1.1,
        opacity: 0.34,
        translate: [-0.14, 0.14],
        rotationDelaySeconds: -0.66,
      },
      {
        tone: "ochre",
        strokeWidth: 1.1,
        opacity: 0.56,
        translate: [-0.105, 0.105],
        rotationDelaySeconds: -0.82,
      },
      {
        tone: "ochre",
        strokeWidth: 1.1,
        opacity: 0.78,
        translate: [-0.07, 0.07],
        rotationDelaySeconds: -0.98,
      },
      {
        tone: "ochre",
        strokeWidth: 1.1,
        opacity: 1,
        translate: [-0.035, 0.035],
        rotationDelaySeconds: -1.14,
      },
      {
        tone: "cobalt",
        strokeWidth: 1.3,
        opacity: 1,
        rotationDelaySeconds: 0,
      },
    ]);
  });

  it("summarizes Works and T3 threads without double-counting delegated Work threads", () => {
    const now = new Date(2026, 10, 24, 15, 30, 0);
    const todayIso = new Date(2026, 10, 24, 10, 0, 0).toISOString();
    const delegatedThreadId = ThreadId.make("delegated-work-thread");

    const runningWork = makeWork({
      id: SilanWorkId.make("a".repeat(32)),
      status: "approved",
      approval: {
        by: "silan",
        decision: "selfApproved",
        at: todayIso,
        parameterHash: "a".repeat(64),
        scope: {
          approval: "silan",
          askBefore: [],
          maxAttempts: 2,
          maxMinutes: 15,
          maxConcurrent: 2,
        },
      },
      delegation: {
        attempt: 1,
        threadId: delegatedThreadId,
        sourceRunId: SilanRunId.make("srun-1"),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5",
        status: "running",
        requestedAt: todayIso,
        events: [],
      },
    });

    const doneWorkYesterday = makeWork({
      id: SilanWorkId.make("b".repeat(32)),
      status: "completed",
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("old-thread"),
        sourceRunId: SilanRunId.make("srun-0"),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5",
        status: "executed",
        requestedAt: "2026-11-20T08:00:00.000Z",
        finishedAt: "2026-11-20T08:05:00.000Z",
        events: [],
        result: {
          status: "executed",
          files: [],
          filesTruncated: false,
          finalMessage: "ok",
          checkpoint: null,
          experience: {
            experienceId: SilanExperienceId.make("exp-1"),
            experienceRevision: SilanRevision.make(1),
          },
        },
      },
    });

    const facts = summarizeSilanEnvironmentFacts({
      now,
      works: [runningWork, doneWorkYesterday],
      threads: [
        // Underlying thread for `runningWork` — must not be counted a second time.
        makeThread({
          id: delegatedThreadId,
          runtime: {
            status: "running",
            activeRunId: RunId.make("run-1"),
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerName: null,
            lastError: null,
            updatedAt: todayIso,
          },
        }),
        // Independent T3 thread waiting on approval.
        makeThread({
          id: ThreadId.make("thread-approval"),
          hasPendingApprovals: true,
        }),
        // Independent T3 thread completed today.
        makeThread({
          id: ThreadId.make("thread-done"),
          latestRun: {
            runId: RunId.make("run-done"),
            status: "completed",
            requestedAt: todayIso,
            startedAt: todayIso,
            completedAt: todayIso,
            assistantMessageId: null,
          },
        }),
      ],
    });

    expect(facts).toEqual({
      period: "afternoon",
      offline: false,
      failedCount: 0,
      waitingCount: 1,
      workingCount: 1,
      selfApprovedTodayCount: 1,
      completedTodayCount: 1,
    });
  });
});
