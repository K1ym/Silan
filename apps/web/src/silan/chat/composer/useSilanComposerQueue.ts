import { useAtomValue } from "@effect/atom-react";
import {
  makeSilanPendingMessage,
  resolveSilanClientTimeZone,
} from "@t3tools/client-runtime/operations/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { hasSilanErrorTag, isSilanAccessDenied } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import {
  SilanQueuedMessageId,
  SilanRevision,
  type SilanConversation as Conversation,
  type SilanConversationId,
  type SilanQueuedMessage as ContractSilanQueuedMessage,
} from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import { useGT } from "gt-react";
import { useEffect, useRef, type RefObject } from "react";

import { isElectron } from "../../../env";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { randomUUID } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  INITIAL_SILAN_QUEUE_CLOUD_STATE,
  buildServerUndoMergeChanges,
  computeReorderBeforeQueuedMessageId,
  extractSilanQueueFailureMessage,
  fromServerQueuedMessage,
  shouldAutoDrainQueueOnRunTransition,
  type SilanQueuedMessage,
} from "../../../components/silan/silanQueueCloud.logic";
import {
  selectSilanQueueState,
  useSilanQueueStore,
} from "../../../components/silan/silanQueueStore";
import { emptyQueuedMessagesAtom } from "../state";
import type { SilanOptimisticUserMessage } from "../types";

