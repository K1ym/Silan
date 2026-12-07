import type { SilanObjectRef } from "@t3tools/contracts/silan/domain";
import { CommandId, type ChatFileAttachment, type EnvironmentId } from "@t3tools/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { resolveSilanClientTimeZone } from "@t3tools/client-runtime/operations/silan";
import { hasSilanErrorTag, isSilanAccessDenied } from "@t3tools/client-runtime/state/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  SilanCredentialRequestRecord,
  SilanCredentialSummary,
  SilanListCredentialsResult,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanRevision,
  type SilanCodingProviderSetupCard,
  type SilanConversation as Conversation,
  type SilanConversationId,
  type SilanConversationMessage,
  type SilanMessageId,
  type SilanRunId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { useRouter } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { isElectron } from "../../../env";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { useClientSettings } from "../../../hooks/useSettings";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { observeResize } from "../../../lib/observeResize";
import { randomUUID } from "../../../lib/utils";
import { workspaceAreaProps } from "../../../lib/workspaceFocus";
import {
  silanTopicPanelRef,
  type SilanWorkSubtab,
  useRightPanelStore,
} from "../../../rightPanelStore";
import { navigateToSilanCompanion } from "../../shell/silanCompanionNavigation";
import { isInternalGroupSeedMessage } from "../../bots/botState.logic";
import { focusSilanComposer, rememberSilanRouteSelection } from "../../shell/silanShellState";
import {
  readSilanConversationScroll,
  saveSilanConversationScroll,
  silanConversationScrollKey,
} from "../../shell/silanThreadReturn";
import { SilanSpaceProposalSlot } from "../../spaces";
import { useSilanSpaces } from "../../spaces/silanSpacesQuery";
import { serverEnvironment } from "../../../state/server";
import { silan, silanDrafts } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Button } from "../../../components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "../../../components/ui/empty";
import { toastManager } from "../../../components/ui/toast";
import { type CodingProviderSetupReadyItem } from "../../../components/silan/CodingProviderSetupCard";
import {
  buildSilanComposerModelChoices,
  buildSilanRunRequestOverrides,
  resetOnceComposerOverrides,
  resolveEffectiveComposerSelection,
} from "../../../components/silan/silanComposerPill.logic";
import { useSilanQueueStore } from "../../../components/silan/silanQueueStore";
import {
  formatSilanRecoveryFailureMessage,
  nextSilanScrollFollowState,
} from "../../../components/silan/SilanConversation.logic";
import {
  composerOverrideScopeKey,
  readComposerOverrideState,
  updateComposerOverrideState,
} from "../composer/composerOverridesStore";
import { type SilanCitationEntity, type SilanEntityPauseState } from "../stream/SilanEntityChip";
import { classifySilanWork, partitionConversationWorks } from "../thinking/WorkApproval.logic";
import { useConversationWorks, WorkEntries, WorkListError } from "../thinking/WorkApproval";
import { emptyRuns, noBusy } from "../state";
import type { SilanOptimisticUserMessage } from "../types";
import { shouldRetryAsResendWithModelOverride } from "./runRecovery.logic";
import {
  SilanOptimisticMessageRow,
  SilanTimelineJumpPill,
  SilanTimelineLoadMore,
  SilanTimelineMessageRow,
} from "./SilanTimelineMessageRow";
import { SilanCredentialRequestCard } from "../credentials/SilanCredentialRequestCard";
import {
  partitionConversationCredentialRequests,
  resolveCredentialRequestDisplayStatus,
} from "../credentials/silanChatCredentials.logic";

const emptyCredentialRequestsAtom = Atom.make<ReadonlyArray<SilanCredentialRequestRecord>>([]);
const noCredentialListPermissionAtom = Atom.make(false);
const emptyCredentialsResultAtom = Atom.make(AsyncResult.initial<SilanListCredentialsResult>());
const emptyCredentialsList: ReadonlyArray<SilanCredentialSummary> = [];

