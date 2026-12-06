import {
  resolveSilanClientTimeZone,
  resolveSilanClientUiLocale,
} from "@t3tools/client-runtime/operations/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { hasSilanErrorTag } from "@t3tools/client-runtime/state/silan";
import { type EnvironmentId, type ServerProvider } from "@t3tools/contracts";
import type {
  SilanBotGroup,
  SilanBotId,
  SilanBotRosterEntry,
  SilanBotRunnerOverride,
  SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import {
  SilanQueuedMessageId,
  SilanRevision,
  type SilanQueuedMessage as ContractSilanQueuedMessage,
} from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import {
  buildSilanRunRequestOverrides,
  resetOnceComposerOverrides,
  type SilanComposerOverrideState,
} from "../../../components/silan/silanComposerPill.logic";
import {
  INITIAL_SILAN_QUEUE_CLOUD_STATE,
  SILAN_QUEUE_MAX_ITEMS,
  computeReorderBeforeQueuedMessageId,
  extractSilanQueueFailureMessage,
  formatSilanQueueErrorMessage,
  fromServerQueuedMessage,
  mergeWithdrawnQueueItemIntoDraft,
  type SilanQueueTargetMention,
  type SilanQueuedMessage,
} from "../../../components/silan/silanQueueCloud.logic";
import {
  selectSilanQueueState,
  useSilanQueueStore,
} from "../../../components/silan/silanQueueStore";
import { isElectron } from "../../../env";
import { randomUUID } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { diagnoseBotRunnerAvailability, resolveEffectiveBotRunner } from "../botState.logic";
import {
  applyGroupAtMention,
  buildGroupSilanRunRequest,
  buildMixedMergedGroupQueuePayload,
  deriveBotAvatarRingState,
  detectGroupAtTrigger,
  extractLeadingGroupMentionTarget,
  filterCancelledServerQueueMessages,
  planGroupQueueMerge,
  type BotAvatarRingState,
  type GroupMemberPresenceSummary,
} from "../groupState.logic";

export interface GroupAtOption {
  readonly id: string;
  readonly name: string;
  readonly kind: "bot" | "silan";
  readonly avatarSeed?: string;
  readonly ringState?: BotAvatarRingState;
  readonly subtitle: string;
  readonly statusLabel: string | null;
  readonly statusTone: "work" | "wait" | null;
}

export function useGroupComposerQueue({
  environmentId,
  groupId,
  group,
  rosterBots,
  runnerOverrides,
  rawProviders,
  providerLabelsByInstanceId,
  groupAssignments,
  shellsByThreadId,
  presence,
  groupServerQueueEnabled,
  serverGroupQueuedMessages,
  groupReplying,
  sending,
  savedModel,
  resolvedComposerModel,
  composerRef,
  onSetSending,
  onSetActionError,
  onSetComposerOverrides,
  onDispatchMessage,
  onStopGroupActive,
  onInterruptActiveAssignments,
  groupManualStoppedRef,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly groupId: string;
  readonly group: SilanBotGroup | null;
  readonly rosterBots: ReadonlyArray<SilanBotRosterEntry>;
  readonly runnerOverrides: ReadonlyArray<SilanBotRunnerOverride> | undefined;
  readonly rawProviders: ReadonlyArray<ServerProvider>;
  readonly providerLabelsByInstanceId: ReadonlyMap<string, string>;
  readonly groupAssignments: ReadonlyArray<SilanBotThreadAssignment>;
  readonly shellsByThreadId: ReadonlyMap<string, { readonly branch?: string | null }>;
  readonly presence: GroupMemberPresenceSummary | null;
  readonly groupServerQueueEnabled: boolean;
  readonly serverGroupQueuedMessages: ReadonlyArray<ContractSilanQueuedMessage>;
  readonly groupReplying: boolean;
  readonly sending: boolean;
  readonly savedModel: Parameters<typeof buildSilanRunRequestOverrides>[0]["savedModel"];
  readonly resolvedComposerModel: Parameters<typeof buildSilanRunRequestOverrides>[0]["selection"];
  readonly composerRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly onSetSending: (sending: boolean) => void;
  readonly onSetActionError: (error: string | null) => void;
  readonly onSetComposerOverrides: React.Dispatch<React.SetStateAction<SilanComposerOverrideState>>;
  readonly onDispatchMessage: (text: string) => Promise<boolean>;
  readonly onStopGroupActive: () => Promise<void>;
  readonly onInterruptActiveAssignments: () => Promise<void>;
  readonly groupManualStoppedRef: React.MutableRefObject<boolean>;
}) {
  const gt = useGT();
  const mutateQueue = useAtomCommand(silan.mutateQueue, { reportFailure: false });
  const listQueue = useAtomCommand(silan.listQueue, { reportFailure: false });

  const [composerText, setComposerText] = useState<string>("");
  const [caretOffset, setCaretOffset] = useState<number>(0);
  const [activeAtIndex, setActiveAtIndex] = useState<number>(0);
  const [dismissedAtKey, setDismissedAtKey] = useState<string | null>(null);

  const groupQueueScopeKey = environmentId !== null ? `group:${environmentId}:${groupId}` : null;
  const groupQueueState = useSilanQueueStore((s) =>
    groupQueueScopeKey
      ? selectSilanQueueState(s.byScope, groupQueueScopeKey)
      : INITIAL_SILAN_QUEUE_CLOUD_STATE,
  );
  const lastLandedGroupContent = useSilanQueueStore((s) =>
    groupQueueScopeKey ? (s.lastLandedContentByScope[groupQueueScopeKey] ?? null) : null,
  );

  const prevGroupReplyingRef = useRef<boolean>(groupReplying);
  const groupDrainTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const groupDispatchRef = useRef<((text: string) => Promise<unknown>) | null>(null);
  const cancelledServerQueueIdsRef = useRef<Set<string>>(new Set());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest group message dispatcher reachable from drain timer callbacks
  useEffect(() => {
    groupDispatchRef.current = onDispatchMessage;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates local group queue and syncs server-backed @Silan queued messages into the unified cloud store
  useEffect(() => {
    if (!groupQueueScopeKey) return;
    useSilanQueueStore.getState().hydrateScope(groupQueueScopeKey);
    if (groupServerQueueEnabled && group) {
      const { visibleMessages, nextCancelledIds } = filterCancelledServerQueueMessages(
        serverGroupQueuedMessages,
        cancelledServerQueueIdsRef.current,
      );
      cancelledServerQueueIdsRef.current = nextCancelledIds;
      const botsMap = new Map(rosterBots.map((bot) => [bot.id, bot] as const));
      const mapped = visibleMessages.map((msg) => {
        const target = extractLeadingGroupMentionTarget(msg.content, group, botsMap);
        const mention: SilanQueueTargetMention =
          target.kind === "bot"
            ? {
                kind: "bot",
                label: `@${botsMap.get(target.botId)?.name ?? target.botId}`,
                name: botsMap.get(target.botId)?.name ?? target.botId,
                botId: target.botId,
                avatarSeed: botsMap.get(target.botId)?.avatar.seed ?? "eng",
              }
            : { kind: "silan", label: "@Silan", name: "Silan" };
        return fromServerQueuedMessage(msg, mention);
      });
      useSilanQueueStore.getState().mergeServerItemsPreservingLocal(groupQueueScopeKey, mapped);
    }
    return () => {
      for (const timer of groupDrainTimersRef.current) clearTimeout(timer);
      groupDrainTimersRef.current = [];
    };
  }, [group, groupQueueScopeKey, groupServerQueueEnabled, rosterBots, serverGroupQueuedMessages]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-drains the next group cloud once the current speaker finishes
  useEffect(() => {
    const prevReplying = prevGroupReplyingRef.current;
    prevGroupReplyingRef.current = groupReplying;
    if (groupReplying) {
      groupManualStoppedRef.current = false;
      return;
    }
    if (!groupQueueScopeKey || !prevReplying || groupManualStoppedRef.current) return;
    if (groupQueueState.items.length === 0 || groupQueueState.editingId !== null || sending) return;

    const head = groupQueueState.items[0];
    if (!head || head.status !== "queued" || head.source === "server") return;

    const dispatchHead = (id: string) => {
      const removed = useSilanQueueStore.getState().dequeue(groupQueueScopeKey, id);
      if (!removed) return;
      useSilanQueueStore.getState().markLandedContent(groupQueueScopeKey, removed.content);
      void groupDispatchRef.current?.(removed.content);
    };

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

    if (reducedMotion) {
      dispatchHead(head.id);
      return;
    }

    useSilanQueueStore.getState().markStatus(groupQueueScopeKey, head.id, "sending");
    const t1 = setTimeout(() => {
      useSilanQueueStore.getState().markStatus(groupQueueScopeKey, head.id, "leaving");
    }, 150);
    const t2 = setTimeout(() => {
      dispatchHead(head.id);
    }, 300);
    groupDrainTimersRef.current = [t1, t2];
  }, [
    groupManualStoppedRef,
    groupQueueScopeKey,
    groupQueueState.editingId,
    groupQueueState.items,
    groupReplying,
    sending,
  ]);

  const botsById = new Map<SilanBotId, SilanBotRosterEntry>(
    rosterBots.map((bot) => [bot.id, bot] as const),
  );

  const allAtOptions: ReadonlyArray<GroupAtOption> = group
    ? [
        ...group.members.flatMap((member) => {
          const bot = botsById.get(member.botId);
          if (!bot) return [];
          const ring = presence?.ringByBotId.get(member.botId) ?? deriveBotAvatarRingState(bot);
          const memberAssignment = groupAssignments.find((a) => a.botId === member.botId);
          const branch = memberAssignment
            ? (shellsByThreadId.get(memberAssignment.threadId)?.branch ?? null)
            : null;
          const roleWord = member.role === "reviewer" ? gt("Reviewing") : gt("Helping");
          const subtitle = branch
            ? `${gt("Running {branch}", { branch })} · ${roleWord}`
            : bot.activity.headline?.trim()
              ? `${member.role === "reviewer" ? gt("Read-only review") : roleWord} · ${bot.activity.headline.trim()}`
              : bot.summary || roleWord;
          const effectiveRunner = resolveEffectiveBotRunner({
            bot,
            runnerOverrides,
            groupId: group.id,
            conversationId: group.conversationId,
          }).runner;
          const runnerAvailability = diagnoseBotRunnerAvailability(
            bot,
            rawProviders,
            providerLabelsByInstanceId,
            effectiveRunner,
          );
          const statusTone: "work" | "wait" | null =
            ring === "needsYou" || runnerAvailability.kind === "unauthenticated"
              ? "wait"
              : ring === "working" || ring === "thinking"
                ? "work"
                : null;
          const statusLabel =
            ring === "needsYou"
              ? gt("Needs approval")
              : runnerAvailability.kind === "unauthenticated"
                ? gt("Not signed in")
                : statusTone === "work"
                  ? gt("Working", { $context: "silan group member status" })
                  : null;
          return [
            {
              id: `bot:${bot.id}`,
              name: bot.name,
              kind: "bot" as const,
              avatarSeed: bot.avatar.seed,
              ringState: ring,
              subtitle,
              statusLabel,
              statusTone,
            },
          ];
        }),
        {
          id: "silan",
          name: "Silan",
          kind: "silan" as const,
          subtitle:
            group.lead.kind === "silan"
              ? gt("Group lead · final call & merge to main")
              : gt("Coordinates context & notes"),
          statusLabel: null,
          statusTone: null,
        },
      ]
    : [];

  const rawAtTrigger = detectGroupAtTrigger(composerText, caretOffset);
  const atTriggerKey = rawAtTrigger ? `${rawAtTrigger.startIndex}:${rawAtTrigger.query}` : null;
  const activeAtTrigger = rawAtTrigger && atTriggerKey !== dismissedAtKey ? rawAtTrigger : null;
  const filteredAtOptions = activeAtTrigger
    ? allAtOptions.filter((option) => {
        const q = activeAtTrigger.query.trim().toLowerCase();
        if (!q) return true;
        return option.name.toLowerCase().includes(q);
      })
    : [];
  const clampedAtIndex =
    filteredAtOptions.length === 0 ? 0 : Math.min(activeAtIndex, filteredAtOptions.length - 1);

  const selectAtOption = (option: GroupAtOption) => {
    if (!activeAtTrigger) return;
    const applied = applyGroupAtMention(composerText, activeAtTrigger, option.name);
    setComposerText(applied.nextText);
    setCaretOffset(applied.nextCaretOffset);
    setDismissedAtKey(null);
    requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(applied.nextCaretOffset, applied.nextCaretOffset);
      }
    });
  };

  const resolveGroupQueueTarget = (text: string): SilanQueueTargetMention => {
    if (!group) {
      return { kind: "silan", label: "@Silan", name: "Silan" };
    }
    const target = extractLeadingGroupMentionTarget(text, group, botsById);
    if (target.kind === "bot") {
      const targetBot = botsById.get(target.botId);
      const name = targetBot?.name ?? target.botId;
      return {
        kind: "bot",
        label: `@${name}`,
        name,
        botId: target.botId,
        avatarSeed: targetBot?.avatar.seed ?? "eng",
      };
    }
    return {
      kind: "silan",
      label: "@Silan",
      name: "Silan",
    };
  };

  const serverSilanItemIds = new Set(serverGroupQueuedMessages.map((msg) => String(msg.id)));
  const serverSilanCloudItems = groupQueueState.items.filter((item) => item.source === "server");
  const displayGroupQueueItems = groupQueueState.items;

  const handleGroupQueueMutationFailure = (failure: unknown) => {
    if (
      environmentId &&
      group?.conversationId &&
      hasSilanErrorTag(failure, "SilanRevisionConflictError")
    ) {
      void listQueue({ environmentId, input: { conversationId: group.conversationId } });
    }
    onSetActionError(
      extractSilanQueueFailureMessage(failure, gt) ?? gt("Could not update the queue. Try again."),
    );
  };

  const handleSendGroupQueuedNow = async (id: string) => {
    if (!groupQueueScopeKey || !environmentId || !group) return;
    for (const timer of groupDrainTimersRef.current) clearTimeout(timer);
    groupDrainTimersRef.current = [];
    if (groupServerQueueEnabled && group.conversationId && serverSilanItemIds.has(id)) {
      const targetItem = serverSilanCloudItems.find((item) => item.id === id);
      if (targetItem) {
        useSilanQueueStore.getState().markLandedContent(groupQueueScopeKey, targetItem.content);
      }
      await onInterruptActiveAssignments();
      onSetActionError(null);
      const res = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId: group.conversationId,
          change: {
            action: "sendNow",
            queuedMessageId: SilanQueuedMessageId.make(id),
          },
        },
      });
      if (res._tag === "Failure") {
        handleGroupQueueMutationFailure(squashAtomCommandFailure(res));
      }
      return;
    }
    const removed = useSilanQueueStore.getState().dequeue(groupQueueScopeKey, id);
    if (!removed) return;
    if (groupReplying) {
      await onStopGroupActive();
    }
    useSilanQueueStore.getState().markLandedContent(groupQueueScopeKey, removed.content);
    await onDispatchMessage(removed.content);
  };

  const handleSaveGroupQueuedEdit = async () => {
    if (!groupQueueScopeKey || !environmentId || !group) return;
    const editingId = groupQueueState.editingId;
    const trimmed = groupQueueState.editDraft.trim();
    if (!editingId || trimmed.length === 0) return;
    if (groupServerQueueEnabled && group.conversationId && serverSilanItemIds.has(editingId)) {
      const targetItem = serverSilanCloudItems.find((item) => item.id === editingId);
      if (!targetItem) {
        useSilanQueueStore.getState().cancelEdit(groupQueueScopeKey);
        return;
      }
      onSetActionError(null);
      const res = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId: group.conversationId,
          change: {
            action: "edit",
            queuedMessageId: SilanQueuedMessageId.make(targetItem.id),
            expectedRevision: SilanRevision.make(targetItem.revision),
            content: trimmed,
          },
        },
      });
      if (res._tag === "Failure") {
        handleGroupQueueMutationFailure(squashAtomCommandFailure(res));
        return;
      }
      useSilanQueueStore.getState().cancelEdit(groupQueueScopeKey);
      return;
    }
    useSilanQueueStore.getState().saveEdit(groupQueueScopeKey, resolveGroupQueueTarget);
  };

  const restoreWithdrawnGroupItem = (item: SilanQueuedMessage) => {
    setComposerText(
      (prev) =>
        mergeWithdrawnQueueItemIntoDraft({
          draftText: prev,
          draftAttachments: [],
          draftMaterials: [],
          draftNoteReference: null,
          item,
        }).nextText,
    );
    composerRef.current?.focus();
  };

  const handleWithdrawGroupQueued = async (id: string) => {
    if (!groupQueueScopeKey || !environmentId || !group) return;
    const targetItem = groupQueueState.items.find((item) => item.id === id) ?? null;
    if (groupServerQueueEnabled && group.conversationId && serverSilanItemIds.has(id)) {
      onSetActionError(null);
      const res = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId: group.conversationId,
          change: {
            action: "cancel",
            queuedMessageId: SilanQueuedMessageId.make(id),
          },
        },
      });
      if (res._tag === "Failure") {
        handleGroupQueueMutationFailure(squashAtomCommandFailure(res));
        return;
      }
      cancelledServerQueueIdsRef.current.add(id);
      useSilanQueueStore.getState().withdraw(groupQueueScopeKey, id);
      if (targetItem) restoreWithdrawnGroupItem(targetItem);
      return;
    }
    useSilanQueueStore.getState().withdraw(groupQueueScopeKey, id);
    if (targetItem) restoreWithdrawnGroupItem(targetItem);
  };

  const handleReorderGroupQueued = async (id: string, direction: "up" | "down") => {
    if (!groupQueueScopeKey || !environmentId || !group) return;
    if (groupServerQueueEnabled && group.conversationId && serverSilanItemIds.has(id)) {
      const beforeId = computeReorderBeforeQueuedMessageId(serverSilanCloudItems, id, direction);
      if (beforeId === undefined) return;
      onSetActionError(null);
      const res = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId: group.conversationId,
          change: {
            action: "reorder",
            queuedMessageId: SilanQueuedMessageId.make(id),
            beforeQueuedMessageId: beforeId === null ? null : SilanQueuedMessageId.make(beforeId),
          },
        },
      });
      if (res._tag === "Failure") {
        handleGroupQueueMutationFailure(squashAtomCommandFailure(res));
      }
      return;
    }
    useSilanQueueStore.getState().reorder(groupQueueScopeKey, id, direction);
  };

  const handleMergeGroupQueued = async () => {
    if (!groupQueueScopeKey || !environmentId || !group) return;
    const mergePlan = planGroupQueueMerge({
      items: groupQueueState.items,
      serverQueueEnabled: groupServerQueueEnabled,
      hasConversationId: Boolean(group.conversationId),
    });
    if (mergePlan.kind === "noop") return;
    if (mergePlan.kind === "server" && group.conversationId) {
      const snapshot = groupQueueState.items;
      onSetActionError(null);
      const res = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId: group.conversationId,
          change: { action: "merge" },
        },
      });
      if (res._tag === "Failure") {
        handleGroupQueueMutationFailure(squashAtomCommandFailure(res));
        return;
      }
      useSilanQueueStore.getState().setMergedUndoSnapshot(groupQueueScopeKey, snapshot);
      useSilanQueueStore.getState().toggleExpanded(groupQueueScopeKey, false);
      return;
    }
    if (mergePlan.kind === "mixed" && group.conversationId) {
      onSetActionError(null);
      const cancelledServerItems: Array<SilanQueuedMessage> = [];
      for (const item of mergePlan.serverItems) {
        const res = await mutateQueue({
          environmentId,
          input: {
            commandId: SilanCommandId.make(randomUUID()),
            conversationId: group.conversationId,
            change: {
              action: "cancel",
              queuedMessageId: SilanQueuedMessageId.make(item.id),
            },
          },
        });
        if (res._tag === "Failure") {
          const store = useSilanQueueStore.getState();
          for (const cancelled of cancelledServerItems) {
            store.withdraw(groupQueueScopeKey, cancelled.id);
            store.enqueue(groupQueueScopeKey, { ...cancelled, source: "local" });
          }
          handleGroupQueueMutationFailure(squashAtomCommandFailure(res));
          return;
        }
        cancelledServerQueueIdsRef.current.add(item.id);
        cancelledServerItems.push(item);
      }
      const payload = buildMixedMergedGroupQueuePayload(
        mergePlan.mergeable,
        randomUUID(),
        new Date().toISOString(),
      );
      if (!payload) return;
      const store = useSilanQueueStore.getState();
      for (const item of mergePlan.mergeable) {
        store.withdraw(groupQueueScopeKey, item.id);
      }
      store.enqueue(groupQueueScopeKey, payload.mergedItem);
      store.setMergedUndoSnapshot(groupQueueScopeKey, payload.undoSnapshot);
      store.toggleExpanded(groupQueueScopeKey, false);
      store.selectItem(groupQueueScopeKey, payload.mergedItem.id);
      return;
    }
    useSilanQueueStore
      .getState()
      .mergeAll(groupQueueScopeKey, randomUUID(), new Date().toISOString());
  };

  const handleUndoMergeGroupQueued = async () => {
    if (!groupQueueScopeKey || !environmentId || !group) return;
    const snapshot = groupQueueState.mergedUndoSnapshot;
    const mergedHead = groupQueueState.items[0];
    if (!snapshot || snapshot.length < 2 || !mergedHead) return;
    if (!groupServerQueueEnabled || !group.conversationId || mergedHead.source !== "server") {
      useSilanQueueStore.getState().undoMerge(groupQueueScopeKey);
      return;
    }
    onSetActionError(null);
    const first = snapshot[0]!;
    const editRes = await mutateQueue({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        conversationId: group.conversationId,
        change: {
          action: "edit",
          queuedMessageId: SilanQueuedMessageId.make(mergedHead.id),
          expectedRevision: SilanRevision.make(mergedHead.revision),
          content: first.content,
        },
      },
    });
    if (editRes._tag === "Failure") {
      handleGroupQueueMutationFailure(squashAtomCommandFailure(editRes));
      return;
    }
    useSilanQueueStore.getState().setMergedUndoSnapshot(groupQueueScopeKey, null);
    const timeZone = resolveSilanClientTimeZone();
    const uiLocale = resolveSilanClientUiLocale();
    const runRequest = buildGroupSilanRunRequest({
      modelConfigured: true,
      overrides: buildSilanRunRequestOverrides({
        selection: resolvedComposerModel,
        savedModel,
      }),
    });
    for (const item of snapshot.slice(1)) {
      const enqRes = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId: group.conversationId,
          change: {
            action: "enqueue",
            content: item.content,
            clientMetadata: {
              surface: isElectron ? "desktop" : "web",
              ...(timeZone === undefined ? {} : { timeZone }),
              ...(uiLocale === undefined ? {} : { uiLocale }),
            },
            ...(runRequest ? { runRequest } : {}),
            mode: "queue",
          },
        },
      });
      if (enqRes._tag === "Failure") {
        handleGroupQueueMutationFailure(squashAtomCommandFailure(enqRes));
        return;
      }
    }
    useSilanQueueStore.getState().toggleExpanded(groupQueueScopeKey, true);
  };

  const handleSendGroupMessage = async () => {
    const trimmed = composerText.trim();
    if (trimmed.length === 0 || sending || !environmentId || !group) return;

    if ((groupReplying || displayGroupQueueItems.length > 0) && groupQueueScopeKey) {
      if (displayGroupQueueItems.length >= SILAN_QUEUE_MAX_ITEMS) {
        onSetActionError(formatSilanQueueErrorMessage("queueFull", gt));
        return;
      }
      const targetMention = resolveGroupQueueTarget(trimmed);
      if (targetMention.kind === "silan" && groupServerQueueEnabled && group.conversationId) {
        const timeZone = resolveSilanClientTimeZone();
        const uiLocale = resolveSilanClientUiLocale();
        const runOverrides = buildSilanRunRequestOverrides({
          selection: resolvedComposerModel,
          savedModel,
        });
        const runRequest = buildGroupSilanRunRequest({
          modelConfigured: true,
          overrides: runOverrides,
        });
        onSetSending(true);
        onSetActionError(null);
        const res = await mutateQueue({
          environmentId,
          input: {
            commandId: SilanCommandId.make(randomUUID()),
            conversationId: group.conversationId,
            change: {
              action: "enqueue",
              content: trimmed,
              clientMetadata: {
                surface: isElectron ? "desktop" : "web",
                ...(timeZone === undefined ? {} : { timeZone }),
                ...(uiLocale === undefined ? {} : { uiLocale }),
              },
              ...(runRequest ? { runRequest } : {}),
              mode: "queue",
            },
          },
        });
        onSetSending(false);
        if (res._tag === "Failure") {
          handleGroupQueueMutationFailure(squashAtomCommandFailure(res));
          return;
        }
        onSetComposerOverrides((prev) => resetOnceComposerOverrides(prev));
        setComposerText("");
        return;
      }
      useSilanQueueStore.getState().enqueue(groupQueueScopeKey, {
        id: randomUUID(),
        content: trimmed,
        target: targetMention,
      });
      setComposerText("");
      onSetActionError(null);
      return;
    }

    const cleared = await onDispatchMessage(trimmed);
    if (cleared) {
      setComposerText("");
    }
  };

  return {
    composerText,
    setComposerText,
    setCaretOffset,
    setActiveAtIndex,
    atTriggerKey,
    activeAtTrigger,
    filteredAtOptions,
    clampedAtIndex,
    setDismissedAtKey,
    selectAtOption,
    groupQueueScopeKey,
    groupQueueState,
    displayGroupQueueItems,
    lastLandedGroupContent,
    handleSendGroupQueuedNow,
    handleSaveGroupQueuedEdit,
    handleWithdrawGroupQueued,
    handleReorderGroupQueued,
    handleMergeGroupQueued,
    handleUndoMergeGroupQueued,
    handleSendGroupMessage,
  };
}
