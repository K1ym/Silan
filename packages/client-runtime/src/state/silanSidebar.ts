// @effect-diagnostics globalDate:off -- Sidebar freshness and temporary bot retirement follow the user's device clock.
import type { ProjectId, ThreadId } from "@t3tools/contracts";
import {
  silanBotRunnerInstanceId,
  type SilanBot,
  type SilanBotCategory,
  type SilanBotCategoryId,
  type SilanBotDecision,
  type SilanBotGroup,
  type SilanBotGroupId,
  type SilanBotHoldReason,
  type SilanBotId,
  type SilanBotRosterEntry,
  type SilanBotThreadAssignment,
  type SilanProjectGovernanceSummary,
} from "@t3tools/contracts/silan/bots";
import type { SilanConversationId, SilanRevision } from "@t3tools/contracts/silan/domain";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";

import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import { formatSilanRunnerName, type SilanCompanionAvatarInput } from "./silanNow.ts";
import { isThreadWorking } from "./threadInbox.ts";
import { effectiveSnoozed, hasUnseenRunFailure } from "./threadSettled.ts";

export type SilanSidebarRingState = "idle" | "think" | "work" | "wait" | "err";

const RING_PRIORITY: Readonly<Record<SilanSidebarRingState, number>> = {
  idle: 0,
  think: 1,
  work: 2,
  err: 3,
  wait: 4,
};

function pickMostUrgentSilanRingState(
  states: Iterable<SilanSidebarRingState>,
): SilanSidebarRingState {
  let current: SilanSidebarRingState = "idle";
  for (const state of states) {
    if (RING_PRIORITY[state] > RING_PRIORITY[current]) {
      current = state;
      if (current === "wait") return current;
    }
  }
  return current;
}

export function extractSilanProjectMonogram(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) return "?";
  return Array.from(trimmed)[0] ?? "?";
}

export type SilanSidebarProjectInput = Pick<
  EnvironmentProject,
  "id" | "environmentId" | "title" | "workspaceRoot" | "createdAt" | "updatedAt"
> & {
  readonly pinnedAt?: string | null | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly isScratch?: true | undefined;
};

export type SilanSidebarThreadInput = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "projectId"
  | "title"
  | "providerInstanceId"
  | "deletedAt"
  | "archivedAt"
  | "settledAt"
  | "settledOverride"
  | "snoozedAt"
  | "snoozedUntil"
  | "lineage"
  | "interactionMode"
  | "hasActionableProposedPlan"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "latestRun"
  | "runtime"
  | "updatedAt"
>;

export type SilanSidebarProjectChildActor =
  | {
      readonly kind: "bot";
      readonly botId: SilanBotId;
      readonly name: string;
      readonly avatar: SilanCompanionAvatarInput;
    }
  | {
      readonly kind: "work";
      readonly avatar: SilanCompanionAvatarInput;
      readonly runnerLabel: string | null;
    }
  | {
      readonly kind: "you";
      readonly runnerLabel: string;
    };

export type SilanSidebarProjectChildJump =
  | {
      readonly kind: "thread";
      readonly threadId: ThreadId;
      readonly conversationId?: SilanConversationId;
    }
  | {
      readonly kind: "conversation";
      readonly conversationId: SilanConversationId;
    }
  | {
      readonly kind: "bot";
      readonly botId: SilanBotId;
    };

export interface SilanSidebarProjectChild {
  readonly key: string;
  readonly title: string;
  readonly ringState: SilanSidebarRingState;
  readonly actor: SilanSidebarProjectChildActor;
  readonly jump: SilanSidebarProjectChildJump;
  readonly sortAtMs: number;
}

export interface SilanSidebarProjectRow {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly monogram: string;
  readonly pinned: boolean;
  readonly ringState: SilanSidebarRingState;
  readonly leadBot: {
    readonly id: SilanBotId;
    readonly name: string;
    readonly avatar: SilanCompanionAvatarInput;
  } | null;
  readonly waitingCount: number;
  readonly failedCount: number;
  readonly workingCount: number;
  readonly totalCount: number;
  readonly activeChildren: ReadonlyArray<SilanSidebarProjectChild>;
}

function parseMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function classifyWorkState(
  work: SilanWork,
  nowMs: number,
): SilanSidebarRingState | "done" | "none" {
  const expired = work.status === "proposed" && Date.parse(work.expiresAt) <= nowMs;
  const approval = expired ? "expired" : work.status;
  if (approval === "revoked") return "none";

  const execution = work.delegation?.status;
  const resultStatus =
    work.delegation?.result?.status === "awaitingVerification"
      ? "executed"
      : work.delegation?.result?.status;

  if (approval === "proposed") return "wait";
  if (execution === "clarification") return "wait";

  const reviewable =
    (approval === "approved" || approval === "expired") &&
    (resultStatus === "verified" || resultStatus === "verificationFailed");
  const boundaryRejectable =
    Boolean(work.acceptance?.length) &&
    (approval === "approved" || approval === "expired") &&
    resultStatus === "boundaryViolation";
  if (reviewable || boundaryRejectable) return "wait";

  if (execution === "starting") return "think";
  if (execution === "running") return "work";

  if (
    approval === "completed" ||
    resultStatus === "executed" ||
    resultStatus === "verified" ||
    resultStatus === "userAccepted"
  ) {
    return "done";
  }

  if (execution === "failed" || resultStatus === "boundaryViolation") {
    return "err";
  }

  return "none";
}

function makeBotAvatarInput(
  bot: Pick<SilanBot, "avatar" | "name" | "summary" | "defaultRunner">,
): SilanCompanionAvatarInput {
  const runnerInstanceId = silanBotRunnerInstanceId(bot.defaultRunner);
  return {
    seed: bot.avatar.seed,
    title: bot.name,
    summary: bot.summary,
    ...(runnerInstanceId === undefined ? {} : { runnerInstanceId }),
  };
}

