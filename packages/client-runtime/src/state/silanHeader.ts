// @effect-diagnostics globalDate:off -- Header day periods and today bounds follow the user's local device calendar.
import type { ThreadId } from "@t3tools/contracts";
import type { SilanBot, SilanBotDecision } from "@t3tools/contracts/silan/bots";
import type { SilanCredentialRequestRecord } from "@t3tools/contracts/silan/credentials";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";

import type { EnvironmentThreadShell } from "./models.ts";
import {
  isSilanBotChildThreadConsumed,
  isSilanWorkResultConsumed,
  type SilanAttentionThreadAssignmentInput,
} from "./silanAttention.ts";
import { isThreadWorking } from "./threadInbox.ts";
import { effectiveSnoozed, hasUnseenRunFailure } from "./threadSettled.ts";

export const SILAN_FLOWER_PATH =
  "M-0.4261 -0.5864C-0.4315 -0.6224 -0.4329 -0.6576 -0.4295 -0.6913C-0.4235 -0.7518 -0.4017 -0.8073 -0.3641 -0.8536C-0.3265 -0.8998 -0.2732 -0.9369 -0.2098 -0.9619C-0.1688 -0.9782 -0.1236 -0.9893 -0.0769 -0.9952C-0.0554 -0.9794 -0.0288 -0.97 0 -0.97C0.0288 -0.97 0.0554 -0.9794 0.0769 -0.9952C0.1236 -0.9893 0.1688 -0.9782 0.2098 -0.9619C0.2732 -0.9369 0.3265 -0.8998 0.3641 -0.8536C0.4017 -0.8073 0.4235 -0.7518 0.4295 -0.6913C0.4329 -0.6576 0.4315 -0.6224 0.4261 -0.5864C0.4586 -0.6027 0.4917 -0.615 0.5248 -0.6222C0.5842 -0.6351 0.6436 -0.6315 0.6993 -0.61C0.7549 -0.5886 0.8066 -0.5493 0.85 -0.4968C0.8781 -0.4628 0.9027 -0.4233 0.9227 -0.3807C0.9185 -0.3679 0.9162 -0.3542 0.9162 -0.3399C0.9162 -0.2964 0.9375 -0.258 0.9703 -0.2344C0.9791 -0.1882 0.9824 -0.1418 0.9797 -0.0977C0.9755 -0.0297 0.9567 0.0325 0.9243 0.0825C0.8919 0.1325 0.8459 0.1704 0.7902 0.1949C0.7592 0.2085 0.7252 0.2181 0.6894 0.224C0.7149 0.2499 0.7368 0.2776 0.7539 0.3068C0.7845 0.3593 0.7995 0.417 0.7963 0.4765C0.7931 0.5361 0.7717 0.5974 0.7352 0.6549C0.7115 0.6922 0.6815 0.7278 0.6472 0.7599C0.647 0.7599 0.6468 0.7599 0.6466 0.7599C0.5886 0.7599 0.5394 0.7979 0.5227 0.8504C0.4815 0.8731 0.4384 0.8906 0.3957 0.9016C0.3297 0.9185 0.2648 0.9199 0.2072 0.9045C0.1495 0.8892 0.0993 0.8571 0.0589 0.8118C0.0363 0.7865 0.0167 0.7571 0 0.7248C-0.0167 0.7571 -0.0363 0.7865 -0.0589 0.8118C-0.0993 0.8571 -0.1495 0.8892 -0.2072 0.9045C-0.2648 0.9199 -0.3297 0.9185 -0.3957 0.9016C-0.4384 0.8906 -0.4815 0.8731 -0.5227 0.8504C-0.5394 0.7979 -0.5886 0.7599 -0.6466 0.7599C-0.6468 0.7599 -0.647 0.7599 -0.6472 0.7599C-0.6815 0.7278 -0.7115 0.6922 -0.7352 0.6549C-0.7717 0.5974 -0.7931 0.5361 -0.7963 0.4765C-0.7995 0.417 -0.7845 0.3593 -0.7539 0.3068C-0.7368 0.2776 -0.7149 0.2499 -0.6894 0.224C-0.7252 0.2181 -0.7592 0.2085 -0.7902 0.1949C-0.8459 0.1704 -0.8919 0.1325 -0.9243 0.0825C-0.9567 0.0325 -0.9755 -0.0297 -0.9797 -0.0977C-0.9824 -0.1418 -0.9791 -0.1882 -0.9703 -0.2344C-0.9375 -0.258 -0.9162 -0.2964 -0.9162 -0.3399C-0.9162 -0.3542 -0.9185 -0.3679 -0.9227 -0.3807C-0.9027 -0.4233 -0.8781 -0.4628 -0.85 -0.4968C-0.8066 -0.5493 -0.7549 -0.5886 -0.6993 -0.61C-0.6436 -0.6315 -0.5842 -0.6351 -0.5248 -0.6222C-0.4917 -0.615 -0.4586 -0.6027 -0.4261 -0.5864ZM0 -0.2C-0.1105 -0.2 -0.2 -0.1105 -0.2 0C-0.2 0.1105 -0.1105 0.2 0 0.2C0.1105 0.2 0.2 0.1105 0.2 0C0.2 -0.1105 0.1105 -0.2 0 -0.2Z";

