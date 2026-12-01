import { silanSteeringStatus } from "@t3tools/client-runtime/state/silan";
import {
  EnvironmentId,
  type ProjectId,
  type ServerProvider,
  type SilanReasoningEffort,
  type ThreadId,
} from "@t3tools/contracts";
import type {
  SilanBotAccessLevel,
  SilanBotActivityState,
  SilanBotChange,
  SilanBotDecision,
  SilanBotGroup,
  SilanBotGroupId,
  SilanBotGroupMember,
  SilanBotId,
  SilanBotLiveActivity,
  SilanBotProjectRole,
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanBotRunnerOverride,
  SilanBotRunnerScope,
  SilanBotTenancy,
  SilanBotThreadAssignment,
  SilanGetBotRosterResult,
  SilanProjectLead,
} from "@t3tools/contracts/silan/bots";
import type {
  SilanConversationId,
  SilanConversationMessage,
  SilanMessageId,
  SilanRevision,
  SilanSpaceId,
  SilanSpaceMountId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanNoteBlock,
  SilanNoteBlockData,
  SilanNoteMutation,
} from "@t3tools/contracts/silan/notes";
import type {
  SilanRunRequest,
  SilanRunSummary,
  SilanStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceEntry, SilanSpaceMount } from "@t3tools/contracts/silan/spaces";
import * as Schema from "effect/Schema";

import {
  INITIAL_SILAN_QUEUE_CLOUD_STATE,
  mergeCloudItems,
  type SilanQueuedMessage,
} from "../../components/silan/silanQueueCloud.logic";
import { getSilanSpaceMonogram } from "../spaces/silanSpacesQuery";

const isEnvironmentId = Schema.is(EnvironmentId);

export type BotsIndexFlow = "create" | "draft" | "group";
export type BotsCreateTab = "template" | "blank" | "silan";
export interface BotsIndexSearch {
  readonly environmentId?: EnvironmentId;
  readonly flow?: BotsIndexFlow;
  readonly tab?: BotsCreateTab;
  readonly templateId?: string;
  readonly spaceId?: string;
  readonly groupId?: string;
  readonly withBotId?: string;
  readonly proposalBotId?: string;
  readonly keepBotId?: string;
}

export type BotDetailTab = "chat" | "tasks" | "skills" | "access";
export type BotDetailDialog = "keep" | "rename";
export interface BotDetailSearch {
  readonly environmentId?: EnvironmentId;
  readonly tab?: BotDetailTab;
  readonly dialog?: BotDetailDialog;
}

export type BotGroupDialog = "dissolve" | "addMember" | "rename";
export interface BotGroupSearch {
  readonly environmentId?: EnvironmentId;
  readonly panel?: "manage";
  readonly dialog?: BotGroupDialog;
}

function readOptionalTrimmed(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function validateBotsIndexSearch(raw: Record<string, unknown>): BotsIndexSearch {
  const environmentId = isEnvironmentId(raw.environmentId) ? raw.environmentId : undefined;
  const flow =
    raw.flow === "create" || raw.flow === "draft" || raw.flow === "group" ? raw.flow : undefined;
  const tab =
    raw.tab === "template" || raw.tab === "blank" || raw.tab === "silan" ? raw.tab : undefined;
  const templateId = readOptionalTrimmed(raw.templateId);
  const spaceId = readOptionalTrimmed(raw.spaceId);
  const groupId = readOptionalTrimmed(raw.groupId);
  const withBotId = readOptionalTrimmed(raw.withBotId);
  const proposalBotId = readOptionalTrimmed(raw.proposalBotId);
  const keepBotId = readOptionalTrimmed(raw.keepBotId);
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(flow === undefined ? {} : { flow }),
    ...(tab === undefined ? {} : { tab }),
    ...(templateId === undefined ? {} : { templateId }),
    ...(spaceId === undefined ? {} : { spaceId }),
    ...(groupId === undefined ? {} : { groupId }),
    ...(withBotId === undefined ? {} : { withBotId }),
    ...(proposalBotId === undefined ? {} : { proposalBotId }),
    ...(keepBotId === undefined ? {} : { keepBotId }),
  };
}

