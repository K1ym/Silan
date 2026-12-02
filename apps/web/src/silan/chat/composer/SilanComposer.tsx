import type { SilanObjectRef } from "@t3tools/contracts/silan/domain";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  makeSilanPendingMessage,
  resolveSilanClientTimeZone,
} from "@t3tools/client-runtime/operations/silan";
import { hasSilanErrorTag, isSilanAccessDenied } from "@t3tools/client-runtime/state/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type SilanConversation as Conversation,
  type SilanConversationId,
  type SilanRunId,
  type SilanSpaceId,
  type SilanSpaceMountId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanListSpacesResult } from "@t3tools/contracts/silan/spaces";
import { SilanCommandId, isSilanRunRetryable } from "@t3tools/contracts/silan/protocol";
import {
  detectHighConfidenceSecrets,
  type DetectedSecretMatch,
} from "@t3tools/shared/secretDetector";
import { useRouter } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { ArrowUpIcon, NotebookPenIcon, PlusIcon, SquareIcon, XIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import { isElectron } from "../../../env";
import { useClientSettings } from "../../../hooks/useSettings";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { cn, randomUUID } from "../../../lib/utils";
import { useRightPanelStore } from "../../../rightPanelStore";
import { serverEnvironment } from "../../../state/server";
import { silan, silanDrafts } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Button, InlineButton } from "../../../components/ui/button";
import { SILAN_COMPOSER_TEXTAREA_CLASS } from "../../../components/silan/SilanComposerBox";
import {
  SilanAttachmentTray,
  SilanComposerModelEffortPills,
  SilanNonVisionGuardBar,
  type SilanComposerPopoverKind,
} from "../../../components/silan/SilanComposerPillControls";
import {
  applyComposerEffortSelection,
  applyComposerModelSelection,
  applyNonVisionFallbackModelSelection,
  buildSilanComposerModelChoices,
  buildSilanModelSettingsWriteWithFavorites,
  buildSilanRunRequestOverrides,
  findFallbackVisionModel,
  isKnownNonVisionSilanModel,
  isSilanComposerExpanded,
  readRecentSilanModels,
  recordRecentSilanModel,
  resetOnceComposerOverrides,
  resolveEffectiveComposerSelection,
  shouldSubmitSilanComposerKeyDown,
  toggleFavoriteSilanModel,
  type SilanComposerOverrideState,
} from "../../../components/silan/silanComposerPill.logic";
import { SilanQueueCloud } from "../../../components/silan/SilanQueueCloud";
import {
  SILAN_QUEUE_MAX_ITEMS,
  formatSilanQueueErrorMessage,
  mergeWithdrawnQueueItemIntoDraft,
} from "../../../components/silan/silanQueueCloud.logic";
import { useSilanQueueStore } from "../../../components/silan/silanQueueStore";
import {
  resolveSilanPendingDisplay,
  silanComposerAction,
} from "../../../components/silan/SilanConversation.logic";
import { useComposerAttachments } from "../attachments/useComposerAttachments";
import { ComposerMentionPopover } from "../attachments/ComposerMentionPopover";
import { useComposerMentions } from "../attachments/useComposerMentions";
import { SilanComposerSecretBar } from "../credentials/SilanComposerSecretBar";
import {
  evaluateComposerSecretInterception,
  stripDetectedSecretsFromDraft,
} from "../credentials/silanChatCredentials.logic";
import { noRun } from "../state";
import type { SilanOptimisticUserMessage } from "../types";
import {
  composerOverrideScopeKey,
  deleteComposerOverrideState,
  readComposerOverrideState,
  updateComposerOverrideState,
  useComposerOverrideState,
  writeComposerOverrideState,
} from "./composerOverridesStore";
import { useSilanComposerQueue } from "./useSilanComposerQueue";

const noSecretPermissionAtom = Atom.make(false);
const emptySpacesResultAtom = Atom.make(AsyncResult.initial<SilanListSpacesResult>());