const SILAN_HEADER_MAX_LAYERS = 4;
const PETAL_CYCLE_SECONDS = 1.3;
const OCHRE_LAG_SECONDS = 0.16;

export type SilanDayPeriod = "morning" | "afternoon" | "evening" | "lateNight";

export type SilanHeaderFlowerKind = "idle" | "work" | "wait" | "done" | "err" | "off";

export type SilanFlowerStrokeTone = "cobalt" | "ochre" | "brick" | "idleGrey" | "errorGrey";

export interface SilanHeaderFlowerLayer {
  readonly tone: SilanFlowerStrokeTone;
  readonly strokeWidth: number;
  readonly opacity: number;
  readonly translate?: readonly [number, number];
  readonly scale?: number;
  readonly dashed?: boolean;
  /** Defined only in `work`: 0s on the primary line, -(1.3 - 0.16 * i)s on each trailing ochre layer. */
  readonly rotationDelaySeconds?: number;
}

export interface SilanHeaderFlowerSpec {
  readonly kind: SilanHeaderFlowerKind;
  readonly count: number;
  readonly layers: ReadonlyArray<SilanHeaderFlowerLayer>;
}

export type SilanHeaderSentence =
  | { readonly kind: "offline"; readonly lastSyncedAt: string | null }
  | { readonly kind: "failed"; readonly count: number }
  | { readonly kind: "waiting"; readonly count: number }
  | {
      readonly kind: "working";
      readonly count: number;
      readonly selfApprovedTodayCount: number;
    }
  | { readonly kind: "done"; readonly count: number }
  | { readonly kind: "idle"; readonly morning: boolean; readonly noBots?: boolean };

export interface SilanHeaderState {
  readonly kind: SilanHeaderFlowerKind;
  readonly period: SilanDayPeriod;
  readonly flower: SilanHeaderFlowerSpec;
  readonly sentence: SilanHeaderSentence;
  /** Stable key that changes only when the header conclusion, its count, or the day period changes. */
  readonly signature: string;
}

export interface SilanHeaderFacts {
  readonly period: SilanDayPeriod;
  readonly offline: boolean;
  readonly lastSyncedAt?: string | null;
  readonly failedCount: number;
  readonly waitingCount: number;
  readonly workingCount: number;
  readonly selfApprovedTodayCount: number;
  readonly completedTodayCount: number;
  readonly noBots?: boolean;
}

const CHINESE_SMALL_COUNTS = [
  "零",
  "一",
  "两",
  "三",
  "四",
  "五",
  "六",
  "七",
  "八",
  "九",
  "十",
] as const;

/** Chinese counts 1-10 use numerals with "两" for 2 before measure words; >10 stays Arabic. */
export function formatSilanChineseCount(count: number): string {
  const normalized = Math.max(0, Math.trunc(count));
  return normalized <= 10 ? CHINESE_SMALL_COUNTS[normalized]! : String(normalized);
}

/** Local device time-of-day segmentation (header-rules section 1.3): 5-12, 12-18, 18-23, 23-5. */
export function resolveSilanDayPeriod(now: Date): SilanDayPeriod {
  const hour = now.getHours();
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  if (hour >= 18 && hour < 23) return "evening";
  return "lateNight";
}

