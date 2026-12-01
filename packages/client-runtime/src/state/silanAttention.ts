import type { ThreadId } from "@t3tools/contracts";
import type { SilanBotThreadAssignment } from "@t3tools/contracts/silan/bots";
import type { SilanWork } from "@t3tools/contracts/silan/work";

export interface SilanAttentionThreadAssignmentInput {
  readonly threadId: ThreadId;
  readonly parentThreadId?: SilanBotThreadAssignment["parentThreadId"] | undefined;
}

export type SilanAttentionWorkInput = Pick<
  SilanWork,
  "status" | "expiresAt" | "approval" | "delegation" | "acceptance"
>;

/** Sub-delegated Bot threads report back to their coordinating parent Bot rather than directly to the user. */
export function isSilanBotChildThreadConsumed(
  assignment: Pick<SilanAttentionThreadAssignmentInput, "parentThreadId"> | null | undefined,
): boolean {
  return assignment?.parentThreadId != null;
}

/**
 * True only when the server stamped `delegation.consumedAt` after Silan read a finished
 * result back into her conversation. Always false while the work still needs user action
 * (approval, clarification, failure, boundary review, acceptance) or after an explicit user
 * acceptance milestone.
 */
export function isSilanWorkResultConsumed(work: SilanAttentionWorkInput): boolean {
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
  const resultStatus = rawResultStatus === "awaitingVerification" ? "executed" : rawResultStatus;
  if (
    resultStatus === "boundaryViolation" ||
    resultStatus === "verificationFailed" ||
    resultStatus === "verified" ||
    resultStatus === "userAccepted" ||
    resultStatus === "userRejected"
  ) {
    return false;
  }
  return delegation?.consumedAt !== undefined;
}

/**
 * Determines whether a thread's `"completion"` notification / unread badge should be suppressed
 * because its result was already consumed by Silan (`delegation.consumedAt`) or by a coordinating
 * parent Bot (`parentThreadId != null`). Callers must apply this only to completion notifications,
 * never to user-needed states (approvals, input prompts, failures, or limits).
 */
export function shouldSuppressThreadCompletionNotification(input: {
  readonly threadId: ThreadId;
  readonly works?: ReadonlyArray<SilanAttentionWorkInput> | undefined;
  readonly threadAssignments?: ReadonlyArray<SilanAttentionThreadAssignmentInput> | undefined;
}): boolean {
  const assignment = input.threadAssignments?.find((item) => item.threadId === input.threadId);
  if (isSilanBotChildThreadConsumed(assignment)) {
    return true;
  }
  const matchingWork = input.works?.find((work) => work.delegation?.threadId === input.threadId);
  if (matchingWork) {
    return isSilanWorkResultConsumed(matchingWork);
  }
  return false;
}
