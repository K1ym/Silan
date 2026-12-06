import { silanSteeringStatus } from "@t3tools/client-runtime/state/silan";
import {
  EnvironmentId,
  type ProjectId,
  type SilanReasoningEffort,
  type ThreadId,
} from "@t3tools/contracts";
import type {
  SilanBotActivityState,
  SilanBotDecision,
  SilanBotGroup,
  SilanBotGroupId,
  SilanBotGroupMember,
  SilanBotId,
  SilanBotRosterEntry,
  SilanBotThreadAssignment,
  SilanProjectLead,
} from "@t3tools/contracts/silan/bots";
import type {
  SilanConversationMessage,
  SilanMessageId,
  SilanSpaceId,
  SilanSpaceMountId,
} from "@t3tools/contracts/silan/domain";
import type { SilanRunRequest, SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceEntry, SilanSpaceMount } from "@t3tools/contracts/silan/spaces";
import * as Schema from "effect/Schema";

import {
  INITIAL_SILAN_QUEUE_CLOUD_STATE,
  mergeCloudItems,
  type SilanQueuedMessage,
} from "../../components/silan/silanQueueCloud.logic";

const isEnvironmentId = Schema.is(EnvironmentId);

export type BotGroupDialog = "dissolve" | "addMember" | "rename";
export interface BotGroupSearch {
  readonly environmentId?: EnvironmentId;
  readonly panel?: "manage";
  readonly dialog?: BotGroupDialog;
}

export function validateBotGroupSearch(raw: Record<string, unknown>): BotGroupSearch {
  const environmentId = isEnvironmentId(raw.environmentId) ? raw.environmentId : undefined;
  const panel = raw.panel === "manage" ? "manage" : undefined;
  const dialog =
    raw.dialog === "dissolve" || raw.dialog === "addMember" || raw.dialog === "rename"
      ? raw.dialog
      : undefined;
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(panel === undefined ? {} : { panel }),
    ...(dialog === undefined ? {} : { dialog }),
  };
}

export function resolveBotGroupOverlayState(
  search: Pick<BotGroupSearch, "panel" | "dialog">,
  localDialog: BotGroupDialog | null,
): {
  readonly activeDialog: BotGroupDialog | null;
  readonly openManagePanel: boolean;
} {
  const searchDialog =
    search.dialog === "dissolve" || search.dialog === "addMember" || search.dialog === "rename"
      ? search.dialog
      : null;
  const activeDialog = localDialog ?? searchDialog;
  return {
    activeDialog,
    openManagePanel: search.panel === "manage" && activeDialog === null,
  };
}

export function clearBotGroupSearchOverlay(
  search: BotGroupSearch,
  clear: "dialog" | "panel",
): BotGroupSearch {
  return {
    ...(search.environmentId === undefined ? {} : { environmentId: search.environmentId }),
    ...(clear === "panel" && search.dialog !== undefined ? { dialog: search.dialog } : {}),
  };
}

export type BotAvatarRingState = SilanBotActivityState | "paused";

export function deriveBotAvatarRingState(
  bot: Pick<SilanBotRosterEntry, "lifecycle" | "holds" | "activity">,
): BotAvatarRingState {
  if (bot.holds.length > 0 || bot.lifecycle === "paused") {
    const hasFailureHold = bot.holds.some(
      (hold) =>
        hold.reason === "consecutiveFailures" ||
        hold.reason === "boundaryViolation" ||
        hold.reason === "budgetExceeded",
    );
    return hasFailureHold ? "failed" : "paused";
  }
  return bot.activity.state;
}

export function pickPrimarySpaceMount(
  mounts: ReadonlyArray<SilanSpaceMount>,
): SilanSpaceMount | null {
  if (mounts.length === 0) return null;
  const ready = mounts.filter((mount) => mount.status === "ready" && !mount.missing);
  return (
    ready.find((mount) => mount.isDefault) ??
    ready[0] ??
    mounts.find((mount) => mount.isDefault) ??
    mounts[0] ??
    null
  );
}

export interface GroupActiveWorkSummary {
  readonly activeAssignments: ReadonlyArray<SilanBotThreadAssignment>;
  readonly activeBotIds: ReadonlyArray<SilanBotId>;
  readonly primaryBotName: string | null;
  readonly activeCount: number;
}