function resolveSilanLocalDayBounds(now: Date): {
  readonly startMs: number;
  readonly endMs: number;
} {
  const startMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const endMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  return { startMs, endMs };
}

function round4(value: number): number {
  return Number(value.toFixed(4));
}

function clampFlowerLayers(count: number): number {
  return Math.min(Math.max(1, Math.trunc(count)), SILAN_HEADER_MAX_LAYERS);
}

/**
 * Resolves both the generative quarter-flower and her single sentence from the same priority order:
 * offline > failed > waiting > working > done > idle (header-rules sections 1.4 and 2.3).
 */
export function resolveSilanHeaderState(facts: SilanHeaderFacts): SilanHeaderState {
  const { period } = facts;

  if (facts.offline) {
    const lastSyncedAt = facts.lastSyncedAt ?? null;
    return {
      kind: "off",
      period,
      flower: {
        kind: "off",
        count: 0,
        layers: [{ tone: "idleGrey", strokeWidth: 1, opacity: 1, dashed: true }],
      },
      sentence: { kind: "offline", lastSyncedAt },
      signature: `${period}:off:${lastSyncedAt ?? "none"}`,
    };
  }

  if (facts.failedCount > 0) {
    const count = Math.trunc(facts.failedCount);
    return {
      kind: "err",
      period,
      flower: {
        kind: "err",
        count: 1,
        layers: [
          { tone: "brick", strokeWidth: 1.1, opacity: 1, translate: [-0.035, 0.035] },
          { tone: "errorGrey", strokeWidth: 1.3, opacity: 1 },
        ],
      },
      sentence: { kind: "failed", count },
      signature: `${period}:err:${count}`,
    };
  }

  if (facts.waitingCount > 0) {
    const count = Math.trunc(facts.waitingCount);
    const layerCount = clampFlowerLayers(count);
    const layers: SilanHeaderFlowerLayer[] = [];
    for (let index = layerCount; index >= 1; index -= 1) {
      layers.push({
        tone: "ochre",
        strokeWidth: 1.1,
        opacity: round4(1 - 0.2 * (index - 1)),
        scale: round4(1 + 0.075 * index),
      });
    }
    layers.push({ tone: "cobalt", strokeWidth: 1.3, opacity: 1 });
    return {
      kind: "wait",
      period,
      flower: { kind: "wait", count: layerCount, layers },
      sentence: { kind: "waiting", count },
      signature: `${period}:wait:${count}`,
    };
  }

  if (facts.workingCount > 0) {
    const count = Math.trunc(facts.workingCount);
    const selfApprovedTodayCount = Math.max(0, Math.trunc(facts.selfApprovedTodayCount));
    const layerCount = clampFlowerLayers(count);
    const layers: SilanHeaderFlowerLayer[] = [];
    for (let index = layerCount; index >= 1; index -= 1) {
      layers.push({
        tone: "ochre",
        strokeWidth: 1.1,
        opacity: round4(1 - 0.22 * (index - 1)),
        translate: [round4(-0.035 * index), round4(0.035 * index)],
        rotationDelaySeconds: round4(-(PETAL_CYCLE_SECONDS - OCHRE_LAG_SECONDS * index)),
      });
    }
    layers.push({
      tone: "cobalt",
      strokeWidth: 1.3,
      opacity: 1,
      rotationDelaySeconds: 0,
    });
    return {
      kind: "work",
      period,
      flower: { kind: "work", count: layerCount, layers },
      sentence: { kind: "working", count, selfApprovedTodayCount },
      signature: `${period}:work:${count}:self:${selfApprovedTodayCount}`,
    };
  }

  if (facts.completedTodayCount > 0) {
    const count = Math.trunc(facts.completedTodayCount);
    return {
      kind: "done",
      period,
      flower: {
        kind: "done",
        count: 1,
        layers: [
          { tone: "ochre", strokeWidth: 1.1, opacity: 0.5, translate: [-0.012, 0.012] },
          { tone: "cobalt", strokeWidth: 1.3, opacity: 1 },
        ],
      },
      sentence: { kind: "done", count },
      signature: `${period}:done:${count}`,
    };
  }

  const morning = period === "morning";
  const noBots = facts.noBots === true;
  return {
    kind: "idle",
    period,
    flower: {
      kind: "idle",
      count: 0,
      layers: [{ tone: "idleGrey", strokeWidth: 1, opacity: 1 }],
    },
    sentence: noBots ? { kind: "idle", morning, noBots: true } : { kind: "idle", morning },
    signature: `${period}:idle:${morning ? "morning" : "day"}${noBots ? ":nobots" : ""}`,
  };
}

