import { EnvironmentId, type ThreadId } from "@t3tools/contracts";
import type {
  SilanBotActivityState,
  SilanBotDecision,
  SilanBotGroupId,
  SilanBotId,
  SilanBotLiveActivity,
  SilanBotRosterEntry,
  SilanBotThreadAssignment,
  SilanGetBotRosterResult,
} from "@t3tools/contracts/silan/bots";
import type { SilanStreamEvent } from "@t3tools/contracts/silan/protocol";
import * as Schema from "effect/Schema";

const isEnvironmentId = Schema.is(EnvironmentId);

export type BotsIndexFlow = "create" | "draft" | "group";
export interface BotsIndexSearch {
  readonly environmentId?: EnvironmentId;
  readonly flow?: BotsIndexFlow;
  readonly withBotId?: string;
  readonly proposalBotId?: string;
  readonly keepBotId?: string;
}

export type BotDetailTab = "chat" | "tasks" | "skills" | "access";
export type BotDetailDialog = "keep" | "rename" | "assign";
export interface BotDetailSearch {
  readonly environmentId?: EnvironmentId;
  readonly tab?: BotDetailTab;
  readonly dialog?: BotDetailDialog;
}

export type BotGroupDialog = "dissolve" | "addMember" | "rename" | "transferLead";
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
  const withBotId = readOptionalTrimmed(raw.withBotId);
  const proposalBotId = readOptionalTrimmed(raw.proposalBotId);
  const keepBotId = readOptionalTrimmed(raw.keepBotId);
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(flow === undefined ? {} : { flow }),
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
  const dialog =
    raw.dialog === "keep" || raw.dialog === "rename" || raw.dialog === "assign"
      ? raw.dialog
      : undefined;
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
    raw.dialog === "dissolve" ||
    raw.dialog === "addMember" ||
    raw.dialog === "rename" ||
    raw.dialog === "transferLead"
      ? raw.dialog
      : undefined;
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(panel === undefined ? {} : { panel }),
    ...(dialog === undefined ? {} : { dialog }),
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