function isBotAssignmentRunning(
  assignment: SilanBotThreadAssignment,
  botsById: ReadonlyMap<SilanBotId, Pick<SilanBotRosterEntry, "name" | "activity">>,
  runningThreadIds?: ReadonlySet<ThreadId>,
): boolean {
  if (runningThreadIds?.has(assignment.threadId)) {
    return true;
  }
  const bot = botsById.get(assignment.botId);
  if (!bot) return false;
  const state = bot.activity.state;
  const activeState = state === "thinking" || state === "working" || state === "needsYou";
  if (!activeState) return false;
  return bot.activity.threadId === assignment.threadId;
}

export function summarizeGroupActiveWork(input: {
  readonly groupId: SilanBotGroupId;
  readonly threadAssignments: ReadonlyArray<SilanBotThreadAssignment>;
  readonly botsById: ReadonlyMap<SilanBotId, Pick<SilanBotRosterEntry, "name" | "activity">>;
  readonly runningThreadIds?: ReadonlySet<ThreadId>;
}): GroupActiveWorkSummary {
  const activeAssignments = input.threadAssignments.filter(
    (assignment) =>
      assignment.groupId === input.groupId &&
      isBotAssignmentRunning(assignment, input.botsById, input.runningThreadIds),
  );
  const seenBotIds = new Set<SilanBotId>();
  const activeBotIds: Array<SilanBotId> = [];
  for (const assignment of activeAssignments) {
    if (!seenBotIds.has(assignment.botId)) {
      seenBotIds.add(assignment.botId);
      activeBotIds.push(assignment.botId);
    }
  }
  const firstBotId = activeBotIds[0];
  const primaryBotName =
    firstBotId === undefined ? null : (input.botsById.get(firstBotId)?.name ?? null);

  return {
    activeAssignments,
    activeBotIds,
    primaryBotName,
    activeCount: activeAssignments.length,
  };
}

export interface CreateGroupDraftInput {
  readonly goal: string;
  readonly memberCount: number;
}

export type CreateGroupValidationIssue = "missingGoal" | "missingMembers";

export function validateCreateGroupDraft(
  input: CreateGroupDraftInput,
): CreateGroupValidationIssue | null {
  if (input.goal.trim().length === 0) return "missingGoal";
  if (input.memberCount < 1) return "missingMembers";
  return null;
}

export interface ResolvedGroupBoundSpace {
  readonly space: SilanSpaceEntry;
  readonly primaryMount: SilanSpaceMount | null;
}

export function resolveGroupBoundSpace(
  group: Pick<SilanBotGroup, "spaceId">,
  spaces: ReadonlyArray<SilanSpaceEntry>,
): ResolvedGroupBoundSpace | null {
  if (!group.spaceId) return null;
  const matched = spaces.find((space) => space.id === group.spaceId);
  if (!matched) return null;
  return {
    space: matched,
    primaryMount: pickPrimarySpaceMount(matched.mounts),
  };
}

export interface ConflictingGroupTemporaryBot {
  readonly bot: SilanBotRosterEntry;
  readonly lockedSpaceId: SilanSpaceId;
}

export type GroupSpaceSwitchPlan =
  | { readonly kind: "noop" }
  | {
      readonly kind: "direct";
      readonly nextSpaceId: SilanSpaceId | null;
    }
  | {
      readonly kind: "conflict";
      readonly nextSpaceId: SilanSpaceId | null;
      readonly conflictingBots: ReadonlyArray<ConflictingGroupTemporaryBot>;
      readonly canRemoveConflictingBots: boolean;
      readonly remainingMembers: ReadonlyArray<SilanBotGroupMember>;
      readonly replacementLead: SilanProjectLead | undefined;
    };