export type SilanHeaderThreadInput = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "deletedAt"
  | "archivedAt"
  | "settledAt"
  | "settledOverride"
  | "snoozedAt"
  | "snoozedUntil"
  | "lastVisitedAt"
  | "lineage"
  | "interactionMode"
  | "hasActionableProposedPlan"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingUserInputAt"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "latestUserMessageAt"
  | "latestRun"
  | "runtime"
> & {
  readonly source?: Pick<EnvironmentThreadShell["source"], "pendingRuntimeRequest">;
};

export type SilanHeaderWorkInput = Pick<
  SilanWork,
  "id" | "status" | "expiresAt" | "approval" | "delegation" | "acceptance"
>;

function isWithinRange(iso: string | null | undefined, startMs: number, endMs: number): boolean {
  if (!iso) return false;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && parsed >= startMs && parsed < endMs;
}

function classifyWorkForHeader(
  work: SilanHeaderWorkInput,
  nowMs: number,
): "waiting" | "working" | "failed" | "done" | "none" {
  const expired = work.status === "proposed" && Date.parse(work.expiresAt) <= nowMs;
  const approval = expired ? "expired" : work.status;
  if (approval === "revoked") return "none";

  const execution = work.delegation?.status;
  const resultStatus =
    work.delegation?.result?.status === "awaitingVerification"
      ? "executed"
      : work.delegation?.result?.status;

  if (approval === "proposed") return "waiting";
  if (execution === "clarification") return "waiting";

  const reviewable =
    (approval === "approved" || approval === "expired") &&
    (resultStatus === "verified" || resultStatus === "verificationFailed");
  const boundaryRejectable =
    Boolean(work.acceptance?.length) &&
    (approval === "approved" || approval === "expired") &&
    resultStatus === "boundaryViolation";
  if (reviewable || boundaryRejectable) return "waiting";

  if (execution === "starting" || execution === "running") return "working";

  if (
    approval === "completed" ||
    resultStatus === "executed" ||
    resultStatus === "verified" ||
    resultStatus === "userAccepted"
  ) {
    return "done";
  }

  if (
    execution === "failed" ||
    execution === "cancelled" ||
    resultStatus === "verificationFailed" ||
    resultStatus === "boundaryViolation" ||
    resultStatus === "userRejected" ||
    approval === "expired"
  ) {
    return execution === "failed" || resultStatus === "boundaryViolation" ? "failed" : "none";
  }

  return "none";
}

/**
 * Aggregates provable counts for one environment from its live/cached T3 thread shells and any
 * loaded Silan Works, deduplicating delegated Work threads so a task is never counted twice.
 */