export function resolveSilanSidebarProjects(input: {
  readonly now: Date;
  readonly offline?: boolean;
  readonly projects: ReadonlyArray<SilanSidebarProjectInput>;
  readonly threads: ReadonlyArray<SilanSidebarThreadInput>;
  readonly works?: ReadonlyArray<SilanWork>;
  readonly bots?: ReadonlyArray<SilanBotRosterEntry>;
  readonly botDecisions?: ReadonlyArray<SilanBotDecision>;
  readonly projectGovernance?: ReadonlyArray<SilanProjectGovernanceSummary>;
  readonly threadAssignments?: ReadonlyArray<SilanBotThreadAssignment>;
  readonly delegatedUnderParentKeys?: ReadonlySet<string>;
}): ReadonlyArray<SilanSidebarProjectRow> {
  const nowMs = input.now.getTime();
  const nowIso = input.now.toISOString();
  const offline = input.offline === true;

  const visibleProjects = input.projects.filter(
    (project) =>
      !project.archivedAt &&
      project.isScratch !== true &&
      !project.id.startsWith("silan-group-discuss:") &&
      !project.id.startsWith("silan-work:"),
  );
  if (visibleProjects.length === 0) return [];

  const botById = new Map<SilanBotId, SilanBotRosterEntry>();
  for (const bot of input.bots ?? []) {
    if (bot.lifecycle !== "archived") {
      botById.set(bot.id, bot);
    }
  }

  const governanceByProject = new Map<ProjectId, SilanProjectGovernanceSummary>();
  for (const gov of input.projectGovernance ?? []) {
    governanceByProject.set(gov.projectId, gov);
  }

  const leadAssignmentByThread = new Map<ThreadId, SilanBotThreadAssignment>();
  for (const assignment of input.threadAssignments ?? []) {
    const existing = leadAssignmentByThread.get(assignment.threadId);
    if (!existing || (existing.roleInTask !== "lead" && assignment.roleInTask === "lead")) {
      leadAssignmentByThread.set(assignment.threadId, assignment);
    }
  }

  const pendingDecisionByThread = new Map<ThreadId, SilanBotDecision>();
  for (const decision of input.botDecisions ?? []) {
    if (decision.verdict === "pendingUser") {
      pendingDecisionByThread.set(decision.threadId, decision);
    }
  }

  const workByThread = new Map<ThreadId, SilanWork>();
  const seenWorkIds = new Set<SilanWorkId>();
  for (const work of input.works ?? []) {
    if (seenWorkIds.has(work.id)) continue;
    seenWorkIds.add(work.id);
    if (work.delegation?.threadId) {
      workByThread.set(work.delegation.threadId, work);
    }
  }

  const threadsByProject = new Map<ProjectId, SilanSidebarThreadInput[]>();
  for (const thread of input.threads) {
    if (thread.deletedAt !== null || thread.archivedAt !== null) continue;
    if (thread.lineage.relationshipToParent === "subagent") continue;
    if (input.delegatedUnderParentKeys?.has(`${thread.environmentId}:${thread.id}`)) continue;
    const bucket = threadsByProject.get(thread.projectId);
    if (bucket) bucket.push(thread);
    else threadsByProject.set(thread.projectId, [thread]);
  }

  const sortedProjects = [...visibleProjects].sort((left, right) => {
    const leftPinned = Boolean(left.pinnedAt);
    const rightPinned = Boolean(right.pinnedAt);
    if (leftPinned !== rightPinned) return leftPinned ? -1 : 1;
    if (leftPinned && rightPinned && left.pinnedAt !== right.pinnedAt) {
      return (right.pinnedAt ?? "").localeCompare(left.pinnedAt ?? "");
    }
    const updatedCmp = right.updatedAt.localeCompare(left.updatedAt);
    if (updatedCmp !== 0) return updatedCmp;
    return left.title.localeCompare(right.title);
  });

  return sortedProjects.map((project): SilanSidebarProjectRow => {
    const gov = governanceByProject.get(project.id);
    const leadBotRecord = gov?.lead.kind === "bot" ? botById.get(gov.lead.botId) : undefined;
    const leadBot = leadBotRecord
      ? {
          id: leadBotRecord.id,
          name: leadBotRecord.name,
          avatar: makeBotAvatarInput(leadBotRecord),
        }
      : null;

    const projectThreads = threadsByProject.get(project.id) ?? [];
    const coveredThreadIds = new Set<ThreadId>();
    const activeChildren: SilanSidebarProjectChild[] = [];
    let waitingCount = 0;
    let failedCount = 0;
    let workingCount = 0;
    let totalCount = 0;

    for (const thread of projectThreads) {
      coveredThreadIds.add(thread.id);
      if (effectiveSnoozed(thread, { now: nowIso })) continue;
      totalCount += 1;

      const decision = pendingDecisionByThread.get(thread.id);
      const linkedWork = workByThread.get(thread.id);
      const assignment = leadAssignmentByThread.get(thread.id);
      const assignedBot = decision
        ? botById.get(decision.botId)
        : assignment
          ? botById.get(assignment.botId)
          : undefined;

      const settled =
        thread.settledOverride === "settled" ||
        (thread.settledOverride !== "active" && thread.settledAt !== null);

      const waitingOnPlan =
        !settled &&
        thread.interactionMode === "plan" &&
        thread.hasActionableProposedPlan &&
        !isThreadWorking(thread);

      const workState = linkedWork ? classifyWorkState(linkedWork, nowMs) : "none";

      let rawState: SilanSidebarRingState = "idle";
      if (
        decision !== undefined ||
        workState === "wait" ||
        thread.hasPendingApprovals ||
        thread.hasPendingUserInput ||
        thread.pendingSubagentRequest != null ||
        waitingOnPlan
      ) {
        rawState = "wait";
      } else if (workState === "err" || (!settled && hasUnseenRunFailure(thread))) {
        rawState = "err";
      } else if (workState === "work" || workState === "think" || isThreadWorking(thread)) {
        const rtStatus = thread.runtime?.status;
        rawState =
          workState === "think" ||
          rtStatus === "preparing" ||
          rtStatus === "queued" ||
          rtStatus === "starting"
            ? "think"
            : "work";
      }

      if (rawState === "idle") continue;

      if (rawState === "wait") waitingCount += 1;
      else if (rawState === "err") failedCount += 1;
      else workingCount += 1;

      const title = (
        assignment?.headline ??
        linkedWork?.title ??
        thread.title ??
        decision?.prompt ??
        ""
      ).trim();
      if (!title) continue;

      const actor: SilanSidebarProjectChildActor = assignedBot
        ? {
            kind: "bot",
            botId: assignedBot.id,
            name: assignedBot.name,
            avatar: makeBotAvatarInput(assignedBot),
          }
        : linkedWork
          ? {
              kind: "work",
              avatar: {
                title: linkedWork.title,
                summary: linkedWork.goal,
                runnerInstanceId: linkedWork.delegation?.instanceId ?? thread.providerInstanceId,
              },
              runnerLabel: formatSilanRunnerName(
                linkedWork.delegation?.instanceId ?? thread.providerInstanceId,
              ),
            }
          : {
              kind: "you",
              runnerLabel: formatSilanRunnerName(thread.providerInstanceId),
            };

      activeChildren.push({
        key: `thread:${thread.id}`,
        title,
        ringState: offline ? "idle" : rawState,
        actor,
        jump: {
          kind: "thread",
          threadId: thread.id,
          ...(assignment?.conversationId
            ? { conversationId: assignment.conversationId }
            : linkedWork
              ? { conversationId: linkedWork.conversationId }
              : {}),
        },
        sortAtMs: parseMs(thread.updatedAt),
      });
    }

    // Include live Bot activities in this project whose thread shell hasn't materialized yet.
    for (const bot of botById.values()) {
      if (bot.activity.projectId !== project.id) continue;
      if (bot.activity.threadId && coveredThreadIds.has(bot.activity.threadId)) continue;
      const actState = bot.activity.state;
      if (actState === "idle") continue;

      const rawState: SilanSidebarRingState =
        actState === "needsYou"
          ? "wait"
          : actState === "failed"
            ? "err"
            : actState === "thinking"
              ? "think"
              : "work";

      totalCount += 1;
      if (rawState === "wait") waitingCount += 1;
      else if (rawState === "err") failedCount += 1;
      else workingCount += 1;

      activeChildren.push({
        key: `bot-activity:${bot.id}`,
        title: (bot.activity.headline ?? bot.summary).trim(),
        ringState: offline ? "idle" : rawState,
        actor: {
          kind: "bot",
          botId: bot.id,
          name: bot.name,
          avatar: makeBotAvatarInput(bot),
        },
        jump: bot.activity.threadId
          ? { kind: "thread", threadId: bot.activity.threadId }
          : { kind: "bot", botId: bot.id },
        sortAtMs: parseMs(bot.activity.startedAt ?? bot.updatedAt),
      });
    }

    activeChildren.sort((left, right) => {
      const prioDiff = RING_PRIORITY[right.ringState] - RING_PRIORITY[left.ringState];
      if (prioDiff !== 0) return prioDiff;
      return right.sortAtMs - left.sortAtMs;
    });

    const ringState = offline
      ? "idle"
      : pickMostUrgentSilanRingState(activeChildren.map((child) => child.ringState));

    return {
      id: project.id,
      title: project.title,
      workspaceRoot: project.workspaceRoot,
      monogram: extractSilanProjectMonogram(project.title),
      pinned: Boolean(project.pinnedAt),
      ringState,
      leadBot,
      waitingCount,
      failedCount,
      workingCount,
      totalCount,
      activeChildren,
    };
  });
}