export function planGroupSpaceSwitch(input: {
  readonly group: Pick<SilanBotGroup, "spaceId" | "lead" | "members">;
  readonly botsById: ReadonlyMap<SilanBotId, SilanBotRosterEntry>;
  readonly nextSpaceId: SilanSpaceId | null;
}): GroupSpaceSwitchPlan {
  const currentSpaceId = input.group.spaceId ?? null;
  if (currentSpaceId === input.nextSpaceId) {
    return { kind: "noop" };
  }

  const candidateIds: Array<SilanBotId> = [];
  const seen = new Set<SilanBotId>();
  for (const member of input.group.members) {
    if (!seen.has(member.botId)) {
      seen.add(member.botId);
      candidateIds.push(member.botId);
    }
  }
  if (input.group.lead.kind === "bot" && !seen.has(input.group.lead.botId)) {
    seen.add(input.group.lead.botId);
    candidateIds.push(input.group.lead.botId);
  }

  const conflictingBots: Array<ConflictingGroupTemporaryBot> = [];
  for (const botId of candidateIds) {
    const bot = input.botsById.get(botId);
    if (
      bot &&
      bot.tenancy === "temporary" &&
      bot.spaceId != null &&
      bot.spaceId !== input.nextSpaceId
    ) {
      conflictingBots.push({
        bot,
        lockedSpaceId: bot.spaceId,
      });
    }
  }

  if (conflictingBots.length === 0) {
    return {
      kind: "direct",
      nextSpaceId: input.nextSpaceId,
    };
  }

  const conflictingSet = new Set(conflictingBots.map((entry) => entry.bot.id));
  const remainingMembers = input.group.members.filter(
    (member) => !conflictingSet.has(member.botId),
  );
  const replacementLead =
    input.group.lead.kind === "bot" && conflictingSet.has(input.group.lead.botId)
      ? ({ kind: "silan" } as const)
      : undefined;

  return {
    kind: "conflict",
    nextSpaceId: input.nextSpaceId,
    conflictingBots,
    canRemoveConflictingBots: remainingMembers.length >= 1,
    remainingMembers,
    replacementLead,
  };
}

export type ResolvedGroupDispatchTarget =
  | {
      readonly kind: "spaceMount";
      readonly spaceId: SilanSpaceId;
      readonly mountId: SilanSpaceMountId;
      readonly projectId: ProjectId;
      readonly spaceTitle: string;
    }
  | {
      readonly kind: "pureResearchSpace";
      readonly spaceId: SilanSpaceId;
      readonly spaceTitle: string;
    }
  | {
      readonly kind: "spaceMountMissing";
      readonly spaceId: SilanSpaceId;
      readonly spaceTitle: string;
    }
  | {
      readonly kind: "legacyProject";
      readonly projectId: ProjectId;
    }
  | {
      readonly kind: "discussionOnly";
    };

export function resolveGroupDispatchTarget(input: {
  readonly group: Pick<SilanBotGroup, "spaceId" | "projectId">;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
}): ResolvedGroupDispatchTarget {
  const bound = resolveGroupBoundSpace(input.group, input.spaces);
  if (bound) {
    const readyMounts = bound.space.mounts.filter((m) => m.status === "ready" && !m.missing);
    const chosen = readyMounts.find((m) => m.isDefault) ?? readyMounts[0];
    if (chosen) {
      return {
        kind: "spaceMount",
        spaceId: bound.space.id,
        mountId: chosen.id,
        projectId: chosen.projectId,
        spaceTitle: bound.space.title,
      };
    }
    if (bound.space.mounts.length === 0) {
      return {
        kind: "pureResearchSpace",
        spaceId: bound.space.id,
        spaceTitle: bound.space.title,
      };
    }
    return {
      kind: "spaceMountMissing",
      spaceId: bound.space.id,
      spaceTitle: bound.space.title,
    };
  }

  if (input.group.projectId) {
    return { kind: "legacyProject", projectId: input.group.projectId };
  }
  return { kind: "discussionOnly" };
}

export interface GroupMemberPresenceSummary {
  readonly ringByBotId: ReadonlyMap<SilanBotId, BotAvatarRingState>;
  readonly runningBotIds: ReadonlySet<SilanBotId>;
  readonly waitingBotIds: ReadonlySet<SilanBotId>;
  readonly workingCount: number;
  readonly waitingCount: number;
  readonly spaceTileState: "idle" | "working" | "needsYou";
}

