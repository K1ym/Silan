// @effect-diagnostics globalDate:off -- Now item ordering and local today bounds follow the user's device calendar.
import type { ThreadId } from "@t3tools/contracts";
import type { SilanCredentialRequestRecord } from "@t3tools/contracts/silan/credentials";
import type {
  SilanBot,
  SilanBotDecision,
  SilanBotDecisionId,
  SilanBotDecisionKind,
  SilanBotId,
  SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import type {
  SilanConversationId,
  SilanMemoryId,
  SilanRevision,
} from "@t3tools/contracts/silan/domain";
import type { SilanDelegationAskRule } from "@t3tools/contracts/silan/delegation";
import type { SilanAgendaItem } from "@t3tools/contracts/silan/temporal";
import type {
  SilanWork,
  SilanWorkId,
  SilanWorkPendingReason,
  SilanWorkProgress,
} from "@t3tools/contracts/silan/work";

import { isSilanBotChildThreadConsumed, isSilanWorkResultConsumed } from "./silanAttention.ts";
import type { SilanHeaderThreadInput } from "./silanHeader.ts";
import { isThreadWorking } from "./threadInbox.ts";
import { effectiveSnoozed, hasUnseenRunFailure } from "./threadSettled.ts";

/** Resolved against avatar manifests at render time so asset updates need no logic edits. */
export interface SilanCompanionAvatarInput {
  readonly seed?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly runnerInstanceId?: string | null | undefined;
}

export function formatSilanRunnerName(instanceId: string): string {
  const normalized = instanceId.startsWith("acpRegistry_")
    ? instanceId.slice("acpRegistry_".length)
    : instanceId;
  switch (normalized) {
    case "codex":
      return "Codex";
    case "claude":
    case "claudeAgent":
      return "Claude";
    case "cursor":
      return "Cursor";
    case "opencode":
      return "OpenCode";
    case "antigravity":
      return "Antigravity";
    case "grok":
      return "Grok";
    case "kiro":
      return "Kiro";
    case "pi":
      return "Pi";
    case "devReplay":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- dev runner proper noun
      return "Replay";
    default:
      return normalized.length > 0
        ? normalized[0]!.toUpperCase() + normalized.slice(1)
        : instanceId;
  }
}

export type SilanNowJumpTarget =
  | {
      readonly kind: "conversation";
      readonly conversationId: SilanConversationId;
      readonly threadId?: ThreadId;
    }
  | {
      readonly kind: "thread";
      readonly threadId: ThreadId;
      readonly conversationId?: SilanConversationId;
    };

export type SilanNowDecisionAction =
  | {
      readonly kind: "work";
      readonly action: "approve" | "revoke" | "accept" | "reject";
      readonly labelKind: "allow" | "no" | "accept" | "reject";
      readonly conversationId: SilanConversationId;
      readonly workId: SilanWorkId;
      readonly expectedRevision: SilanRevision;
      readonly attempt?: number;
    }
  | {
      readonly kind: "botDecision";
      readonly decisionId: SilanBotDecisionId;
      readonly decision: "approve" | "deny";
      readonly labelKind: "allow" | "no";
    }
  | {
      readonly kind: "botProposal";
      readonly botId: SilanBotId;
      readonly expectedRevision: SilanRevision;
      readonly accept: boolean;
      readonly labelKind: "allow" | "no";
    };

export interface SilanNowRetryAction {
  readonly conversationId: SilanConversationId;
  readonly workId: SilanWorkId;
  readonly expectedRevision: SilanRevision;
  readonly instanceId: NonNullable<SilanWork["delegation"]>["instanceId"];
  readonly model: string;
}

export type SilanNowWaitFact =
  | { readonly kind: "reasonText"; readonly text: string }
  | {
      readonly kind: "pendingReason";
      readonly reason: SilanWorkPendingReason;
      readonly count?: number;
      readonly askRule?: SilanDelegationAskRule;
    }
  | {
      readonly kind: "boundary";
      readonly paths: ReadonlyArray<string>;
      readonly summary?: string;
    }
  | { readonly kind: "review"; readonly allPassed: boolean }
  | { readonly kind: "clarification"; readonly text?: string }
  | { readonly kind: "botDecisionKind"; readonly decisionKind: SilanBotDecisionKind }
  | { readonly kind: "threadPending"; readonly pendingKind: "approval" | "input" | "plan" }
  | { readonly kind: "category"; readonly writes: boolean };

export interface SilanNowWaitItem {
  readonly key: string;
  readonly recordedAtMs: number;
  readonly title: string;
  readonly actorName: string | null;
  readonly botId?: SilanBotId | null;
  readonly avatar: SilanCompanionAvatarInput | null;
  readonly fact: SilanNowWaitFact;
  readonly primaryAction: SilanNowDecisionAction | null;
  readonly secondaryAction: SilanNowDecisionAction | null;
  readonly jumpTarget: SilanNowJumpTarget | null;
}

export type SilanNowErrorFact =
  | { readonly kind: "detail"; readonly text: string }
  | { readonly kind: "verificationFailed"; readonly criterion?: string }
  | { readonly kind: "needsVerification" }
  | { readonly kind: "boundaryViolation" }
  | { readonly kind: "executionFailed" };

export interface SilanNowErrorItem {
  readonly key: string;
  readonly recordedAtMs: number;
  readonly actorName: string | null;
  readonly botId?: SilanBotId | null;
  readonly taskTitle: string;
  readonly avatar: SilanCompanionAvatarInput | null;
  readonly fact: SilanNowErrorFact;
  readonly jumpTarget: SilanNowJumpTarget | null;
  readonly retryAction: SilanNowRetryAction | null;
}

export type SilanNowWorkFact =
  | {
      readonly kind: "step";
      readonly text: string;
      readonly testsPassed?: number;
      readonly testsTotal?: number;
    }
  | { readonly kind: "tests"; readonly passed: number; readonly total: number }
  | { readonly kind: "files"; readonly count: number }
  | { readonly kind: "runner"; readonly name: string }
  | { readonly kind: "active" };

export interface SilanNowWorkItem {
  readonly key: string;
  readonly startedAtMs: number;
  readonly actorName: string | null;
  readonly botId?: SilanBotId | null;
  readonly taskTitle: string;
  readonly avatar: SilanCompanionAvatarInput;
  readonly fact: SilanNowWorkFact;
  readonly jumpTarget: SilanNowJumpTarget | null;
}

export type SilanNowDoneFact =
  | { readonly kind: "tests"; readonly passed: number; readonly total: number }
  | { readonly kind: "checks"; readonly passed: number; readonly total: number }
  | { readonly kind: "files"; readonly count: number }
  | { readonly kind: "completed" };

export interface SilanNowDoneItem {
  readonly key: string;
  readonly finishedAtMs: number;
  readonly title: string;
  readonly fact: SilanNowDoneFact;
  readonly jumpTarget: SilanNowJumpTarget | null;
}

export interface SilanNowReminderItem {
  readonly key: string;
  readonly memoryId: SilanMemoryId;
  readonly lineageId: SilanMemoryId;
  readonly summary: string;
  readonly nextStep: string | null;
  readonly spaceTitle: string | null;
  readonly dueAt: string | null;
  readonly startAt: string | null;
  readonly allDay: boolean;
  readonly overdue: boolean;
  readonly fired: boolean;
  readonly sortMs: number;
}

export type SilanNowState =
  | { readonly kind: "off"; readonly lastSyncedAt: string | null }
  | { readonly kind: "wait"; readonly items: ReadonlyArray<SilanNowWaitItem> }
  | { readonly kind: "err"; readonly items: ReadonlyArray<SilanNowErrorItem> }
  | { readonly kind: "work"; readonly items: ReadonlyArray<SilanNowWorkItem> }
  | { readonly kind: "reminder"; readonly items: ReadonlyArray<SilanNowReminderItem> }
  | { readonly kind: "done"; readonly item: SilanNowDoneItem }
  | { readonly kind: "idle" };

export type SilanNowThreadInput = SilanHeaderThreadInput & {
  readonly title?: string;
};

export type SilanNowBotInput = Pick<
  SilanBot,
  | "id"
  | "revision"
  | "name"
  | "avatar"
  | "summary"
  | "lifecycle"
  | "proposal"
  | "holds"
  | "updatedAt"
>;

export type SilanNowBotDecisionInput = Pick<
  SilanBotDecision,
  "id" | "botId" | "threadId" | "workId" | "kind" | "prompt" | "verdict" | "reason" | "createdAt"
>;

export type SilanNowThreadAssignmentInput = Pick<
  SilanBotThreadAssignment,
  "threadId" | "botId" | "workId" | "conversationId" | "headline"
> & {
  readonly parentThreadId?: SilanBotThreadAssignment["parentThreadId"] | undefined;
};

function parseMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function localDayBounds(now: Date): { readonly startMs: number; readonly endMs: number } {
  const startMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const endMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  return { startMs, endMs };
}

function resolveWorkWaitFact(work: SilanWork): SilanNowWaitFact {
  const firstReason = work.approval?.pendingReasons?.[0];
  const scope = work.approval?.scope;
  if (firstReason !== undefined) {
    if (firstReason === "userRequested" && work.approval?.reason) {
      return { kind: "reasonText", text: work.approval.reason };
    }
    const count =
      firstReason === "attemptsExceeded"
        ? (scope?.maxAttempts ?? work.budget)
        : firstReason === "minutesExceeded"
          ? (scope?.maxMinutes ?? 60)
          : firstReason === "concurrencyLimit"
            ? (scope?.maxConcurrent ?? 1)
            : undefined;
    return {
      kind: "pendingReason",
      reason: firstReason,
      ...(count === undefined ? {} : { count }),
      ...(work.approval?.matchedAskRule === undefined
        ? {}
        : { askRule: work.approval.matchedAskRule }),
    };
  }
  if (work.approval?.reason) {
    return { kind: "reasonText", text: work.approval.reason };
  }
  return { kind: "category", writes: work.categories.includes("write") };
}

function resolveWorkProgressFact(
  work: SilanWork,
  progress: SilanWorkProgress | undefined,
): SilanNowWorkFact {
  const runningStep = progress?.steps?.find((step) => step.status === "running");
  if (runningStep) {
    return {
      kind: "step",
      text: runningStep.text,
      ...(progress?.tests && progress.tests.total > 0
        ? { testsPassed: progress.tests.passed, testsTotal: progress.tests.total }
        : {}),
    };
  }
  const latestEventText = work.delegation?.events.at(-1)?.text?.trim();
  if (latestEventText) {
    return { kind: "step", text: latestEventText };
  }
  if (progress?.tests && progress.tests.total > 0) {
    return { kind: "tests", passed: progress.tests.passed, total: progress.tests.total };
  }
  if (progress?.files.length) {
    return { kind: "files", count: progress.files.length };
  }
  if (work.delegation) {
    return { kind: "runner", name: formatSilanRunnerName(work.delegation.instanceId) };
  }
  return { kind: "active" };
}

/**
 * Resolves the single environment-scoped `Now` card state.
 * Priority: `off` > `wait` > `err` > `work` > `reminder` > `done` > `idle`.
 * Deduplicates across Bot decisions, Silan Works, and T3 thread shells by `workId` and `threadId`.
 */
export function resolveSilanNowState(input: {
  readonly now: Date;
  readonly offline?: boolean;
  readonly lastSyncedAt?: string | null;
  readonly threads: ReadonlyArray<SilanNowThreadInput>;
  readonly works?: ReadonlyArray<SilanWork>;
  readonly workProgressById?: ReadonlyMap<SilanWorkId, SilanWorkProgress>;
  readonly bots?: ReadonlyArray<SilanNowBotInput>;
  readonly botDecisions?: ReadonlyArray<SilanNowBotDecisionInput>;
  readonly credentialRequests?: ReadonlyArray<SilanCredentialRequestRecord>;
  readonly agendaItems?: ReadonlyArray<SilanAgendaItem>;
  readonly threadAssignments?: ReadonlyArray<SilanNowThreadAssignmentInput>;
  readonly delegatedUnderParentKeys?: ReadonlySet<string>;
  readonly dismissedDoneKeys?: ReadonlySet<string>;
}): SilanNowState {
  if (input.offline) {
    return {
      kind: "off",
      lastSyncedAt: input.lastSyncedAt ?? null,
    };
  }

  const nowMs = input.now.getTime();
  const nowIso = input.now.toISOString();
  const { startMs, endMs } = localDayBounds(input.now);

  const botById = new Map<SilanBotId, SilanNowBotInput>();
  for (const bot of input.bots ?? []) {
    botById.set(bot.id, bot);
  }
  const assignmentByThreadId = new Map<ThreadId, SilanNowThreadAssignmentInput>();
  for (const assignment of input.threadAssignments ?? []) {
    assignmentByThreadId.set(assignment.threadId, assignment);
  }
  const workById = new Map<SilanWorkId, SilanWork>();
  for (const work of input.works ?? []) {
    if (!workById.has(work.id)) {
      workById.set(work.id, work);
    }
  }

  const coveredWorkIds = new Set<SilanWorkId>();
  const coveredThreadIds = new Set<ThreadId>();

  const waitItems: SilanNowWaitItem[] = [];
  const errorItems: SilanNowErrorItem[] = [];
  const workItems: SilanNowWorkItem[] = [];
  const doneItems: SilanNowDoneItem[] = [];

  // 0. Pending credential requests (conversation-originated or bridged from a Bot thread).
  for (const request of input.credentialRequests ?? []) {
    if (request.status !== "pending") continue;
    if (request.expiresAt !== null && parseMs(request.expiresAt) <= nowMs) continue;
    const botOrigin = request.origin?.kind === "botThread" ? request.origin : undefined;
    const assignment =
      botOrigin === undefined ? undefined : assignmentByThreadId.get(botOrigin.threadId);
    const botId = botOrigin?.botId ?? assignment?.botId ?? null;
    const bot = botId === null ? undefined : botById.get(botId);
    const conversationId = request.conversationId ?? assignment?.conversationId ?? undefined;
    if (botOrigin !== undefined) {
      coveredThreadIds.add(botOrigin.threadId);
      if (botOrigin.workId !== undefined) coveredWorkIds.add(botOrigin.workId);
    }

    waitItems.push({
      key: `credential-request:${request.id}`,
      recordedAtMs: parseMs(request.createdAt),
      title: request.label,
      actorName: bot?.name ?? null,
      botId,
      avatar: bot
        ? {
            seed: bot.avatar.seed,
            title: bot.name,
            summary: bot.summary,
          }
        : null,
      fact: { kind: "reasonText", text: request.reason.trim() || request.label },
      primaryAction: null,
      secondaryAction: null,
      jumpTarget:
        conversationId !== undefined
          ? {
              kind: "conversation",
              conversationId,
              ...(botOrigin === undefined ? {} : { threadId: botOrigin.threadId }),
            }
          : botOrigin !== undefined
            ? { kind: "thread", threadId: botOrigin.threadId }
            : null,
    });
  }

  // 1. Pending Bot governance decisions escalated to the user.
  for (const decision of input.botDecisions ?? []) {
    if (decision.verdict !== "pendingUser") continue;
    const bot = botById.get(decision.botId);
    const linkedWork = decision.workId === null ? undefined : workById.get(decision.workId);
    const assignment = assignmentByThreadId.get(decision.threadId);
    const conversationId = linkedWork?.conversationId ?? assignment?.conversationId ?? undefined;
    if (decision.workId !== null) coveredWorkIds.add(decision.workId);
    coveredThreadIds.add(decision.threadId);

    waitItems.push({
      key: `bot-decision:${decision.id}`,
      recordedAtMs: parseMs(decision.createdAt),
      title: decision.prompt,
      actorName: bot?.name ?? null,
      botId: decision.botId,
      avatar: {
        seed: bot?.avatar.seed,
        title: bot?.name ?? decision.prompt,
        summary: bot?.summary,
      },
      fact: decision.reason
        ? { kind: "reasonText", text: decision.reason }
        : { kind: "botDecisionKind", decisionKind: decision.kind },
      primaryAction: {
        kind: "botDecision",
        decisionId: decision.id,
        decision: "approve",
        labelKind: "allow",
      },
      secondaryAction: {
        kind: "botDecision",
        decisionId: decision.id,
        decision: "deny",
        labelKind: "no",
      },
      jumpTarget: {
        kind: "thread",
        threadId: decision.threadId,
        ...(conversationId === undefined ? {} : { conversationId }),
      },
    });
  }

  // 2. Proposed Bot recruitment / creation awaiting user approval.
  for (const bot of input.bots ?? []) {
    if (bot.lifecycle !== "proposed" || bot.proposal === null) continue;
    waitItems.push({
      key: `bot-proposal:${bot.id}`,
      recordedAtMs: parseMs(bot.updatedAt),
      title: `${bot.name} · ${bot.summary}`,
      actorName: bot.name,
      botId: bot.id,
      avatar: {
        seed: bot.avatar.seed,
        title: bot.name,
        summary: bot.summary,
      },
      fact: { kind: "reasonText", text: bot.proposal.rationale },
      primaryAction: {
        kind: "botProposal",
        botId: bot.id,
        expectedRevision: bot.revision,
        accept: true,
        labelKind: "allow",
      },
      secondaryAction: {
        kind: "botProposal",
        botId: bot.id,
        expectedRevision: bot.revision,
        accept: false,
        labelKind: "no",
      },
      jumpTarget: bot.proposal.sourceConversationId
        ? { kind: "conversation", conversationId: bot.proposal.sourceConversationId }
        : null,
    });
  }

  // 3. Silan Works across loaded conversations (deduplicated by work.id).
  for (const work of workById.values()) {
    if (work.delegation?.threadId) {
      coveredThreadIds.add(work.delegation.threadId);
    }
    if (coveredWorkIds.has(work.id)) continue;

    const expired = work.status === "proposed" && parseMs(work.expiresAt) <= nowMs;
    const approval = expired ? "expired" : work.status;
    if (approval === "revoked") continue;

    const bot = work.botId === undefined ? undefined : botById.get(work.botId);
    const runnerInstanceId =
      work.delegation?.instanceId ?? work.approval?.selectedInstanceId ?? undefined;
    const actorName =
      bot?.name ??
      (runnerInstanceId === undefined ? null : formatSilanRunnerName(runnerInstanceId));
    const hasCompanion = bot !== undefined || runnerInstanceId !== undefined;
    const avatar: SilanCompanionAvatarInput = {
      seed: bot?.avatar.seed,
      title: bot?.name ?? work.title,
      summary: bot?.summary ?? work.goal,
      runnerInstanceId,
    };

    const execution = work.delegation?.status;
    const result = work.delegation?.result;
    const resultStatus = result?.status === "awaitingVerification" ? "executed" : result?.status;
    const reviewable =
      (approval === "approved" || approval === "expired") &&
      (resultStatus === "verified" || resultStatus === "verificationFailed");
    const boundaryRejectable =
      Boolean(work.acceptance?.length) &&
      (approval === "approved" || approval === "expired") &&
      resultStatus === "boundaryViolation";
    const resultChanged = Boolean(
      result?.verification?.criteria.some(
        (criterion) => criterion.status === "fail" && criterion.reason === "resultChanged",
      ),
    );
    const canAccept = reviewable && !resultChanged;
    const canReject = reviewable || boundaryRejectable;

    const conversationJump: SilanNowJumpTarget = {
      kind: "conversation",
      conversationId: work.conversationId,
      ...(work.delegation?.threadId === undefined ? {} : { threadId: work.delegation.threadId }),
    };

    if (approval === "proposed") {
      waitItems.push({
        key: `work:${work.id}`,
        recordedAtMs: parseMs(work.approval?.at ?? work.expiresAt),
        title: work.title,
        actorName,
        avatar: hasCompanion ? avatar : null,
        fact: resolveWorkWaitFact(work),
        primaryAction: {
          kind: "work",
          action: "approve",
          labelKind: "allow",
          conversationId: work.conversationId,
          workId: work.id,
          expectedRevision: work.revision,
        },
        secondaryAction: {
          kind: "work",
          action: "revoke",
          labelKind: "no",
          conversationId: work.conversationId,
          workId: work.id,
          expectedRevision: work.revision,
        },
        jumpTarget: conversationJump,
      });
      continue;
    }

    if (resultStatus === "boundaryViolation") {
      waitItems.push({
        key: `work:${work.id}`,
        recordedAtMs: parseMs(work.approval?.boundary?.at ?? work.delegation?.finishedAt),
        title: work.title,
        actorName,
        avatar,
        fact: {
          kind: "boundary",
          paths: work.approval?.boundary?.writes ?? [],
          ...(work.approval?.boundary?.summary === undefined
            ? {}
            : { summary: work.approval.boundary.summary }),
        },
        primaryAction: null,
        secondaryAction:
          canReject && work.delegation
            ? {
                kind: "work",
                action: "reject",
                labelKind: "reject",
                conversationId: work.conversationId,
                workId: work.id,
                expectedRevision: work.revision,
                attempt: work.delegation.attempt,
              }
            : null,
        jumpTarget: conversationJump,
      });
      continue;
    }

    if (canAccept || canReject) {
      waitItems.push({
        key: `work:${work.id}`,
        recordedAtMs: parseMs(work.delegation?.finishedAt ?? work.approval?.at),
        title: work.title,
        actorName,
        avatar,
        fact: { kind: "review", allPassed: resultStatus === "verified" },
        primaryAction:
          canAccept && work.delegation
            ? {
                kind: "work",
                action: "accept",
                labelKind: "accept",
                conversationId: work.conversationId,
                workId: work.id,
                expectedRevision: work.revision,
                attempt: work.delegation.attempt,
              }
            : null,
        secondaryAction:
          canReject && work.delegation
            ? {
                kind: "work",
                action: "reject",
                labelKind: "reject",
                conversationId: work.conversationId,
                workId: work.id,
                expectedRevision: work.revision,
                attempt: work.delegation.attempt,
              }
            : null,
        jumpTarget: conversationJump,
      });
      continue;
    }

    if (execution === "clarification") {
      const latestClarification = work.delegation?.events.at(-1)?.text?.trim();
      waitItems.push({
        key: `work:${work.id}`,
        recordedAtMs: parseMs(work.delegation?.events.at(-1)?.at ?? work.delegation?.requestedAt),
        title: work.title,
        actorName,
        avatar,
        fact: {
          kind: "clarification",
          ...(latestClarification ? { text: latestClarification } : {}),
        },
        primaryAction: null,
        secondaryAction: null,
        jumpTarget: work.delegation?.threadId
          ? {
              kind: "thread",
              threadId: work.delegation.threadId,
              conversationId: work.conversationId,
            }
          : conversationJump,
      });
      continue;
    }

    if (execution === "starting" || execution === "running") {
      const progress = input.workProgressById?.get(work.id) ?? work.delegation?.progress;
      workItems.push({
        key: `work:${work.id}`,
        startedAtMs: parseMs(
          work.delegation?.startedAt ?? work.delegation?.requestedAt ?? work.approval?.at,
        ),
        actorName,
        botId: bot?.id ?? null,
        taskTitle: work.title,
        avatar,
        fact: resolveWorkProgressFact(work, progress),
        jumpTarget: conversationJump,
      });
      continue;
    }

    if (
      execution === "failed" ||
      execution === "needsVerification" ||
      resultStatus === "verificationFailed"
    ) {
      const failedCriterion = result?.verification?.criteria.find(
        (criterion) => criterion.status === "fail",
      );
      const latestErrorText = work.delegation?.events.at(-1)?.text?.trim();
      const fact: SilanNowErrorFact =
        execution === "needsVerification"
          ? { kind: "needsVerification" }
          : resultStatus === "verificationFailed"
            ? {
                kind: "verificationFailed",
                ...(failedCriterion ? { criterion: failedCriterion.description } : {}),
              }
            : latestErrorText
              ? { kind: "detail", text: latestErrorText }
              : { kind: "executionFailed" };

      const canRetry =
        approval === "approved" &&
        !expired &&
        execution === "failed" &&
        work.delegation !== undefined;
      errorItems.push({
        key: `work:${work.id}`,
        recordedAtMs: parseMs(
          work.delegation?.finishedAt ??
            work.delegation?.events.at(-1)?.at ??
            work.delegation?.requestedAt,
        ),
        actorName,
        botId: bot?.id ?? null,
        taskTitle: work.title,
        avatar,
        fact,
        jumpTarget: work.delegation?.threadId
          ? {
              kind: "thread",
              threadId: work.delegation.threadId,
              conversationId: work.conversationId,
            }
          : conversationJump,
        retryAction:
          canRetry && work.delegation
            ? {
                conversationId: work.conversationId,
                workId: work.id,
                expectedRevision: work.revision,
                instanceId: work.delegation.instanceId,
                model: work.delegation.model,
              }
            : null,
      });
      continue;
    }

    if (
      (approval === "completed" ||
        resultStatus === "executed" ||
        resultStatus === "verified" ||
        resultStatus === "userAccepted") &&
      !isSilanWorkResultConsumed(work)
    ) {
      const finishedAtMs = parseMs(work.delegation?.finishedAt ?? work.approval?.at);
      const doneKey = `work-done:${work.id}:${work.revision}`;
      if (
        finishedAtMs >= startMs &&
        finishedAtMs < endMs &&
        !input.dismissedDoneKeys?.has(doneKey)
      ) {
        const progress = input.workProgressById?.get(work.id) ?? work.delegation?.progress;
        const criteria = result?.verification?.criteria;
        const filesCount = result?.files.length ?? progress?.files.length ?? 0;
        const fact: SilanNowDoneFact =
          progress?.tests && progress.tests.total > 0 && progress.tests.failed === 0
            ? { kind: "tests", passed: progress.tests.passed, total: progress.tests.total }
            : criteria && criteria.length > 0
              ? {
                  kind: "checks",
                  passed: criteria.filter((item) => item.status === "pass").length,
                  total: criteria.length,
                }
              : filesCount > 0
                ? { kind: "files", count: filesCount }
                : { kind: "completed" };
        doneItems.push({
          key: doneKey,
          finishedAtMs,
          title: work.title,
          fact,
          jumpTarget: conversationJump,
        });
      }
    }
  }

  // 4. Standalone T3 threads not already covered by a Bot decision or Silan Work.
  for (const thread of input.threads) {
    if (thread.deletedAt !== null || thread.archivedAt !== null) continue;
    if (thread.lineage.relationshipToParent === "subagent") continue;
    if (coveredThreadIds.has(thread.id)) continue;
    if (input.delegatedUnderParentKeys?.has(`${thread.environmentId}:${thread.id}`)) continue;
    if (effectiveSnoozed(thread, { now: nowIso })) continue;

    const assignment = assignmentByThreadId.get(thread.id);
    const bot = assignment ? botById.get(assignment.botId) : undefined;
    const title = (assignment?.headline ?? thread.title ?? "").trim();
    if (!title) continue;

    const avatar: SilanCompanionAvatarInput = {
      seed: bot?.avatar.seed,
      title: bot?.name ?? title,
      summary: bot?.summary,
      runnerInstanceId: bot ? undefined : "codex",
    };
    const jumpTarget: SilanNowJumpTarget = {
      kind: "thread",
      threadId: thread.id,
      ...(assignment?.conversationId ? { conversationId: assignment.conversationId } : {}),
    };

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
      const pendingKind = waitingOnPlan
        ? "plan"
        : thread.hasPendingUserInput
          ? "input"
          : "approval";
      waitItems.push({
        key: `thread:${thread.id}`,
        recordedAtMs: parseMs(thread.pendingUserInputAt ?? thread.latestUserMessageAt),
        title,
        actorName: bot?.name ?? null,
        botId: bot?.id ?? null,
        avatar,
        fact: { kind: "threadPending", pendingKind },
        primaryAction: null,
        secondaryAction: null,
        jumpTarget,
      });
      continue;
    }

    if (isThreadWorking(thread)) {
      workItems.push({
        key: `thread:${thread.id}`,
        startedAtMs: parseMs(thread.latestRun?.startedAt ?? thread.latestUserMessageAt),
        actorName: bot?.name ?? null,
        botId: bot?.id ?? null,
        taskTitle: title,
        avatar,
        fact: { kind: "active" },
        jumpTarget,
      });
      continue;
    }

    if (!settled && hasUnseenRunFailure(thread)) {
      errorItems.push({
        key: `thread:${thread.id}`,
        recordedAtMs: parseMs(thread.latestRun?.completedAt ?? thread.latestUserMessageAt),
        actorName: bot?.name ?? null,
        botId: bot?.id ?? null,
        taskTitle: title,
        avatar,
        fact: { kind: "executionFailed" },
        jumpTarget,
        retryAction: null,
      });
      continue;
    }

    if (thread.latestRun?.status === "completed" && !isSilanBotChildThreadConsumed(assignment)) {
      const completedAtMs = parseMs(thread.latestRun.completedAt);
      const doneKey = `thread-done:${thread.id}:${thread.latestRun.completedAt ?? ""}`;
      if (
        completedAtMs >= startMs &&
        completedAtMs < endMs &&
        !input.dismissedDoneKeys?.has(doneKey)
      ) {
        doneItems.push({
          key: doneKey,
          finishedAtMs: completedAtMs,
          title,
          fact: { kind: "completed" },
          jumpTarget,
        });
      }
    }
  }

  if (waitItems.length > 0) {
    waitItems.sort((left, right) => right.recordedAtMs - left.recordedAtMs);
    return { kind: "wait", items: waitItems };
  }

  if (errorItems.length > 0) {
    errorItems.sort((left, right) => right.recordedAtMs - left.recordedAtMs);
    return { kind: "err", items: errorItems };
  }

  if (workItems.length > 0) {
    workItems.sort((left, right) => right.startedAtMs - left.startedAtMs);
    return { kind: "work", items: workItems };
  }

  const reminderItems: SilanNowReminderItem[] = [];
  for (const agendaItem of input.agendaItems ?? []) {
    const { entry, temporal, spaceTitle } = agendaItem;
    if (temporal.timeStatus !== "todo" && temporal.timeStatus !== "in_progress") continue;
    const refIso = temporal.dueAt ?? temporal.endAt ?? temporal.startAt;
    const refMs = parseMs(refIso);
    const derivedOverdue = temporal.overdue || (refMs > 0 && refMs < nowMs);
    const fired = temporal.reminderState === "fired";
    if (!fired && !(derivedOverdue && temporal.reminderState !== "snoozed")) continue;
    const sortMs = parseMs(temporal.lastFiredAt ?? temporal.sortAt ?? temporal.updatedAt) || nowMs;
    reminderItems.push({
      key: `reminder:${temporal.lineageId}`,
      memoryId: entry.id,
      lineageId: temporal.lineageId,
      summary: entry.summary,
      nextStep: temporal.nextStep,
      spaceTitle: spaceTitle ?? null,
      dueAt: temporal.dueAt,
      startAt: temporal.startAt,
      allDay: temporal.allDay,
      overdue: derivedOverdue,
      fired,
      sortMs,
    });
  }

  if (reminderItems.length > 0) {
    reminderItems.sort((left, right) => {
      if (left.fired !== right.fired) return left.fired ? -1 : 1;
      return left.sortMs - right.sortMs;
    });
    return { kind: "reminder", items: reminderItems };
  }

  if (doneItems.length > 0) {
    doneItems.sort((left, right) => right.finishedAtMs - left.finishedAtMs);
    return { kind: "done", item: doneItems[0]! };
  }

  return { kind: "idle" };
}

export function resolveSilanNowFeaturedBotId(nowState: SilanNowState): SilanBotId | null {
  switch (nowState.kind) {
    case "wait":
      return nowState.items[0]?.botId ?? null;
    case "err":
      return nowState.items[0]?.botId ?? null;
    case "work":
      return nowState.items[0]?.botId ?? null;
    default:
      return null;
  }
}