export type SilanSidebarBotSubtitle =
  | {
      readonly kind: "activity";
      readonly tone: "muted" | "ochre" | "brick";
      readonly headline: string;
      readonly projectTitle: string | null;
    }
  | {
      readonly kind: "hold";
      readonly reason: SilanBotHoldReason;
      readonly detail: string | null;
    }
  | {
      readonly kind: "temporaryOrigin";
      readonly text: string | null;
      readonly source: SilanBot["source"];
      readonly retiringSoon: boolean;
    };

export interface SilanSidebarBotRow {
  readonly id: SilanBotId;
  readonly revision: SilanRevision;
  readonly name: string;
  readonly summary: string;
  readonly tenancy: SilanBot["tenancy"];
  readonly lifecycle: "active" | "paused";
  readonly pinned: boolean;
  readonly sortOrder: number;
  readonly categoryId: SilanBotCategoryId | null;
  readonly runnerLabel: string;
  readonly avatar: SilanCompanionAvatarInput;
  readonly ringState: SilanSidebarRingState;
  readonly isBusy: boolean;
  readonly subtitle: SilanSidebarBotSubtitle | null;
}

export type SilanGroupAvatarSlot =
  | { readonly kind: "silan" }
  | {
      readonly kind: "bot";
      readonly botId: SilanBotId;
      readonly name: string;
      readonly avatar: SilanCompanionAvatarInput;
    };