export function SilanTimeline({
  environmentId,
  explicitEnvironmentId,
  conversationId,
  hostRef,
  detailsCardMode: _detailsCardMode,
  conversation,
  conversations,
  messages,
  focusMessageId,
  focusRunId,
  focusPending = false,
  focusNotFound = false,
  optimisticMessage,
  notes,
  memories,
  understandingSupported: _understandingSupported,
  noteReference,
  onOpenNotes,
  onOpenWorkInPanel,
  onWriteReplyToNote,
  onOpenModelPicker,
  modelConfigured,
  canSave,
  detailFailure,
  detailError,
  retry,
  onConflict,
  onDenied,
  pending,
  more,
  editingMessageId,
  onEditingMessageIdChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId | null;
  readonly hostRef: ReturnType<typeof silanTopicPanelRef>;
  readonly detailsCardMode?: "inline" | "popover" | undefined;
  readonly conversation: Conversation | null;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly messages: ReadonlyArray<SilanConversationMessage>;
  readonly focusMessageId?: SilanMessageId | undefined;
  readonly focusRunId?: SilanRunId | undefined;
  readonly focusPending?: boolean | undefined;
  readonly focusNotFound?: boolean | undefined;
  readonly optimisticMessage?: SilanOptimisticUserMessage | null | undefined;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
  readonly understandingSupported: boolean;
  readonly noteReference: SilanObjectRef | null;
  readonly onOpenNotes: (pageId?: SilanWorkObjectId, title?: string) => void;
  readonly onOpenWorkInPanel: (work: SilanWork, subtab?: SilanWorkSubtab) => void;
  readonly onWriteReplyToNote?: ((markdown: string) => Promise<boolean>) | undefined;
  readonly onOpenModelPicker?: (() => void) | undefined;
  readonly modelConfigured: boolean;
  readonly canSave: boolean;
  readonly detailFailure: unknown;
  readonly detailError: boolean;
  readonly retry: () => void;
  readonly onConflict: () => void;
  readonly onDenied: () => void;
  readonly pending: boolean;
  readonly more: {
    readonly environmentId: EnvironmentId;
    readonly conversationId: SilanConversationId;
  } | null;
  readonly editingMessageId?: SilanMessageId | null | undefined;
  readonly onEditingMessageIdChange?: ((messageId: SilanMessageId | null) => void) | undefined;
}) {
  const gt = useGT();
  const router = useRouter();
  const registry = useContext(RegistryContext);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const viewport = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [behind, setBehind] = useState(false);
  const [scrolledUp, setScrolledUp] = useState(() => {
    const saved = readSilanConversationScroll(environmentId, conversationId);
    return Boolean(saved && !saved.followBottom && saved.scrollTop > 0);
  });
  const [behindNewCount, setBehindNewCount] = useState(0);
  const visibleOptimisticMessage =
    optimisticMessage && messages.length <= optimisticMessage.baseMessageCount
      ? optimisticMessage
      : null;
  const newest = visibleOptimisticMessage?.commandId ?? messages.at(-1)?.id;
  const canFork = useAtomValue(silan.canFork(environmentId));
  const canAppend = useAtomValue(silan.appendUserMessage.permissionAtom(environmentId));
  const canEditLastMessagePerm = useAtomValue(
    typeof silan.editAndResendLastMessage?.permissionAtom === "function"
      ? silan.editAndResendLastMessage.permissionAtom(environmentId)
      : noCredentialListPermissionAtom,
  );
  const canMutateMemory = useAtomValue(silan.mutateMemoryEntry.permissionAtom(environmentId));
  const mutateMemoryEntry = useAtomCommand(silan.mutateMemoryEntry, { reportFailure: false });
  const { spacesById } = useSilanSpaces(environmentId);
  const botRosterResult = useAtomValue(silan.botRosterAtom(environmentId));
  const bots = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value.bots : [];
  const nowMs = useNowSecond();
  const credentialRequests = useAtomValue(
    conversationId && typeof silan.conversationCredentialRequestsAtom === "function"
      ? silan.conversationCredentialRequestsAtom(environmentId, conversationId)
      : emptyCredentialRequestsAtom,
  );
  const canListCredentials = useAtomValue(
    typeof silan.listCredentials?.permissionAtom === "function"
      ? silan.listCredentials.permissionAtom(environmentId)
      : noCredentialListPermissionAtom,
  );
  const credentialsResult = useAtomValue(
    canListCredentials && typeof silan.credentialsAtom === "function"
      ? silan.credentialsAtom(environmentId)
      : emptyCredentialsResultAtom,
  );
  const credentials = AsyncResult.isSuccess(credentialsResult)
    ? credentialsResult.value.credentials
    : emptyCredentialsList;
  const [dismissedPostSendIds, setDismissedPostSendIds] = useState<ReadonlySet<SilanMessageId>>(
    () => new Set(),
  );

  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const runs = useAtomValue(conversationId ? silan.runs(environmentId)(conversationId) : emptyRuns);
  const runBusy = useAtomValue(
    conversationId ? silan.runBusy(environmentId)(conversationId) : noBusy,
  );
  const appendUserMessage = useAtomCommand(silan.appendUserMessage, { reportFailure: false });
  const [recoveringRunId, setRecoveringRunId] = useState<SilanRunId | null>(null);
  const [recoveryError, setRecoveryError] = useState<{
    readonly runId: SilanRunId;
    readonly message: string;
  } | null>(null);
  const [entityPauseMap, setEntityPauseMap] = useState<
    ReadonlyMap<string, SilanEntityPauseState & { readonly revision: SilanRevision }>
  >(() => new Map());
  const scrollKey = silanConversationScrollKey(environmentId, conversationId);
  const focusKey =
    conversationId && focusMessageId
      ? `${conversationId}:${focusMessageId}:${focusRunId ?? ""}`
      : null;
  const hasFocusMessage =
    focusMessageId !== undefined && messages.some((message) => message.id === focusMessageId);
  const handledFocusKeyRef = useRef<string | null>(null);
  const [arrivedFocusKey, setArrivedFocusKey] = useState<string | null>(null);
  const settledScrollKeyRef = useRef<string | null>(null);
  const pendingRestoreScrollTopRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const programmaticScrollTargetRef = useRef<number | null>(null);
  const prevNewestMessageRef = useRef<string | undefined>(undefined);
  const appliedScrollStateRef = useRef<{
    key: string;
    hadMessages: boolean;
  } | null>(null);
  const scrollToEnd = useStableCallback(() => {
    const element = viewport.current;
    if (!element) return;
    const prevTop = element.scrollTop;
    element.scrollTop = element.scrollHeight;
    if (element.scrollTop !== prevTop) {
      programmaticScrollTargetRef.current = element.scrollTop;
      lastScrollTopRef.current = element.scrollTop;
    }
  });
  const applyPendingScrollRestore = useStableCallback(() => {
    const targetTop = pendingRestoreScrollTopRef.current;
    const element = viewport.current;
    if (targetTop === null || !element) return;
    const maxTop = Math.max(0, element.scrollHeight - element.clientHeight);
    const nextTop = Math.min(targetTop, maxTop);
    if (element.scrollTop !== nextTop) {
      element.scrollTop = nextTop;
      programmaticScrollTargetRef.current = element.scrollTop;
      lastScrollTopRef.current = element.scrollTop;
    }
    if (maxTop >= targetTop) {
      pendingRestoreScrollTopRef.current = null;
    }
  });
  const followEnd = useStableCallback((countAsUpdate = true) => {
    if (pendingRestoreScrollTopRef.current !== null) {
      applyPendingScrollRestore();
      return;
    }
    if (settledScrollKeyRef.current !== scrollKey) {
      return;
    }
    if (follow.current) {
      scrollToEnd();
    } else if (countAsUpdate) {
      setBehind(true);
      setBehindNewCount((prev) => prev + 1);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores saved DOM scrollTop on mount and follows newly appended messages while at the bottom
  useLayoutEffect(() => {
    const hasMessages = messages.length > 0;
    const prev = appliedScrollStateRef.current;
    const isNewConversation = prev === null || prev.key !== scrollKey;
    const justLoadedMessages = !isNewConversation && !prev.hadMessages && hasMessages;

    if (isNewConversation || justLoadedMessages) {
      appliedScrollStateRef.current = { key: scrollKey, hadMessages: hasMessages };
      prevNewestMessageRef.current = newest;
      if (focusKey !== null && handledFocusKeyRef.current !== focusKey) {
        pendingRestoreScrollTopRef.current = null;
        follow.current = false;
        settledScrollKeyRef.current = hasMessages || !pending ? scrollKey : null;
        return;
      }
      const saved = readSilanConversationScroll(environmentId, conversationId);
      if (saved && !saved.followBottom) {
        follow.current = false;
        pendingRestoreScrollTopRef.current = saved.scrollTop;
        applyPendingScrollRestore();
      } else {
        pendingRestoreScrollTopRef.current = null;
        follow.current = true;
        scrollToEnd();
      }
      settledScrollKeyRef.current = hasMessages || !pending ? scrollKey : null;
      return;
    }

    settledScrollKeyRef.current = scrollKey;
    if (prevNewestMessageRef.current !== newest) {
      prevNewestMessageRef.current = newest;
      followEnd();
    }
  }, [
    applyPendingScrollRestore,
    conversationId,
    environmentId,
    focusKey,
    followEnd,
    messages.length,
    newest,
    pending,
    scrollKey,
    scrollToEnd,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls to and briefly highlights the targeted fork-point message DOM anchor
  useEffect(() => {
    if (focusKey === null || handledFocusKeyRef.current === focusKey) return;
    if (pending || focusPending) {
      follow.current = false;
      pendingRestoreScrollTopRef.current = null;
      return;
    }
    const anchor = hasFocusMessage
      ? (viewport.current?.querySelector<HTMLElement>('[data-silan-fork-anchor="true"]') ?? null)
      : null;
    if (anchor) {
      handledFocusKeyRef.current = focusKey;
      follow.current = false;
      pendingRestoreScrollTopRef.current = null;
      const reducedMotion =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (typeof anchor.scrollIntoView === "function") {
        anchor.scrollIntoView({
          block: "center",
          behavior: reducedMotion ? "auto" : "smooth",
        });
      }
      setArrivedFocusKey(focusKey);
      return;
    }
    if (focusNotFound || !pending) {
      handledFocusKeyRef.current = focusKey;
      toastManager.add({
        type: "info",
        title: gt(
          "Returned to the original topic, but the forked message is no longer in this history.",
          { $context: "silan fork anchor missing toast" },
        ),
      });
      follow.current = true;
      scrollToEnd();
    }
  }, [focusKey, focusNotFound, focusPending, gt, hasFocusMessage, pending, scrollToEnd]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the temporary fork-point arrival highlight after 2.2s
  useEffect(() => {
    if (arrivedFocusKey === null) return;
    const timer = window.setTimeout(() => {
      setArrivedFocusKey((current) => (current === arrivedFocusKey ? null : current));
    }, 2_200);
    return () => window.clearTimeout(timer);
  }, [arrivedFocusKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes timeline content ResizeObserver to restore saved DOM scrollTop or follow streaming/expanded growth when pinned at bottom
  useLayoutEffect(() => {
    const contentEl = contentRef.current;
    if (!contentEl) return;
    return observeResize(contentEl, () => {
      if (pendingRestoreScrollTopRef.current !== null) {
        applyPendingScrollRestore();
        return;
      }
      if (follow.current && settledScrollKeyRef.current === scrollKey) {
        scrollToEnd();
      }
    });
  }, [applyPendingScrollRestore, scrollKey, scrollToEnd]);
  const {
    works,
    error: worksError,
    refresh: refreshWorks,
    isExpanded,
    toggleExpanded,
  } = useConversationWorks(environmentId, conversationId, followEnd);
  const runIdByMessageId = new Map<SilanMessageId, SilanRunId>();
  for (const [messageId, summary] of runs) {
    runIdByMessageId.set(messageId, summary.id);
  }
  const partitionedWorks = partitionConversationWorks(works, runIdByMessageId);
  const partitionedCredentialRequests = partitionConversationCredentialRequests(
    credentialRequests,
    runs,
  );
  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name] as const));

  const prevCredentialReqRef = useRef<{
    key: string | null;
    newestId: string | undefined;
  }>({ key: null, newestId: undefined });
  const newestCredentialRequestId = credentialRequests[0]?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls timeline to follow newly arriving credential request cards while pinned at bottom
  useLayoutEffect(() => {
    const prev = prevCredentialReqRef.current;
    const isInitial = prev.key !== scrollKey;
    prevCredentialReqRef.current = { key: scrollKey, newestId: newestCredentialRequestId };
    if (!isInitial && newestCredentialRequestId && newestCredentialRequestId !== prev.newestId) {
      followEnd(true);
    }
  }, [followEnd, newestCredentialRequestId, scrollKey]);

  const pendingCredentialRequestCount = credentialRequests.filter(
    (request) => resolveCredentialRequestDisplayStatus(request, nowMs) === "pending",
  ).length;
  const waitingOnYouCount =
    works.filter((work) => classifySilanWork(work, false).surface.kind === "ask").length +
    pendingCredentialRequestCount;
  const runningUpdatesCount =
    works.filter((work) => classifySilanWork(work, false).state.running).length +
    Math.max(0, behindNewCount);

  const conversationTitles = new Map<SilanConversationId, string>();
  for (const conv of conversations) {
    if (conv.title) conversationTitles.set(conv.id, conv.title);
  }
  if (conversation?.title) {
    conversationTitles.set(conversation.id, conversation.title);
  }

  const handleOpenEntity = (entity: SilanCitationEntity) => {
    if (entity.kind === "memory") {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: conversationId ?? undefined,
      });
      void router.navigate({
        to: "/her",
        search: {
          ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
          focus: `memory:${entity.memoryId}`,
        },
      });
      return;
    }
    if (entity.kind === "note") {
      onOpenNotes(entity.objectId, entity.label || undefined);
      return;
    }
    rememberSilanRouteSelection({
      explicitEnvironmentId,
      resolvedEnvironmentId: environmentId,
      conversationId: conversationId ?? undefined,
    });
    navigateToSilanCompanion(router, { kind: "bot", botId: entity.botId }, explicitEnvironmentId);
  };

  const entityPauseKey = (entity: SilanCitationEntity): string | null =>
    entity.kind === "memory" ? `memory:${entity.memoryId}` : null;

  const getEntityPauseState = (entity: SilanCitationEntity): SilanEntityPauseState | undefined => {
    const key = entityPauseKey(entity);
    return key ? entityPauseMap.get(key) : undefined;
  };

  const retainedPausedEntityKeys =
    entityPauseMap.size > 0 ? new Set(entityPauseMap.keys()) : undefined;

  const handlePauseEntity = async (entity: SilanCitationEntity, action: "pause" | "resume") => {
    const key = entityPauseKey(entity);
    if (!key) return;
    const existing = entityPauseMap.get(key);
    if (existing?.pending) return;

    if (entity.kind === "memory" && canMutateMemory) {
      const expectedRevision = SilanRevision.make(
        Math.max(entity.revision, existing?.revision ?? 0),
      );
      const previousPaused = existing?.paused ?? false;
      setEntityPauseMap((prev) =>
        new Map(prev).set(key, {
          paused: previousPaused,
          pending: true,
          revision: expectedRevision,
        }),
      );
      const result = await mutateMemoryEntry({
        environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          change: {
            action,
            memoryId: entity.memoryId,
            expectedRevision,
          },
        },
      });
      if (result._tag === "Success") {
        setEntityPauseMap((prev) =>
          new Map(prev).set(key, {
            paused: action === "pause",
            pending: false,
            revision: result.value.entry?.revision ?? SilanRevision.make(expectedRevision + 1),
          }),
        );
        return;
      }
      if (isSilanAccessDenied(squashAtomCommandFailure(result))) onDenied();
      setEntityPauseMap((prev) =>
        new Map(prev).set(key, {
          paused: previousPaused,
          pending: false,
          failed: true,
          revision: expectedRevision,
        }),
      );
    }
  };

  const handleClearNoteReference = () => {
    useRightPanelStore.getState().updateSilanNotesPanel(environmentId, { reference: null });
  };

  const handleRetryFailedWork = (work: SilanWork) => {
    const prompt = gt("Retry “{title}”", { title: work.title });
    silanDrafts.setText(registry, environmentId, conversationId, prompt);
    focusSilanComposer();
  };

  async function recoverRun(
    runId: SilanRunId,
    action: "continue" | "continueNewTurn" | "resend",
    sourceMessage: SilanConversationMessage,
  ) {
    if (!conversation || !canSave || !canAppend || recoveringRunId !== null) return;
    setRecoveringRunId(runId);
    setRecoveryError(null);
    const timeZone = resolveSilanClientTimeZone();
    const scopeKey = composerOverrideScopeKey(environmentId, conversation.id);
    const savedModel = serverConfig?.settings.silanModel ?? null;
    const overrideState = readComposerOverrideState(scopeKey);
    const choices = buildSilanComposerModelChoices(savedModel);
    const selection = resolveEffectiveComposerSelection({
      state: overrideState,
      savedModel,
      choices,
    });
    const runOverrides = buildSilanRunRequestOverrides({ selection, savedModel });
    const runSummary = runs.get(sourceMessage.id);
    const effectiveAction =
      action === "continue" &&
      shouldRetryAsResendWithModelOverride({
        runModel: runSummary?.model,
        overrideModel: runOverrides.model,
      })
        ? "resend"
        : action;
    const result = await appendUserMessage({
      environmentId,
      input:
        effectiveAction === "continue"
          ? {
              commandId: CommandId.make(randomUUID()),
              conversationId: conversation.id,
              expectedRevision: conversation.revision,
              continueFromRunId: runId,
            }
          : {
              commandId: CommandId.make(randomUUID()),
              conversationId: conversation.id,
              expectedRevision: conversation.revision,
              content:
                effectiveAction === "resend"
                  ? sourceMessage.content
                  : gt("Continue from where you stopped."),
              ...(effectiveAction === "resend" && sourceMessage.attachments?.length
                ? { attachments: sourceMessage.attachments }
                : {}),
              clientMetadata: {
                surface: isElectron ? "desktop" : "web",
                ...(timeZone === undefined ? {} : { timeZone }),
              },
              runRequest: {
                materials: [],
                ...runOverrides,
              },
            },
    });
    setRecoveringRunId(null);
    if (result._tag === "Success") {
      if (effectiveAction !== "continue") {
        updateComposerOverrideState(scopeKey, resetOnceComposerOverrides);
      }
      return;
    }
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      if (isSilanAccessDenied(failure)) {
        onDenied();
      } else {
        if (hasSilanErrorTag(failure, "SilanRevisionConflictError")) onConflict();
        setRecoveryError({
          runId,
          message: formatSilanRecoveryFailureMessage(failure, gt),
        });
      }
    }
  }

  async function continueAfterCodingProviderReady(
    runId: SilanRunId,
    card: SilanCodingProviderSetupCard,
    readyProviders: ReadonlyArray<CodingProviderSetupReadyItem>,
  ) {
    if (!conversation || !canSave || !canAppend || recoveringRunId !== null) return;
    setRecoveringRunId(runId);
    setRecoveryError(null);
    const timeZone = resolveSilanClientTimeZone();
    const names = readyProviders.map((provider) => provider.displayName).join(", ");
    const content = card.requestedBotName
      ? gt("Coding tool is ready ({names}). Please continue creating “{name}”.", {
          names,
          name: card.requestedBotName,
        })
      : gt("Coding tool is ready ({names}). Please continue.", {
          names,
        });
    const result = await appendUserMessage({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        conversationId: conversation.id,
        expectedRevision: conversation.revision,
        content,
        clientMetadata: {
          surface: isElectron ? "desktop" : "web",
          ...(timeZone === undefined ? {} : { timeZone }),
        },
        runRequest: { materials: [] },
      },
    });
    setRecoveringRunId(null);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      if (isSilanAccessDenied(failure)) {
        onDenied();
      } else {
        if (hasSilanErrorTag(failure, "SilanRevisionConflictError")) onConflict();
        setRecoveryError({
          runId,
          message: formatSilanRecoveryFailureMessage(failure, gt),
        });
      }
    }
  }

  const timelineQueueScopeKey = conversationId ? `conv:${environmentId}:${conversationId}` : null;
  const lastLandedContent = useSilanQueueStore((s) =>
    timelineQueueScopeKey ? (s.lastLandedContentByScope[timelineQueueScopeKey] ?? null) : null,
  );

  return (
    <div
      {...workspaceAreaProps("conversation", 1, gt("Conversation"))}
      className="relative flex min-h-0 flex-1 flex-col"
    >
      <div
        tabIndex={-1}
        data-workspace-focus-default=""
        data-silan-conversation-environment={environmentId}
        data-silan-conversation-viewport={conversationId ?? ""}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-gutter-both outline-none"
        ref={viewport}
        onWheel={() => {
          pendingRestoreScrollTopRef.current = null;
        }}
        onTouchMove={() => {
          pendingRestoreScrollTopRef.current = null;
        }}
        onScroll={(event) => {
          if (pendingRestoreScrollTopRef.current !== null) {
            return;
          }
          const element = event.currentTarget;
          const programmaticTarget = programmaticScrollTargetRef.current;
          const isProgrammatic =
            programmaticTarget !== null && Math.abs(element.scrollTop - programmaticTarget) <= 2;
          if (isProgrammatic) {
            programmaticScrollTargetRef.current = null;
          }
          const atBottom = nextSilanScrollFollowState({
            currentlyFollowing: follow.current,
            scrollTop: element.scrollTop,
            prevScrollTop: lastScrollTopRef.current,
            scrollHeight: element.scrollHeight,
            clientHeight: element.clientHeight,
            userInitiated: !isProgrammatic,
          });
          lastScrollTopRef.current = element.scrollTop;
          follow.current = atBottom;
          setScrolledUp(!atBottom);
          saveSilanConversationScroll(environmentId, conversationId, {
            scrollTop: element.scrollTop,
            followBottom: atBottom,
          });
          if (atBottom) {
            setBehind(false);
            setBehindNewCount(0);
          }
        }}
      >
        <div
          ref={contentRef}
          style={
            {
              paddingInlineStart: "calc(1rem + var(--chat-lane-inset-start, 0px))",
              paddingInlineEnd: "calc(1rem + var(--chat-lane-inset-end, 0px))",
            } as CSSProperties
          }
          className="min-h-full py-6"
        >
          <div className="mx-auto flex min-h-full w-full max-w-180 flex-col gap-6">
            {more ? (
              <SilanTimelineLoadMore
                command="messages"
                target={{ environmentId: more.environmentId, input: more.conversationId }}
                onDenied={onDenied}
              />
            ) : null}
            {detailError ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    {hasSilanErrorTag(detailFailure, "SilanConversationNotFoundError")
                      ? gt("This conversation could not be found.")
                      : gt("Could not load this conversation.")}
                  </EmptyTitle>
                  <Button size="sm" variant="outline" onClick={retry}>
                    <T>Try again</T>
                  </Button>
                </EmptyHeader>
              </Empty>
            ) : pending ? (
              <p className="text-sm text-muted-foreground" role="status">
                <T>Loading conversation…</T>
              </p>
            ) : null}
            {(() => {
              const visibleMessages = messages.filter(
                (message) => !isInternalGroupSeedMessage(message.content),
              );
              return visibleMessages.map((message, index) => {
                const isLatest = index === visibleMessages.length - 1;
                const seenAttachmentIds = new Set<string>();
                const availableFileAttachments: ChatFileAttachment[] = [];
                for (const candidateMsg of [
                  message,
                  ...visibleMessages.slice(0, index).toReversed(),
                ]) {
                  for (const att of candidateMsg.attachments ?? []) {
                    if (att.type === "file" && !seenAttachmentIds.has(att.id)) {
                      seenAttachmentIds.add(att.id);
                      availableFileAttachments.push({
                        type: "file",
                        id: att.id,
                        name: att.name,
                        mimeType: att.mimeType,
                        sizeBytes: att.sizeBytes,
                      });
                    }
                  }
                }
                const isFocusMessage =
                  focusMessageId !== undefined && message.id === focusMessageId;
                const messageRun = runs.get(message.id);
                const messageRunId = runIdByMessageId.get(message.id);
                const isArrived =
                  isFocusMessage && focusKey !== null && arrivedFocusKey === focusKey;
                return (
                  <SilanTimelineMessageRow
                    key={message.id}
                    environmentId={environmentId}
                    explicitEnvironmentId={explicitEnvironmentId}
                    conversationId={conversationId}
                    hostRef={hostRef}
                    conversations={conversations}
                    message={message}
                    runActorBot={messageRun?.actorBot}
                    previousMessageCreatedAt={visibleMessages[index - 1]?.createdAt}
                    nextMessageCreatedAt={visibleMessages[index + 1]?.createdAt}
                    isLatest={isLatest}
                    availableFileAttachments={availableFileAttachments}
                    notes={notes}
                    memories={memories}
                    bots={bots}
                    botNameById={botNameById}
                    anchoredWorks={partitionedWorks.byMessageId.get(message.id)}
                    anchoredCredentialRequests={partitionedCredentialRequests.byMessageId.get(
                      message.id,
                    )}
                    credentials={credentials}
                    conversationTitles={conversationTitles}
                    spacesById={spacesById}
                    activeNoteReference={noteReference}
                    timestampFormat={timestampFormat}
                    lastLandedContent={lastLandedContent}
                    isDismissedPostSendSecret={dismissedPostSendIds.has(message.id)}
                    onDismissPostSendSecret={(messageId) =>
                      setDismissedPostSendIds((prev) => new Set(prev).add(messageId))
                    }
                    isFocusMessage={isFocusMessage}
                    focusRunId={focusRunId}
                    messageRunId={messageRunId}
                    isArrived={isArrived}
                    canFork={canFork}
                    canMutateMemory={canMutateMemory}
                    retainedPausedEntityKeys={retainedPausedEntityKeys}
                    getEntityPauseState={getEntityPauseState}
                    onOpenNotes={onOpenNotes}
                    onOpenWorkInPanel={onOpenWorkInPanel}
                    onWriteReplyToNote={onWriteReplyToNote}
                    onOpenEntity={handleOpenEntity}
                    onClearNoteReference={handleClearNoteReference}
                    onPauseEntity={(entity, action) => void handlePauseEntity(entity, action)}
                    busy={runBusy || recoveringRunId !== null}
                    modelConfigured={modelConfigured}
                    canSubmit={canSave && canAppend}
                    recoveryError={
                      recoveryError && messageRunId === recoveryError.runId
                        ? recoveryError.message
                        : null
                    }
                    onRecover={(runId, action, sourceMessage) =>
                      void recoverRun(runId, action, sourceMessage)
                    }
                    onContinueAfterProviderReady={(runId, card, readyProviders) =>
                      void continueAfterCodingProviderReady(runId, card, readyProviders)
                    }
                    onOpenModelPicker={onOpenModelPicker}
                    conversationRevision={conversation?.revision}
                    canEditLastMessage={Boolean(
                      canSave && canEditLastMessagePerm && conversation?.lifecycle === "active",
                    )}
                    isEditing={editingMessageId === message.id && isLatest && !runBusy}
                    onStartEdit={() => onEditingMessageIdChange?.(message.id)}
                    onCancelEdit={() => onEditingMessageIdChange?.(null)}
                    onConflict={onConflict}
                    onDenied={onDenied}
                    followEnd={followEnd}
                    refreshWorks={refreshWorks}
                    isWorkExpanded={isExpanded}
                    onToggleWorkExpanded={toggleExpanded}
                    onRetryFailedWork={handleRetryFailedWork}
                  />
                );
              });
            })()}
            {visibleOptimisticMessage ? (
              <SilanOptimisticMessageRow
                key={`optimistic:${visibleOptimisticMessage.commandId}`}
                environmentId={environmentId}
                optimisticMessage={visibleOptimisticMessage}
                lastLandedContent={lastLandedContent}
                credentials={credentials}
                spacesById={spacesById}
              />
            ) : null}
            {conversationId ? (
              <>
                {partitionedCredentialRequests.trailing.map((request) => (
                  <SilanCredentialRequestCard
                    key={request.id}
                    environmentId={environmentId}
                    request={request}
                    credentials={credentials}
                    spacesById={spacesById}
                    botName={
                      request.origin?.kind === "botThread" && request.origin.botId
                        ? botNameById.get(request.origin.botId)
                        : undefined
                    }
                  />
                ))}
                <WorkEntries
                  environmentId={environmentId}
                  explicitEnvironmentId={explicitEnvironmentId}
                  works={partitionedWorks.trailing}
                  refresh={refreshWorks}
                  isExpanded={isExpanded}
                  onToggleExpanded={toggleExpanded}
                  onRetryFailedWork={handleRetryFailedWork}
                  onOpenWorkInPanel={onOpenWorkInPanel}
                />
                {worksError ? <WorkListError onRetry={refreshWorks} /> : null}
                <SilanSpaceProposalSlot
                  environmentId={environmentId}
                  explicitEnvironmentId={explicitEnvironmentId}
                  conversationId={conversationId}
                  conversationSpaceId={conversation?.spaceId ?? null}
                  conversationTitle={conversation?.title ?? null}
                  notes={notes}
                />
              </>
            ) : null}
          </div>
        </div>
      </div>
      {behind || (scrolledUp && (waitingOnYouCount > 0 || runningUpdatesCount > 0)) ? (
        <SilanTimelineJumpPill
          waitingOnYouCount={waitingOnYouCount}
          runningUpdatesCount={runningUpdatesCount}
          onJumpToLatest={() => {
            pendingRestoreScrollTopRef.current = null;
            follow.current = true;
            setBehind(false);
            setScrolledUp(false);
            setBehindNewCount(0);
            scrollToEnd();
            saveSilanConversationScroll(environmentId, conversationId, {
              scrollTop: viewport.current?.scrollTop ?? 0,
              followBottom: true,
            });
          }}
        />
      ) : null}
    </div>
  );
}
