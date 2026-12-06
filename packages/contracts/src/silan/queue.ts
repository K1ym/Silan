import * as Schema from "effect/Schema";

import {
  SilanConversation,
  SilanConversationId,
  SilanConversationMessage,
  SilanMessageAttachments,
  SilanMessageContentOrEmpty,
  SilanQueuedMessage,
  SilanQueuedMessageId,
  SilanRevision,
  SilanRunId,
} from "./domain.ts";
import {
  SilanCommandId,
  SilanMutationError,
  SilanReceipt,
  SilanRunProjection,
  hasUserMessageBody,
  userMessageFields,
} from "./runProtocol.ts";

export const SILAN_QUEUE_MAX_ITEMS = 8;

export const SilanListQueueInput = Schema.Struct({
  conversationId: SilanConversationId,
});
export type SilanListQueueInput = typeof SilanListQueueInput.Type;

export const SilanListQueueResult = Schema.Struct({
  queuedMessages: Schema.Array(SilanQueuedMessage),
});
export type SilanListQueueResult = typeof SilanListQueueResult.Type;

export const SilanQueueChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("enqueue"),
    ...userMessageFields,
    /**
     * `"queue"` (default): queue when Silan is replying or items are already queued; dispatch immediately when idle and queue is empty.
     * `"interrupt"`: interrupt the active reply (preserving partial output as `interrupted`) and dispatch this message immediately without touching existing queued items.
     */
    mode: Schema.optionalKey(Schema.Literals(["queue", "interrupt"])),
  }).check(hasUserMessageBody),
  Schema.Struct({
    action: Schema.Literal("edit"),
    queuedMessageId: SilanQueuedMessageId,
    expectedRevision: SilanRevision,
    content: SilanMessageContentOrEmpty,
    /** Omitted preserves existing attachments; an explicit array replaces them. */
    attachments: Schema.optionalKey(SilanMessageAttachments),
  }),
  Schema.Struct({
    action: Schema.Literal("cancel"),
    queuedMessageId: SilanQueuedMessageId,
    expectedRevision: Schema.optionalKey(SilanRevision),
  }),
  Schema.Struct({
    action: Schema.Literal("reorder"),
    queuedMessageId: SilanQueuedMessageId,
    /** Move before this item; `null` moves the item to the end of the queue. */
    beforeQueuedMessageId: Schema.NullOr(SilanQueuedMessageId),
  }),
  Schema.Struct({
    action: Schema.Literal("merge"),
    /** Omitted merges all currently queued items in order. */
    queuedMessageIds: Schema.optionalKey(
      Schema.Array(SilanQueuedMessageId).check(Schema.isMinLength(2)),
    ),
    /** Omitted joins non-empty contents with `"\n\n"`. */
    content: Schema.optionalKey(SilanMessageContentOrEmpty),
  }),
  Schema.Struct({
    action: Schema.Literal("sendNow"),
    /** Omitted sends the head queued item immediately (also resumes a paused queue). */
    queuedMessageId: Schema.optionalKey(SilanQueuedMessageId),
  }),
]);
export type SilanQueueChange = typeof SilanQueueChange.Type;

export const SilanMutateQueueInput = Schema.Struct({
  commandId: SilanCommandId,
  conversationId: SilanConversationId,
  change: SilanQueueChange,
});
export type SilanMutateQueueInput = typeof SilanMutateQueueInput.Type;

export const SilanMutateQueueResult = Schema.Struct({
  status: Schema.Literals(["queued", "dispatched", "updated"]),
  queuedMessages: Schema.Array(SilanQueuedMessage),
  queuedMessage: Schema.optionalKey(SilanQueuedMessage),
  conversation: Schema.optionalKey(SilanConversation),
  message: Schema.optionalKey(SilanConversationMessage),
  runId: Schema.optionalKey(SilanRunId),
  interruptedRun: Schema.optionalKey(SilanRunProjection),
  receipt: SilanReceipt,
});
export type SilanMutateQueueResult = typeof SilanMutateQueueResult.Type;

export class SilanQueueError extends Schema.TaggedError<SilanQueueError>()("SilanQueueError", {
  reason: Schema.Literals([
    "itemNotFound",
    "queueFull",
    "cannotMerge",
    "tooManyAttachments",
    "tooManyMaterials",
    "invalidChange",
  ]),
}) {
  override get message() {
    switch (this.reason) {
      case "itemNotFound":
        return "The queued message was not found.";
      case "queueFull":
        return "The conversation queue is full.";
      case "cannotMerge":
        return "At least two queued messages are required to merge.";
      case "tooManyAttachments":
        return "The merged message exceeds the maximum attachment count.";
      case "tooManyMaterials":
        return "The merged message exceeds the maximum material count.";
      case "invalidChange":
        return "The queue mutation is not valid for the current queue state.";
    }
  }
}

export const SilanQueueMutationError = Schema.Union([
  ...SilanMutationError.members,
  SilanQueueError,
]);
export type SilanQueueMutationError = typeof SilanQueueMutationError.Type;