export type SilanSidebarGroupSubtitle =
  | {
      readonly kind: "activity";
      readonly tone: "muted" | "ochre" | "brick";
      readonly headline: string;
    }
  | {
      readonly kind: "leadSummary";
      readonly leadKind: "silan" | "bot";
      readonly leadBotName: string | null;
      readonly memberCount: number;
      readonly goal: string | null;
    };

export interface SilanSidebarGroupRow {
  readonly id: SilanBotGroupId;
  readonly revision: SilanRevision;
  readonly title: string;
  readonly goal: string | null;
  readonly conversationId: SilanConversationId | null;
  readonly frontAvatar: SilanGroupAvatarSlot;
  readonly backAvatar: SilanGroupAvatarSlot;
  readonly ringState: SilanSidebarRingState;
  readonly runningBotIds: ReadonlyArray<SilanBotId>;
  readonly subtitle: SilanSidebarGroupSubtitle;
}

export type SilanSidebarHelpingItem =
  | { readonly kind: "temporaryBot"; readonly bot: SilanSidebarBotRow }
  | { readonly kind: "group"; readonly group: SilanSidebarGroupRow };

export interface SilanSidebarCategorySection {
  readonly id: SilanBotCategoryId | null;
  readonly revision: SilanRevision | null;
  readonly name: string | null;
  readonly sortOrder: number;
  readonly collapsed: boolean;
  readonly bots: ReadonlyArray<SilanSidebarBotRow>;
}

export interface SilanSidebarBotSections {
  readonly hasAnyRosterItems: boolean;
  readonly showSearchToggle: boolean;
  readonly searchActive: boolean;
  readonly searchEmpty: boolean;
  readonly helpingOut: {
    readonly collapsed: boolean;
    readonly items: ReadonlyArray<SilanSidebarHelpingItem>;
  } | null;
  readonly categories: ReadonlyArray<SilanSidebarCategorySection>;
  readonly railBusyBots: ReadonlyArray<SilanSidebarBotRow>;
}

const SEARCH_TOGGLE_MIN_COUNT = 6;

function resolveBotRingState(
  bot: SilanBotRosterEntry,
  pendingDecisionByBot: ReadonlyMap<SilanBotId, SilanBotDecision>,
  offline: boolean,
): SilanSidebarRingState {
  if (offline) return "idle";
  if (pendingDecisionByBot.has(bot.id) || bot.activity.state === "needsYou") return "wait";
  if (bot.activity.state === "failed") return "err";
  if (bot.activity.state === "working") return "work";
  if (bot.activity.state === "thinking") return "think";
  return "idle";
}