export function SilanComposer({
  environmentId,
  explicitEnvironmentId,
  conversationId,
  draftSpaceId,
  draftMountId,
  conversation,
  messageCount = 0,
  onOptimisticMessageChange,
  modelConfigured,
  noteReference,
  notes,
  memories,
  onOpenNotes,
  onNewTopic,
  onDraftBot,
  canSave,
  onCreated,
  onConflict,
  onDenied,
  pinEnvironment,
  placeholderOverride,
  trailingStartSlot,
  maxWidthClass = "max-w-180",
  openPopover: controlledOpenPopover,
  onOpenPopoverChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId | null;
  readonly draftSpaceId: SilanSpaceId | null;
  readonly draftMountId?: SilanSpaceMountId | null | undefined;
  readonly conversation: Conversation | null;
  readonly messageCount?: number | undefined;
  readonly onOptimisticMessageChange?:
    | ((message: SilanOptimisticUserMessage | null) => void)
    | undefined;
  readonly modelConfigured: boolean;
  readonly noteReference: SilanObjectRef | null;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
  readonly onOpenNotes: (pageId?: SilanWorkObjectId) => void;
  readonly onNewTopic: () => void;
  readonly onDraftBot?: (() => void) | undefined;
  readonly canSave: boolean;
  readonly onCreated: (id: SilanConversationId) => Promise<void>;
  readonly onConflict: () => void;
  readonly onDenied: () => void;
  readonly pinEnvironment: () => Promise<void>;
  readonly placeholderOverride?: string | undefined;
  readonly trailingStartSlot?: import("react").ReactNode | undefined;
  readonly maxWidthClass?: string;
  readonly openPopover?: SilanComposerPopoverKind | undefined;
  readonly onOpenPopoverChange?: ((next: SilanComposerPopoverKind) => void) | undefined;
}) {
  const gt = useGT();
  const router = useRouter();
  const registry = useContext(RegistryContext);
  const draftAtom = silanDrafts.atom(environmentId, conversationId);
  const draft = useAtomValue(draftAtom);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const savedModel = serverConfig?.settings.silanModel ?? null;
  const canUpdateSilanModel = useAtomValue(
    serverEnvironment.updateSilanModelSettings.permissionAtom(environmentId),
  );
  const updateSilanModelSettings = useAtomCommand(serverEnvironment.updateSilanModelSettings, {
    reportFailure: false,
  });
  const savedFavorites = savedModel?.favoriteModels ?? [];
  const savedFavoritesKey = savedFavorites.join("\0");
  const [optimisticFavorites, setOptimisticFavorites] = useState<{
    readonly baseKey: string;
    readonly items: ReadonlyArray<string>;
  } | null>(null);
  const effectiveFavorites =
    optimisticFavorites && optimisticFavorites.baseKey === savedFavoritesKey
      ? optimisticFavorites.items
      : savedFavorites;
  const [recentState, setRecentState] = useState<{
    readonly envId: string;
    readonly items: ReadonlyArray<string>;
  }>(() => ({
    envId: String(environmentId),
    items: readRecentSilanModels(String(environmentId)),
  }));
  const recentModelIds =
    recentState.envId === String(environmentId)
      ? recentState.items
      : readRecentSilanModels(String(environmentId));
  const handleToggleFavoriteModel = (modelId: string) => {
    if (!savedModel || !canUpdateSilanModel) return;
    const nextFavorites = toggleFavoriteSilanModel(effectiveFavorites, modelId);
    const payload = buildSilanModelSettingsWriteWithFavorites(savedModel, nextFavorites);
    if (!payload) return;
    setOptimisticFavorites({ baseKey: savedFavoritesKey, items: nextFavorites });
    void updateSilanModelSettings({ environmentId, input: { model: payload } });
  };
  const modelChoices = buildSilanComposerModelChoices(savedModel);
  const overrideScopeKey = composerOverrideScopeKey(environmentId, conversationId);
  const activeOverrideState = useComposerOverrideState(overrideScopeKey);
  const updateOverrideState = (
    updater: (prev: SilanComposerOverrideState) => SilanComposerOverrideState,
  ) => {
    updateComposerOverrideState(overrideScopeKey, updater);
  };
  const resolvedSelection = resolveEffectiveComposerSelection({
    state: activeOverrideState,
    savedModel,
    choices: modelChoices,
  });
  const fallbackVisionModel = findFallbackVisionModel(
    modelChoices,
    resolvedSelection.activeModelId,
  );
  const [uncontrolledOpenPopover, setUncontrolledOpenPopover] =
    useState<SilanComposerPopoverKind>(null);
  const openPopover =
    controlledOpenPopover !== undefined ? controlledOpenPopover : uncontrolledOpenPopover;
  const setOpenPopover = useStableCallback(
    (
      next:
        | SilanComposerPopoverKind
        | ((prev: SilanComposerPopoverKind) => SilanComposerPopoverKind),
    ) => {
      const resolved = typeof next === "function" ? next(openPopover) : next;
      if (controlledOpenPopover === undefined) {
        setUncontrolledOpenPopover(resolved);
      }
      onOpenPopoverChange?.(resolved);
    },
  );
  const [dragActive, setDragActive] = useState(false);
  const canCreate = useAtomValue(silan.createConversation.permissionAtom(environmentId));
  const canAppend = useAtomValue(silan.appendUserMessage.permissionAtom(environmentId));
  const canStop = useAtomValue(silan.stopRun.permissionAtom(environmentId));
  const canStoreSecret = useAtomValue(
    typeof silan.storeDetectedSecret?.permissionAtom === "function"
      ? silan.storeDetectedSecret.permissionAtom(environmentId)
      : noSecretPermissionAtom,
  );
  const effectiveSpaceId = conversation?.spaceId ?? draftSpaceId ?? null;
  const spacesSupported = useAtomValue(
    effectiveSpaceId !== null && typeof silan.spacesCapability === "function"
      ? silan.spacesCapability(environmentId)
      : noSecretPermissionAtom,
  );
  const spacesResult = useAtomValue(
    effectiveSpaceId !== null && spacesSupported && typeof silan.spacesAtom === "function"
      ? silan.spacesAtom(environmentId)
      : emptySpacesResultAtom,
  );
  const effectiveSpaceTitle =
    effectiveSpaceId !== null && AsyncResult.isSuccess(spacesResult)
      ? (spacesResult.value.entries.find((space) => space.id === effectiveSpaceId)?.title ?? null)
      : null;
  const activeRun = useAtomValue(
    conversationId ? silan.activeRun(environmentId)(conversationId) : noRun,
  );
  const latestRun = useAtomValue(
    conversationId ? silan.latestRun(environmentId)(conversationId) : noRun,
  );
  const botRosterResult = useAtomValue(silan.botRosterAtom(environmentId));
  const bots = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value.bots : [];
  const canRetry = latestRun ? isSilanRunRetryable(latestRun) : false;
  const stopRun = useAtomCommand(silan.stopRun);
  const [stopping, setStopping] = useState(false);
  const createConversation = useAtomCommand(silan.createConversation, { reportFailure: false });
  const appendUserMessage = useAtomCommand(silan.appendUserMessage, { reportFailure: false });
  const mutateQueue = useAtomCommand(silan.mutateQueue, { reportFailure: false });
  const storeDetectedSecret = useAtomCommand(silan.storeDetectedSecret, {
    label: "silan-store-detected-secret",
    // Keep detected secret values out of console errors and diagnostic reports.
    reportFailure: false,
    reportDefect: false,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secretInterception, setSecretInterception] =
    useState<ReadonlyArray<DetectedSecretMatch> | null>(null);
  const [secretSaving, setSecretSaving] = useState(false);
  const [secretError, setSecretError] = useState<string | null>(null);
  const isComposingRef = useRef(false);
  const acknowledgedSecretTextRef = useRef<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const isSaving = useRef(false);
  const markSaving = (value: boolean) => {
    isSaving.current = value;
    setSaving(value);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds global Cmd/Ctrl+Shift+M/E shortcuts while composer is mounted
  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return;
      if (event.code === "KeyM" && modelChoices.length > 0) {
        event.preventDefault();
        setOpenPopover((prev) => (prev === "model" ? null : "model"));
      } else if (event.code === "KeyE" && resolvedSelection.supportedEfforts.length > 0) {
        event.preventDefault();
        setOpenPopover((prev) => (prev === "effort" ? null : "effort"));
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [modelChoices.length, resolvedSelection.supportedEfforts.length, setOpenPopover]);
  const pendingMessage =
    draft.pending?._tag === "Create"
      ? draft.pending.input.initialMessage
      : draft.pending && "content" in draft.pending.input
        ? draft.pending.input
        : undefined;
  const attachedNote = draft.pending ? pendingMessage?.noteReference : noteReference;
  const attachedNoteTitle = attachedNote
    ? notes.find((page) => page.id === attachedNote.objectId)?.title?.trim() || null
    : null;
  const pendingMaterialNames = pendingMessage?.runRequest?.materials.map(({ name }) => name);
  const canSubmit = canSave && (conversationId === null ? canCreate : canAppend);
  const replying = Boolean(activeRun);
  const {
    allAttachments,
    readyChatAttachments,
    hasBlockingAttachments,
    readyImageCount,
    handleAttachFiles,
    removeAttachment,
    removeReadyImages,
    retryAttachment,
    clearLocalAttachments,
  } = useComposerAttachments({
    environmentId,
    conversationId,
    materials: draft.materials,
    persistedAttachments: draft.attachments,
    pinEnvironment,
    setError,
  });
  const {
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
  } = useSilanComposerQueue({
    environmentId,
    conversationId,
    conversation,
    activeRun,
    latestRun,
    canStop,
    messageCount,
    modelConfigured,
    onOptimisticMessageChange,
    onRestoreWithdrawnItem: (item) => {
      const current = registry.get(draftAtom);
      const merged = mergeWithdrawnQueueItemIntoDraft({
        draftText: current.text,
        draftAttachments: readyChatAttachments,
        draftMaterials: current.materials ?? [],
        draftNoteReference: noteReference,
        item,
      });
      silanDrafts.setText(registry, environmentId, conversationId, merged.nextText);
      if (merged.nextAttachments.length > 0) {
        silanDrafts.editAttachments(registry, environmentId, conversationId, () => [
          ...merged.nextAttachments,
        ]);
      }
      if (merged.nextMaterials.length > 0) {
        silanDrafts.editMaterials(registry, environmentId, conversationId, () => [
          ...merged.nextMaterials,
        ]);
      }
      if (merged.nextNoteReference && merged.nextNoteReference !== noteReference) {
        useRightPanelStore.getState().updateSilanNotesPanel(environmentId, {
          pageId: merged.nextNoteReference.objectId,
          reference: merged.nextNoteReference,
        });
      }
      textareaRef.current?.focus();
    },
    onDenied,
    onConflict,
    setError,
    setStopping,
    isSaving,
    markSaving,
  });
  const {
    activeTrigger,
    triggerKey,
    menuOptions,
    mentionGroups,
    clampedOptionIndex,
    visibleMentions,
    applyMenuOption,
    syncMentionsWithText,
    removeMention,
    clearAttachedNote,
    clearMentions,
    setActiveOptionIndex,
    setCaretOffset,
    setDismissedTriggerKey,
  } = useComposerMentions({
    environmentId,
    conversationId,
    explicitEnvironmentId,
    draft,
    noteReference,
    openPopover,
    notes,
    bots,
    memories,
    conversation,
    draftSpaceId,
    textareaRef,
    onNewTopic,
    onDraftBot,
    onOpenNotes,
  });

  async function stop() {
    if (!conversationId || !activeRun || !canStop || stopping) return;
    setStopping(true);
    const result = await stopRun({
      environmentId,
      input: { conversationId, runId: activeRun.id, commandId: CommandId.make(randomUUID()) },
    });
    setStopping(false);
    if (result._tag === "Failure" && isSilanAccessDenied(squashAtomCommandFailure(result))) {
      onDenied();
    }
  }

  async function save(
    continueFromRunId?: SilanRunId,
    options?: { readonly bypassSecretCheck?: boolean },
  ) {
    if (!canSubmit || isSaving.current || hasBlockingAttachments || isComposingRef.current) return;
    const current = registry.get(draftAtom);
    if (!continueFromRunId && current.pending === null && !options?.bypassSecretCheck) {
      const decision = evaluateComposerSecretInterception({
        text: current.text,
        isComposing: isComposingRef.current,
        acknowledgedText: acknowledgedSecretTextRef.current,
      });
      if (decision.kind === "intercept") {
        setSecretInterception(decision.matches);
        setSecretError(null);
        return;
      }
    }
    setSecretInterception(null);
    setSecretError(null);
    acknowledgedSecretTextRef.current = null;
    if (
      (replying || queueState.items.length > 0) &&
      !continueFromRunId &&
      conversation &&
      queueScopeKey &&
      current.pending === null
    ) {
      const trimmed = current.text.trim();
      if (trimmed.length === 0 && readyChatAttachments.length === 0) return;
      if (queueState.items.length >= SILAN_QUEUE_MAX_ITEMS) {
        setError(formatSilanQueueErrorMessage("queueFull", gt));
        return;
      }
      const overrides = buildSilanRunRequestOverrides({
        selection: resolvedSelection,
        savedModel,
      });
      if (serverQueueEnabled && conversationId) {
        const timeZone = resolveSilanClientTimeZone();
        isSaving.current = true;
        setSaving(true);
        setError(null);
        const result = await mutateQueue({
          environmentId,
          input: {
            commandId: SilanCommandId.make(randomUUID()),
            conversationId,
            change: {
              action: "enqueue",
              content: trimmed,
              ...(readyChatAttachments.length > 0 ? { attachments: readyChatAttachments } : {}),
              clientMetadata: {
                surface: isElectron ? "desktop" : "web",
                ...(timeZone === undefined ? {} : { timeZone }),
              },
              ...(noteReference ? { noteReference } : {}),
              ...(modelConfigured
                ? {
                    runRequest: {
                      materials: current.materials ?? [],
                      ...(overrides.model !== undefined ? { model: overrides.model } : {}),
                      ...(overrides.reasoningEffort !== undefined
                        ? { reasoningEffort: overrides.reasoningEffort }
                        : {}),
                    },
                  }
                : {}),
              mode: "queue",
            },
          },
        });
        isSaving.current = false;
        setSaving(false);
        if (result._tag === "Failure") {
          handleQueueMutationFailure(
            squashAtomCommandFailure(result),
            gt("Could not update the queue. Try again."),
          );
          return;
        }
        if (result.value.status === "dispatched") {
          useSilanQueueStore.getState().markLandedContent(queueScopeKey, trimmed);
        }
      } else {
        useSilanQueueStore.getState().enqueue(queueScopeKey, {
          id: randomUUID(),
          content: trimmed,
          ...(readyChatAttachments.length > 0 ? { attachments: readyChatAttachments } : {}),
          ...(current.materials && current.materials.length > 0
            ? { materials: current.materials }
            : {}),
          ...(noteReference ? { noteReference } : {}),
          ...(overrides.model !== undefined || overrides.reasoningEffort !== undefined
            ? { runOverrides: overrides }
            : {}),
        });
      }
      silanDrafts.setText(registry, environmentId, conversationId, "");
      if (current.materials && current.materials.length > 0) {
        silanDrafts.editMaterials(registry, environmentId, conversationId, () => []);
      }
      clearMentions();
      updateOverrideState((prev) => resetOnceComposerOverrides(prev));
      clearLocalAttachments({ clearPersisted: true });
      setError(null);
      return;
    }
    const pending =
      current.pending ??
      (continueFromRunId && conversation
        ? {
            _tag: "Append" as const,
            input: {
              commandId: CommandId.make(randomUUID()),
              conversationId: conversation.id,
              expectedRevision: conversation.revision,
              continueFromRunId,
            },
          }
        : makeSilanPendingMessage({
            conversation,
            text: current.text,
            ...(readyChatAttachments.length > 0 ? { attachments: readyChatAttachments } : {}),
            surface: isElectron ? "desktop" : "web",
            commandId: randomUUID(),
            ...(conversation === null && draftSpaceId ? { spaceId: draftSpaceId } : {}),
            ...(conversation === null && draftSpaceId && draftMountId
              ? { mountId: draftMountId }
              : {}),
            ...(noteReference ? { noteReference } : {}),
            ...(modelConfigured
              ? {
                  runRequest: {
                    materials: current.materials ?? [],
                    ...buildSilanRunRequestOverrides({
                      selection: resolvedSelection,
                      savedModel,
                    }),
                  },
                }
              : {}),
          }));
    if (pending === null) return;
    const sendingFreshMessage = current.pending === null;
    const location = router.state.location;
    const sent =
      pending._tag === "Create"
        ? pending.input.initialMessage
        : "content" in pending.input
          ? pending.input
          : undefined;
    silanDrafts.update(registry, environmentId, conversationId, (draft) => ({
      ...draft,
      ...(sendingFreshMessage ? { text: "" } : {}),
      pending,
    }));
    if (sent && (sent.content.trim().length > 0 || (sent.attachments?.length ?? 0) > 0)) {
      onOptimisticMessageChange?.({
        commandId: pending.input.commandId,
        environmentId,
        conversationId,
        baseMessageCount: messageCount,
        content: sent.content,
        ...(sent.attachments?.length ? { attachments: sent.attachments } : {}),
      });
    }
    isSaving.current = true;
    setSaving(true);
    setError(null);

    const settleDraft = (saved: boolean, createdConversationId?: SilanConversationId) => {
      silanDrafts.settlePending(registry, environmentId, conversationId, {
        commandId: pending.input.commandId,
        saved,
        sentContent: sent?.content,
        sentMaterials: sent?.runRequest?.materials,
        sentAttachments: sent?.attachments,
        ...(createdConversationId === undefined ? {} : { createdConversationId }),
        canMoveLocalFollowUp: router.state.location === location,
      });
    };

    const result = await (pending._tag === "Create"
      ? createConversation({ environmentId, input: pending.input })
      : appendUserMessage({ environmentId, input: pending.input }));
    isSaving.current = false;
    setSaving(false);
    if (result._tag === "Success") {
      clearMentions();
      const nextOverrides = resetOnceComposerOverrides(readComposerOverrideState(overrideScopeKey));
      if (pending._tag === "Create") {
        const createdKey = composerOverrideScopeKey(environmentId, result.value.conversation.id);
        if (nextOverrides.topicModel !== null || nextOverrides.topicEffort !== "default") {
          writeComposerOverrideState(createdKey, nextOverrides);
        }
        deleteComposerOverrideState(overrideScopeKey);
      } else {
        updateComposerOverrideState(overrideScopeKey, resetOnceComposerOverrides);
      }
      clearLocalAttachments();
      settleDraft(true, pending._tag === "Create" ? result.value.conversation.id : undefined);
      if (pending._tag === "Create" && router.state.location === location) {
        await onCreated(result.value.conversation.id);
      }
      onOptimisticMessageChange?.(null);
      return;
    }
    onOptimisticMessageChange?.(null);
    const failure = squashAtomCommandFailure(result);
    if (isSilanAccessDenied(failure)) {
      onDenied();
      return;
    }
    if (hasSilanErrorTag(failure, "SilanRevisionConflictError")) {
      settleDraft(false);
      onConflict();
      setError(gt("The conversation changed. Try saving again."));
    } else if (
      hasSilanErrorTag(failure, "SilanRunRequestError") &&
      failure &&
      typeof failure === "object" &&
      "reason" in failure
    ) {
      settleDraft(false);
      switch (failure.reason) {
        case "busy":
          setError(gt("Wait for the current response before sending another message."));
          break;
        case "oversizedInput":
          setError(gt("Shorten the message to send it to the model."));
          break;
        case "unconfigured":
          setError(gt("The selected model is unavailable."));
          break;
        case "invalidContinuation":
          onConflict();
          setError(gt("The conversation changed. Try saving again."));
          break;
        default:
          setError(gt("Choose a UTF-8 text file up to 32 KB."));
      }
    } else if (
      hasSilanErrorTag(failure, "SilanValidationError") &&
      failure &&
      typeof failure === "object" &&
      "reason" in failure &&
      (failure.reason === "invalidNoteReference" ||
        failure.reason === "invalidAttachments" ||
        failure.reason === "invalidMount")
    ) {
      settleDraft(false);
      setError(
        failure.reason === "invalidAttachments"
          ? gt("One or more attachments expired or could not be used. Remove and re-attach them.")
          : failure.reason === "invalidMount"
            ? gt("The selected mount is no longer available in this space.")
            : gt("The selected note or blocks are unavailable."),
      );
    } else {
      if (
        [
          "SilanValidationError",
          "SilanCommandConflictError",
          "SilanConversationNotFoundError",
        ].some((tag) => hasSilanErrorTag(failure, tag))
      ) {
        settleDraft(false);
      }
      setError(gt("Could not save the message. Your text is still here."));
    }
  }

  async function handleSaveSecretAndReplace(options: {
    readonly name: string;
    readonly scope: "space" | "global";
  }) {
    if (!canStoreSecret || secretSaving || isSaving.current) return;
    const current = registry.get(draftAtom);
    const liveMatches = detectHighConfidenceSecrets(current.text);
    const primary = liveMatches[0];
    if (!primary) {
      setSecretInterception(null);
      setSecretError(null);
      void save(undefined, { bypassSecretCheck: true });
      return;
    }
    setSecretSaving(true);
    setSecretError(null);
    const result = await storeDetectedSecret({
      environmentId,
      input: {
        draft: current.text,
        match: primary,
        name: options.name,
        spaceId: options.scope === "space" ? effectiveSpaceId : null,
      },
    });
    setSecretSaving(false);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      if (isSilanAccessDenied(failure)) {
        onDenied();
        return;
      }
      setSecretError(gt("Could not save the credential to the vault. Try again."));
      return;
    }
    const nextDraft = result.value.nextDraft;
    silanDrafts.setText(registry, environmentId, conversationId, nextDraft);
    syncMentionsWithText(nextDraft);
    const remaining = detectHighConfidenceSecrets(nextDraft);
    if (remaining.length > 0) {
      setSecretInterception(remaining);
      return;
    }
    setSecretInterception(null);
    setSecretError(null);
    void save(undefined, { bypassSecretCheck: true });
  }

  function handleStripSecretAndSend() {
    if (secretSaving || isSaving.current) return;
    const current = registry.get(draftAtom);
    const liveMatches = detectHighConfidenceSecrets(current.text);
    const cleaned = stripDetectedSecretsFromDraft(
      current.text,
      liveMatches,
      gt("[removed secret]"),
    ).trim();
    silanDrafts.setText(registry, environmentId, conversationId, cleaned);
    syncMentionsWithText(cleaned);
    setSecretInterception(null);
    setSecretError(null);
    if (cleaned.length > 0 || readyChatAttachments.length > 0) {
      void save(undefined, { bypassSecretCheck: true });
    }
  }

  function handleSendSecretAnyway() {
    if (secretSaving || isSaving.current) return;
    const current = registry.get(draftAtom);
    acknowledgedSecretTextRef.current = current.text;
    setSecretInterception(null);
    setSecretError(null);
    void save(undefined, { bypassSecretCheck: true });
  }

  function discardPending() {
    if (isSaving.current) return;
    silanDrafts.discardPending(registry, environmentId, conversationId);
    setError(null);
    textareaRef.current?.focus();
  }

  const showNonVisionGuard =
    readyImageCount > 0 && isKnownNonVisionSilanModel(resolvedSelection.activeModelId);

  const { showPendingBanner } = resolveSilanPendingDisplay({
    hasPending: draft.pending !== null,
    saving,
  });
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const composerAction = silanComposerAction({
    replying,
    pending: showPendingBanner,
    text: draft.text,
    hasAttachments: !saving && readyChatAttachments.length > 0,
  });
  const sendDisabled =
    saving ||
    !canSubmit ||
    hasBlockingAttachments ||
    (!showPendingBanner && !draft.text.trim() && readyChatAttachments.length === 0);
  const submitLabel = saving
    ? modelConfigured
      ? gt("Sending…")
      : gt("Saving…")
    : hasBlockingAttachments
      ? gt("Wait for upload or remove failed files to send")
      : showPendingBanner
        ? pendingMessage
          ? gt("Confirm previous message")
          : gt("Continue")
        : replying
          ? gt("Add to queue")
          : modelConfigured
            ? gt("Send message")
            : gt("Save message");

  const hasRetryOrContinue =
    !activeRun && latestRun && (latestRun.status === "interrupted" || canRetry) && modelConfigured;

  const expanded = isSilanComposerExpanded({
    text: draft.text,
    hasAttachments: !saving && allAttachments.length > 0,
    hasMentions: !saving && (Boolean(attachedNote) || visibleMentions.length > 0),
    hasPending: showPendingBanner,
    hasFooterNotice: Boolean(error) || Boolean(hasRetryOrContinue),
  });

  const attachButton = modelConfigured ? (
    <button
      type="button"
      data-silan-pill-ic=""
      aria-label={gt("Attach image or document")}
      onClick={() => fileInput.current?.click()}
    >
      <PlusIcon aria-hidden="true" className="size-4" strokeWidth={1.75} />
    </button>
  ) : null;

  const sendOrStopButton =
    composerAction === "stop" ? (
      <button
        type="button"
        data-silan-pill-send=""
        data-state="stop"
        aria-label={gt("Stop")}
        disabled={!canStop || stopping}
        onClick={() => void stop()}
      >
        <SquareIcon aria-hidden="true" className="size-3 fill-current" />
      </button>
    ) : (
      <button
        type="submit"
        data-silan-pill-send=""
        data-state={sendDisabled ? "disabled" : "ready"}
        aria-label={submitLabel}
        aria-busy={saving}
        disabled={sendDisabled}
      >
        <ArrowUpIcon aria-hidden="true" className="size-4" strokeWidth={2} />
      </button>
    );

  const modelEffortPills = modelConfigured ? (
    <SilanComposerModelEffortPills
      expanded={expanded}
      choices={modelChoices}
      activeModelId={resolvedSelection.activeModelId}
      activeModelLabel={resolvedSelection.activeModelLabel}
      modelIsOnce={resolvedSelection.modelIsOnce}
      supportedEfforts={resolvedSelection.supportedEfforts}
      thinking={resolvedSelection.thinking}
      activeEffort={resolvedSelection.activeEffort}
      effortIsOnce={resolvedSelection.effortIsOnce}
      defaultEffort={resolvedSelection.defaultEffort}
      favoriteModelIds={effectiveFavorites}
      recentModelIds={recentModelIds}
      canToggleFavorite={Boolean(savedModel && canUpdateSilanModel)}
      openPopover={openPopover}
      onOpenPopoverChange={(next) => {
        if (next !== null) setDismissedTriggerKey(triggerKey);
        setOpenPopover(next);
      }}
      onSelectModel={(modelId, scope) => {
        const nextRecent = recordRecentSilanModel(String(environmentId), modelId);
        setRecentState({ envId: String(environmentId), items: nextRecent });
        updateOverrideState((prev) => applyComposerModelSelection(prev, modelId, scope));
      }}
      onSelectEffort={(effort, scope) =>
        updateOverrideState((prev) => applyComposerEffortSelection(prev, effort, scope))
      }
      onToggleFavorite={handleToggleFavoriteModel}
    />
  ) : null;

  const textareaNode = (
    <textarea
      ref={textareaRef}
      data-silan-composer-input=""
      aria-label={
        replying ? gt("Send to chime in") : (placeholderOverride ?? gt("Message for Silan"))
      }
      placeholder=""
      value={draft.text}
      maxLength={32000}
      rows={1}
      spellCheck={false}
      className={SILAN_COMPOSER_TEXTAREA_CLASS}
      onCompositionStart={() => {
        isComposingRef.current = true;
      }}
      onCompositionEnd={() => {
        isComposingRef.current = false;
      }}
      onChange={(event) => {
        const nextValue = event.target.value;
        setCaretOffset(event.target.selectionStart ?? nextValue.length);
        setActiveOptionIndex(0);
        setDismissedTriggerKey(null);
        if (openPopover !== null) setOpenPopover(null);
        if (
          acknowledgedSecretTextRef.current !== null &&
          acknowledgedSecretTextRef.current !== nextValue
        ) {
          acknowledgedSecretTextRef.current = null;
        }
        if (secretInterception !== null && !isComposingRef.current) {
          const nextMatches = detectHighConfidenceSecrets(nextValue);
          setSecretInterception(nextMatches.length > 0 ? nextMatches : null);
          if (nextMatches.length === 0) setSecretError(null);
        }
        silanDrafts.setText(registry, environmentId, conversationId, nextValue);
        syncMentionsWithText(nextValue);
        if (draft.text === "" && nextValue !== "") void pinEnvironment();
      }}
      onSelect={(event) => {
        setCaretOffset(event.currentTarget.selectionStart ?? 0);
      }}
      onPaste={(event) => {
        if (!modelConfigured) return;
        const pastedFiles: File[] = [];
        for (const item of Array.from(event.clipboardData?.items ?? [])) {
          if (item.kind === "file") {
            const file = item.getAsFile();
            if (file) pastedFiles.push(file);
          }
        }
        if (pastedFiles.length > 0) {
          event.preventDefault();
          handleAttachFiles(pastedFiles);
        }
      }}
      onKeyDown={(event) => {
        if (
          activeTrigger &&
          menuOptions.length > 0 &&
          !event.nativeEvent.isComposing &&
          event.keyCode !== 229
        ) {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActiveOptionIndex((prev) => (prev + 1) % menuOptions.length);
            return;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setActiveOptionIndex((prev) => (prev <= 0 ? menuOptions.length - 1 : prev - 1));
            return;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            event.preventDefault();
            const selected = menuOptions[clampedOptionIndex];
            if (selected) applyMenuOption(selected);
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            setDismissedTriggerKey(triggerKey);
            return;
          }
        }
        if (
          shouldSubmitSilanComposerKeyDown({
            key: event.key,
            shiftKey: event.shiftKey,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            altKey: event.altKey,
            isComposing: isComposingRef.current || event.nativeEvent.isComposing,
            keyCode: event.keyCode,
            sendShortcut,
            text: draft.text,
            platform: typeof navigator === "undefined" ? "" : navigator.platform,
          })
        ) {
          event.preventDefault();
          form.current?.requestSubmit();
        }
      }}
    />
  );

  return (
    <div data-silan-composer-root="" className={cn("relative mx-auto w-full", maxWidthClass)}>
      {modelConfigured ? (
        <input
          ref={fileInput}
          type="file"
          multiple
          className="hidden"
          accept="image/*,.pdf,.doc,.docx,.txt,.md,.csv,.tsv,.json,.log,text/plain,text/markdown,text/csv"
          onChange={(event) => {
            const files = event.currentTarget.files;
            if (files && files.length > 0) {
              handleAttachFiles(files);
            }
            event.currentTarget.value = "";
          }}
        />
      ) : null}

      {/* `@` Mention & `/` Quick-Action Popover with 140ms GlideMenu highlight (parts-spec sections 5 & 10) */}
      <ComposerMentionPopover
        open={Boolean(activeTrigger && menuOptions.length > 0)}
        activeTrigger={activeTrigger}
        menuOptions={menuOptions}
        mentionGroups={mentionGroups}
        clampedOptionIndex={clampedOptionIndex}
        onHighlight={setActiveOptionIndex}
        onChoose={applyMenuOption}
      />

      {queueScopeKey && queueState.items.length > 0 ? (
        <SilanQueueCloud
          mode="conversation"
          items={queueState.items}
          expanded={queueState.expanded}
          selectedId={queueState.selectedId}
          editingId={queueState.editingId}
          editDraft={queueState.editDraft}
          replying={replying}
          canUndoMerge={queueState.mergedUndoSnapshot !== null}
          onToggleExpanded={(next) =>
            useSilanQueueStore.getState().toggleExpanded(queueScopeKey, next)
          }
          onSelectItem={(id) => useSilanQueueStore.getState().selectItem(queueScopeKey, id)}
          onSendNow={(id) => void handleSendQueuedNow(id)}
          onBeginEdit={(id) => useSilanQueueStore.getState().beginEdit(queueScopeKey, id)}
          onChangeEditDraft={(nextDraft) =>
            useSilanQueueStore.getState().updateEditDraft(queueScopeKey, nextDraft)
          }
          onCancelEdit={() => useSilanQueueStore.getState().cancelEdit(queueScopeKey)}
          onSaveEdit={() => void handleSaveQueuedEdit()}
          onWithdraw={(id) => void handleWithdrawQueued(id)}
          onReorder={(id, direction) => void handleReorderQueued(id, direction)}
          onMergeAll={() => void handleMergeQueued()}
          onUndoMerge={() => void handleUndoMergeQueued()}
        />
      ) : null}

      {secretInterception && secretInterception.length > 0 ? (
        <SilanComposerSecretBar
          matches={secretInterception}
          spaceTitle={effectiveSpaceId !== null ? (effectiveSpaceTitle ?? gt("This space")) : null}
          canSaveToVault={canStoreSecret}
          saving={secretSaving}
          error={secretError}
          onSaveAndReplace={(options) => void handleSaveSecretAndReplace(options)}
          onStripAndSend={handleStripSecretAndSend}
          onSendAnyway={handleSendSecretAnyway}
          onDismiss={() => {
            setSecretInterception(null);
            setSecretError(null);
          }}
        />
      ) : null}

      <form
        ref={form}
        data-silan-composer=""
        data-pill-layout={expanded ? "expanded" : "idle"}
        data-popover-open={openPopover !== null ? "true" : undefined}
        data-steering={replying ? "" : undefined}
        data-drag-active={dragActive ? "true" : undefined}
        onDragOver={(event) => {
          if (!modelConfigured) return;
          if (event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            setDragActive(true);
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDragActive(false);
          }
        }}
        onDrop={(event) => {
          if (!modelConfigured) return;
          setDragActive(false);
          if (event.dataTransfer.files.length > 0) {
            event.preventDefault();
            handleAttachFiles(event.dataTransfer.files);
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div data-silan-pill-top="">
          {showPendingBanner ? (
            <div role="status" className="rounded-xl border border-border p-2.5 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  {pendingMessage ? (
                    <>
                      <T>
                        A previous message is awaiting confirmation. Retry confirms that exact
                        message; your edits below are kept separately.
                      </T>
                      <p className="mt-1 whitespace-pre-wrap">{pendingMessage.content}</p>
                    </>
                  ) : (
                    <T>Continue</T>
                  )}
                </div>
                <span className="shrink-0 text-xs">
                  <InlineButton tone="muted" disabled={saving} onClick={discardPending}>
                    {gt("Discard")}
                  </InlineButton>
                </span>
              </div>
              {pendingMaterialNames?.length ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  {pendingMaterialNames.join(", ")}
                </p>
              ) : null}
            </div>
          ) : null}

          {!saving && (attachedNote || visibleMentions.length > 0) ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {attachedNote ? (
                <span className="inline-flex h-5.5 items-center gap-1 rounded-full bg-silan-accent-surface px-2.5 text-xs font-medium text-primary">
                  <NotebookPenIcon aria-hidden="true" className="size-3" />
                  <span className="max-w-44 truncate">
                    {attachedNoteTitle ??
                      (attachedNote.blockIds ? gt("Shared blocks") : gt("Shared note"))}
                  </span>
                  {!draft.pending ? (
                    <button
                      type="button"
                      aria-label={gt("Clear selection")}
                      className="inline-grid size-4 cursor-pointer place-items-center rounded-full hover:bg-silan-row"
                      onClick={() => clearAttachedNote(attachedNote)}
                    >
                      <XIcon aria-hidden="true" className="size-2.5" />
                    </button>
                  ) : null}
                </span>
              ) : null}
              {visibleMentions
                .filter(
                  (mention) =>
                    mention.noteId === undefined || mention.noteId !== attachedNote?.objectId,
                )
                .map((mention) => (
                  <span
                    key={mention.key}
                    className="inline-flex h-5.5 items-center gap-1 rounded-full bg-silan-accent-surface px-2.5 text-xs font-medium text-primary"
                  >
                    <span className="max-w-40 truncate">{mention.label}</span>
                    <button
                      type="button"
                      aria-label={gt("Remove")}
                      className="inline-grid size-4 cursor-pointer place-items-center rounded-full hover:bg-silan-row"
                      onClick={() => removeMention(mention)}
                    >
                      <XIcon aria-hidden="true" className="size-2.5" />
                    </button>
                  </span>
                ))}
            </div>
          ) : null}

          <SilanAttachmentTray
            items={saving ? [] : allAttachments}
            onRemove={removeAttachment}
            onRetry={retryAttachment}
          />

          {showNonVisionGuard ? (
            <SilanNonVisionGuardBar
              modelLabel={resolvedSelection.activeModelLabel}
              imageCount={readyImageCount}
              fallbackVisionModel={fallbackVisionModel}
              onSwitchModel={(modelId) =>
                updateOverrideState((prev) => applyNonVisionFallbackModelSelection(prev, modelId))
              }
              onRemoveImages={removeReadyImages}
            />
          ) : null}
        </div>

        <div data-silan-composer-input-wrap="">{textareaNode}</div>

        <div data-silan-composer-toolbar="">
          <div data-silan-composer-toolbar-left="">
            {attachButton}
            {hasBlockingAttachments ? (
              <span className="text-xs text-muted-foreground" role="status">
                {gt("Wait for upload or remove failed files to send")}
              </span>
            ) : error ? (
              <p className="text-xs text-destructive" role="status">
                {error}
              </p>
            ) : replying ? (
              <span className="text-xs font-medium text-primary">
                {gt("She's replying, sends after she finishes")}
              </span>
            ) : null}
          </div>

          <div data-silan-pill-trailing="">
            {hasRetryOrContinue && latestRun ? (
              <Button
                size="sm"
                variant="ghost"
                type="button"
                disabled={!canSubmit || saving || draft.pending !== null}
                onClick={() => void save(latestRun.id)}
              >
                {canRetry ? <T>Retry response</T> : <T>Continue</T>}
              </Button>
            ) : null}
            {trailingStartSlot}
            {modelEffortPills}
            {expanded && replying && composerAction === "send" ? (
              <span className="me-1 text-xs">
                <InlineButton
                  tone="muted"
                  disabled={!canStop || stopping}
                  onClick={() => void stop()}
                >
                  {gt("Stop")}
                </InlineButton>
              </span>
            ) : null}
            {sendOrStopButton}
          </div>
        </div>
      </form>
    </div>
  );
}
