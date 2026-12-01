import type { ThreadId } from "@t3tools/contracts";
import type { SilanBotThreadAssignment } from "@t3tools/contracts/silan/bots";
import type { SilanConversation, SilanConversationId } from "@t3tools/contracts/silan/domain";
import type { SilanWork } from "@t3tools/contracts/silan/work";

export interface SilanAttentionConversationInput {
  readonly id: SilanConversationId;
  readonly updatedAt?: SilanConversation["updatedAt"] | null | undefined;
}

export interface SilanAttentionThreadAssignmentInput {
  readonly threadId: ThreadId;
  readonly parentThreadId?: SilanBotThreadAssignment["parentThreadId"] | undefined;
}

export type SilanAttentionWorkInput = Pick<
  SilanWork,
  "status" | "expiresAt" | "approval" | "delegation" | "acceptance"
> & {
  readonly conversationId?: SilanConversationId | undefined;
};

function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function indexSilanConversationUpdatedAt(
  conversations?: ReadonlyArray<SilanAttentionConversationInput> | undefined,
): ReadonlyMap<SilanConversationId, number> {
  const byId = new Map<SilanConversationId, number>();
  if (!conversations) return byId;
  for (const conversation of conversations) {
    const ms = parseTimestampMs(conversation.updatedAt);
    if (ms > 0) byId.set(conversation.id, ms);
  }
  return byId;
}

/** Sub-delegated Bot threads report back to their coordinating parent Bot rather than directly to the user. */
export function isSilanBotChildThreadConsumed(
  assignment: Pick<SilanAttentionThreadAssignmentInput, "parentThreadId"> | null | undefined,
): boolean {
  return assignment?.parentThreadId != null;
}

/**
 * True when a finished SilanWork has already been read back into Silan's conversation
 * (either via an explicit `consumedAt` stamp or because her conversation progressed at/after completion).
 * Always false while the work still needs user action (approval, clarification, failure, boundary review, acceptance)
 * or after an explicit user acceptance milestone.
 */
export function isSilanWorkResultConsumed(
  work: SilanAttentionWorkInput,
  conversationUpdatedAtMsById?: ReadonlyMap<SilanConversationId, number> | undefined,
  fallbackCompletedAtMs?: number | null | undefined,
): boolean {
  if (work.status !== "completed") return false;
  const delegation = work.delegation;
  const execution = delegation?.status;
  if (
    execution === "starting" ||
    execution === "running" ||
    execution === "clarification" ||
    execution === "failed" ||
    execution === "needsVerification"
  ) {
    return false;
  }
  const rawResultStatus = delegation?.result?.status;
  const resultStatus =
    rawResultStatus === "awaitingVerification" ? "executed" : rawResultStatus;
  if (
    resultStatus === "boundaryViolation" ||
    resultStatus === "verificationFailed" ||
    resultStatus === "verified" ||
    resultStatus === "userAccepted" ||
    resultStatus === "userRejected"
  ) {
    return false;
  }
  if (delegation?.consumedAt !== undefined) {
    return true;
  }
  if (work.conversationId === undefined) return false;
  const conversationUpdatedAtMs = conversationUpdatedAtMsById?.get(work.conversationId);
  if (conversationUpdatedAtMs === undefined) return false;
  const parsedFinishedAtMs = parseTimestampMs(delegation?.finishedAt ?? work.approval?.at);
  const finishedAtMs =
    parsedFinishedAtMs > 0
      ? parsedFinishedAtMs
      : typeof fallbackCompletedAtMs === "number" &&
          Number.isFinite(fallbackCompletedAtMs) &&
          fallbackCompletedAtMs > 0
        ? fallbackCompletedAtMs
        : 0;
  return finishedAtMs > 0 && conversationUpdatedAtMs >= finishedAtMs;
}

/**
 * Determines whether a thread's `"completion"` notification / unread badge should be suppressed
 * because its result was already consumed by Silan or a coordinating parent Bot.
 * Callers must apply this only to completion notifications, never to user-needed states
 * (approvals, input prompts, failures, or limits).
 */
export function shouldSuppressThreadCompletionNotification(input: {
  readonly threadId: ThreadId;
  readonly completedAt?: number | null | undefined;
  readonly works?: ReadonlyArray<SilanAttentionWorkInput> | undefined;
  readonly threadAssignments?: ReadonlyArray<SilanAttentionThreadAssignmentInput> | undefined;
  readonly conversations?: ReadonlyArray<SilanAttentionConversationInput> | undefined;
}): boolean {
  const assignment = input.threadAssignments?.find((item) => item.threadId === input.threadId);
  if (isSilanBotChildThreadConsumed(assignment)) {
    return true;
  }
  const matchingWork = input.works?.find((work) => work.delegation?.threadId === input.threadId);
  if (matchingWork) {
    const conversationUpdatedAtMsById = indexSilanConversationUpdatedAt(input.conversations);
    return isSilanWorkResultConsumed(matchingWork, conversationUpdatedAtMsById, input.completedAt);
  }
  return false;
}