function buildBotRow(
  bot: SilanBotRosterEntry,
  pendingDecisionByBot: ReadonlyMap<SilanBotId, SilanBotDecision>,
  projectTitleById: ReadonlyMap<ProjectId, string>,
  offline: boolean,
): SilanSidebarBotRow {
  const ringState = resolveBotRingState(bot, pendingDecisionByBot, offline);
  const rawBusy =
    bot.activity.state === "working" ||
    bot.activity.state === "thinking" ||
    bot.activity.state === "needsYou";
  const decision = pendingDecisionByBot.get(bot.id);
  const projectTitle =
    bot.activity.projectTitle ??
    (bot.activity.projectId ? (projectTitleById.get(bot.activity.projectId) ?? null) : null);

  let subtitle: SilanSidebarBotSubtitle | null = null;
  if (!offline && ringState !== "idle") {
    const headline = (decision?.prompt ?? bot.activity.headline ?? bot.summary).trim();
    subtitle = {
      kind: "activity",
      tone: ringState === "wait" ? "ochre" : ringState === "err" ? "brick" : "muted",
      headline,
      projectTitle: ringState === "work" || ringState === "think" ? projectTitle : null,
    };
  } else if (bot.lifecycle === "paused" || bot.holds.length > 0) {
    const topHold = bot.holds[0];
    subtitle = {
      kind: "hold",
      reason: topHold?.reason ?? "manual",
      detail: topHold?.detail ?? null,
    };
  } else if (bot.tenancy === "temporary") {
    subtitle = {
      kind: "temporaryOrigin",
      text: bot.originText,
      source: bot.source,
      retiringSoon: bot.leaveAt !== null,
    };
  }

  return {
    id: bot.id,
    revision: bot.revision,
    name: bot.name,
    summary: bot.summary,
    tenancy: bot.tenancy,
    lifecycle: bot.lifecycle === "paused" ? "paused" : "active",
    pinned: bot.pinnedAt !== null,
    sortOrder: bot.sortOrder,
    categoryId: bot.categoryId,
    runnerLabel:
      bot.defaultRunner.kind === "silanModel"
        ? (bot.defaultRunner.model ?? "Silan")
        : formatSilanRunnerName(bot.defaultRunner.instanceId),
    avatar: makeBotAvatarInput(bot),
    ringState,
    isBusy: !offline && rawBusy,
    subtitle,
  };
}

function comparePermanentBots(left: SilanSidebarBotRow, right: SilanSidebarBotRow): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
  if (left.sortOrder !== right.sortOrder) return left.sortOrder - right.sortOrder;
  return left.name.localeCompare(right.name);
}

function matchesSearchQuery(
  query: string,
  fields: ReadonlyArray<string | null | undefined>,
): boolean {
  if (!query) return true;
  return fields.some((field) => field != null && field.toLowerCase().includes(query));
}