export function summarizeGroupMemberPresence(input: {
  readonly group: Pick<SilanBotGroup, "id" | "members">;
  readonly botsById: ReadonlyMap<
    SilanBotId,
    Pick<SilanBotRosterEntry, "lifecycle" | "holds" | "activity">
  >;
  readonly threadAssignments: ReadonlyArray<SilanBotThreadAssignment>;
  readonly runningThreadIds?: ReadonlySet<ThreadId>;
  readonly pendingDecisions?: ReadonlyArray<Pick<SilanBotDecision, "botId" | "verdict">>;
}): GroupMemberPresenceSummary {
  const runningBotIds = new Set<SilanBotId>();
  const waitingBotIds = new Set<SilanBotId>();
  const ringByBotId = new Map<SilanBotId, BotAvatarRingState>();

  for (const decision of input.pendingDecisions ?? []) {
    if (decision.verdict === "pendingUser") {
      waitingBotIds.add(decision.botId);
    }
  }

  for (const assignment of input.threadAssignments) {
    if (assignment.groupId !== input.group.id) continue;
    if (input.runningThreadIds?.has(assignment.threadId)) {
      runningBotIds.add(assignment.botId);
    }
  }

  for (const member of input.group.members) {
    const bot = input.botsById.get(member.botId);
    const baseRing = bot ? deriveBotAvatarRingState(bot) : "idle";
    if (baseRing === "needsYou" || waitingBotIds.has(member.botId)) {
      waitingBotIds.add(member.botId);
      ringByBotId.set(member.botId, "needsYou");
      continue;
    }
    if (baseRing === "working" || baseRing === "thinking" || runningBotIds.has(member.botId)) {
      runningBotIds.add(member.botId);
      ringByBotId.set(member.botId, "working");
      continue;
    }
    ringByBotId.set(member.botId, baseRing);
  }

  const workingCount = runningBotIds.size;
  const waitingCount = waitingBotIds.size;
  const spaceTileState: "idle" | "working" | "needsYou" =
    workingCount > 0 ? "working" : waitingCount > 0 ? "needsYou" : "idle";

  return {
    ringByBotId,
    runningBotIds,
    waitingBotIds,
    workingCount,
    waitingCount,
    spaceTileState,
  };
}

export interface GroupAtTrigger {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly query: string;
}