export function useSilanComposerQueue({
  environmentId,
  conversationId,
  conversation,
  activeRun,
  latestRun,
  canStop,
  messageCount,
  modelConfigured,
  onOptimisticMessageChange,
  onRestoreWithdrawnItem,
  onDenied,
  onConflict,
  setError,
  setStopping,
  isSaving,
  markSaving,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly conversation: Conversation | null;
  readonly activeRun: SilanRunSummary | null | undefined;
  readonly latestRun: SilanRunSummary | null | undefined;
  readonly canStop: boolean;
  readonly messageCount: number;
  readonly modelConfigured: boolean;
  readonly onOptimisticMessageChange?:
    | ((message: SilanOptimisticUserMessage | null) => void)
    | undefined;
  readonly onRestoreWithdrawnItem?: ((item: SilanQueuedMessage) => void) | undefined;
  readonly onDenied: () => void;
  readonly onConflict: () => void;
  readonly setError: (message: string | null) => void;
  readonly setStopping: (stopping: boolean) => void;
  readonly isSaving: RefObject<boolean>;
  readonly markSaving: (saving: boolean) => void;
}) {
  const gt = useGT();
  const appendUserMessage = useAtomCommand(silan.appendUserMessage, { reportFailure: false });
  const stopRun = useAtomCommand(silan.stopRun);
  const mutateQueue = useAtomCommand(silan.mutateQueue, { reportFailure: false });
  const listQueue = useAtomCommand(silan.listQueue, { reportFailure: false });
  const serverQueueEnabled = useAtomValue(silan.queueCapability(environmentId));
  const serverQueuedMessages = useAtomValue(
    conversationId ? silan.queuedMessages(environmentId)(conversationId) : emptyQueuedMessagesAtom,
  );
  const queueScopeKey = conversationId ? `conv:${environmentId}:${conversationId}` : null;
  const queueState = useSilanQueueStore((s) =>
    queueScopeKey
      ? selectSilanQueueState(s.byScope, queueScopeKey)
      : INITIAL_SILAN_QUEUE_CLOUD_STATE,
  );
  const pendingPromotedRef = useRef<SilanQueuedMessage | null>(null);
  const prevActiveRunRef = useRef<boolean>(Boolean(activeRun));
  const activeRunRef = useRef(activeRun);
  const drainTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const latestConversationRef = useRef(conversation);
  const prevServerQueueRef = useRef<ReadonlyArray<ContractSilanQueuedMessage>>([]);
  const localCancelIdRef = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest run and conversation snapshot accessible inside drain timers without restarting them
  useEffect(() => {
    activeRunRef.current = activeRun;
    latestConversationRef.current = conversation;
  }, [activeRun, conversation]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors server-authoritative queuedMessages atom into cloud view store or hydrates fallback session queue
  useEffect(() => {
    if (!queueScopeKey) return;
    if (!serverQueueEnabled) {
      useSilanQueueStore.getState().hydrateScope(queueScopeKey);
      return () => {
        for (const timer of drainTimersRef.current) clearTimeout(timer);
        drainTimersRef.current = [];
      };
    }
    const prev = prevServerQueueRef.current;
    prevServerQueueRef.current = serverQueuedMessages;
    if (prev.length > 0 && serverQueuedMessages.length < prev.length) {
      const prevHead = prev[0];
      const stillPresent = prevHead
        ? serverQueuedMessages.some((item) => item.id === prevHead.id)
        : true;
      if (prevHead && !stillPresent && localCancelIdRef.current !== prevHead.id) {
        useSilanQueueStore.getState().markLandedContent(queueScopeKey, prevHead.content);
      }
    }
    localCancelIdRef.current = null;
    useSilanQueueStore.getState().replaceItemsFromServer(
      queueScopeKey,
      serverQueuedMessages.map((msg) => fromServerQueuedMessage(msg)),
    );
    return () => {
      for (const timer of drainTimersRef.current) clearTimeout(timer);
      drainTimersRef.current = [];
    };
  }, [queueScopeKey, serverQueueEnabled, serverQueuedMessages]);

  const dispatchQueuedItem = useStableCallback(async (item: SilanQueuedMessage) => {
    const activeConv = latestConversationRef.current;
    if (!activeConv || !queueScopeKey || isSaving.current) return;
    const pending = makeSilanPendingMessage({
      conversation: activeConv,
      text: item.content,
      ...(item.attachments?.length ? { attachments: item.attachments } : {}),
      surface: isElectron ? "desktop" : "web",
      commandId: randomUUID(),
      ...(item.noteReference ? { noteReference: item.noteReference } : {}),
      ...(modelConfigured
        ? {
            runRequest: {
              materials: item.materials ?? [],
              ...(item.runOverrides?.model !== undefined ? { model: item.runOverrides.model } : {}),
              ...(item.runOverrides?.reasoningEffort !== undefined
                ? { reasoningEffort: item.runOverrides.reasoningEffort }
                : {}),
            },
          }
        : {}),
    });
    if (!pending || pending._tag !== "Append") return;
    const sent = "content" in pending.input ? pending.input : undefined;
    useSilanQueueStore.getState().markLandedContent(queueScopeKey, item.content);
    if (sent && (sent.content.trim().length > 0 || (sent.attachments?.length ?? 0) > 0)) {
      onOptimisticMessageChange?.({
        commandId: pending.input.commandId,
        environmentId,
        conversationId: activeConv.id,
        baseMessageCount: messageCount,
        content: sent.content,
        ...(sent.attachments?.length ? { attachments: sent.attachments } : {}),
      });
    }
    markSaving(true);
    setError(null);
    const result = await appendUserMessage({ environmentId, input: pending.input });
    markSaving(false);
    onOptimisticMessageChange?.(null);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      if (isSilanAccessDenied(failure)) {
        onDenied();
        return;
      }
      if (
        hasSilanErrorTag(failure, "SilanRunRequestError") &&
        failure &&
        typeof failure === "object" &&
        "reason" in failure &&
        failure.reason === "busy"
      ) {
        pendingPromotedRef.current = item;
        return;
      }
      useSilanQueueStore.getState().enqueue(queueScopeKey, {
        id: item.id,
        content: item.content,
        createdAt: item.createdAt,
        ...(item.attachments ? { attachments: item.attachments } : {}),
        ...(item.materials ? { materials: item.materials } : {}),
        ...(item.noteReference ? { noteReference: item.noteReference } : {}),
        ...(item.runOverrides ? { runOverrides: item.runOverrides } : {}),
      });
      if (hasSilanErrorTag(failure, "SilanRevisionConflictError")) {
        onConflict();
        setError(gt("The conversation changed. Try saving again."));
      } else {
        setError(gt("Could not send the queued message. It is still waiting above."));
      }
    }
  });

  const handleQueueMutationFailure = useStableCallback(
    (failure: unknown, fallbackMessage: string) => {
      if (isSilanAccessDenied(failure)) {
        onDenied();
        return;
      }
      if (hasSilanErrorTag(failure, "SilanRevisionConflictError") && conversationId) {
        void listQueue({ environmentId, input: { conversationId } });
      }
      setError(extractSilanQueueFailureMessage(failure, gt) ?? fallbackMessage);
    },
  );

  const handleSendQueuedNow = useStableCallback(async (id: string) => {
    if (!queueScopeKey || !conversationId) return;
    if (serverQueueEnabled) {
      const targetItem = queueState.items.find((item) => item.id === id);
      if (targetItem) {
        useSilanQueueStore.getState().markLandedContent(queueScopeKey, targetItem.content);
      }
      setError(null);
      const result = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId,
          change: {
            action: "sendNow",
            queuedMessageId: SilanQueuedMessageId.make(id),
          },
        },
      });
      if (result._tag === "Failure") {
        handleQueueMutationFailure(
          squashAtomCommandFailure(result),
          gt("Could not send the queued message. It is still waiting above."),
        );
      }
      return;
    }
    for (const timer of drainTimersRef.current) clearTimeout(timer);
    drainTimersRef.current = [];
    const removed = useSilanQueueStore.getState().dequeue(queueScopeKey, id);
    if (!removed) return;
    if (activeRun && canStop) {
      pendingPromotedRef.current = removed;
      setStopping(true);
      const stopResult = await stopRun({
        environmentId,
        input: { conversationId, runId: activeRun.id, commandId: CommandId.make(randomUUID()) },
      });
      setStopping(false);
      if (stopResult._tag === "Failure") {
        if (isSilanAccessDenied(squashAtomCommandFailure(stopResult))) {
          onDenied();
          return;
        }
      }
      // If activeRun already cleared while awaiting stopRun, dispatch immediately; otherwise the run-transition effect will fire it.
      if (!activeRunRef.current) {
        const nextItem = pendingPromotedRef.current;
        pendingPromotedRef.current = null;
        if (nextItem) void dispatchQueuedItem(nextItem);
      }
      return;
    }
    void dispatchQueuedItem(removed);
  });

  const handleSaveQueuedEdit = useStableCallback(async () => {
    if (!queueScopeKey) return;
    if (!serverQueueEnabled || !conversationId) {
      useSilanQueueStore.getState().saveEdit(queueScopeKey);
      return;
    }
    const editingId = queueState.editingId;
    const trimmed = queueState.editDraft.trim();
    if (!editingId || trimmed.length === 0) return;
    const editingItem = queueState.items.find((item) => item.id === editingId);
    if (!editingItem) {
      useSilanQueueStore.getState().cancelEdit(queueScopeKey);
      return;
    }
    setError(null);
    const result = await mutateQueue({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        conversationId,
        change: {
          action: "edit",
          queuedMessageId: SilanQueuedMessageId.make(editingItem.id),
          expectedRevision: SilanRevision.make(editingItem.revision),
          content: trimmed,
        },
      },
    });
    if (result._tag === "Failure") {
      handleQueueMutationFailure(
        squashAtomCommandFailure(result),
        gt("Could not update the queue. Try again."),
      );
      return;
    }
    useSilanQueueStore.getState().cancelEdit(queueScopeKey);
  });

  const handleWithdrawQueued = useStableCallback(async (id: string) => {
    if (!queueScopeKey) return;
    const targetItem = queueState.items.find((item) => item.id === id) ?? null;
    if (!serverQueueEnabled || !conversationId) {
      useSilanQueueStore.getState().withdraw(queueScopeKey, id);
      if (targetItem) onRestoreWithdrawnItem?.(targetItem);
      return;
    }
    localCancelIdRef.current = id;
    setError(null);
    const result = await mutateQueue({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        conversationId,
        change: {
          action: "cancel",
          queuedMessageId: SilanQueuedMessageId.make(id),
        },
      },
    });
    if (result._tag === "Failure") {
      localCancelIdRef.current = null;
      handleQueueMutationFailure(
        squashAtomCommandFailure(result),
        gt("Could not update the queue. Try again."),
      );
      return;
    }
    if (targetItem) onRestoreWithdrawnItem?.(targetItem);
  });

  const handleReorderQueued = useStableCallback(async (id: string, direction: "up" | "down") => {
    if (!queueScopeKey) return;
    if (!serverQueueEnabled || !conversationId) {
      useSilanQueueStore.getState().reorder(queueScopeKey, id, direction);
      return;
    }
    const beforeId = computeReorderBeforeQueuedMessageId(queueState.items, id, direction);
    if (beforeId === undefined) return;
    setError(null);
    const result = await mutateQueue({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        conversationId,
        change: {
          action: "reorder",
          queuedMessageId: SilanQueuedMessageId.make(id),
          beforeQueuedMessageId: beforeId === null ? null : SilanQueuedMessageId.make(beforeId),
        },
      },
    });
    if (result._tag === "Failure") {
      handleQueueMutationFailure(
        squashAtomCommandFailure(result),
        gt("Could not update the queue. Try again."),
      );
    }
  });

  const handleMergeQueued = useStableCallback(async () => {
    if (!queueScopeKey) return;
    if (!serverQueueEnabled || !conversationId) {
      useSilanQueueStore.getState().mergeAll(queueScopeKey, randomUUID(), new Date().toISOString());
      return;
    }
    const snapshot = queueState.items;
    if (snapshot.length < 2) return;
    setError(null);
    const result = await mutateQueue({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        conversationId,
        change: { action: "merge" },
      },
    });
    if (result._tag === "Failure") {
      handleQueueMutationFailure(
        squashAtomCommandFailure(result),
        gt("Could not update the queue. Try again."),
      );
      return;
    }
    useSilanQueueStore.getState().setMergedUndoSnapshot(queueScopeKey, snapshot);
    useSilanQueueStore.getState().toggleExpanded(queueScopeKey, false);
  });

  const handleUndoMergeQueued = useStableCallback(async () => {
    if (!queueScopeKey) return;
    if (!serverQueueEnabled || !conversationId) {
      useSilanQueueStore.getState().undoMerge(queueScopeKey);
      return;
    }
    const snapshot = queueState.mergedUndoSnapshot;
    const mergedHead = queueState.items[0];
    if (!snapshot || snapshot.length < 2 || !mergedHead) return;
    setError(null);
    const { editHead, enqueueTail } = buildServerUndoMergeChanges({
      mergedHead: { id: mergedHead.id, revision: mergedHead.revision },
      snapshot,
      modelConfigured,
      surface: isElectron ? "desktop" : "web",
      timeZone: resolveSilanClientTimeZone(),
    });
    const editRes = await mutateQueue({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        conversationId,
        change: {
          action: "edit",
          queuedMessageId: SilanQueuedMessageId.make(editHead.queuedMessageId),
          expectedRevision: SilanRevision.make(editHead.expectedRevision),
          content: editHead.content,
          attachments: editHead.attachments,
        },
      },
    });
    if (editRes._tag === "Failure") {
      handleQueueMutationFailure(
        squashAtomCommandFailure(editRes),
        gt("Could not update the queue. Try again."),
      );
      return;
    }
    useSilanQueueStore.getState().setMergedUndoSnapshot(queueScopeKey, null);
    for (const change of enqueueTail) {
      const enqRes = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId,
          change,
        },
      });
      if (enqRes._tag === "Failure") {
        handleQueueMutationFailure(
          squashAtomCommandFailure(enqRes),
          gt("Could not update the queue. Try again."),
        );
        return;
      }
    }
    useSilanQueueStore.getState().toggleExpanded(queueScopeKey, true);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drains the next floating cloud after a run completes when running against a server without durable queue support
  useEffect(() => {
    const prevActive = prevActiveRunRef.current;
    const nextActive = Boolean(activeRun);
    prevActiveRunRef.current = nextActive;

    if (!queueScopeKey || serverQueueEnabled) return;
    if (!nextActive && pendingPromotedRef.current) {
      const promoted = pendingPromotedRef.current;
      pendingPromotedRef.current = null;
      void dispatchQueuedItem(promoted);
      return;
    }

    if (
      !shouldAutoDrainQueueOnRunTransition({
        previousActive: prevActive,
        nextActive,
        latestRunStatus: latestRun?.status ?? null,
        queuedCount: queueState.items.length,
        isEditing: queueState.editingId !== null,
        isSending: isSaving.current,
      })
    ) {
      return;
    }

    const head = queueState.items[0];
    if (!head || head.status !== "queued") return;

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

    if (reducedMotion) {
      const dequeued = useSilanQueueStore.getState().dequeue(queueScopeKey, head.id);
      if (dequeued) void dispatchQueuedItem(dequeued);
      return;
    }

    useSilanQueueStore.getState().markStatus(queueScopeKey, head.id, "sending");
    const t1 = setTimeout(() => {
      useSilanQueueStore.getState().markStatus(queueScopeKey, head.id, "leaving");
    }, 150);
    const t2 = setTimeout(() => {
      const dequeued = useSilanQueueStore.getState().dequeue(queueScopeKey, head.id);
      if (dequeued) void dispatchQueuedItem(dequeued);
    }, 300);
    drainTimersRef.current = [t1, t2];
  }, [
    activeRun,
    dispatchQueuedItem,
    isSaving,
    latestRun?.status,
    queueScopeKey,
    queueState.editingId,
    queueState.items,
    serverQueueEnabled,
  ]);

  return {
    queueScopeKey,
    queueState,
    serverQueueEnabled,
    handleSendQueuedNow,
    handleSaveQueuedEdit,
    handleQueueMutationFailure,
    handleWithdrawQueued,
    handleReorderQueued,
    handleMergeQueued,
    handleUndoMergeQueued,
  };
}