export function resolveSilanSidebarBots(input: {
  readonly offline?: boolean;
  readonly bots?: ReadonlyArray<SilanBotRosterEntry>;
  readonly categories?: ReadonlyArray<SilanBotCategory>;
  readonly groups?: ReadonlyArray<SilanBotGroup>;
  readonly pendingDecisions?: ReadonlyArray<SilanBotDecision>;
  readonly projects?: ReadonlyArray<Pick<EnvironmentProject, "id" | "title">>;
  readonly helpingOutCollapsed?: boolean;
  readonly searchQuery?: string;
}): SilanSidebarBotSections {
  const offline = input.offline === true;
  const normalizedQuery = (input.searchQuery ?? "").trim().toLowerCase();
  const searchActive = normalizedQuery.length > 0;

  const projectTitleById = new Map<ProjectId, string>();
  for (const project of input.projects ?? []) {
    projectTitleById.set(project.id, project.title);
  }

  const pendingDecisionByBot = new Map<SilanBotId, SilanBotDecision>();
  for (const decision of input.pendingDecisions ?? []) {
    if (decision.verdict === "pendingUser" && !pendingDecisionByBot.has(decision.botId)) {
      pendingDecisionByBot.set(decision.botId, decision);
    }
  }

  const liveBotEntries = (input.bots ?? []).filter(
    (bot): bot is SilanBotRosterEntry & { readonly lifecycle: "active" | "paused" } =>
      bot.lifecycle === "active" || bot.lifecycle === "paused",
  );
  const botEntryById = new Map<SilanBotId, SilanBotRosterEntry>(
    liveBotEntries.map((bot) => [bot.id, bot]),
  );

  const allBotRows = liveBotEntries.map((bot) =>
    buildBotRow(bot, pendingDecisionByBot, projectTitleById, offline),
  );
  const botRowById = new Map<SilanBotId, SilanSidebarBotRow>(
    allBotRows.map((row) => [row.id, row]),
  );

  const activeGroups = (input.groups ?? []).filter((group) => group.lifecycle === "active");
  const totalRosterCount = allBotRows.length + activeGroups.length;
  const hasAnyRosterItems = totalRosterCount > 0 || (input.categories?.length ?? 0) > 0;

  // Build Helping Out items (temporary Bots + active Groups).
  const helpingItems: SilanSidebarHelpingItem[] = [];
  for (const row of allBotRows) {
    if (row.tenancy !== "temporary") continue;
    const raw = botEntryById.get(row.id);
    if (
      !matchesSearchQuery(normalizedQuery, [
        row.name,
        row.summary,
        raw?.originText,
        row.subtitle?.kind === "activity" ? row.subtitle.headline : null,
      ])
    ) {
      continue;
    }
    helpingItems.push({ kind: "temporaryBot", bot: row });
  }

  for (const group of activeGroups) {
    const leadBot = group.lead.kind === "bot" ? botEntryById.get(group.lead.botId) : undefined;
    const frontAvatar: SilanGroupAvatarSlot =
      group.lead.kind === "silan" || !leadBot
        ? { kind: "silan" }
        : {
            kind: "bot",
            botId: leadBot.id,
            name: leadBot.name,
            avatar: makeBotAvatarInput(leadBot),
          };

    const otherMemberBot = group.members
      .map((member) => botEntryById.get(member.botId))
      .find(
        (bot) => bot !== undefined && (group.lead.kind === "silan" || bot.id !== group.lead.botId),
      );
    const fallbackMemberBot =
      otherMemberBot ??
      group.members
        .map((member) => botEntryById.get(member.botId))
        .find((bot) => bot !== undefined);

    const backAvatar: SilanGroupAvatarSlot = fallbackMemberBot
      ? {
          kind: "bot",
          botId: fallbackMemberBot.id,
          name: fallbackMemberBot.name,
          avatar: makeBotAvatarInput(fallbackMemberBot),
        }
      : { kind: "silan" };

    const memberRows = group.members
      .map((member) => botRowById.get(member.botId))
      .filter((row): row is SilanSidebarBotRow => row !== undefined);
    if (leadBot) {
      const leadRow = botRowById.get(leadBot.id);
      if (leadRow && !memberRows.some((row) => row.id === leadRow.id)) {
        memberRows.unshift(leadRow);
      }
    }

    const groupRingState = offline
      ? "idle"
      : pickMostUrgentSilanRingState(memberRows.map((row) => row.ringState));
    const runningBotIds = memberRows.filter((row) => row.isBusy).map((row) => row.id);

    const urgentMember = memberRows.find(
      (row) => row.ringState === "wait" || row.ringState === "err",
    );
    const subtitle: SilanSidebarGroupSubtitle =
      !offline && urgentMember && urgentMember.subtitle?.kind === "activity"
        ? {
            kind: "activity",
            tone: urgentMember.subtitle.tone,
            headline: `${urgentMember.name}：${urgentMember.subtitle.headline}`,
          }
        : {
            kind: "leadSummary",
            leadKind: group.lead.kind,
            leadBotName: leadBot?.name ?? null,
            memberCount: group.members.length,
            goal: group.goal,
          };

    if (
      !matchesSearchQuery(normalizedQuery, [
        group.title,
        group.goal,
        leadBot?.name,
        ...memberRows.map((row) => row.name),
      ])
    ) {
      continue;
    }

    helpingItems.push({
      kind: "group",
      group: {
        id: group.id,
        revision: group.revision,
        title: group.title,
        goal: group.goal,
        conversationId: group.conversationId,
        frontAvatar,
        backAvatar,
        ringState: groupRingState,
        runningBotIds,
        subtitle,
      },
    });
  }

  // Permanent Bots grouped by category.
  const permanentBots = allBotRows.filter((row) => {
    if (row.tenancy !== "permanent") return false;
    return matchesSearchQuery(normalizedQuery, [
      row.name,
      row.summary,
      row.runnerLabel,
      row.subtitle?.kind === "activity" ? row.subtitle.headline : null,
    ]);
  });

  const sortedCategories = [...(input.categories ?? [])].sort((left, right) => {
    if (left.sortOrder !== right.sortOrder) return left.sortOrder - right.sortOrder;
    return left.name.localeCompare(right.name);
  });

  const knownCategoryIds = new Set(sortedCategories.map((cat) => cat.id));
  const botsByCategory = new Map<SilanBotCategoryId | null, SilanSidebarBotRow[]>();
  for (const bot of permanentBots) {
    const key = bot.categoryId && knownCategoryIds.has(bot.categoryId) ? bot.categoryId : null;
    const bucket = botsByCategory.get(key);
    if (bucket) bucket.push(bot);
    else botsByCategory.set(key, [bot]);
  }

  const categorySections: SilanSidebarCategorySection[] = [];
  for (const category of sortedCategories) {
    const botsInCat = (botsByCategory.get(category.id) ?? []).sort(comparePermanentBots);
    if (searchActive && botsInCat.length === 0) continue;
    categorySections.push({
      id: category.id,
      revision: category.revision,
      name: category.name,
      sortOrder: category.sortOrder,
      collapsed: searchActive ? false : category.collapsed,
      bots: botsInCat,
    });
  }

  const uncategorizedBots = (botsByCategory.get(null) ?? []).sort(comparePermanentBots);
  if (uncategorizedBots.length > 0) {
    categorySections.push({
      id: null,
      revision: null,
      name: null,
      sortOrder: Number.MAX_SAFE_INTEGER,
      collapsed: false,
      bots: uncategorizedBots,
    });
  }

  const railBusyBots = offline
    ? []
    : allBotRows
        .filter((row) => row.ringState !== "idle")
        .sort((left, right) => {
          const prioDiff = RING_PRIORITY[right.ringState] - RING_PRIORITY[left.ringState];
          if (prioDiff !== 0) return prioDiff;
          return left.name.localeCompare(right.name);
        })
        .slice(0, 6);

  const visibleMatchCount =
    helpingItems.length + categorySections.reduce((sum, sec) => sum + sec.bots.length, 0);

  return {
    hasAnyRosterItems,
    showSearchToggle: totalRosterCount >= SEARCH_TOGGLE_MIN_COUNT,
    searchActive,
    searchEmpty: searchActive && visibleMatchCount === 0,
    helpingOut:
      helpingItems.length > 0
        ? {
            collapsed: searchActive ? false : input.helpingOutCollapsed === true,
            items: helpingItems,
          }
        : null,
    categories: categorySections,
    railBusyBots,
  };
}