export function summarizeSilanEnvironmentFacts(input: {
  readonly now: Date;
  readonly offline?: boolean;
  readonly lastSyncedAt?: string | null;
  readonly threads: ReadonlyArray<SilanHeaderThreadInput>;
  readonly works?: ReadonlyArray<SilanHeaderWorkInput>;
  readonly bots?: ReadonlyArray<Pick<SilanBot, "id" | "lifecycle">>;
  readonly botDecisions?: ReadonlyArray<
    Pick<SilanBotDecision, "id" | "verdict" | "threadId" | "workId">
  >;
  readonly credentialRequests?: ReadonlyArray<SilanCredentialRequestRecord>;
  readonly threadAssignments?: ReadonlyArray<SilanAttentionThreadAssignmentInput>;
  readonly delegatedUnderParentKeys?: ReadonlySet<string>;
}): SilanHeaderFacts {
  const nowMs = input.now.getTime();
  const nowIso = input.now.toISOString();
  const { startMs, endMs } = resolveSilanLocalDayBounds(input.now);
  const workThreadIds = new Set<ThreadId>();
  const decisionWorkIds = new Set<SilanWorkId>();
  const assignmentByThreadId = new Map<ThreadId, SilanAttentionThreadAssignmentInput>();
  for (const assignment of input.threadAssignments ?? []) {
    assignmentByThreadId.set(assignment.threadId, assignment);
  }

  let failedCount = 0;
  let waitingCount = 0;
  let workingCount = 0;
  let selfApprovedTodayCount = 0;
  let completedTodayCount = 0;

  for (const request of input.credentialRequests ?? []) {
    if (request.status !== "pending") continue;
    if (request.expiresAt !== null) {
      const expiresMs = Date.parse(request.expiresAt);
      if (Number.isFinite(expiresMs) && expiresMs <= nowMs) continue;
    }
    waitingCount += 1;
    if (request.origin?.kind === "botThread") {
      workThreadIds.add(request.origin.threadId);
      if (request.origin.workId !== undefined) decisionWorkIds.add(request.origin.workId);
    }
  }

  for (const decision of input.botDecisions ?? []) {
    if (decision.verdict !== "pendingUser") continue;
    waitingCount += 1;
    workThreadIds.add(decision.threadId);
    if (decision.workId !== null) decisionWorkIds.add(decision.workId);
  }

  let hasLiveBots = false;
  for (const bot of input.bots ?? []) {
    if (bot.lifecycle === "proposed") {
      waitingCount += 1;
    } else if (bot.lifecycle === "active" || bot.lifecycle === "paused") {
      hasLiveBots = true;
    }
  }

  const seenWorkIds = new Set<SilanWorkId>();
  for (const work of input.works ?? []) {
    if (seenWorkIds.has(work.id)) continue;
    seenWorkIds.add(work.id);
    if (work.delegation?.threadId) {
      workThreadIds.add(work.delegation.threadId);
    }
    if (
      work.status !== "revoked" &&
      work.approval?.by === "silan" &&
      work.approval.decision === "selfApproved" &&
      isWithinRange(work.approval.at, startMs, endMs)
    ) {
      selfApprovedTodayCount += 1;
    }
    if (decisionWorkIds.has(work.id)) continue;
    const bucket = classifyWorkForHeader(work, nowMs);
    if (bucket === "failed") failedCount += 1;
    else if (bucket === "waiting") waitingCount += 1;
    else if (bucket === "working") workingCount += 1;
    else if (
      bucket === "done" &&
      !isSilanWorkResultConsumed(work) &&
      isWithinRange(work.delegation?.finishedAt ?? work.approval?.at, startMs, endMs)
    ) {
      completedTodayCount += 1;
    }
  }

  for (const thread of input.threads) {
    if (thread.deletedAt !== null || thread.archivedAt !== null) continue;
    if (thread.lineage.relationshipToParent === "subagent") continue;
    if (workThreadIds.has(thread.id)) continue;
    if (input.delegatedUnderParentKeys?.has(`${thread.environmentId}:${thread.id}`)) continue;
    if (effectiveSnoozed(thread, { now: nowIso })) continue;

    const settled =
      thread.settledOverride === "settled" ||
      (thread.settledOverride !== "active" && thread.settledAt !== null);

    const waitingOnPlan =
      !settled &&
      thread.interactionMode === "plan" &&
      thread.hasActionableProposedPlan &&
      !isThreadWorking(thread);
    if (
      thread.hasPendingApprovals ||
      thread.hasPendingUserInput ||
      thread.pendingSubagentRequest != null ||
      waitingOnPlan
    ) {
      waitingCount += 1;
      continue;
    }

    if (isThreadWorking(thread)) {
      workingCount += 1;
      continue;
    }

    if (!settled && hasUnseenRunFailure(thread)) {
      failedCount += 1;
      continue;
    }

    if (
      thread.latestRun?.status === "completed" &&
      !isSilanBotChildThreadConsumed(assignmentByThreadId.get(thread.id)) &&
      isWithinRange(thread.latestRun.completedAt, startMs, endMs)
    ) {
      completedTodayCount += 1;
    }
  }

  return {
    period: resolveSilanDayPeriod(input.now),
    offline: input.offline === true,
    ...(input.lastSyncedAt === undefined ? {} : { lastSyncedAt: input.lastSyncedAt }),
    failedCount,
    waitingCount,
    workingCount,
    selfApprovedTodayCount,
    completedTodayCount,
    ...(input.bots !== undefined && !hasLiveBots ? { noBots: true } : {}),
  };
}