export function validateBotDetailSearch(raw: Record<string, unknown>): BotDetailSearch {
  const environmentId = isEnvironmentId(raw.environmentId) ? raw.environmentId : undefined;
  const tab =
    raw.tab === "chat" || raw.tab === "tasks" || raw.tab === "skills" || raw.tab === "access"
      ? raw.tab
      : undefined;
  const dialog = raw.dialog === "keep" || raw.dialog === "rename" ? raw.dialog : undefined;
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(tab === undefined ? {} : { tab }),
    ...(dialog === undefined ? {} : { dialog }),
  };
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

export function resolveBotDetailDialogState(
  search: Pick<BotDetailSearch, "dialog">,
  localDialog: BotDetailDialog | null,
): BotDetailDialog | null {
  const searchDialog =
    search.dialog === "keep" || search.dialog === "rename" ? search.dialog : null;
  return localDialog ?? searchDialog;
}

export function clearBotDetailDialogSearch(search: BotDetailSearch): BotDetailSearch {
  return {
    ...(search.environmentId === undefined ? {} : { environmentId: search.environmentId }),
    ...(search.tab === undefined ? {} : { tab: search.tab }),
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

export function shouldOpenCreateBotDialog(
  search: Pick<BotsIndexSearch, "flow">,
  customizingProposal: Pick<SilanBotRosterEntry, "id"> | null,
): boolean {
  return search.flow === "create" || search.flow === "draft" || customizingProposal !== null;
}

export function shouldGoBackOnBotsFlowCancel(input: {
  readonly mountedWithFlow: boolean;
  readonly canGoBack: boolean;
  readonly dismissedByCompletion: boolean;
}): boolean {
  if (input.dismissedByCompletion) return false;
  return input.mountedWithFlow && input.canGoBack;
}

export const SILAN_BOT_DRAFT_RUN_REQUEST: SilanRunRequest = { materials: [] };
export const SILAN_BOT_DRAFT_TIMEOUT_MS = 60_000;

export type BotDraftRunOutcome =
  | { readonly status: "pending" }
  | { readonly status: "completed" }
  | {
      readonly status: "failed";
      readonly failure: SilanRunSummary["failure"] | "interrupted";
    };

export function evaluateBotDraftRunOutcome(
  runs: ReadonlyMap<SilanMessageId, SilanRunSummary>,
): BotDraftRunOutcome {
  let hasActive = false;
  let hasCompleted = false;
  for (const run of runs.values()) {
    if (run.status === "failed") {
      return { status: "failed", failure: run.failure };
    }
    if (run.status === "interrupted") {
      return { status: "failed", failure: "interrupted" };
    }
    if (run.status === "queued" || run.status === "running") {
      hasActive = true;
    } else if (run.status === "completed") {
      hasCompleted = true;
    }
  }
  if (hasActive) {
    return { status: "pending" };
  }
  return hasCompleted ? { status: "completed" } : { status: "pending" };
}

export function shouldSubmitBotSkillNoteKeyDown(input: {
  readonly key: string;
  readonly shiftKey?: boolean;
  readonly isComposing: boolean;
  readonly keyCode: number;
}): boolean {
  return input.key === "Enter" && !input.shiftKey && !input.isComposing && input.keyCode !== 229;
}

export interface CreateBotTabDraft {
  readonly avatarSeed: string;
  readonly name: string;
  readonly summary: string;
  readonly instructions: string;
  readonly runner: SilanBotRunner | null;
  readonly tenancy: SilanBotTenancy;
  readonly tier2Open: boolean;
  readonly tier3Open: boolean;
}

export type CreateBotTabDraftMap = Readonly<
  Partial<Record<"template" | "blank", CreateBotTabDraft>>
>;

export function switchCreateBotTabDrafts(input: {
  readonly currentMode: BotsCreateTab;
  readonly nextMode: BotsCreateTab;
  readonly currentDraft: CreateBotTabDraft;
  readonly savedDrafts: CreateBotTabDraftMap;
}): {
  readonly nextSavedDrafts: CreateBotTabDraftMap;
  readonly restoredDraft: CreateBotTabDraft | null;
} {
  const nextSavedDrafts: CreateBotTabDraftMap =
    input.currentMode === "template" || input.currentMode === "blank"
      ? { ...input.savedDrafts, [input.currentMode]: input.currentDraft }
      : input.savedDrafts;
  const restoredDraft =
    input.nextMode === "template" || input.nextMode === "blank"
      ? (nextSavedDrafts[input.nextMode] ?? null)
      : null;
  return { nextSavedDrafts, restoredDraft };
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

export interface SilanBotStreamOverlay {
  readonly structuralRevision: number;
  readonly activitiesByBotId: ReadonlyMap<
    SilanBotId,
    {
      readonly sequence: number;
      readonly activity: SilanBotLiveActivity;
      readonly pendingDecision: SilanBotDecision | null | undefined;
    }
  >;
}

export const INITIAL_BOT_STREAM_OVERLAY: SilanBotStreamOverlay = {
  structuralRevision: 0,
  activitiesByBotId: new Map(),
};

export function reduceBotStreamOverlay(
  previous: SilanBotStreamOverlay,
  event: SilanStreamEvent,
): SilanBotStreamOverlay {
  if (event.type === "botsChanged" || event.type === "snapshot") {
    return {
      structuralRevision: previous.structuralRevision + 1,
      activitiesByBotId: previous.activitiesByBotId,
    };
  }
  if (event.type === "botActivityChanged") {
    const nextMap = new Map(previous.activitiesByBotId);
    nextMap.set(event.botId, {
      sequence: event.sequence,
      activity: event.activity,
      pendingDecision: event.pendingDecision,
    });
    return {
      structuralRevision: previous.structuralRevision,
      activitiesByBotId: nextMap,
    };
  }
  return previous;
}

export function applyBotStreamOverlayToRoster(
  roster: SilanGetBotRosterResult,
  overlay: SilanBotStreamOverlay,
): SilanGetBotRosterResult {
  if (overlay.activitiesByBotId.size === 0) return roster;

  let changedBots = false;
  const nextBots = roster.bots.map((bot) => {
    const entry = overlay.activitiesByBotId.get(bot.id);
    if (!entry || entry.sequence < roster.sequence) return bot;
    changedBots = true;
    return {
      ...bot,
      activity: entry.activity,
    };
  });

  let nextDecisions = roster.pendingDecisions;
  for (const [botId, entry] of overlay.activitiesByBotId) {
    if (entry.sequence < roster.sequence || entry.pendingDecision === undefined) continue;
    if (entry.pendingDecision === null) {
      const filtered = nextDecisions.filter((decision) => decision.botId !== botId);
      if (filtered.length !== nextDecisions.length) {
        nextDecisions = filtered;
      }
    } else {
      const decision = entry.pendingDecision;
      const existingIndex = nextDecisions.findIndex((item) => item.id === decision.id);
      if (decision.verdict === "pendingUser") {
        nextDecisions =
          existingIndex === -1
            ? [decision, ...nextDecisions]
            : nextDecisions.map((item, idx) => (idx === existingIndex ? decision : item));
      } else if (existingIndex !== -1) {
        nextDecisions = nextDecisions.filter((item) => item.id !== decision.id);
      }
    }
  }

  if (!changedBots && nextDecisions === roster.pendingDecisions) {
    return roster;
  }

  return {
    ...roster,
    bots: nextBots,
    pendingDecisions: nextDecisions,
  };
}

export interface CreateBotDraftInput {
  readonly name: string;
  readonly summary: string;
  readonly instanceId: string;
  readonly model: string;
}

export type CreateBotValidationIssue = "missingName" | "missingSummary" | "missingRunner";

export function validateCreateBotDraft(
  input: CreateBotDraftInput,
): CreateBotValidationIssue | null {
  if (input.name.trim().length === 0) return "missingName";
  if (input.summary.trim().length === 0) return "missingSummary";
  if (
    input.instanceId.trim().length === 0 ||
    input.instanceId === "t3code_no_provider" ||
    input.model.trim().length === 0
  ) {
    return "missingRunner";
  }
  return null;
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

const BOT_CONTEXT_PREFIX = "[Silan Bot Context:";
const TASK_MESSAGE_MARKER = "Task / message:";

export function stripBotGuidancePrefix(text: string): string {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith(BOT_CONTEXT_PREFIX)) {
    return text;
  }
  const markerIndex = trimmed.lastIndexOf(TASK_MESSAGE_MARKER);
  if (markerIndex === -1) {
    return text;
  }
  const extracted = trimmed.slice(markerIndex + TASK_MESSAGE_MARKER.length).trim();
  return extracted.length > 0 ? extracted : text;
}

export interface ResolvedBotJoinedSpace {
  readonly spaceId: SilanSpaceId;
  readonly title: string;
  readonly monogram: string;
  readonly role: SilanBotProjectRole;
  readonly access: SilanBotAccessLevel;
  readonly whoCanAssign: "silanOnly" | "spaceLead";
  readonly maxHelpers: number;
  readonly isPureResearch: boolean;
  readonly mounts: ReadonlyArray<SilanSpaceMount>;
  readonly primaryMountTitle: string | null;
}

function pickPrimaryMount(mounts: ReadonlyArray<SilanSpaceMount>): SilanSpaceMount | null {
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

function formatMountShortLabel(mount: SilanSpaceMount): string {
  if (mount.label && mount.label.trim().length > 0) return mount.label.trim();
  if (mount.repoTitle && mount.repoTitle.trim().length > 0) return mount.repoTitle.trim();
  if (mount.workspaceRoot) {
    const base = mount.workspaceRoot.replace(/\/+$/u, "").split("/").at(-1);
    if (base) return base;
  }
  return mount.projectId;
}

export function isTemporaryBotSpaceLocked(
  bot: Pick<SilanBotRosterEntry, "tenancy" | "spaceId">,
): boolean {
  return bot.tenancy === "temporary" && bot.spaceId !== undefined && bot.spaceId !== null;
}

export function resolveBotJoinedSpaces(
  bot: Pick<SilanBotRosterEntry, "tenancy" | "spaceId" | "spaceMemberships" | "memberships">,
  spaces: ReadonlyArray<SilanSpaceEntry>,
): ReadonlyArray<ResolvedBotJoinedSpace> {
  const spacesById = new Map(spaces.map((space) => [space.id, space] as const));
  const explicit = bot.spaceMemberships ?? [];
  const result: Array<ResolvedBotJoinedSpace> = [];
  const seenSpaceIds = new Set<SilanSpaceId>();

  for (const membership of explicit) {
    if (seenSpaceIds.has(membership.spaceId)) continue;
    seenSpaceIds.add(membership.spaceId);
    const space = spacesById.get(membership.spaceId);
    const mounts = space?.mounts ?? [];
    const primaryMount = pickPrimaryMount(mounts);
    const title = space?.title ?? membership.spaceId;
    result.push({
      spaceId: membership.spaceId,
      title,
      monogram: getSilanSpaceMonogram(title),
      role: membership.role,
      access: membership.role === "reviewer" ? "readOnly" : membership.access,
      whoCanAssign:
        membership.whoCanAssign === "spaceLead" || membership.whoCanAssign === "projectLead"
          ? "spaceLead"
          : "silanOnly",
      maxHelpers: membership.maxHelpers,
      isPureResearch: mounts.length === 0,
      mounts,
      primaryMountTitle: primaryMount ? formatMountShortLabel(primaryMount) : null,
    });
  }

  // Fallback for bots created before Space Slice B whose memberships only reference projectIds.
  if (result.length === 0 && bot.memberships.length > 0) {
    for (const projMembership of bot.memberships) {
      const matchedSpace = spaces.find((space) =>
        space.mounts.some((mount) => mount.projectId === projMembership.projectId),
      );
      if (!matchedSpace || seenSpaceIds.has(matchedSpace.id)) continue;
      seenSpaceIds.add(matchedSpace.id);
      const primaryMount = pickPrimaryMount(matchedSpace.mounts);
      result.push({
        spaceId: matchedSpace.id,
        title: matchedSpace.title,
        monogram: getSilanSpaceMonogram(matchedSpace.title),
        role: projMembership.role,
        access: projMembership.role === "reviewer" ? "readOnly" : projMembership.access,
        whoCanAssign:
          projMembership.whoCanAssign === "spaceLead" ||
          projMembership.whoCanAssign === "projectLead"
            ? "spaceLead"
            : "silanOnly",
        maxHelpers: projMembership.maxHelpers,
        isPureResearch: matchedSpace.mounts.length === 0,
        mounts: matchedSpace.mounts,
        primaryMountTitle: primaryMount ? formatMountShortLabel(primaryMount) : null,
      });
    }
  }

  return result;
}

export type ResolvedBotLaunchTarget =
  | {
      readonly kind: "spaceMount";
      readonly spaceId: SilanSpaceId;
      readonly mountId: SilanSpaceMountId;
      readonly projectId: ProjectId;
      readonly spaceTitle: string;
      readonly mountTitle: string;
      readonly alreadyMember: boolean;
    }
  | {
      readonly kind: "pureResearchOnly";
      readonly spaceId: SilanSpaceId;
      readonly spaceTitle: string;
    }
  | {
      readonly kind: "legacyProject";
      readonly projectId: ProjectId;
    }
  | {
      readonly kind: "none";
    };

export function resolveBotLaunchTarget(input: {
  readonly bot: Pick<
    SilanBotRosterEntry,
    "tenancy" | "spaceId" | "spaceMemberships" | "memberships"
  >;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly preferredSpaceId?: SilanSpaceId | null;
  readonly fallbackProjectId?: ProjectId | null;
}): ResolvedBotLaunchTarget {
  const joined = resolveBotJoinedSpaces(input.bot, input.spaces);
  const joinedIds = new Set(joined.map((item) => item.spaceId));

  const trySpace = (
    space: Pick<ResolvedBotJoinedSpace, "spaceId" | "title" | "mounts">,
    alreadyMember: boolean,
  ): Extract<ResolvedBotLaunchTarget, { kind: "spaceMount" }> | null => {
    const readyMounts = space.mounts.filter((m) => m.status === "ready" && !m.missing);
    const chosen = readyMounts.find((m) => m.isDefault) ?? readyMounts[0];
    if (!chosen) return null;
    return {
      kind: "spaceMount",
      spaceId: space.spaceId,
      mountId: chosen.id,
      projectId: chosen.projectId,
      spaceTitle: space.title,
      mountTitle: formatMountShortLabel(chosen),
      alreadyMember,
    };
  };

  if (input.preferredSpaceId) {
    const preferredJoined = joined.find((s) => s.spaceId === input.preferredSpaceId);
    if (preferredJoined) {
      const mounted = trySpace(preferredJoined, true);
      if (mounted) return mounted;
      return {
        kind: "pureResearchOnly",
        spaceId: preferredJoined.spaceId,
        spaceTitle: preferredJoined.title,
      };
    }
    const preferredSpace = input.spaces.find((s) => s.id === input.preferredSpaceId);
    if (preferredSpace && !isTemporaryBotSpaceLocked(input.bot)) {
      const mounted = trySpace(
        {
          spaceId: preferredSpace.id,
          title: preferredSpace.title,
          mounts: preferredSpace.mounts,
        },
        joinedIds.has(preferredSpace.id),
      );
      if (mounted) return mounted;
      return {
        kind: "pureResearchOnly",
        spaceId: preferredSpace.id,
        spaceTitle: preferredSpace.title,
      };
    }
  }

  for (const item of joined) {
    const mounted = trySpace(item, true);
    if (mounted) return mounted;
  }

  if (joined.length > 0) {
    return {
      kind: "pureResearchOnly",
      spaceId: joined[0]!.spaceId,
      spaceTitle: joined[0]!.title,
    };
  }

  if (!isTemporaryBotSpaceLocked(input.bot)) {
    for (const space of input.spaces) {
      const mounted = trySpace(
        { spaceId: space.id, title: space.title, mounts: space.mounts },
        false,
      );
      if (mounted) return mounted;
    }
  }

  const firstLegacyProject = input.bot.memberships[0]?.projectId ?? input.fallbackProjectId ?? null;
  if (firstLegacyProject) {
    return { kind: "legacyProject", projectId: firstLegacyProject };
  }

  return { kind: "none" };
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
    primaryMount: pickPrimaryMount(matched.mounts),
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

type BotRunnerAvailability =
  | { readonly kind: "ready"; readonly providerLabel: string }
  | {
      readonly kind: "unauthenticated" | "notInstalled" | "disabled" | "unavailable";
      readonly providerLabel: string;
    };

function isModelAdvertisedByProvider(provider: ServerProvider, model: string): boolean {
  return (
    provider.models.length === 0 ||
    provider.models.some(
      (candidate) =>
        candidate.slug === model ||
        candidate.aliases?.some((alias) => alias.toLowerCase() === model.toLowerCase()),
    )
  );
}

interface ResolvedEffectiveBotRunner {
  readonly runner: SilanBotRunner;
  readonly isOverride: boolean;
  readonly overrideScope: SilanBotRunnerScope | null;
}

/** Resolves the Bot's active runner for a Group or conversation (group override > conversation override > default). */
export function resolveEffectiveBotRunner(input: {
  readonly bot: Pick<SilanBotRosterEntry, "id" | "defaultRunner">;
  readonly runnerOverrides?: ReadonlyArray<SilanBotRunnerOverride> | undefined;
  readonly groupId?: SilanBotGroupId | null | undefined;
  readonly conversationId?: SilanConversationId | null | undefined;
}): ResolvedEffectiveBotRunner {
  const overrides = input.runnerOverrides ?? [];
  if (input.groupId) {
    const groupMatch = overrides.find(
      (item) =>
        item.botId === input.bot.id &&
        item.scope.kind === "group" &&
        item.scope.groupId === input.groupId,
    );
    if (groupMatch) {
      return { runner: groupMatch.runner, isOverride: true, overrideScope: groupMatch.scope };
    }
  }
  if (input.conversationId) {
    const convMatch = overrides.find(
      (item) =>
        item.botId === input.bot.id &&
        item.scope.kind === "conversation" &&
        item.scope.conversationId === input.conversationId,
    );
    if (convMatch) {
      return { runner: convMatch.runner, isOverride: true, overrideScope: convMatch.scope };
    }
  }
  return { runner: input.bot.defaultRunner, isOverride: false, overrideScope: null };
}

export function diagnoseBotRunnerAvailability(
  bot: Pick<SilanBotRosterEntry, "defaultRunner">,
  providers: ReadonlyArray<ServerProvider>,
  providerLabelsByInstanceId?: ReadonlyMap<string, string>,
  effectiveRunner?: SilanBotRunner,
): BotRunnerAvailability {
  const runner = effectiveRunner ?? bot.defaultRunner;
  const instanceKey = String(runner.instanceId);
  const snapshot = providers.find((candidate) => candidate.instanceId === runner.instanceId);
  const providerLabel =
    snapshot?.displayName?.trim() || providerLabelsByInstanceId?.get(instanceKey) || instanceKey;

  if (providers.length === 0) {
    return { kind: "ready", providerLabel };
  }
  if (!snapshot) {
    return { kind: "unavailable", providerLabel };
  }
  if (!snapshot.installed) {
    return { kind: "notInstalled", providerLabel };
  }
  if (!snapshot.enabled) {
    return { kind: "disabled", providerLabel };
  }
  if (snapshot.auth.status === "unauthenticated") {
    return { kind: "unauthenticated", providerLabel };
  }
  if (
    (snapshot.status !== "ready" && snapshot.status !== "warning") ||
    !isModelAdvertisedByProvider(snapshot, runner.model)
  ) {
    return { kind: "unavailable", providerLabel };
  }
  return { kind: "ready", providerLabel };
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

function extractInlineNoteText(node: unknown): string {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object") return "";
  const record = node as Record<string, unknown>;
  if (typeof record.text === "string") return record.text;
  if (typeof record.label === "string") return record.label;
  if (Array.isArray(record.content)) {
    return record.content.map(extractInlineNoteText).join("");
  }
  return "";
}

export function extractSkillNoteBlockPlainText(block: SilanNoteBlockData): string {
  return block.content.map(extractInlineNoteText).join("").trim();
}

export function buildBotInstructionsUpdateChange(input: {
  readonly botId: SilanBotId;
  readonly expectedRevision: SilanRevision;
  readonly currentInstructions: string;
  readonly nextInstructions: string;
}): Extract<SilanBotChange, { action: "update" }> | null {
  const normalized = input.nextInstructions.trim();
  if (normalized === input.currentInstructions.trim()) {
    return null;
  }
  return {
    action: "update",
    botId: input.botId,
    expectedRevision: input.expectedRevision,
    instructions: normalized,
  };
}

export function buildSkillNoteBlockEditMutation(input: {
  readonly objectId: SilanWorkObjectId;
  readonly expectedRevision: SilanRevision;
  readonly block: {
    readonly id: SilanNoteBlock["id"];
    readonly data: SilanNoteBlockData;
  };
  readonly nextText: string;
}): Extract<SilanNoteMutation, { action: "edit" }> | null {
  const trimmed = input.nextText.trim();
  if (trimmed.length === 0) {
    return buildSkillNoteBlockDeleteMutation({
      objectId: input.objectId,
      expectedRevision: input.expectedRevision,
      blockId: input.block.id,
    });
  }
  if (trimmed === extractSkillNoteBlockPlainText(input.block.data)) {
    return null;
  }
  return {
    action: "edit",
    objectId: input.objectId,
    expectedRevision: input.expectedRevision,
    blocks: [
      {
        action: "put",
        block: {
          ...input.block.data,
          content: [{ type: "text", text: trimmed }],
        } as unknown as SilanNoteBlockData,
      },
    ],
  };
}

export function buildSkillNoteBlockDeleteMutation(input: {
  readonly objectId: SilanWorkObjectId;
  readonly expectedRevision: SilanRevision;
  readonly blockId: SilanNoteBlock["id"];
}): Extract<SilanNoteMutation, { action: "edit" }> {
  return {
    action: "edit",
    objectId: input.objectId,
    expectedRevision: input.expectedRevision,
    blocks: [{ action: "delete", blockId: input.blockId }],
  };
}

export type BotDirectDispatchReadiness =
  | { readonly kind: "ready" }
  | {
      readonly kind: "needsMount";
      readonly spaceId: SilanSpaceId;
      readonly spaceTitle: string;
    }
  | { readonly kind: "needsSpace" };

export function resolveBotDirectDispatchReadiness(input: {
  readonly hasActiveDirectAssignment: boolean;
  readonly launchTarget: ResolvedBotLaunchTarget;
}): BotDirectDispatchReadiness {
  if (input.hasActiveDirectAssignment) {
    return { kind: "ready" };
  }
  if (input.launchTarget.kind === "pureResearchOnly") {
    return {
      kind: "needsMount",
      spaceId: input.launchTarget.spaceId,
      spaceTitle: input.launchTarget.spaceTitle,
    };
  }
  if (input.launchTarget.kind === "none") {
    return { kind: "needsSpace" };
  }
  return { kind: "ready" };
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

export interface DraftBotSpaceRowLike {
  readonly rowKey: string;
  readonly spaceId: SilanSpaceId;
  readonly role: SilanBotProjectRole;
}

export function applyPrimaryBotSpaceSelection<T extends DraftBotSpaceRowLike>(input: {
  readonly rows: ReadonlyArray<T>;
  readonly nextSpaceId: SilanSpaceId | null;
  readonly defaultRole: SilanBotProjectRole;
  readonly makeRowKey: () => string;
}): ReadonlyArray<DraftBotSpaceRowLike> {
  if (input.nextSpaceId === null) {
    return input.rows.length <= 1 ? [] : input.rows.slice(1);
  }
  const existingIndex = input.rows.findIndex((row) => row.spaceId === input.nextSpaceId);
  if (existingIndex === 0) {
    return input.rows;
  }
  if (existingIndex > 0) {
    const matched = input.rows[existingIndex]!;
    return [matched, ...input.rows.slice(0, existingIndex), ...input.rows.slice(existingIndex + 1)];
  }
  if (input.rows.length === 0) {
    return [
      {
        rowKey: input.makeRowKey(),
        spaceId: input.nextSpaceId,
        role: input.defaultRole,
      },
    ];
  }
  const [first, ...rest] = input.rows;
  return [{ ...first!, spaceId: input.nextSpaceId }, ...rest];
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