const AT_BOUNDARY_RE = /[\s，。！？、；：（(【[]/u;

export function detectGroupAtTrigger(text: string, caretOffset: number): GroupAtTrigger | null {
  const safeCaret = Math.max(0, Math.min(caretOffset, text.length));
  const prefix = text.slice(0, safeCaret);
  const atIndex = prefix.lastIndexOf("@");
  if (atIndex === -1) return null;
  if (atIndex > 0 && !AT_BOUNDARY_RE.test(prefix[atIndex - 1]!)) {
    return null;
  }
  const query = prefix.slice(atIndex + 1);
  if (/[\s\r\n@]/u.test(query)) return null;
  return {
    startIndex: atIndex,
    endIndex: safeCaret,
    query,
  };
}

export function applyGroupAtMention(
  text: string,
  trigger: GroupAtTrigger,
  memberName: string,
): { readonly nextText: string; readonly nextCaretOffset: number } {
  const before = text.slice(0, trigger.startIndex);
  const after = text.slice(trigger.endIndex);
  const inserted = `@${memberName} `;
  const trimmedAfter = after.startsWith(" ") ? after.slice(1) : after;
  const nextText = `${before}${inserted}${trimmedAfter}`;
  return {
    nextText,
    nextCaretOffset: before.length + inserted.length,
  };
}

export function extractLeadingGroupMentionTarget(
  text: string,
  group: Pick<SilanBotGroup, "lead" | "members">,
  botsById: ReadonlyMap<SilanBotId, Pick<SilanBotRosterEntry, "name">>,
): { readonly kind: "bot"; readonly botId: SilanBotId } | { readonly kind: "silan" } {
  const trimmed = text.trim();
  if (/^@silan(?=$|[^A-Za-z0-9_-])/iu.test(trimmed)) {
    return { kind: "silan" };
  }
  const sortedMembers = [...group.members].sort((a, b) => {
    const lenA = botsById.get(a.botId)?.name.length ?? 0;
    const lenB = botsById.get(b.botId)?.name.length ?? 0;
    return lenB - lenA;
  });
  for (const member of sortedMembers) {
    const name = botsById.get(member.botId)?.name.trim();
    if (!name) continue;
    const prefix = `@${name}`;
    if (trimmed === prefix) {
      return { kind: "bot", botId: member.botId };
    }
    if (trimmed.startsWith(prefix)) {
      const nextChar = trimmed[prefix.length];
      if (nextChar !== undefined && /[\s，。！？：:,]/u.test(nextChar)) {
        return { kind: "bot", botId: member.botId };
      }
    }
  }
  if (group.lead.kind === "bot") {
    return { kind: "bot", botId: group.lead.botId };
  }
  return { kind: "silan" };
}

export function buildGroupSilanRunRequest(input: {
  readonly modelConfigured: boolean;
  readonly overrides: {
    readonly model?: string;
    readonly reasoningEffort?: SilanReasoningEffort | null;
  };
}): SilanRunRequest | undefined {
  if (!input.modelConfigured) return undefined;
  return {
    materials: [],
    ...(input.overrides.model === undefined ? {} : { model: input.overrides.model }),
    ...(input.overrides.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: input.overrides.reasoningEffort }),
  };
}

export interface GroupMentionToken {
  readonly kind: "text" | "mention";
  readonly value: string;
  readonly offset: number;
}

export function tokenizeGroupMentionText(
  text: string,
  knownNames: ReadonlyArray<string>,
): ReadonlyArray<GroupMentionToken> {
  const uniqueNames = [
    ...new Set(knownNames.map((n) => n.trim()).filter((n) => n.length > 0)),
  ].sort((a, b) => b.length - a.length);
  if (uniqueNames.length === 0 || !text.includes("@")) {
    return [{ kind: "text", value: text, offset: 0 }];
  }

  const tokens: Array<GroupMentionToken> = [];
  let cursor = 0;
  let plainStart = 0;

  while (cursor < text.length) {
    if (text[cursor] === "@") {
      const rest = text.slice(cursor + 1);
      const matchedName = uniqueNames.find((candidate) => rest.startsWith(candidate));
      if (matchedName) {
        if (cursor > plainStart) {
          tokens.push({ kind: "text", value: text.slice(plainStart, cursor), offset: plainStart });
        }
        tokens.push({ kind: "mention", value: `@${matchedName}`, offset: cursor });
        cursor += 1 + matchedName.length;
        plainStart = cursor;
        continue;
      }
    }
    cursor += 1;
  }

  if (plainStart < text.length) {
    tokens.push({ kind: "text", value: text.slice(plainStart), offset: plainStart });
  }
  return tokens.length > 0 ? tokens : [{ kind: "text", value: text, offset: 0 }];
}

export function isInternalGroupSeedMessage(content: string): boolean {
  const trimmed = content.trim();
  return /^\[Group:\s+.+\]\s+Goal:/u.test(trimmed) || /^【群(?:聊)?：.+】目标：/u.test(trimmed);
}

export type GroupSilanTimelineEntry =
  | {
      readonly key: string;
      readonly sortMs: number;
      readonly kind: "silanUser";
      readonly message: SilanConversationMessage;
    }
  | {
      readonly key: string;
      readonly sortMs: number;
      readonly kind: "silanSteeringPending";
      readonly messageId: SilanMessageId;
    }
  | {
      readonly key: string;
      readonly sortMs: number;
      readonly kind: "silanAssistant";
      readonly run: SilanRunSummary;
      readonly createdAt: string;
    };

/** Anchors consumed steering messages before the reply that absorbed them and renders pending steering cleanly. */
export function buildGroupSilanTimelineEntries(
  messages: ReadonlyArray<SilanConversationMessage>,
  runsState: ReadonlyMap<SilanMessageId, SilanRunSummary>,
): ReadonlyArray<GroupSilanTimelineEntry> {
  const entries: Array<GroupSilanTimelineEntry> = [];
  let lastAssistantIndex: number | null = null;

  for (const message of messages) {
    const baseMs = Date.parse(message.createdAt) || 0;
    const isSeed = isInternalGroupSeedMessage(message.content);
    if (!isSeed) {
      entries.push({
        key: `u:${message.id}`,
        sortMs: baseMs,
        kind: "silanUser",
        message,
      });
    }
    const run = runsState.get(message.id);
    const steering = silanSteeringStatus(message, run);
    if (steering === "pending") {
      if (!isSeed) {
        entries.push({
          key: `s:${message.id}`,
          sortMs: baseMs + 1,
          kind: "silanSteeringPending",
          messageId: message.id,
        });
      }
      continue;
    }
    if (steering === "consumed") {
      if (lastAssistantIndex !== null) {
        const anchor = entries[lastAssistantIndex];
        if (anchor && anchor.kind === "silanAssistant") {
          entries[lastAssistantIndex] = {
            ...anchor,
            sortMs: Math.max(anchor.sortMs, baseMs + 1),
          };
        }
      }
      continue;
    }
    if (run) {
      lastAssistantIndex = entries.length;
      entries.push({
        key: `a:${run.id}`,
        sortMs: baseMs + 1,
        kind: "silanAssistant",
        run,
        createdAt: message.createdAt,
      });
    }
  }

  return entries;
}

export type CreateGroupDialogMode = "loading" | "needsBot" | "form";
export const CREATE_GROUP_FORM_SECTION_ORDER = ["goal", "members", "details"] as const;

export function resolveCreateGroupDialogMode(input: {
  readonly activeBotCount: number;
  readonly rosterPending: boolean;
}): CreateGroupDialogMode {
  if (input.activeBotCount > 0) return "form";
  return input.rosterPending ? "loading" : "needsBot";
}

export function isBotCompatibleWithGroupSpace(
  bot: Pick<SilanBotRosterEntry, "tenancy" | "spaceId">,
  groupSpaceId: SilanSpaceId | string | null | undefined,
): boolean {
  const targetSpaceId = groupSpaceId ?? null;
  return !(bot.tenancy === "temporary" && bot.spaceId != null && bot.spaceId !== targetSpaceId);
}

export function filterAddableGroupBots<
  T extends Pick<SilanBotRosterEntry, "id" | "lifecycle" | "tenancy" | "spaceId">,
>(bots: ReadonlyArray<T>, group: Pick<SilanBotGroup, "members" | "spaceId">): ReadonlyArray<T> {
  return bots.filter(
    (bot) =>
      bot.lifecycle === "active" &&
      !group.members.some((member) => member.botId === bot.id) &&
      isBotCompatibleWithGroupSpace(bot, group.spaceId),
  );
}

type GroupQueueMergePlan =
  | { readonly kind: "noop" }
  | { readonly kind: "server" }
  | { readonly kind: "local" }
  | {
      readonly kind: "mixed";
      readonly serverItems: ReadonlyArray<SilanQueuedMessage>;
      readonly mergeable: ReadonlyArray<SilanQueuedMessage>;
    };

export function planGroupQueueMerge(input: {
  readonly items: ReadonlyArray<SilanQueuedMessage>;
  readonly serverQueueEnabled: boolean;
  readonly hasConversationId: boolean;
}): GroupQueueMergePlan {
  const mergeable = input.items.filter((item) => item.status === "queued");
  if (mergeable.length < 2) {
    return { kind: "noop" };
  }
  if (!input.serverQueueEnabled || !input.hasConversationId) {
    return { kind: "local" };
  }
  const serverItems = mergeable.filter((item) => item.source === "server");
  if (serverItems.length === 0) {
    return { kind: "local" };
  }
  if (serverItems.length === mergeable.length && input.items.every((i) => i.source === "server")) {
    return { kind: "server" };
  }
  return { kind: "mixed", serverItems, mergeable };
}

export function buildMixedMergedGroupQueuePayload(
  mergeable: ReadonlyArray<SilanQueuedMessage>,
  mergedId: string,
  mergedCreatedAt: string,
): {
  readonly mergedItem: SilanQueuedMessage;
  readonly undoSnapshot: ReadonlyArray<SilanQueuedMessage>;
} | null {
  if (mergeable.length < 2) return null;
  const mergedState = mergeCloudItems(
    { ...INITIAL_SILAN_QUEUE_CLOUD_STATE, items: mergeable },
    mergedId,
    mergedCreatedAt,
  );
  const head = mergedState.items[0];
  if (!head) return null;
  return {
    mergedItem: { ...head, source: "local" },
    undoSnapshot: mergeable.map((item) => ({ ...item, source: "local" })),
  };
}

export function filterCancelledServerQueueMessages<T extends { readonly id: string }>(
  serverMessages: ReadonlyArray<T>,
  cancelledIds: ReadonlySet<string>,
): {
  readonly visibleMessages: ReadonlyArray<T>;
  readonly nextCancelledIds: Set<string>;
} {
  if (cancelledIds.size === 0) {
    return { visibleMessages: serverMessages, nextCancelledIds: new Set() };
  }
  const serverIdSet = new Set(serverMessages.map((msg) => String(msg.id)));
  const nextCancelledIds = new Set<string>();
  for (const id of cancelledIds) {
    if (serverIdSet.has(id)) {
      nextCancelledIds.add(id);
    }
  }
  const visibleMessages = serverMessages.filter((msg) => !nextCancelledIds.has(String(msg.id)));
  return { visibleMessages, nextCancelledIds };
}
