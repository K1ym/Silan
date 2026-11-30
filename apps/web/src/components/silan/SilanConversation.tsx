import type { SilanObjectRef } from "@t3tools/contracts/silan/domain";
import {
  CommandId,
  type ChatAttachment,
  type ChatFileAttachment,
  type EnvironmentId,
} from "@t3tools/contracts";
import { RegistryContext, useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  makeSilanPendingMessage,
  resolveSilanClientTimeZone,
} from "@t3tools/client-runtime/operations/silan";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { deletePendingAttachmentUpload } from "@t3tools/client-runtime/state/attachments";
import {
  silanSteeringStatus,
  hasSilanErrorTag,
  isSilanAccessDenied,
  resolveSilanEnvironment,
  type SilanActiveTool,
  type SilanCompanionAvatarInput,
  type SilanLiveReasoning,
} from "@t3tools/client-runtime/state/silan";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { SilanBotId, SilanBotRunnerOverride } from "@t3tools/contracts/silan/bots";
import {
  SilanQueuedMessageId,
  SilanRevision,
  type SilanCodingProviderSetupCard,
  type SilanConversation as Conversation,
  type SilanConversationId,
  type SilanConversationMessage,
  type SilanMemory,
  type SilanMessageId,
  type SilanQueuedMessage as ContractSilanQueuedMessage,
  type SilanRunId,
  type SilanSpaceId,
  type SilanUnderstanding,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import {
  SilanCommandId,
  isSilanRunRetryable,
  type SilanRunSummary,
} from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  BookOpenIcon,
  ChevronDownIcon,
  CornerDownLeftIcon,
  FileTextIcon,
  GitForkIcon,
  NotebookPenIcon,
  PanelRightIcon,
  PauseIcon,
  PlusIcon,
  RotateCcwIcon,
  SlashIcon,
  SquareIcon,
  SquareMenuIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useStore } from "zustand";

import { environmentCatalog } from "../../connection/catalog";
import { isElectron } from "../../env";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { observeResize } from "../../lib/observeResize";
import { cn, randomUUID } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import {
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  silanTopicPanelRef,
  type SilanWorkSubtab,
  useRightPanelStore,
} from "../../rightPanelStore";
import { navigateToSilanCompanion } from "../../silan/shell/silanCompanionNavigation";
import {
  isInternalGroupSeedMessage,
  resolveEffectiveBotRunner,
} from "../../silan/bots/botState.logic";
import {
  focusSilanComposer,
  rememberSilanRouteSelection,
  setSilanActivePanel,
  silanActivePanelAtom,
  silanEnvironmentSelectionAtom,
  type SilanPanel,
} from "../../silan/shell/silanShellState";
import {
  readSilanConversationScroll,
  saveSilanConversationScroll,
  silanConversationScrollKey,
} from "../../silan/shell/silanThreadReturn";
import { SilanCompanionAvatar } from "../../silan/silanAvatars";
import { SilanSpaceProposalSlot, SilanSpaceSeal, useSilanSpacesState } from "../../silan/spaces";
import { useSilanSpaces } from "../../silan/spaces/silanSpacesQuery";
import { useProjects } from "../../state/entities";
import { attachmentEnvironment } from "../../state/attachments";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { useSilanBotWorkspace } from "../../silan/bots/botOperations";
import { CreateBotDialog } from "../../silan/bots/BotFlows";
import { InChatBotDraftCard } from "../../silan/bots/InChatBotDraftCard";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { readPreparedConnection } from "../../state/session";
import { silan, silanDrafts } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import {
  createChatCanvasStore,
  resolveChatCanvasModel,
  type ChatCanvasStore,
} from "../chat/canvasStore";
import { ChatCanvas } from "../chat/ChatCanvas";
import ChatMarkdown from "../ChatMarkdown";
import { DeviceOfflineCard } from "../cloud/SilanConnectErrorCard";
import { Button, InlineButton } from "../ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { PopoverCreateHandle, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Toggle } from "../ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { MattersPanel } from "./MattersPanel";
import { MemoryPanel } from "./MemoryPanel";
import { SilanCodingToolsHintStrip } from "./SilanCodingToolsHintStrip";
import {
  CodingProviderSetupCard,
  extractCodingProviderSetupCard,
  type CodingProviderSetupReadyItem,
} from "./CodingProviderSetupCard";
import { SILAN_COMPOSER_TEXTAREA_CLASS } from "./SilanComposerBox";
import {
  SilanAttachmentTray,
  SilanComposerModelEffortPills,
  SilanMessageAttachments,
  SilanNonVisionGuardBar,
  type SilanComposerPopoverKind,
} from "./SilanComposerPillControls";
import {
  INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
  SILAN_IMAGE_MAX_COUNT,
  SILAN_IMAGE_MAX_TOTAL_BYTES,
  applyComposerEffortSelection,
  applyComposerModelSelection,
  buildSilanComposerModelChoices,
  buildSilanModelSettingsWriteWithFavorites,
  buildSilanRunRequestOverrides,
  classifySilanAttachmentFile,
  extractFileExtensionBadge,
  findFallbackVisionModel,
  formatSilanComposerModelLabel,
  hasBlockingComposerAttachments,
  isKnownNonVisionSilanModel,
  isSilanComposerExpanded,
  readRecentSilanModels,
  recordRecentSilanModel,
  resetOnceComposerOverrides,
  resolveEffectiveComposerSelection,
  shouldSubmitSilanComposerKeyDown,
  toggleFavoriteSilanModel,
  type SilanComposerAttachmentItem,
  type SilanComposerOverrideState,
} from "./silanComposerPill.logic";
import { SilanQueueCloud } from "./SilanQueueCloud";
import {
  INITIAL_SILAN_QUEUE_CLOUD_STATE,
  SILAN_QUEUE_MAX_ITEMS,
  computeReorderBeforeQueuedMessageId,
  extractSilanQueueFailureMessage,
  formatSilanQueueErrorMessage,
  fromServerQueuedMessage,
  shouldAutoDrainQueueOnRunTransition,
  type SilanQueuedMessage,
} from "./silanQueueCloud.logic";
import { selectSilanQueueState, useSilanQueueStore } from "./silanQueueStore";
import {
  describeSilanRunFailure,
  detectSilanComposerTrigger,
  filterSilanTraceCoveredCitations,
  formatShortSilanMonthDay,
  groupSilanTurnCitations,
  nextSilanScrollFollowState,
  resolveSilanPendingDisplay,
  shortenSilanMemoryLabel,
  silanComposerAction,
  type SilanCitationActionKind,
  type SilanRunFailureAction,
  type SilanRunFailureDescription,
  type SilanSearch,
} from "./SilanConversation.logic";
import {
  SilanEntityChip,
  type SilanCitationEntity,
  type SilanCitationSpaceScope,
} from "./SilanEntityChip";
import {
  resolveSilanRightPanelOpenAction,
  SILAN_PINNED_TOPICS_STORAGE_KEY,
  togglePinnedTopicId,
} from "./SilanRightPanel.logic";
import { SilanRightPanelHost } from "./SilanRightPanelHost";
import { SilanTopicDetailsCard, type TopicBotSummary } from "./SilanTopicDetailsCard";
import { SilanTopicsPopover } from "./SilanTopicsPopover";
import { SilanTurnTrace } from "./SilanTurnTrace";
import { UnderstandingPanel } from "./UnderstandingPanel";
import { useSilanStreamBuffer } from "./useSilanStreamBuffer";
import {
  classifySilanWork,
  partitionConversationWorks,
  type WorkAvatarState,
} from "./WorkApproval.logic";
import {
  SilanRecoveryCard,
  useConversationWorks,
  WorkEntries,
  WorkListError,
} from "./WorkApproval";

export { silanEnvironmentSelectionAtom };

type Selection = ReturnType<typeof resolveSilanEnvironment>;
type EnvironmentSelection = Extract<Selection, { environmentId: EnvironmentId | null }>;
const emptyRunStream = Atom.make(null);
const noRun = Atom.make(undefined);
const noCapability = Atom.make(false);
const noTitle = Atom.make(null);
const noConversation = Atom.make(undefined);
const noSilanState = Atom.make(null);
const emptyRuns = Atom.make<ReadonlyMap<SilanMessageId, SilanRunSummary>>(new Map());
const noBusy = Atom.make(false);
const noRoster = Atom.make(AsyncResult.initial<never, never>());
const emptyWorksQuery = Atom.make(AsyncResult.initial<{ works: readonly SilanWork[] }, never>());
const emptyNotesListInput = {};
const PinnedTopicIdsSchema = Schema.Array(Schema.String);

const emptyMessages: ReadonlyArray<SilanConversationMessage> = [];
const emptyNotes: ReadonlyArray<SilanNotePage> = [];
const emptyMemories: ReadonlyArray<SilanMemory> = [];

function SilanStatus({
  status,
  environmentId,
  onSelectEnvironment,
}: {
  readonly status: Exclude<Selection["status"], "ready">;
  readonly environmentId?: EnvironmentId | null;
  readonly onSelectEnvironment?: (id: EnvironmentId) => void;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const retryNow = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const [reconnecting, setReconnecting] = useState(false);

  if (status === "offline") {
    const targetEnvironment =
      environmentId != null
        ? environments.find((env) => env.environmentId === environmentId)
        : undefined;
    const machineName = targetEnvironment?.label ?? gt("This computer");
    const canBackToLocal =
      primaryEnvironmentId !== null &&
      environmentId != null &&
      environmentId !== primaryEnvironmentId &&
      onSelectEnvironment !== undefined;
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <DeviceOfflineCard
          className="w-full max-w-[360px]"
          machineName={machineName}
          reconnecting={reconnecting}
          {...(canBackToLocal
            ? { onBackToLocal: () => onSelectEnvironment(primaryEnvironmentId) }
            : {})}
          {...(environmentId != null
            ? {
                onReconnectNow: () => {
                  setReconnecting(true);
                  void retryNow(environmentId).finally(() => setReconnecting(false));
                },
              }
            : {})}
        />
      </div>
    );
  }

  const message = {
    loading: gt("Connecting to Silan…"),
    unsupported: gt("This computer does not support Silan conversations."),
    "access-denied": gt("Silan conversations are available to the computer owner."),
    "select-environment": gt("Choose a computer for Silan."),
  }[status];
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>{message}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}

const panelAvailable = (status: Selection["status"]) => status === "ready" || status === "offline";

export function SilanConversation({
  search,
  workspace,
}: {
  readonly search: SilanSearch;
  readonly workspace?: ReactNode;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const { environments } = useEnvironments();
  const id = selection.status === "select-environment" ? null : selection.environmentId;
  const selectedEnvironmentKnown = environments.some(
    (environment) => environment.environmentId === id,
  );
  const select = (environmentId: EnvironmentId, conversationId?: SilanConversationId) => {
    rememberSilanRouteSelection({
      explicitEnvironmentId: environmentId,
      resolvedEnvironmentId: environmentId,
      conversationId,
    });
    return navigate({
      to: "/silan",
      search: { environmentId, ...(conversationId === undefined ? {} : { conversationId }) },
    });
  };

  const [canvasStore] = useState(() => createChatCanvasStore());
  const [topicDetailsPopoverHandle] = useState(() => PopoverCreateHandle());
  const topicDetailsAnchorRef = useRef<HTMLElement | null>(null);
  const [pinnedTopicIds, setPinnedTopicIds] = useLocalStorage(
    SILAN_PINNED_TOPICS_STORAGE_KEY,
    [],
    PinnedTopicIdsSchema,
  );
  const notesSupported = useAtomValue(id === null ? noCapability : silan.notesCapability(id));
  const notePanelState = useRightPanelStore((state) =>
    id === null ? null : (state.silanNotesByEnvironment[id] ?? null),
  );
  const noteReference = notePanelState?.reference ?? null;

  const hostRef = id !== null ? silanTopicPanelRef(id, search.conversationId ?? null) : null;
  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, hostRef),
  );
  const topicDetailsInlineOpen = useRightPanelStore((state) =>
    hostRef
      ? selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, hostRef, "inline")
      : false,
  );
  const topicDetailsPopoverOpen = useRightPanelStore((state) =>
    hostRef
      ? selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, hostRef, "popover")
      : false,
  );
  const canvasDetailsCardMode = useStore(
    canvasStore,
    (s) =>
      resolveChatCanvasModel({
        measurements: s.measurements,
        detailsCardMeasurement: s.detailsCardMeasurement,
        threadRef: search.conversationId ? hostRef : null,
        preview: null,
        detailsCardInlineOpen: topicDetailsInlineOpen,
      }).detailsCardMode,
  );
  const detailsCardMode = rightPanelState.isOpen ? "popover" : canvasDetailsCardMode;
  const topicDetailsOpen =
    detailsCardMode === "inline" ? topicDetailsInlineOpen : topicDetailsPopoverOpen;
  const [topicsPopoverOpen, setTopicsPopoverOpen] = useState(false);
  const [prevTopicDetailsOpen, setPrevTopicDetailsOpen] = useState(topicDetailsOpen);
  if (prevTopicDetailsOpen !== topicDetailsOpen) {
    setPrevTopicDetailsOpen(topicDetailsOpen);
    if (topicDetailsOpen && topicsPopoverOpen) {
      setTopicsPopoverOpen(false);
    }
  }

  const allProjects = useProjects();
  const projects = id === null ? [] : allProjects.filter((project) => project.environmentId === id);
  const { spaces: envSpaces } = useSilanSpacesState(id);
  const workSupported = useAtomValue(id === null ? noCapability : silan.workCapability(id));
  const topicWorksResult = useAtomValue(
    id !== null && workSupported && search.conversationId
      ? silan.workAtom(id, search.conversationId)
      : emptyWorksQuery,
  );
  const topicWorks = AsyncResult.isSuccess(topicWorksResult) ? topicWorksResult.value.works : [];
  const botRosterResult = useAtomValue(id === null ? noRoster : silan.botRosterAtom(id));
  const botRoster = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value : null;
  const silanEnvState = useAtomValue(id === null ? noSilanState : silan.stateAtom(id));
  const listQuery = useEnvironmentQuery(
    id !== null && selection.status === "ready" ? silan.listAtom(id) : null,
  );
  const topNotesQuery = useEnvironmentQuery(
    id !== null && selection.status === "ready" && notesSupported
      ? silan.notes.list({ environmentId: id, input: emptyNotesListInput })
      : null,
  );
  const loadMoreConversations = useAtomCommand(silan.loadMoreConversations);
  const topNotes = topNotesQuery.data?.pages ?? emptyNotes;
  const defaultNotePageId = notePanelState?.pageId ?? topNotes[0]?.id ?? null;

  const openNoteInPanel = useStableCallback((pageId?: SilanWorkObjectId, title?: string) => {
    if (!hostRef || !id) return;
    const targetPageId = pageId ?? defaultNotePageId;
    if (targetPageId) {
      const resolvedTitle =
        title ?? topNotes.find((item) => item.id === targetPageId)?.title?.trim();
      useRightPanelStore.getState().openSilanNote(hostRef, {
        pageId: targetPageId,
        ...(resolvedTitle ? { title: resolvedTitle } : {}),
      });
      return;
    }
    void navigate({
      to: "/notes",
      search: { environmentId: id },
    });
  });

  const openWorkInPanel = useStableCallback((work: SilanWork, subtab?: SilanWorkSubtab) => {
    if (!hostRef) return;
    const bot = work.botId
      ? botRoster?.bots.find((candidate) => candidate.id === work.botId)
      : undefined;
    useRightPanelStore.getState().openSilanWork(hostRef, {
      workKey: work.id,
      workId: work.id,
      conversationId: work.conversationId,
      threadId: work.delegation?.threadId,
      botId: work.botId,
      avatarSeed: bot?.avatar.seed,
      title: work.title,
      ...(subtab ? { subtab } : {}),
    });
  });

  const handleToggleRightPanel = useStableCallback(() => {
    if (!hostRef) return;
    const store = useRightPanelStore.getState();
    if (rightPanelState.isOpen) {
      store.setMaximized(hostRef, false);
      store.close(hostRef);
      return;
    }
    const action = resolveSilanRightPanelOpenAction({
      surfaceCount: rightPanelState.surfaces.length,
      hasAssociatedWork: topicWorks.length > 0,
    });
    if (action === "open-work" && topicWorks[0]) {
      openWorkInPanel(topicWorks[0]);
      return;
    }
    store.show(hostRef);
  });

  const currentConversation = search.conversationId
    ? (silanEnvState?.details.get(search.conversationId)?.conversation ??
      silanEnvState?.conversations.find((c) => c.id === search.conversationId) ??
      null)
    : null;
  const effectiveSpaceId = currentConversation?.spaceId ?? search.spaceId ?? null;
  const currentSpace = effectiveSpaceId
    ? (envSpaces.find((sp) => sp.id === effectiveSpaceId) ?? null)
    : null;

  const inferredProjectId = (() => {
    for (const work of topicWorks) {
      if (work.projectId) return work.projectId;
      if (work.resource.kind === "projectWorktree") return work.resource.projectId;
    }
    const spaceDefaultMount =
      currentSpace?.mounts.find((m) => m.isDefault) ?? currentSpace?.mounts[0] ?? null;
    if (spaceDefaultMount) return spaceDefaultMount.projectId;
    return null;
  })();
  const selectedProject =
    inferredProjectId !== null
      ? (projects.find((project) => project.id === inferredProjectId) ?? null)
      : null;

  const activeGroup =
    botRoster && search.conversationId
      ? (botRoster.groups.find(
          (group) => group.conversationId === search.conversationId && group.lifecycle === "active",
        ) ?? null)
      : null;

  const topicBots: ReadonlyArray<TopicBotSummary> = (() => {
    if (!botRoster || !search.conversationId) return [];
    const seen = new Set<SilanBotId>();
    const items: TopicBotSummary[] = [];
    for (const work of topicWorks) {
      if (!work.botId || seen.has(work.botId)) continue;
      const entry = botRoster.bots.find((bot) => bot.id === work.botId);
      if (!entry) continue;
      seen.add(entry.id);
      const classified = classifySilanWork(work, false);
      const state: WorkAvatarState =
        classified.surface.kind === "ask"
          ? "wait"
          : classified.surface.kind === "failure"
            ? "err"
            : classified.surface.kind === "row"
              ? classified.surface.avatar
              : "idle";
      const effective = resolveEffectiveBotRunner({
        bot: entry,
        runnerOverrides: botRoster.runnerOverrides,
        groupId: activeGroup?.id ?? null,
        conversationId: search.conversationId,
      });
      items.push({
        botId: entry.id,
        name: entry.name,
        headline: entry.activity.headline ?? work.title,
        state,
        avatar: {
          seed: entry.avatar.seed,
          title: entry.name,
          summary: entry.summary,
          runnerInstanceId: effective.runner.instanceId,
        },
      });
    }
    for (const assignment of botRoster.threadAssignments) {
      if (assignment.conversationId !== search.conversationId || seen.has(assignment.botId)) {
        continue;
      }
      const entry = botRoster.bots.find((bot) => bot.id === assignment.botId);
      if (!entry) continue;
      seen.add(entry.id);
      const state: WorkAvatarState =
        entry.activity.state === "needsYou"
          ? "wait"
          : entry.activity.state === "working" || entry.activity.state === "thinking"
            ? "work"
            : entry.activity.state === "failed"
              ? "err"
              : "idle";
      const effective = resolveEffectiveBotRunner({
        bot: entry,
        runnerOverrides: botRoster.runnerOverrides,
        groupId: activeGroup?.id ?? null,
        conversationId: search.conversationId,
      });
      items.push({
        botId: entry.id,
        name: entry.name,
        headline: assignment.headline ?? entry.activity.headline ?? entry.summary,
        state,
        avatar: {
          seed: entry.avatar.seed,
          title: entry.name,
          summary: entry.summary,
          runnerInstanceId: effective.runner.instanceId,
        },
      });
    }
    for (const override of botRoster.runnerOverrides ?? []) {
      const matchesConversation =
        override.scope.kind === "conversation" &&
        override.scope.conversationId === search.conversationId;
      const matchesGroup =
        activeGroup !== null &&
        override.scope.kind === "group" &&
        override.scope.groupId === activeGroup.id;
      if ((!matchesConversation && !matchesGroup) || seen.has(override.botId)) continue;
      const entry = botRoster.bots.find((bot) => bot.id === override.botId);
      if (!entry) continue;
      seen.add(entry.id);
      items.push({
        botId: entry.id,
        name: entry.name,
        headline: entry.activity.headline ?? entry.summary,
        state:
          entry.activity.state === "needsYou"
            ? "wait"
            : entry.activity.state === "working" || entry.activity.state === "thinking"
              ? "work"
              : entry.activity.state === "failed"
                ? "err"
                : "idle",
        avatar: {
          seed: entry.avatar.seed,
          title: entry.name,
          summary: entry.summary,
          runnerInstanceId: override.runner.instanceId,
        },
      });
    }
    return items.slice(0, 4);
  })();

  const panel = useAtomValue(silanActivePanelAtom);
  const canViewMatters = useAtomValue(id === null ? noCapability : silan.mattersCapability(id));
  const canViewMemory = useAtomValue(id === null ? noCapability : silan.memoryCapability(id));
  const canViewUnderstanding = useAtomValue(
    id === null ? noCapability : silan.understandingCapability(id),
  );

  const isTopicPinned = search.conversationId
    ? pinnedTopicIds.includes(search.conversationId)
    : false;

  const togglePinTopic = (conversationId: SilanConversationId) => {
    setPinnedTopicIds((prev) => togglePinnedTopicId(prev, conversationId));
  };

  const topicToggleButton = (
    <Toggle
      variant="ghost"
      size="sm"
      pressed={topicDetailsOpen}
      onClick={() => {
        if (topicsPopoverOpen) setTopicsPopoverOpen(false);
      }}
      onPressedChange={
        detailsCardMode === "popover"
          ? undefined
          : () => {
              setTopicsPopoverOpen(false);
              if (hostRef) useRightPanelStore.getState().toggleThreadPanel(hostRef, "inline");
            }
      }
      aria-label={gt("This topic")}
      data-testid="silan-topic-details-trigger"
    >
      <SquareMenuIcon className="size-4" />
    </Toggle>
  );

  return (
    <>
      <SidebarInset
        aria-label="Silan"
        role="main"
        className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
      >
        <WorkspacePageHeader ref={topicDetailsAnchorRef} electron={isElectron}>
          <SilanTopicTitle
            environmentId={id}
            explicitEnvironmentId={search.environmentId}
            conversationId={search.conversationId}
            draftSpaceId={search.spaceId ?? null}
            pinned={isTopicPinned}
            onTogglePin={
              search.conversationId ? () => togglePinTopic(search.conversationId!) : undefined
            }
            onStartGroup={() => {
              if (id !== null) {
                rememberSilanRouteSelection({
                  explicitEnvironmentId: search.environmentId,
                  resolvedEnvironmentId: id,
                  conversationId: search.conversationId,
                });
              }
              navigateToSilanCompanion(
                router,
                { kind: "botHub", flow: "group" },
                search.environmentId,
              );
            }}
          />
          {selection.status === "select-environment" && environments.length > 0 ? (
            <div className="[-webkit-app-region:no-drag] flex min-w-0 items-center gap-1">
              <Select
                items={environments.map((environment) => ({
                  value: environment.environmentId,
                  label: environment.label,
                }))}
                value={selectedEnvironmentKnown ? id : null}
                onValueChange={(value) => {
                  if (value !== null) {
                    setSilanActivePanel(null);
                    void select(value);
                  }
                }}
              >
                <SelectTrigger size="sm" variant="ghost" aria-label={gt("Computer")}>
                  <SelectValue placeholder={gt("Switch computer")} />
                </SelectTrigger>
                <SelectPopup>
                  {environments.map((environment) => (
                    <SelectItem key={environment.environmentId} value={environment.environmentId}>
                      {environment.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}
          {id !== null && panelAvailable(selection.status) ? (
            <div className="[-webkit-app-region:no-drag] ms-auto flex shrink-0 items-center gap-1">
              {topicBots.length > 0 ? (
                <div className="me-1.5 inline-flex items-center">
                  {topicBots.map((bot, idx) => (
                    <Tooltip key={bot.botId}>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label={`${bot.name} · ${bot.headline}`}
                            data-silan-cutout="canvas"
                            className={cn(
                              "inline-flex cursor-pointer rounded-full focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none",
                              idx > 0 && "-ms-1.5",
                            )}
                            onClick={() => {
                              rememberSilanRouteSelection({
                                explicitEnvironmentId: search.environmentId,
                                resolvedEnvironmentId: id,
                                conversationId: search.conversationId,
                              });
                              navigateToSilanCompanion(
                                router,
                                { kind: "bot", botId: bot.botId },
                                search.environmentId,
                              );
                            }}
                          >
                            <SilanCompanionAvatar
                              avatar={bot.avatar}
                              state={bot.state}
                              diameterPx={20}
                            />
                          </button>
                        }
                      />
                      <TooltipPopup side="bottom">
                        {bot.name} · {bot.headline}
                      </TooltipPopup>
                    </Tooltip>
                  ))}
                </div>
              ) : null}
              {selection.status === "ready" && search.conversationId ? (
                <Tooltip>
                  <TooltipTrigger render={<span className="inline-flex" />}>
                    {detailsCardMode === "popover" ? (
                      <PopoverTrigger
                        handle={topicDetailsPopoverHandle}
                        render={topicToggleButton}
                      />
                    ) : (
                      topicToggleButton
                    )}
                  </TooltipTrigger>
                  <TooltipPopup side="bottom">{gt("This topic")}</TooltipPopup>
                </Tooltip>
              ) : null}
              {selection.status === "ready" ? (
                <SilanTopicsPopover
                  open={topicsPopoverOpen}
                  onOpenChange={(nextOpen) => {
                    setTopicsPopoverOpen(nextOpen);
                    if (nextOpen && hostRef) {
                      const store = useRightPanelStore.getState();
                      store.setThreadPanelOpen(hostRef, "inline", false);
                      store.setThreadPanelOpen(hostRef, "popover", false);
                    }
                  }}
                  environmentId={id}
                  activeConversationId={search.conversationId ?? null}
                  conversations={silanEnvState?.conversations ?? []}
                  pinnedIds={pinnedTopicIds}
                  onTogglePin={togglePinTopic}
                  hasMore={Boolean(silanEnvState?.conversationCursor)}
                  loading={
                    silanEnvState?.conversationCursor === undefined && listQuery.error === null
                  }
                  error={listQuery.error !== null}
                  onRetry={listQuery.refresh}
                  onLoadMore={() => {
                    void loadMoreConversations({ environmentId: id, input: undefined });
                  }}
                  onSelectTopic={(conversationId) => {
                    void select(id, conversationId);
                  }}
                  onNewTopic={() => {
                    void select(id);
                  }}
                />
              ) : null}
              <Tooltip>
                <TooltipTrigger render={<span className="inline-flex" />}>
                  <Toggle
                    variant="ghost"
                    size="sm"
                    pressed={rightPanelState.isOpen}
                    onPressedChange={handleToggleRightPanel}
                    aria-label={gt("Toggle right panel")}
                    data-right-panel-toggle=""
                  >
                    <PanelRightIcon className="size-4" />
                  </Toggle>
                </TooltipTrigger>
                <TooltipPopup side="bottom">{gt("Toggle right panel")}</TooltipPopup>
              </Tooltip>
            </div>
          ) : null}
        </WorkspacePageHeader>
        <div data-panel-animations="true" className="flex min-h-0 flex-1 overflow-hidden">
          {selection.status === "select-environment" ||
          selection.environmentId === null ||
          !hostRef ? (
            <SilanStatus status={selection.status === "ready" ? "loading" : selection.status} />
          ) : (
            <SilanEnvironmentView
              key={JSON.stringify([selection.environmentId, search.conversationId, search.spaceId])}
              selection={selection}
              environmentId={selection.environmentId}
              explicitEnvironmentId={search.environmentId}
              conversationId={search.conversationId ?? null}
              draftSpaceId={search.spaceId ?? null}
              hostRef={hostRef}
              canvasStore={canvasStore}
              topicDetailsAnchorRef={topicDetailsAnchorRef}
              topicDetailsPopoverHandle={topicDetailsPopoverHandle}
              detailsCardMode={detailsCardMode}
              forceDetailsPopover={rightPanelState.isOpen}
              select={select}
              panel={panel}
              closePanel={() => setSilanActivePanel(null)}
              mattersSupported={canViewMatters}
              memorySupported={canViewMemory}
              understandingSupported={canViewUnderstanding}
              notesSupported={notesSupported}
              noteReference={notesSupported ? noteReference : null}
              pinnedNoteId={notePanelState?.pageId ?? null}
              onOpenNotes={openNoteInPanel}
              onOpenWorkInPanel={openWorkInPanel}
              topicBots={topicBots}
              allBots={botRoster?.bots ?? []}
              runnerOverrides={botRoster?.runnerOverrides}
              activeGroup={activeGroup}
            />
          )}
          {panel === null && !rightPanelState.isOpen ? workspace : null}
        </div>
      </SidebarInset>
      {selection.status !== "select-environment" && selection.environmentId !== null && hostRef ? (
        <SilanRightPanelHost
          hostRef={hostRef}
          environmentId={selection.environmentId}
          project={selectedProject}
          onAddSilanWork={topicWorks.length > 0 ? () => openWorkInPanel(topicWorks[0]!) : () => {}}
          silanWorkAvailable={topicWorks.length > 0}
          onAddSilanNote={notesSupported ? () => openNoteInPanel() : undefined}
          silanNoteAvailable={notesSupported}
          defaultNotePageId={defaultNotePageId}
        />
      ) : null}
    </>
  );
}

function SilanTopicTitle({
  environmentId,
  explicitEnvironmentId,
  conversationId,
  draftSpaceId,
  pinned,
  onTogglePin,
  onStartGroup,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId | undefined;
  readonly draftSpaceId: SilanSpaceId | null;
  readonly pinned: boolean;
  readonly onTogglePin?: (() => void) | undefined;
  readonly onStartGroup: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const title = useAtomValue(
    environmentId && conversationId
      ? silan.conversationTitle(environmentId, conversationId)
      : noTitle,
  );
  const envState = useAtomValue(
    environmentId === null ? noConversation : silan.stateAtom(environmentId),
  );
  const conversation =
    envState?.details.get(conversationId ?? ("" as SilanConversationId))?.conversation ??
    (conversationId ? envState?.conversations.find((c) => c.id === conversationId) : undefined);
  const { spaces, assignConversationToSpace } = useSilanSpacesState(environmentId);
  const effectiveSpaceId = conversation?.spaceId ?? draftSpaceId ?? null;
  const topicSpace = effectiveSpaceId
    ? (spaces.find((item) => item.id === effectiveSpaceId) ?? null)
    : null;
  const setTitle = useAtomCommand(silan.setConversationTitle);
  const canRename = useAtomValue(
    environmentId === null
      ? noCapability
      : silan.setConversationTitle.permissionAtom(environmentId),
  );
  const [renaming, setRenaming] = useState(false);

  const renderSpaceCrumb = () =>
    topicSpace ? (
      <button
        type="button"
        onClick={() => {
          rememberSilanRouteSelection({
            explicitEnvironmentId,
            resolvedEnvironmentId: environmentId,
            conversationId,
          });
          void navigate({
            to: "/spaces/$spaceId",
            params: { spaceId: topicSpace.id },
            ...(explicitEnvironmentId ? { search: { environmentId: explicitEnvironmentId } } : {}),
          });
        }}
        className="[-webkit-app-region:no-drag] inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-foreground hover:bg-silan-row outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <SilanSpaceSeal space={topicSpace} size="sm" />
        <span className="max-w-44 truncate">{topicSpace.title}</span>
      </button>
    ) : null;

  // Blank New Topic: completely clean top-left when loose; Space crumb when scoped to a Space.
  if (!environmentId || !conversation) {
    return topicSpace ? (
      <div className="flex min-w-0 items-center gap-1.5">{renderSpaceCrumb()}</div>
    ) : (
      <div />
    );
  }

  const shown = title ?? conversation.title ?? gt("Untitled topic");
  if (renaming) {
    const finish = async (next: string) => {
      setRenaming(false);
      const trimmed = next.trim();
      if (!trimmed || trimmed === title) return;
      await setTitle({
        environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          conversationId: conversation.id,
          expectedRevision: conversation.revision,
          title: trimmed,
        },
      });
    };
    return (
      <Input
        autoFocus
        size="sm"
        aria-label={gt("Rename")}
        defaultValue={title ?? conversation.title ?? ""}
        maxLength={256}
        className="max-w-80"
        onBlur={(event) => void finish(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setRenaming(false);
          }
        }}
      />
    );
  }

  const moveTargets = spaces.filter(
    (sp) =>
      (sp.status === "active" || sp.status === "paused") &&
      sp.id !== (conversation.spaceId ?? null),
  );

  return (
    <div className="[-webkit-app-region:no-drag] flex min-w-0 items-center gap-1.5">
      {topicSpace ? (
        <>
          {renderSpaceCrumb()}
          <span aria-hidden="true" className="text-xs text-muted-foreground/60">
            /
          </span>
        </>
      ) : null}
      <Menu>
        <MenuTrigger render={<Button size="sm" variant="ghost" />} aria-label={shown}>
          <h1 className="min-w-0 truncate text-sm font-medium">{shown}</h1>
          <ChevronDownIcon />
        </MenuTrigger>
        <MenuPopup align="start">
          <MenuItem disabled={!canRename} onClick={() => setRenaming(true)}>
            {gt("Rename")}
          </MenuItem>
          <MenuItem disabled={!onTogglePin} onClick={() => onTogglePin?.()}>
            {pinned ? gt("Unpin") : gt("Pin")}
          </MenuItem>
          {moveTargets.map((sp) => (
            <MenuItem
              key={sp.id}
              onClick={() => void assignConversationToSpace(conversation.id, sp.id)}
            >
              {gt("Move to “{space}”", { space: sp.title })}
            </MenuItem>
          ))}
          {conversation.spaceId ? (
            <MenuItem onClick={() => void assignConversationToSpace(conversation.id, null)}>
              {gt("Move to Other topics")}
            </MenuItem>
          ) : null}
          <MenuItem onClick={onStartGroup}>{gt("Add to group…")}</MenuItem>
          <MenuItem disabled>{gt("Archive")}</MenuItem>
          <MenuSeparator />
          <MenuItem disabled variant="destructive">
            {gt("Delete")}
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}

export function SilanEnvironmentView({
  selection,
  environmentId,
  explicitEnvironmentId,
  conversationId,
  draftSpaceId,
  hostRef,
  canvasStore,
  topicDetailsAnchorRef,
  topicDetailsPopoverHandle,
  detailsCardMode,
  forceDetailsPopover,
  select,
  panel,
  closePanel,
  mattersSupported,
  memorySupported,
  understandingSupported,
  notesSupported,
  noteReference,
  pinnedNoteId,
  onOpenNotes,
  onOpenWorkInPanel,
  topicBots,
  allBots,
  runnerOverrides,
  activeGroup,
  embeddedInPanel = false,
  onWriteReplyToNote,
}: {
  readonly selection: EnvironmentSelection;
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId | null;
  readonly draftSpaceId: SilanSpaceId | null;
  readonly hostRef: ReturnType<typeof silanTopicPanelRef>;
  readonly canvasStore: ChatCanvasStore;
  readonly topicDetailsAnchorRef: React.RefObject<Element | null>;
  readonly topicDetailsPopoverHandle: ReturnType<typeof PopoverCreateHandle>;
  readonly detailsCardMode: "inline" | "popover";
  readonly forceDetailsPopover: boolean;
  readonly select: (id: EnvironmentId, conversationId?: SilanConversationId) => Promise<void>;
  readonly panel: SilanPanel | null;
  readonly closePanel: () => void;
  readonly mattersSupported: boolean;
  readonly memorySupported: boolean;
  readonly understandingSupported: boolean;
  readonly notesSupported: boolean;
  readonly noteReference: SilanObjectRef | null;
  readonly pinnedNoteId: SilanWorkObjectId | null;
  readonly onOpenNotes: (pageId?: SilanWorkObjectId, title?: string) => void;
  readonly onOpenWorkInPanel: (work: SilanWork, subtab?: SilanWorkSubtab) => void;
  readonly topicBots: ReadonlyArray<TopicBotSummary>;
  readonly allBots: ReadonlyArray<import("@t3tools/contracts/silan/bots").SilanBotRosterEntry>;
  readonly runnerOverrides?: ReadonlyArray<SilanBotRunnerOverride> | undefined;
  readonly activeGroup: import("@t3tools/contracts/silan/bots").SilanBotGroup | null;
  readonly embeddedInPanel?: boolean | undefined;
  readonly onWriteReplyToNote?: ((markdown: string) => void) | undefined;
}) {
  const [composerOverlayElement, setComposerOverlayElement] = useState<HTMLDivElement | null>(null);
  const streamAtom = silan.streamErrorAtom(environmentId);
  const streamError = useAtomValue(streamAtom);
  const retryStream = useAtomRefresh(streamAtom);
  const runStreamAtom = conversationId
    ? silan.runStreamError(environmentId)(conversationId)
    : emptyRunStream;
  const runError = useAtomValue(runStreamAtom);
  const retryRunStream = useAtomRefresh(runStreamAtom);
  const status =
    selection.status === "ready" &&
    (streamError === "access-denied" || runError === "access-denied")
      ? "access-denied"
      : selection.status;
  const state = useAtomValue(silan.stateAtom(environmentId));
  const list = useEnvironmentQuery(status === "ready" ? silan.listAtom(environmentId) : null);
  const detail = useEnvironmentQuery(
    status === "ready" && conversationId ? silan.detailAtom(environmentId, conversationId) : null,
  );
  const notesQuery = useEnvironmentQuery(
    status === "ready" && notesSupported
      ? silan.notes.list({ environmentId, input: emptyNotesListInput })
      : null,
  );
  const memoriesQuery = useEnvironmentQuery(
    status === "ready" && memorySupported ? silan.memoryAtom(environmentId, null) : null,
  );
  const workSupported = useAtomValue(silan.workCapability(environmentId));
  const worksQuery = useEnvironmentQuery(
    status === "ready" && workSupported && conversationId
      ? silan.workAtom(environmentId, conversationId)
      : null,
  );
  const active = conversationId ? state.details.get(conversationId) : undefined;
  const session = useAtomValue(silan.sessionAtom(environmentId));
  const [deniedSession, setDeniedSession] = useState<typeof session | undefined>(undefined);
  const [optimisticMessage, setOptimisticMessage] = useState<SilanOptimisticUserMessage | null>(
    null,
  );
  const [draftBotDialogOpen, setDraftBotDialogOpen] = useState(false);
  const requestDenied = deniedSession !== undefined && deniedSession === session;
  const onDenied = () => setDeniedSession(session);
  if (
    status === "access-denied" ||
    requestDenied ||
    isSilanAccessDenied(list.failure) ||
    isSilanAccessDenied(detail.failure)
  ) {
    return <SilanStatus status="access-denied" />;
  }
  const activeOptimisticMessage =
    optimisticMessage &&
    optimisticMessage.environmentId === environmentId &&
    optimisticMessage.conversationId === conversationId
      ? optimisticMessage
      : null;
  const newTopic = status === "ready" && conversationId === null;
  const showNewTopicStage = !embeddedInPanel && newTopic && activeOptimisticMessage === null;
  const canSaveMessage =
    status === "ready" &&
    state.afterSequence !== undefined &&
    (conversationId === null ||
      (active?.cursor !== undefined &&
        !detail.isPending &&
        active.conversation?.lifecycle === "active"));
  const modelReady = selection.status === "ready" && selection.modelConfigured;
  const notes = notesQuery.data?.pages ?? emptyNotes;
  const memories = memoriesQuery.data?.entries ?? emptyMemories;
  const topicWorks = worksQuery.data?.works ?? [];

  return (
    <div
      data-silan-chat-pane={embeddedInPanel ? "side" : "main"}
      className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
    >
      <ChatCanvas
        store={canvasStore}
        threadRef={conversationId ? hostRef : null}
        preview={null}
        composerOverlayElement={composerOverlayElement}
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {status !== "ready" ? (
            <div
              {...(status === "offline" ? {} : workspaceAreaProps("home", 1, "Silan"))}
              className="flex min-h-0 flex-1 flex-col"
            >
              <SilanStatus
                status={status}
                environmentId={environmentId}
                onSelectEnvironment={(nextId) => {
                  void select(nextId);
                }}
              />
            </div>
          ) : showNewTopicStage ? null : (
            <SilanTimeline
              key={conversationId ?? "draft"}
              environmentId={environmentId}
              explicitEnvironmentId={explicitEnvironmentId}
              conversationId={conversationId}
              hostRef={hostRef}
              detailsCardMode={detailsCardMode}
              conversation={active?.conversation ?? null}
              conversations={state.conversations}
              messages={active?.messages ?? emptyMessages}
              optimisticMessage={activeOptimisticMessage}
              notes={notes}
              memories={memories}
              understandingSupported={understandingSupported}
              noteReference={noteReference}
              onOpenNotes={onOpenNotes}
              onOpenWorkInPanel={onOpenWorkInPanel}
              onWriteReplyToNote={onWriteReplyToNote}
              modelConfigured={modelReady}
              canSave={canSaveMessage}
              detailFailure={detail.failure}
              detailError={detail.error !== null}
              retry={detail.refresh}
              onConflict={detail.refresh}
              onDenied={onDenied}
              pending={
                conversationId !== null && active?.cursor === undefined && detail.error === null
              }
              more={
                conversationId !== null && active?.cursor ? { environmentId, conversationId } : null
              }
            />
          )}
          {status === "ready" || status === "offline" ? (
            <div
              {...workspaceAreaProps("composer", 2)}
              ref={setComposerOverlayElement}
              data-workspace-focus-default={showNewTopicStage ? "" : undefined}
              style={
                {
                  paddingInlineStart: "calc(1rem + var(--chat-lane-inset-start, 0px))",
                  paddingInlineEnd: "calc(1rem + var(--chat-lane-inset-end, 0px))",
                } as CSSProperties
              }
              className={cn(
                "scrollbar-gutter-both outline-none",
                showNewTopicStage
                  ? "flex min-h-0 flex-1 flex-col justify-center overflow-y-auto py-8 pb-12"
                  : "shrink-0 pb-4 sm:pb-6",
              )}
            >
              <div
                className={cn(
                  "mx-auto w-full",
                  showNewTopicStage ? "max-w-(--silan-stage-max-w)" : "max-w-180",
                )}
              >
                {showNewTopicStage ? <NewTopicHeader compact={forceDetailsPopover} /> : null}
                {(streamError === "failed" || runError === "failed") && status === "ready" ? (
                  <div
                    className="mb-2 flex items-center justify-between gap-2 text-sm text-muted-foreground"
                    role="status"
                  >
                    <T>Could not sync Silan.</T>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        if (streamError === "failed") retryStream();
                        if (runError === "failed") retryRunStream();
                      }}
                    >
                      <T>Try again</T>
                    </Button>
                  </div>
                ) : null}
                {status === "ready" &&
                selection.status === "ready" &&
                !selection.modelConfigured ? (
                  <div
                    role="status"
                    data-silan-unconfigured-banner=""
                    className="mb-3.5 flex w-full items-center justify-between gap-3 rounded-xl bg-silan-ochre-surface px-3.5 py-2.5 text-xs leading-5 text-silan-ochre-foreground ring-1 ring-inset ring-silan-ochre/40"
                  >
                    <span className="inline-flex min-w-0 items-center gap-2">
                      <TriangleAlertIcon
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-silan-ochre"
                      />
                      <span className="min-w-0">
                        <T context="silan unconfigured model banner">No model configured</T>
                      </span>
                    </span>
                    <Link
                      to="/settings/silan-model"
                      search={{ machine: environmentId }}
                      className="inline-flex h-7 shrink-0 items-center justify-center rounded-lg bg-silan-action px-2.75 text-xs font-medium whitespace-nowrap text-silan-action-foreground transition-colors hover:bg-silan-action-hover focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <T context="silan unconfigured model banner">Set up</T>
                    </Link>
                  </div>
                ) : null}
                <SilanComposer
                  environmentId={environmentId}
                  explicitEnvironmentId={explicitEnvironmentId}
                  conversationId={conversationId}
                  draftSpaceId={draftSpaceId}
                  conversation={active?.conversation ?? null}
                  messageCount={active?.messages.length ?? 0}
                  onOptimisticMessageChange={setOptimisticMessage}
                  modelConfigured={modelReady}
                  noteReference={noteReference}
                  notes={notes}
                  memories={memories}
                  onOpenNotes={onOpenNotes}
                  onNewTopic={() => void select(environmentId)}
                  onDraftBot={() => setDraftBotDialogOpen(true)}
                  canSave={canSaveMessage}
                  onCreated={(id) => select(environmentId, id)}
                  onConflict={detail.refresh}
                  onDenied={onDenied}
                  pinEnvironment={() => select(environmentId, conversationId ?? undefined)}
                  placeholderOverride={embeddedInPanel ? "" : undefined}
                  maxWidthClass={showNewTopicStage || embeddedInPanel ? "max-w-none" : "max-w-180"}
                />
                {showNewTopicStage &&
                status === "ready" &&
                selection.status === "ready" &&
                selection.modelConfigured ? (
                  <SilanCodingToolsHintStrip environmentId={environmentId} />
                ) : null}
              </div>
            </div>
          ) : null}
        </div>

        {!embeddedInPanel && status === "ready" && conversationId ? (
          <SilanTopicDetailsCard
            hostRef={hostRef}
            anchor={topicDetailsAnchorRef}
            handle={topicDetailsPopoverHandle}
            forcePopover={forceDetailsPopover}
            environmentId={environmentId}
            explicitEnvironmentId={explicitEnvironmentId}
            conversationId={conversationId}
            conversationSpaceId={active?.conversation?.spaceId ?? null}
            conversationTitle={active?.conversation?.title ?? null}
            editable={active?.conversation?.lifecycle === "active"}
            messages={active?.messages ?? emptyMessages}
            works={topicWorks}
            notes={notes}
            memories={memories}
            pinnedNoteId={pinnedNoteId}
            topicBots={topicBots}
            allBots={allBots}
            runnerOverrides={runnerOverrides}
            activeGroup={activeGroup}
            understandingSupported={understandingSupported}
            onOpenNoteInPanel={(pageId, title) => onOpenNotes(pageId, title)}
            onOpenWorkInPanel={(work) => onOpenWorkInPanel(work)}
          />
        ) : null}
      </ChatCanvas>

      {status === "ready" && panel === "matters" && mattersSupported ? (
        <MattersPanel
          environmentId={environmentId}
          conversationId={active?.conversation?.lifecycle === "active" ? conversationId : null}
          messages={active?.messages ?? emptyMessages}
          onClose={closePanel}
        />
      ) : null}
      {status === "ready" && panel === "memory" && memorySupported ? (
        <MemoryPanel
          environmentId={environmentId}
          conversationId={conversationId}
          messages={active?.messages ?? emptyMessages}
          canRecord={active?.conversation?.lifecycle === "active"}
          onClose={closePanel}
        />
      ) : null}
      {status === "ready" &&
      panel === "understanding" &&
      conversationId &&
      understandingSupported ? (
        <UnderstandingPanel
          environmentId={environmentId}
          conversationId={conversationId}
          messages={active?.messages ?? emptyMessages}
          editable={active?.conversation?.lifecycle === "active"}
          onClose={closePanel}
        />
      ) : null}
      {status === "ready" && draftBotDialogOpen ? (
        <SilanChatDraftBotDialog
          environmentId={environmentId}
          activeConversation={active?.conversation ?? null}
          initialSpaceId={active?.conversation?.spaceId ?? draftSpaceId ?? null}
          onClose={() => setDraftBotDialogOpen(false)}
        />
      ) : null}
    </div>
  );
}

function SilanChatDraftBotDialog({
  environmentId,
  activeConversation,
  initialSpaceId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly activeConversation: Conversation | null;
  readonly initialSpaceId: SilanSpaceId | null;
  readonly onClose: () => void;
}) {
  const workspace = useSilanBotWorkspace(environmentId);
  const rawProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const providerEntries = deriveProviderInstanceEntries(rawProviders ?? []);
  return (
    <CreateBotDialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      environmentId={environmentId}
      categories={workspace.roster?.categories ?? []}
      providerEntries={providerEntries}
      initialTab="silan"
      initialSpaceId={initialSpaceId}
      activeConversation={activeConversation}
    />
  );
}

interface SilanOptimisticUserMessage {
  readonly commandId: string;
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly baseMessageCount: number;
  readonly content: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
}

export function SilanTimeline({
  environmentId,
  explicitEnvironmentId,
  conversationId,
  hostRef,
  detailsCardMode: _detailsCardMode,
  conversation,
  conversations,
  messages,
  optimisticMessage,
  notes,
  memories,
  understandingSupported,
  noteReference,
  onOpenNotes,
  onOpenWorkInPanel,
  onWriteReplyToNote,
  modelConfigured,
  canSave,
  detailFailure,
  detailError,
  retry,
  onConflict,
  onDenied,
  pending,
  more,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId | null;
  readonly hostRef: ReturnType<typeof silanTopicPanelRef>;
  readonly detailsCardMode?: "inline" | "popover" | undefined;
  readonly conversation: Conversation | null;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly messages: ReadonlyArray<SilanConversationMessage>;
  readonly optimisticMessage?: SilanOptimisticUserMessage | null | undefined;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemory>;
  readonly understandingSupported: boolean;
  readonly noteReference: SilanObjectRef | null;
  readonly onOpenNotes: (pageId?: SilanWorkObjectId, title?: string) => void;
  readonly onOpenWorkInPanel: (work: SilanWork, subtab?: SilanWorkSubtab) => void;
  readonly onWriteReplyToNote?: ((markdown: string) => void) | undefined;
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
  const canMutateMemory = useAtomValue(silan.mutateMemory.permissionAtom(environmentId));
  const canMutateUnderstanding = useAtomValue(
    silan.mutateUnderstanding.permissionAtom(environmentId),
  );
  const mutateMemory = useAtomCommand(silan.mutateMemory, { reportFailure: false });
  const mutateUnderstanding = useAtomCommand(silan.mutateUnderstanding, { reportFailure: false });
  const understandingQuery = useEnvironmentQuery(
    conversationId && understandingSupported
      ? silan.understandingAtom(environmentId, conversationId, null)
      : null,
  );
  const understandings =
    understandingQuery.data?.entries.map((entry) => entry.understanding) ?? emptyUnderstandings;
  const { spacesById } = useSilanSpaces(environmentId);
  const botRosterResult = useAtomValue(silan.botRosterAtom(environmentId));
  const bots = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value.bots : [];

  const runs = useAtomValue(conversationId ? silan.runs(environmentId)(conversationId) : emptyRuns);
  const runBusy = useAtomValue(
    conversationId ? silan.runBusy(environmentId)(conversationId) : noBusy,
  );
  const appendUserMessage = useAtomCommand(silan.appendUserMessage, { reportFailure: false });
  const [recoveringRunId, setRecoveringRunId] = useState<SilanRunId | null>(null);
  const scrollKey = silanConversationScrollKey(environmentId, conversationId);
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
    followEnd,
    messages.length,
    newest,
    pending,
    scrollKey,
    scrollToEnd,
  ]);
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

  const waitingOnYouCount = works.filter(
    (work) => classifySilanWork(work, false).surface.kind === "ask",
  ).length;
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
    if (entity.kind === "memory" || entity.kind === "understanding") {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: conversationId ?? undefined,
      });
      const focus =
        entity.kind === "memory"
          ? `memory:${entity.memoryId}`
          : `understanding:${entity.understandingId}`;
      void router.navigate({
        to: "/her",
        search: {
          ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
          focus,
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

  const handlePauseEntity = async (entity: SilanCitationEntity) => {
    if (entity.kind === "memory" && canMutateMemory) {
      await mutateMemory({
        environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          change: {
            action: "pause",
            memoryId: entity.memoryId,
            expectedRevision: entity.revision,
          },
        },
      });
      return;
    }
    if (entity.kind === "understanding" && canMutateUnderstanding) {
      await mutateUnderstanding({
        environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          change: {
            action: "pause",
            understandingId: entity.understandingId,
            expectedRevision: entity.revision,
          },
        },
      });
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
    originalContent: string,
  ) {
    if (!conversation || !canSave || !canAppend || recoveringRunId !== null) return;
    setRecoveringRunId(runId);
    const timeZone = resolveSilanClientTimeZone();
    const result = await appendUserMessage({
      environmentId,
      input:
        action === "continue"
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
                action === "resend" ? originalContent : gt("Continue from where you stopped."),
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
      if (isSilanAccessDenied(failure)) onDenied();
      else if (hasSilanErrorTag(failure, "SilanRevisionConflictError")) onConflict();
    }
  }

  async function continueAfterCodingProviderReady(
    runId: SilanRunId,
    card: SilanCodingProviderSetupCard,
    readyProviders: ReadonlyArray<CodingProviderSetupReadyItem>,
  ) {
    if (!conversation || !canSave || !canAppend || recoveringRunId !== null) return;
    setRecoveringRunId(runId);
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
      if (isSilanAccessDenied(failure)) onDenied();
      else if (hasSilanErrorTag(failure, "SilanRevisionConflictError")) onConflict();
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
              <LoadMore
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
                const anchoredWorks = partitionedWorks.byMessageId.get(message.id);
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
                return (
                  <div key={message.id} className="flex flex-col gap-6">
                    {startsNewDay(visibleMessages[index - 1]?.createdAt, message.createdAt) ? (
                      <p className="text-center text-xs text-muted-foreground">
                        {formatDayAwareTimestamp(message.createdAt, timestampFormat)}
                      </p>
                    ) : null}
                    <article
                      className="group/timeline-row flex items-center justify-end gap-2"
                      aria-label={gt("You")}
                    >
                      {conversationId && canFork && message.lifecycle === "active" ? (
                        <span className="opacity-0 group-hover/timeline-row:opacity-100 group-focus-within/timeline-row:opacity-100">
                          <ForkMessage environmentId={environmentId} message={message} />
                        </span>
                      ) : null}
                      <div className="flex max-w-3/4 flex-col items-end gap-1.5">
                        {message.attachments && message.attachments.length > 0 ? (
                          <SilanMessageAttachments
                            environmentId={environmentId}
                            attachments={message.attachments}
                          />
                        ) : null}
                        {message.content.trim().length > 0 ? (
                          <div
                            dir="auto"
                            data-silan-prose=""
                            data-silan-cloud-landed={
                              isLatest && lastLandedContent === message.content ? "true" : undefined
                            }
                            className="rounded-2xl rounded-ee-xs bg-silan-mist px-4 py-2 wrap-anywhere whitespace-pre-wrap"
                          >
                            {message.content}
                          </div>
                        ) : null}
                      </div>
                    </article>
                    {conversationId ? (
                      <SilanResponse
                        environmentId={environmentId}
                        explicitEnvironmentId={explicitEnvironmentId}
                        conversationId={conversationId}
                        hostRef={hostRef}
                        conversations={conversations}
                        message={message}
                        notes={notes}
                        memories={memories}
                        understandings={understandings}
                        bots={bots}
                        anchoredWorks={anchoredWorks}
                        conversationTitles={conversationTitles}
                        spacesById={spacesById}
                        fileAttachments={availableFileAttachments}
                        activeNoteReference={noteReference}
                        canPauseMemory={canMutateMemory}
                        canPauseUnderstanding={canMutateUnderstanding}
                        onOpenNotes={onOpenNotes}
                        onOpenWorkInPanel={onOpenWorkInPanel}
                        onWriteReplyToNote={onWriteReplyToNote}
                        onOpenEntity={handleOpenEntity}
                        onClearNoteReference={handleClearNoteReference}
                        onPauseEntity={(entity) => void handlePauseEntity(entity)}
                        isLatest={isLatest}
                        nextMessageCreatedAt={visibleMessages[index + 1]?.createdAt}
                        busy={runBusy || recoveringRunId !== null}
                        modelConfigured={modelConfigured}
                        canSubmit={canSave && canAppend}
                        onRecover={(runId, action) =>
                          void recoverRun(runId, action, message.content)
                        }
                        onContinueAfterProviderReady={(runId, card, readyProviders) =>
                          void continueAfterCodingProviderReady(runId, card, readyProviders)
                        }
                        followEnd={followEnd}
                        canFork={canFork}
                      />
                    ) : null}
                    {anchoredWorks ? (
                      <WorkEntries
                        environmentId={environmentId}
                        explicitEnvironmentId={explicitEnvironmentId}
                        works={anchoredWorks}
                        refresh={refreshWorks}
                        isExpanded={isExpanded}
                        onToggleExpanded={toggleExpanded}
                        onRetryFailedWork={handleRetryFailedWork}
                        onOpenWorkInPanel={onOpenWorkInPanel}
                      />
                    ) : null}
                  </div>
                );
              });
            })()}
            {visibleOptimisticMessage ? (
              <div
                key={`optimistic:${visibleOptimisticMessage.commandId}`}
                data-silan-optimistic-message=""
                className="flex flex-col gap-6"
              >
                <article
                  className="group/timeline-row flex items-center justify-end gap-2"
                  aria-label={gt("You")}
                >
                  <div className="flex max-w-3/4 flex-col items-end gap-1.5">
                    {visibleOptimisticMessage.attachments &&
                    visibleOptimisticMessage.attachments.length > 0 ? (
                      <SilanMessageAttachments
                        environmentId={environmentId}
                        attachments={visibleOptimisticMessage.attachments}
                      />
                    ) : null}
                    {visibleOptimisticMessage.content.trim().length > 0 ? (
                      <div
                        dir="auto"
                        data-silan-prose=""
                        data-silan-cloud-landed={
                          lastLandedContent === visibleOptimisticMessage.content
                            ? "true"
                            : undefined
                        }
                        className="rounded-2xl rounded-ee-xs bg-silan-mist px-4 py-2 wrap-anywhere whitespace-pre-wrap"
                      >
                        {visibleOptimisticMessage.content}
                      </div>
                    ) : null}
                  </div>
                </article>
              </div>
            ) : null}
            {conversationId ? (
              <>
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
        <div className="chat-scroll-to-bottom pointer-events-none absolute bottom-2 flex justify-center">
          <span className="pointer-events-auto">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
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
            >
              <ArrowDownIcon />
              {waitingOnYouCount > 0 && runningUpdatesCount > 0 ? (
                <span>
                  {gt("{waiting} waiting on you · {updates} new updates", {
                    waiting: waitingOnYouCount,
                    updates: runningUpdatesCount,
                  })}
                </span>
              ) : waitingOnYouCount > 0 ? (
                <span>
                  {gt("{count, plural, one {# waiting on you} other {# waiting on you}}", {
                    count: waitingOnYouCount,
                  })}
                </span>
              ) : runningUpdatesCount > 0 ? (
                <span>
                  {gt("{count, plural, one {# new update} other {# new updates}}", {
                    count: runningUpdatesCount,
                  })}
                </span>
              ) : (
                <T>Jump to latest</T>
              )}
            </Button>
          </span>
        </div>
      ) : null}
    </div>
  );
}

const emptyUnderstandings: ReadonlyArray<SilanUnderstanding> = [];

function startsNewDay(previous: string | undefined, current: string) {
  return (
    previous === undefined || new Date(previous).toDateString() !== new Date(current).toDateString()
  );
}

// Mirrors assets/silan/symbol/silan-quarter.svg (viewBox -1 -1 1 1) so fill tracks the active theme cobalt token.
const SILAN_QUARTER_MARK_PATH =
  "M-0.4261 -0.5864C-0.4315 -0.6224 -0.4329 -0.6576 -0.4295 -0.6913C-0.4235 -0.7518 -0.4017 -0.8073 -0.3641 -0.8536C-0.3265 -0.8998 -0.2732 -0.9369 -0.2098 -0.9619C-0.1688 -0.9782 -0.1236 -0.9893 -0.0769 -0.9952C-0.0554 -0.9794 -0.0288 -0.97 0 -0.97L0 -0.2C-0.1105 -0.2 -0.2 -0.1105 -0.2 0L-0.9623 0C-0.9717 -0.0305 -0.9776 -0.0634 -0.9797 -0.0977C-0.9824 -0.1418 -0.9791 -0.1882 -0.9703 -0.2344C-0.9375 -0.258 -0.9162 -0.2964 -0.9162 -0.3399C-0.9162 -0.3542 -0.9185 -0.3679 -0.9227 -0.3807C-0.9027 -0.4233 -0.8781 -0.4628 -0.85 -0.4968C-0.8066 -0.5493 -0.7549 -0.5886 -0.6993 -0.61C-0.6436 -0.6315 -0.5842 -0.6351 -0.5248 -0.6222C-0.4917 -0.615 -0.4586 -0.6027 -0.4261 -0.5864Z";

function NewTopicHeader({ compact = false }: { readonly compact?: boolean }) {
  const gt = useGT();
  const [now] = useState(() => new Date());
  const hour = now.getHours();
  const period: "morning" | "afternoon" | "evening" =
    hour >= 5 && hour < 12 ? "morning" : hour >= 12 && hour < 18 ? "afternoon" : "evening";

  const greeting =
    period === "morning"
      ? gt("Good morning", { $context: "silan empty stage greeting" })
      : period === "afternoon"
        ? gt("Good afternoon", { $context: "silan empty stage greeting" })
        : gt("Good evening", { $context: "silan empty stage greeting" });

  return (
    <div data-silan-nt-header="" data-compact={compact ? "true" : undefined}>
      <div data-silan-nt-lockup="">
        <svg viewBox="-1 -1 1 1" aria-hidden="true" data-silan-nt-mark="">
          <path d={SILAN_QUARTER_MARK_PATH} fill="currentColor" />
        </svg>
        <h1 data-silan-nt-greeting="" className="text-foreground">
          {greeting}
        </h1>
      </div>
    </div>
  );
}

function ForkMessage({
  environmentId,
  message,
  includeReply,
}: {
  readonly environmentId: EnvironmentId;
  readonly message: SilanConversationMessage;
  readonly includeReply?: true;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const fork = useAtomCommand(silan.forkConversation);
  const [pending, setPending] = useState(false);
  const label = gt("Fork from here");
  const create = async () => {
    if (pending) return;
    setPending(true);
    const result = await fork({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        conversationId: message.conversationId,
        messageId: message.id,
        ...(includeReply === undefined ? {} : { includeReply }),
      },
    });
    setPending(false);
    if (result._tag === "Success") {
      await navigate({
        to: "/silan",
        search: { environmentId, conversationId: result.value.conversation.id },
      });
    }
  };
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={label}
      title={label}
      disabled={pending}
      onClick={() => void create()}
    >
      <GitForkIcon />
    </Button>
  );
}

function resolveTurnCitations(input: {
  readonly message: SilanConversationMessage;
  readonly run: SilanRunSummary;
  readonly replyText: string;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemory>;
  readonly understandings: ReadonlyArray<SilanUnderstanding>;
  readonly bots: ReadonlyArray<import("@t3tools/contracts/silan/bots").SilanBotRosterEntry>;
  readonly turnWorks?: ReadonlyArray<Pick<SilanWork, "botId">> | undefined;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly activeNoteReference: SilanObjectRef | null;
  readonly isLatest: boolean;
  readonly nextMessageCreatedAt?: string | undefined;
  readonly canPauseMemory: boolean;
  readonly canPauseUnderstanding: boolean;
}): ReadonlyArray<SilanCitationEntity> {
  const entities: SilanCitationEntity[] = [];
  const seen = new Set<string>();
  const combinedText = `${input.message.content}\n${input.replyText}`;

  const addNote = (
    objectId: SilanWorkObjectId,
    noteReason: NonNullable<Extract<SilanCitationEntity, { kind: "note" }>["noteReason"]>,
    canClear: boolean,
  ) => {
    const key = `note:${objectId}`;
    if (seen.has(key)) return;
    seen.add(key);
    const page = input.notes.find((item) => item.id === objectId);
    entities.push({
      kind: "note",
      key,
      objectId,
      label: page?.title?.trim() ?? "",
      noteReason,
      ...(page ? { dateLabel: formatShortSilanMonthDay(page.updatedAt) } : {}),
      canClearFromTurn: canClear,
    });
  };

  const pinnedNoteRef = input.message.clientMetadata?.noteReference;
  if (pinnedNoteRef) {
    addNote(
      pinnedNoteRef.objectId,
      pinnedNoteRef.blockIds?.length ? "pinnedBlocks" : "pinnedNote",
      input.isLatest && input.activeNoteReference?.objectId === pinnedNoteRef.objectId,
    );
  }

  for (const entry of input.run.activity ?? []) {
    if (entry.kind === "note") {
      addNote(entry.objectId, entry.tool === "createNote" ? "createdNote" : "updatedNote", false);
    } else if (entry.kind === "bot") {
      const key = `bot:${entry.botId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const bot = input.bots.find((item) => item.id === entry.botId);
      entities.push({
        kind: "bot",
        key,
        botId: entry.botId,
        label: bot?.name ?? entry.name,
        summary: bot?.summary,
        botReason: "draftedBot",
        avatar: {
          seed: bot?.avatar.seed,
          title: bot?.name ?? entry.name,
          summary: bot?.summary ?? entry.name,
          runnerInstanceId: bot?.defaultRunner.instanceId,
        },
      });
    }
  }

  for (const work of input.turnWorks ?? []) {
    if (!work.botId) continue;
    const key = `bot:${work.botId}`;
    if (seen.has(key)) continue;
    const bot = input.bots.find((item) => item.id === work.botId);
    if (!bot) continue;
    seen.add(key);
    entities.push({
      kind: "bot",
      key,
      botId: bot.id,
      label: bot.name,
      summary: bot.summary,
      botReason: "delegatedBot",
      avatar: {
        seed: bot.avatar.seed,
        title: bot.name,
        summary: bot.summary,
        runnerInstanceId: bot.defaultRunner.instanceId,
      },
    });
  }

  // Match explicit `《Note Title》` or `@NoteTitle` references against live notes.
  for (const page of input.notes) {
    const cleanTitle = page.title.trim();
    if (!cleanTitle) continue;
    if (combinedText.includes(`《${cleanTitle}》`) || combinedText.includes(`@${cleanTitle}`)) {
      addNote(
        page.id,
        "referencedNote",
        input.isLatest && input.activeNoteReference?.objectId === page.id,
      );
    }
  }

  // Match `@BotName` mentions against live Bots.
  for (const bot of input.bots) {
    if (!combinedText.includes(`@${bot.name}`)) continue;
    const key = `bot:${bot.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entities.push({
      kind: "bot",
      key,
      botId: bot.id,
      label: bot.name,
      summary: bot.summary,
      botReason: "mentionedBot",
      avatar: {
        seed: bot.avatar.seed,
        title: bot.name,
        summary: bot.summary,
        runnerInstanceId: bot.defaultRunner.instanceId,
      },
    });
  }

  const withinTurnWindow = (updatedAt: string) =>
    updatedAt >= input.message.createdAt &&
    (input.nextMessageCreatedAt === undefined || updatedAt <= input.nextMessageCreatedAt);

  // Surface memories recorded/revised in this turn or explicitly `@`-referenced.
  const hasMemoryActivity = (input.run.activity ?? []).some((entry) => entry.kind === "memory");
  for (const memory of input.memories) {
    if (memory.status !== "active") continue;
    const dateLabel = formatShortSilanMonthDay(memory.createdAt);
    const shortLabel = shortenSilanMemoryLabel(memory.text, dateLabel);
    const mentioned =
      combinedText.includes(`@${memory.text}`) ||
      combinedText.includes(shortLabel) ||
      (hasMemoryActivity &&
        memory.conversationId === input.message.conversationId &&
        withinTurnWindow(memory.updatedAt));
    if (!mentioned) continue;
    const key = `memory:${memory.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const fromTopicTitle = memory.conversationId
      ? input.conversationTitles.get(memory.conversationId)
      : undefined;
    const spaceId = memory.reference?.kind === "space" ? memory.reference.id : null;
    const spaceTitle = spaceId ? input.spacesById.get(spaceId)?.title : undefined;
    const spaceScope: SilanCitationSpaceScope =
      spaceId === null
        ? { kind: "global" }
        : spaceTitle
          ? { kind: "space", spaceId, title: spaceTitle }
          : { kind: "global" };
    entities.push({
      kind: "memory",
      key,
      memoryId: memory.id,
      revision: memory.revision,
      label: shortLabel,
      origin: memory.origin,
      dateLabel,
      quote: memory.text,
      ...(fromTopicTitle ? { fromTopicTitle } : {}),
      spaceScope,
      canPause: input.canPauseMemory,
    });
  }

  // Surface understandings recorded/revised in this turn.
  const hasUnderstandingActivity = (input.run.activity ?? []).some(
    (entry) => entry.kind === "understanding",
  );
  if (hasUnderstandingActivity) {
    for (const item of input.understandings) {
      if (
        item.status !== "active" ||
        item.conversationId !== input.message.conversationId ||
        !withinTurnWindow(item.updatedAt)
      ) {
        continue;
      }
      const key = `understanding:${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const dateLabel = formatShortSilanMonthDay(item.createdAt);
      const fromTopicTitle = input.conversationTitles.get(item.conversationId);
      const spaceId = item.spaceId ?? null;
      const spaceTitle = spaceId ? input.spacesById.get(spaceId)?.title : undefined;
      const spaceScope: SilanCitationSpaceScope =
        spaceId === null
          ? { kind: "global" }
          : spaceTitle
            ? { kind: "space", spaceId, title: spaceTitle }
            : { kind: "global" };
      entities.push({
        kind: "understanding",
        key,
        understandingId: item.id,
        revision: item.revision,
        label: shortenSilanMemoryLabel(item.text, dateLabel),
        origin: item.origin,
        dateLabel,
        quote: item.text,
        ...(fromTopicTitle ? { fromTopicTitle } : {}),
        spaceScope,
        canPause: input.canPauseUnderstanding,
      });
    }
  }

  return entities;
}

function SilanResponse({
  environmentId,
  explicitEnvironmentId,
  conversationId,
  hostRef,
  conversations,
  message,
  notes,
  memories,
  understandings,
  bots,
  anchoredWorks,
  conversationTitles,
  spacesById,
  fileAttachments,
  activeNoteReference,
  canPauseMemory,
  canPauseUnderstanding,
  onOpenNotes,
  onOpenWorkInPanel,
  onWriteReplyToNote,
  onOpenEntity,
  onClearNoteReference,
  onPauseEntity,
  isLatest,
  nextMessageCreatedAt,
  busy,
  modelConfigured,
  canSubmit,
  onRecover,
  onContinueAfterProviderReady,
  followEnd,
  canFork,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId;
  readonly hostRef: ReturnType<typeof silanTopicPanelRef>;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly canFork: boolean;
  readonly message: SilanConversationMessage;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemory>;
  readonly understandings: ReadonlyArray<SilanUnderstanding>;
  readonly bots: ReadonlyArray<import("@t3tools/contracts/silan/bots").SilanBotRosterEntry>;
  readonly anchoredWorks?: ReadonlyArray<SilanWork> | undefined;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly fileAttachments?: ReadonlyArray<ChatFileAttachment> | undefined;
  readonly activeNoteReference: SilanObjectRef | null;
  readonly canPauseMemory: boolean;
  readonly canPauseUnderstanding: boolean;
  readonly onOpenNotes: (pageId?: SilanWorkObjectId, title?: string) => void;
  readonly onOpenWorkInPanel: (work: SilanWork, subtab?: SilanWorkSubtab) => void;
  readonly onWriteReplyToNote?: ((markdown: string) => void) | undefined;
  readonly onOpenEntity: (entity: SilanCitationEntity) => void;
  readonly onClearNoteReference: (entity: Extract<SilanCitationEntity, { kind: "note" }>) => void;
  readonly onPauseEntity: (entity: SilanCitationEntity) => void;
  readonly isLatest: boolean;
  readonly nextMessageCreatedAt?: string | undefined;
  readonly busy: boolean;
  readonly modelConfigured: boolean;
  readonly canSubmit: boolean;
  readonly onRecover: (
    runId: SilanRunId,
    action: "continue" | "continueNewTurn" | "resend",
  ) => void;
  readonly onContinueAfterProviderReady: (
    runId: SilanRunId,
    card: SilanCodingProviderSetupCard,
    readyProviders: ReadonlyArray<CodingProviderSetupReadyItem>,
  ) => void;
  readonly followEnd: (countAsUpdate?: boolean) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const savedDefaultModel = serverConfig?.settings.silanModel?.model.trim() ?? "";
  const run = useAtomValue(silan.runSummary(environmentId)(conversationId)(message.id));
  const text = useAtomValue(
    run ? silan.runText(environmentId)(conversationId)(run.id) : emptyRunText,
  );
  const liveReasoning = useAtomValue(
    run ? silan.runLiveReasoning(environmentId)(conversationId)(run.id) : emptyLiveReasoning,
  );
  const activeTools = useAtomValue(
    run ? silan.runActiveTools(environmentId)(conversationId)(run.id) : emptyActiveTools,
  );
  const liveTools =
    activeTools.length > 0
      ? activeTools.map((item) => ({
          id: item.toolCallId,
          tool: item.tool,
          ...(item.target === undefined ? {} : { targetLabel: item.target }),
          status: "running" as const,
        }))
      : undefined;
  const runActive = run?.status === "running";
  const { displayedText, isDraining } = useSilanStreamBuffer(text, runActive);
  const liveReasoningText = liveReasoning?.text ?? "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows expanded thinking output while pinned at bottom without incrementing behind counters
  useLayoutEffect(() => {
    if (!liveReasoningText) return;
    followEnd(false);
  }, [followEnd, liveReasoningText]);
  const prevDisplayedRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows a streamed reply while at bottom and only counts live streaming tokens as behind updates
  useLayoutEffect(() => {
    const prev = prevDisplayedRef.current;
    prevDisplayedRef.current = displayedText;
    if (prev === null || prev === displayedText) {
      followEnd(false);
      return;
    }
    followEnd((busy || isDraining) && isLatest);
  }, [busy, displayedText, followEnd, isDraining, isLatest]);
  const steering = silanSteeringStatus(message, run);
  if (steering === "pending") {
    return (
      <p className="text-end text-xs text-muted-foreground" role="status">
        <T>Silan will read this next.</T>
      </p>
    );
  }
  if (steering === "consumed") return null;
  if (!run) return null;
  const failure = describeSilanRunFailure(run, {
    isLatest,
    busy,
    modelConfigured,
    canSubmit,
  });
  const providerSetupCard = extractCodingProviderSetupCard(run.activity);
  const citations = resolveTurnCitations({
    message,
    run,
    replyText: text,
    notes,
    memories,
    understandings,
    bots,
    turnWorks: anchoredWorks,
    conversationTitles,
    spacesById,
    activeNoteReference,
    isLatest,
    nextMessageCreatedAt,
    canPauseMemory,
    canPauseUnderstanding,
  });
  const citationGroups = groupSilanTurnCitations(
    filterSilanTraceCoveredCitations(citations, {
      activity: run.activity,
      anchoredWorks,
    }),
  );
  const citationActionLabels: Record<SilanCitationActionKind, string> = {
    draftedBot: gt("Drafted Bot", { $context: "silan turn action label" }),
    delegatedBot: gt("Handed to", { $context: "silan turn action label" }),
    createdNote: gt("Created note", { $context: "silan turn action label" }),
    updatedNote: gt("Added to note", { $context: "silan turn action label" }),
    checkedNote: gt("Checked note", { $context: "silan turn action label" }),
    used: gt("Used", { $context: "silan reply citations label" }),
    mentionedBot: gt("Mentioned", { $context: "silan turn action label" }),
  };

  return (
    <article className="group/silan-reply min-w-0 space-y-2.5" aria-label="Silan">
      {run.materialNames.length ? (
        <p className="text-xs text-muted-foreground">
          <T>Saved text attachments</T>
          {" · "}
          {run.materialNames.join(", ")}
        </p>
      ) : null}
      <SilanTurnTrace
        hostRef={hostRef}
        explicitEnvironmentId={explicitEnvironmentId}
        run={run}
        hasVisibleText={displayedText.length > 0}
        bufferDraining={isDraining}
        hideBudgetOutcome={run.status === "failed" && run.failure === "budgetExceeded"}
        conversationId={conversationId}
        conversations={conversations}
        messageCreatedAt={message.createdAt}
        nextMessageCreatedAt={nextMessageCreatedAt}
        combinedText={`${message.content}\n${text}`}
        notes={notes}
        memories={memories}
        understandings={understandings}
        bots={bots}
        anchoredWorks={anchoredWorks}
        conversationTitles={conversationTitles}
        spacesById={spacesById}
        fileAttachments={fileAttachments}
        canPauseMemory={canPauseMemory}
        canPauseUnderstanding={canPauseUnderstanding}
        onOpenNotes={onOpenNotes}
        onOpenWorkInPanel={(work) => onOpenWorkInPanel(work)}
        onOpenEntity={onOpenEntity}
        onPauseEntity={onPauseEntity}
        reasoningText={liveReasoning?.text}
        liveReasoningRound={liveReasoning?.round}
        liveTools={liveTools}
        onSelectTopic={(targetConversationId) => {
          rememberSilanRouteSelection({
            explicitEnvironmentId,
            resolvedEnvironmentId: environmentId,
            conversationId: targetConversationId,
          });
          void navigate({
            to: "/silan",
            search: {
              environmentId: explicitEnvironmentId ?? environmentId,
              conversationId: targetConversationId,
            },
          });
        }}
      />
      {citationGroups.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
          {citationGroups.map((group) => (
            <div key={group.kind} className="inline-flex flex-wrap items-center gap-1.5">
              <span>{citationActionLabels[group.kind]}</span>
              {group.entities.map((entity) => (
                <SilanEntityChip
                  key={entity.key}
                  entity={entity}
                  onOpenEntity={onOpenEntity}
                  onClearNoteReference={onClearNoteReference}
                  onPauseEntity={onPauseEntity}
                />
              ))}
            </div>
          ))}
        </div>
      ) : null}
      {displayedText ? (
        <SilanResponseText
          text={displayedText}
          streaming={runActive || isDraining}
          interrupted={run.status === "interrupted"}
          onWriteReplyToNote={onWriteReplyToNote}
          modelBadge={
            run.model && savedDefaultModel && run.model !== savedDefaultModel
              ? formatSilanComposerModelLabel(run.model)
              : undefined
          }
          fork={
            canFork && message.lifecycle === "active" ? (
              <ForkMessage environmentId={environmentId} message={message} includeReply />
            ) : undefined
          }
        />
      ) : null}
      {providerSetupCard ? (
        <CodingProviderSetupCard
          environmentId={environmentId}
          variant="chat"
          card={providerSetupCard}
          onContinue={
            isLatest && canSubmit && !busy
              ? (readyProviders) =>
                  onContinueAfterProviderReady(run.id, providerSetupCard, readyProviders)
              : undefined
          }
        />
      ) : null}
      {(() => {
        const draftByBotId = new Map<
          SilanBotId,
          {
            readonly bot: (typeof bots)[number] | null;
            readonly draft: Extract<
              NonNullable<SilanRunSummary["activity"]>[number],
              { kind: "bot"; action: "propose" }
            >["draft"];
          }
        >();
        for (const entry of run.activity ?? []) {
          if (entry.kind === "bot" && entry.action === "propose") {
            const matchedBot = bots.find((b) => b.id === entry.botId) ?? null;
            if (matchedBot && matchedBot.lifecycle === "archived") continue;
            draftByBotId.set(entry.botId, {
              bot: matchedBot,
              draft: entry.draft,
            });
          }
        }
        for (const bot of bots) {
          const matchesRun =
            bot.proposal?.sourceRunId === run.id ||
            (isLatest &&
              bot.proposal?.sourceConversationId === conversationId &&
              bot.proposal.sourceRunId === undefined);
          if (!matchesRun) continue;
          if (
            bot.lifecycle !== "proposed" &&
            !(bot.lifecycle === "active" && bot.proposal?.decision === "accepted")
          ) {
            continue;
          }
          const existing = draftByBotId.get(bot.id);
          draftByBotId.set(bot.id, {
            bot,
            draft: existing?.draft,
          });
        }
        return [...draftByBotId.entries()]
          .filter(([, item]) => item.bot !== null || item.draft !== undefined)
          .map(([botId, item]) => (
            <InChatBotDraftCard
              key={botId}
              environmentId={environmentId}
              bot={item.bot}
              draft={item.draft ?? null}
            />
          ));
      })()}
      {failure ? (
        <SilanRunFailureNotice
          failure={failure}
          busy={busy}
          onAction={(action) => {
            if (action === "retry" || action === "retryLater" || action === "continue") {
              onRecover(run.id, "continue");
            } else if (action === "continueNewTurn") {
              onRecover(run.id, "continueNewTurn");
            } else if (action === "resend") {
              onRecover(run.id, "resend");
            }
          }}
        />
      ) : null}
    </article>
  );
}

const emptyRunText = Atom.make("");
const emptyLiveReasoning = Atom.make<SilanLiveReasoning | undefined>(undefined);
const emptyActiveTools = Atom.make<ReadonlyArray<SilanActiveTool>>([]);
const emptyQueuedMessagesAtom = Atom.make<ReadonlyArray<ContractSilanQueuedMessage>>([]);

function SilanRunFailureNotice({
  failure,
  busy,
  onAction,
}: {
  readonly failure: SilanRunFailureDescription;
  readonly busy: boolean;
  readonly onAction: (action: SilanRunFailureAction) => void;
}) {
  const gt = useGT();
  const isInterrupted = failure.kind === "interrupted";
  const headline = {
    interrupted: gt("Stopped", { $context: "silan status" }),
    modelTimeout: gt("Model timed out"),
    rateLimited: gt("Rate limit or quota reached"),
    modelUnavailable: gt("Model unavailable"),
    modelFailed: gt("Model error"),
    invalidResponse: gt("Unreadable model response"),
    budgetExceeded: gt("Reached run limit"),
    accessChanged: gt("Access changed mid-reply"),
    visionUnsupported: gt("Model does not support images"),
  }[failure.kind];

  const reason = (() => {
    switch (failure.kind) {
      case "interrupted":
        return gt("Stopped by you or interrupted by a disconnect.");
      case "modelTimeout":
        return failure.waitedSeconds !== undefined
          ? gt("No response after {seconds}s. You can raise “Wait for first words” in Settings.", {
              seconds: failure.waitedSeconds,
            })
          : gt("No first words arrived in time. You can raise “Wait for first words” in Settings.");
      case "rateLimited":
        return gt("Rate-limited or out of quota on the provider side, not a network issue.");
      case "modelUnavailable":
        return gt("The selected model is currently unavailable.");
      case "modelFailed":
        return gt("The model provider returned an error and stopped this turn.");
      case "invalidResponse":
        return gt("Response format was malformed and discarded.");
      case "budgetExceeded": {
        switch (failure.budgetLimit) {
          case "wallClock":
            return failure.wallClockMinutes !== undefined
              ? gt("Stopped halfway after hitting the time (~{minutes} min) limit.", {
                  minutes: failure.wallClockMinutes,
                })
              : gt("Stopped halfway after hitting the time limit.");
          case "tokens":
          case "output":
            return gt("Stopped halfway after hitting the token limit.");
          case "cost":
            return gt("Stopped halfway after hitting the cost limit.");
          case "toolRounds":
          case "modelEvents":
            return gt("Stopped halfway after hitting the tool-call limit.");
          case "context":
            return gt("Stopped halfway after hitting the context window limit.");
          default:
            return gt("Stopped halfway after hitting the run limit.");
        }
      }
      case "accessChanged":
        return gt("Permissions or settings changed while she was replying, so this turn stopped.");
      case "visionUnsupported":
        return gt(
          "The selected model cannot read images. Switch to a vision-capable model and try again.",
        );
    }
  })();

  const actionLabels: Record<SilanRunFailureAction, string> = {
    retry: gt("Retry"),
    retryLater: gt("Retry later"),
    continue: gt("Continue"),
    continueNewTurn: gt("Keep going"),
    resend: gt("Run again with new settings"),
    settings: gt("Open settings", { $context: "silan action" }),
    changeModel: gt("Switch model"),
    raiseLimit: gt("Adjust limits"),
  };

  if (isInterrupted) {
    return (
      <div
        className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
        role="status"
      >
        <span data-silan-int-tag="">
          <PauseIcon aria-hidden="true" className="size-3 shrink-0" strokeWidth={1.8} />
          <strong>{gt("Interrupted", { $context: "silan status" })}</strong>
          <span>· {gt("kept what was written")}</span>
        </span>
        {failure.actions.includes("continue") ? (
          <InlineButton tone="default" disabled={busy} onClick={() => onAction("continue")}>
            {actionLabels.continue}
          </InlineButton>
        ) : null}
      </div>
    );
  }

  const linkActions = failure.actions.filter(
    (action) => action === "settings" || action === "changeModel" || action === "raiseLimit",
  );
  const runActions = failure.actions.filter(
    (action) => action !== "settings" && action !== "changeModel" && action !== "raiseLimit",
  );

  return (
    <SilanRecoveryCard
      ariaLabel={`${gt("Didn’t work")} · ${headline}`}
      headerLead={
        <>
          <span className="font-medium text-foreground">Silan</span>
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
        </>
      }
      headline={`${gt("Didn’t work")} · ${headline}`}
      reason={reason}
      leftLinks={
        linkActions.length > 0 ? (
          <>
            {linkActions.map((action) => (
              <InlineButton
                key={action}
                tone="muted"
                render={
                  <Link
                    to={action === "changeModel" ? "/settings/silan-model" : "/settings/providers"}
                  />
                }
              >
                <span>{actionLabels[action]}</span>
                <ArrowUpRightIcon aria-hidden="true" className="size-3" />
              </InlineButton>
            ))}
          </>
        ) : undefined
      }
      actions={
        runActions.length > 0 ? (
          <>
            {runActions.map((action, index) => (
              <button
                key={action}
                type="button"
                data-silan-card-btn={index === runActions.length - 1 ? "primary" : "secondary"}
                disabled={busy}
                onClick={() => onAction(action)}
              >
                <RotateCcwIcon aria-hidden="true" className="size-3" />
                <span>{actionLabels[action]}</span>
              </button>
            ))}
          </>
        ) : undefined
      }
    />
  );
}

function SilanResponseText({
  text,
  streaming,
  interrupted = false,
  onWriteReplyToNote,
  modelBadge,
  fork,
}: {
  readonly text: string;
  readonly streaming: boolean;
  readonly interrupted?: boolean | undefined;
  readonly onWriteReplyToNote?: ((markdown: string) => void) | undefined;
  readonly modelBadge?: string | undefined;
  readonly fork?: ReactNode;
}) {
  const gt = useGT();
  const [writtenToNote, setWrittenToNote] = useState(false);

  return (
    <div data-silan-reply="" data-interrupted={interrupted ? "true" : undefined}>
      <ChatMarkdown
        text={text}
        cwd={undefined}
        isStreaming={streaming}
        parseRawHtml={false}
        embedMedia={false}
        headingLevelOffset={3}
      />
      {onWriteReplyToNote && !streaming && text.trim().length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant={writtenToNote ? "secondary" : "default"}
            data-silan-write-to-note=""
            onClick={() => {
              onWriteReplyToNote(text);
              setWrittenToNote(true);
            }}
          >
            {writtenToNote
              ? gt("Written to note", { $context: "silan side chat written to note confirmation" })
              : gt("Write to this note", { $context: "silan side chat write reply to note" })}
          </Button>
        </div>
      ) : null}
      {modelBadge || fork ? (
        <div className="mt-1 flex items-center gap-2">
          {modelBadge ? (
            <span data-silan-mono="" className="text-2xs text-muted-foreground/80">
              {modelBadge}
            </span>
          ) : null}
          {fork ? (
            <div className="opacity-0 group-hover/silan-reply:opacity-100 group-focus-within/silan-reply:opacity-100">
              {fork}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function LoadMore(
  props:
    | {
        readonly onDenied: () => void;
        readonly command: "conversations";
        readonly target: { readonly environmentId: EnvironmentId; readonly input: undefined };
      }
    | {
        readonly onDenied: () => void;
        readonly command: "messages";
        readonly target: {
          readonly environmentId: EnvironmentId;
          readonly input: SilanConversationId;
        };
      },
) {
  const loadConversations = useAtomCommand(silan.loadMoreConversations);
  const loadMessages = useAtomCommand(silan.loadMoreMessages);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex flex-col items-center gap-2">
      {failed ? (
        <p role="status" className="text-sm text-muted-foreground">
          <T>Could not load more.</T>
        </p>
      ) : null}
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          const result = await (props.command === "conversations"
            ? loadConversations(props.target)
            : loadMessages(props.target));
          if (result._tag === "Failure" && isSilanAccessDenied(squashAtomCommandFailure(result))) {
            props.onDenied();
          } else {
            setFailed(result._tag === "Failure");
          }
          setPending(false);
        }}
      >
        {props.command === "conversations" ? <T>More conversations</T> : <T>Older messages</T>}
      </Button>
    </div>
  );
}

type ComposerSlashAction = "new" | "draft-bot" | "remembers" | "needs-you" | "notes";

type ComposerMenuOption =
  | {
      readonly kind: "slash";
      readonly id: string;
      readonly action: ComposerSlashAction;
      readonly label: string;
      readonly kindLabel: string;
    }
  | {
      readonly kind: "note";
      readonly id: string;
      readonly pageId: SilanWorkObjectId;
      readonly label: string;
      readonly kindLabel: string;
    }
  | {
      readonly kind: "bot";
      readonly id: string;
      readonly botId: SilanBotId;
      readonly label: string;
      readonly kindLabel: string;
      readonly avatar: SilanCompanionAvatarInput;
    }
  | {
      readonly kind: "memory";
      readonly id: string;
      readonly label: string;
      readonly kindLabel: string;
    };

interface ComposerSelectedMention {
  readonly key: string;
  readonly label: string;
  readonly token: string;
  readonly noteId?: SilanWorkObjectId;
}

const composerOverridesByScope = new Map<string, SilanComposerOverrideState>();

export function SilanComposer({
  environmentId,
  explicitEnvironmentId,
  conversationId,
  draftSpaceId,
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
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId | null;
  readonly draftSpaceId: SilanSpaceId | null;
  readonly conversation: Conversation | null;
  readonly messageCount?: number | undefined;
  readonly onOptimisticMessageChange?:
    | ((message: SilanOptimisticUserMessage | null) => void)
    | undefined;
  readonly modelConfigured: boolean;
  readonly noteReference: SilanObjectRef | null;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemory>;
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
  const overrideScopeKey = `${environmentId}:${conversationId ?? "__draft__"}`;
  const [overrideStateByKey, setOverrideStateByKey] = useState<{
    readonly key: string;
    readonly state: SilanComposerOverrideState;
  }>(() => ({
    key: overrideScopeKey,
    state: composerOverridesByScope.get(overrideScopeKey) ?? INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
  }));
  const activeOverrideState =
    overrideStateByKey.key === overrideScopeKey
      ? overrideStateByKey.state
      : (composerOverridesByScope.get(overrideScopeKey) ?? INITIAL_SILAN_COMPOSER_OVERRIDE_STATE);
  const updateOverrideState = (
    updater: (prev: SilanComposerOverrideState) => SilanComposerOverrideState,
  ) => {
    const next = updater(activeOverrideState);
    composerOverridesByScope.set(overrideScopeKey, next);
    setOverrideStateByKey({ key: overrideScopeKey, state: next });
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
  const [openPopover, setOpenPopover] = useState<SilanComposerPopoverKind>(null);
  const [localAttachments, setLocalAttachments] = useState<
    ReadonlyArray<SilanComposerAttachmentItem>
  >([]);
  const [dragActive, setDragActive] = useState(false);
  const blobUrlsRef = useRef<Set<string>>(new Set());
  const uploadControllersRef = useRef<Map<string, AbortController>>(new Map());
  const localAttachmentsRef = useRef<ReadonlyArray<SilanComposerAttachmentItem>>([]);
  const updateLocalAttachments = (
    updater: (
      prev: ReadonlyArray<SilanComposerAttachmentItem>,
    ) => ReadonlyArray<SilanComposerAttachmentItem>,
  ) => {
    const next = updater(localAttachmentsRef.current);
    localAttachmentsRef.current = next;
    setLocalAttachments(next);
  };

  const canCreate = useAtomValue(silan.createConversation.permissionAtom(environmentId));
  const canAppend = useAtomValue(silan.appendUserMessage.permissionAtom(environmentId));
  const canStop = useAtomValue(silan.stopRun.permissionAtom(environmentId));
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
  const listQueue = useAtomCommand(silan.listQueue, { reportFailure: false });
  const serverQueueEnabled = useAtomValue(silan.queueCapability(environmentId));
  const serverQueuedMessages = useAtomValue(
    conversationId ? silan.queuedMessages(environmentId)(conversationId) : emptyQueuedMessagesAtom,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [caretOffset, setCaretOffset] = useState(0);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(null);
  const [activeOptionIndex, setActiveOptionIndex] = useState(0);
  const [selectedMentions, setSelectedMentions] = useState<ReadonlyArray<ComposerSelectedMention>>(
    [],
  );
  const form = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const isSaving = useRef(false);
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight uploads and revokes browser object URLs on unmount
  useEffect(() => {
    const urls = blobUrlsRef.current;
    const controllers = uploadControllersRef.current;
    return () => {
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
      for (const url of urls) {
        URL.revokeObjectURL(url);
      }
      urls.clear();
    };
  }, []);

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
  }, [modelChoices.length, resolvedSelection.supportedEfforts.length]);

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

  const rawTrigger = detectSilanComposerTrigger(draft.text, caretOffset);
  const triggerKey = rawTrigger
    ? `${rawTrigger.mode}:${rawTrigger.replaceStart}:${rawTrigger.query}`
    : null;
  const activeTrigger =
    openPopover === null && rawTrigger && triggerKey !== dismissedTriggerKey ? rawTrigger : null;

  const replaceTriggerToken = (replacement: string) => {
    if (!activeTrigger) return;
    const before = draft.text.slice(0, activeTrigger.replaceStart);
    const after = draft.text.slice(activeTrigger.replaceEnd);
    const nextText = `${before}${replacement}${after}`;
    silanDrafts.setText(registry, environmentId, conversationId, nextText);
    const nextCaret = before.length + replacement.length;
    setCaretOffset(nextCaret);
    setDismissedTriggerKey(null);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const menuOptions: ReadonlyArray<ComposerMenuOption> = (() => {
    if (!activeTrigger) return [];
    const q = activeTrigger.query.trim().toLowerCase();
    if (activeTrigger.mode === "slash") {
      const actions: ComposerMenuOption[] = [
        {
          kind: "slash",
          id: "slash:new",
          action: "new",
          label: gt("New topic"),
          kindLabel: "/new",
        },
        {
          kind: "slash",
          id: "slash:draft-bot",
          action: "draft-bot",
          label: gt("Ask Silan to draft a bot…"),
          kindLabel: "/bot",
        },
        {
          kind: "slash",
          id: "slash:remembers",
          action: "remembers",
          label: gt("What she remembers", { $context: "silan slash command" }),
          kindLabel: "/remembers",
        },
        {
          kind: "slash",
          id: "slash:needs-you",
          action: "needs-you",
          label: gt("Needs you"),
          kindLabel: "/inbox",
        },
        {
          kind: "slash",
          id: "slash:notes",
          action: "notes",
          label: gt("Open Notes panel"),
          kindLabel: "/notes",
        },
      ];
      return actions.filter(
        (item) =>
          !q || item.label.toLowerCase().includes(q) || item.kindLabel.toLowerCase().includes(q),
      );
    }

    const options: ComposerMenuOption[] = [];
    for (const page of notes) {
      const title = page.title.trim();
      if (!title) continue;
      if (q && !title.toLowerCase().includes(q)) continue;
      options.push({
        kind: "note",
        id: `note:${page.id}`,
        pageId: page.id,
        label: title,
        kindLabel: gt("Note", { $context: "silan mention kind" }),
      });
      if (options.length >= 4) break;
    }

    for (const bot of bots) {
      if (bot.lifecycle !== "active") continue;
      if (q && !bot.name.toLowerCase().includes(q) && !bot.summary.toLowerCase().includes(q)) {
        continue;
      }
      options.push({
        kind: "bot",
        id: `bot:${bot.id}`,
        botId: bot.id,
        label: bot.name,
        kindLabel: gt("Bot"),
        avatar: {
          seed: bot.avatar.seed,
          title: bot.name,
          summary: bot.summary,
          runnerInstanceId: bot.defaultRunner.instanceId,
        },
      });
      if (options.length >= 6) break;
    }

    for (const memory of memories) {
      if (memory.status !== "active") continue;
      if (q && !memory.text.toLowerCase().includes(q)) continue;
      const shortLabel = shortenSilanMemoryLabel(
        memory.text,
        formatShortSilanMonthDay(memory.createdAt),
      );
      options.push({
        kind: "memory",
        id: `memory:${memory.id}`,
        label: shortLabel,
        kindLabel: gt("Memory", { $context: "silan mention kind" }),
      });
      if (options.length >= 8) break;
    }

    return options.slice(0, 6);
  })();

  const clampedOptionIndex =
    menuOptions.length > 0 ? Math.min(activeOptionIndex, menuOptions.length - 1) : 0;

  function applyMenuOption(option: ComposerMenuOption) {
    if (option.kind === "slash") {
      replaceTriggerToken("");
      switch (option.action) {
        case "new":
          onNewTopic();
          return;
        case "draft-bot":
          if (onDraftBot) {
            onDraftBot();
            return;
          }
          rememberSilanRouteSelection({
            explicitEnvironmentId,
            resolvedEnvironmentId: environmentId,
            conversationId: conversationId ?? undefined,
          });
          const draftTargetSpaceId = conversation?.spaceId ?? draftSpaceId;
          navigateToSilanCompanion(
            router,
            {
              kind: "botHub",
              flow: "draft",
              ...(draftTargetSpaceId ? { spaceId: draftTargetSpaceId } : {}),
            },
            explicitEnvironmentId,
          );
          return;
        case "remembers":
          setSilanActivePanel("memory");
          return;
        case "needs-you":
          rememberSilanRouteSelection({
            explicitEnvironmentId,
            resolvedEnvironmentId: environmentId,
            conversationId: conversationId ?? undefined,
          });
          void router.navigate({
            to: "/inbox",
            search:
              explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId },
          });
          return;
        case "notes":
          onOpenNotes();
          return;
      }
    }
    if (option.kind === "note") {
      const token = `《${option.label}》`;
      replaceTriggerToken(`${token} `);
      useRightPanelStore.getState().updateSilanNotesPanel(environmentId, {
        pageId: option.pageId,
        reference: { kind: "note", objectId: option.pageId },
      });
      setSelectedMentions((prev) =>
        prev.some((m) => m.key === option.id)
          ? prev
          : [...prev, { key: option.id, label: option.label, token, noteId: option.pageId }],
      );
      return;
    }
    if (option.kind === "bot") {
      const token = `@${option.label}`;
      replaceTriggerToken(`${token} `);
      setSelectedMentions((prev) =>
        prev.some((m) => m.key === option.id)
          ? prev
          : [...prev, { key: option.id, label: token, token }],
      );
      return;
    }
    replaceTriggerToken(`${option.label} `);
    setSelectedMentions((prev) =>
      prev.some((m) => m.key === option.id)
        ? prev
        : [...prev, { key: option.id, label: option.label, token: option.label }],
    );
  }

  function postAttachmentBytes(input: {
    readonly url: string;
    readonly file: File;
    readonly mimeType: string;
    readonly signal: AbortSignal;
    readonly onProgress: (percent: number) => void;
  }): Promise<void> {
    const xhr = new XMLHttpRequest();
    return new Promise<void>((resolve, reject) => {
      xhr.open("POST", input.url, true);
      xhr.setRequestHeader("Content-Type", input.mimeType);
      xhr.upload.addEventListener("progress", (event) => {
        if (event.lengthComputable && event.total > 0) {
          input.onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
        }
      });
      xhr.addEventListener("load", () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve();
        } else {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      });
      xhr.addEventListener("error", () => reject(new Error("Upload failed")));
      xhr.addEventListener("abort", () => reject(new Error("Upload cancelled")));
      input.signal.addEventListener("abort", () => xhr.abort(), { once: true });
      xhr.send(input.file);
    });
  }

  async function attach(file: File, retryId?: string) {
    setError(null);
    const location = router.state.location;
    const classified = classifySilanAttachmentFile(file);
    const id = retryId ?? randomUUID();
    const existingItem = retryId
      ? localAttachmentsRef.current.find((item) => item.id === retryId)
      : undefined;

    if (classified.oversize) {
      const oversizeItem: SilanComposerAttachmentItem = {
        id,
        kind: classified.kind,
        name: file.name,
        mimeType: classified.mimeType,
        sizeBytes: file.size,
        extension: classified.extension,
        status: "oversize",
        maxBytes: classified.maxBytes,
      };
      updateLocalAttachments((prev) =>
        retryId
          ? prev.map((item) => (item.id === retryId ? oversizeItem : item))
          : [...prev, oversizeItem],
      );
      return;
    }

    if (classified.kind === "image" && !classified.supportedImageMime) {
      const unsupportedItem: SilanComposerAttachmentItem = {
        id,
        kind: "image",
        name: file.name || "image",
        mimeType: classified.mimeType,
        sizeBytes: file.size,
        extension: classified.extension,
        status: "failed",
        errorReason: "unsupportedImageType",
      };
      updateLocalAttachments((prev) =>
        retryId
          ? prev.map((item) => (item.id === retryId ? unsupportedItem : item))
          : [...prev, unsupportedItem],
      );
      return;
    }

    if (classified.kind === "image") {
      const activeImages = localAttachmentsRef.current.filter(
        (item) =>
          item.id !== id &&
          item.kind === "image" &&
          (item.status === "ready" || item.status === "uploading"),
      );
      if (activeImages.length >= SILAN_IMAGE_MAX_COUNT) {
        const countItem: SilanComposerAttachmentItem = {
          id,
          kind: "image",
          name: file.name || "image.png",
          mimeType: classified.mimeType,
          sizeBytes: file.size,
          extension: classified.extension,
          status: "failed",
          errorReason: "imageCountLimit",
        };
        updateLocalAttachments((prev) =>
          retryId
            ? prev.map((item) => (item.id === retryId ? countItem : item))
            : [...prev, countItem],
        );
        return;
      }
      const totalImageBytes =
        activeImages.reduce((sum, item) => sum + item.sizeBytes, 0) + file.size;
      if (totalImageBytes > SILAN_IMAGE_MAX_TOTAL_BYTES) {
        const totalItem: SilanComposerAttachmentItem = {
          id,
          kind: "image",
          name: file.name || "image.png",
          mimeType: classified.mimeType,
          sizeBytes: file.size,
          extension: classified.extension,
          status: "failed",
          errorReason: "totalImageLimit",
        };
        updateLocalAttachments((prev) =>
          retryId
            ? prev.map((item) => (item.id === retryId ? totalItem : item))
            : [...prev, totalItem],
        );
        return;
      }
    }

    let previewUrl = existingItem?.previewUrl;
    if (classified.kind === "image" && !previewUrl) {
      previewUrl = URL.createObjectURL(file);
      blobUrlsRef.current.add(previewUrl);
    }

    const attachmentName =
      file.name.trim() || (classified.kind === "image" ? "image.png" : "attachment");
    const uploadingItem: SilanComposerAttachmentItem = {
      id,
      kind: classified.kind,
      name: attachmentName,
      mimeType: classified.mimeType,
      sizeBytes: file.size,
      extension: classified.extension,
      status: "uploading",
      progressPercent: 0,
      ...(previewUrl ? { previewUrl } : {}),
      file,
    };
    updateLocalAttachments((prev) =>
      retryId
        ? prev.map((item) => (item.id === retryId ? uploadingItem : item))
        : [...prev, uploadingItem],
    );

    const controller = new AbortController();
    uploadControllersRef.current.set(id, controller);

    const uploadType = classified.kind === "image" ? ("image" as const) : ("file" as const);
    const minted = await runAtomCommand(
      registry,
      attachmentEnvironment.createUploadUrl,
      {
        environmentId,
        input: {
          ...(uploadType === "file" ? { type: "file" as const } : {}),
          name: attachmentName,
          mimeType: classified.mimeType,
          sizeBytes: file.size,
        },
      },
      { reportFailure: false },
    );

    if (controller.signal.aborted) {
      if (minted._tag === "Success") {
        deletePendingAttachmentUpload({
          registry,
          remove: attachmentEnvironment.remove,
          environmentId,
          attachmentId: minted.value.attachmentId,
        });
      }
      uploadControllersRef.current.delete(id);
      return;
    }

    if (minted._tag === "Failure") {
      uploadControllersRef.current.delete(id);
      updateLocalAttachments((prev) =>
        prev.map((item) =>
          item.id === id ? { ...item, status: "failed", errorReason: "uploadFailed" } : item,
        ),
      );
      return;
    }

    const attachmentId = minted.value.attachmentId;
    const connection = readPreparedConnection(environmentId);
    const uploadUrl = connection
      ? resolveAssetUrl(connection.httpBaseUrl, minted.value.relativeUrl)
      : null;

    if (!uploadUrl) {
      uploadControllersRef.current.delete(id);
      deletePendingAttachmentUpload({
        registry,
        remove: attachmentEnvironment.remove,
        environmentId,
        attachmentId,
      });
      updateLocalAttachments((prev) =>
        prev.map((item) =>
          item.id === id ? { ...item, status: "failed", errorReason: "offline" } : item,
        ),
      );
      return;
    }

    try {
      await postAttachmentBytes({
        url: uploadUrl,
        file,
        mimeType: classified.mimeType,
        signal: controller.signal,
        onProgress: (percent) => {
          updateLocalAttachments((prev) =>
            prev.map((item) =>
              item.id === id && item.status === "uploading"
                ? { ...item, progressPercent: percent }
                : item,
            ),
          );
        },
      });
    } catch {
      uploadControllersRef.current.delete(id);
      deletePendingAttachmentUpload({
        registry,
        remove: attachmentEnvironment.remove,
        environmentId,
        attachmentId,
      });
      if (!controller.signal.aborted) {
        updateLocalAttachments((prev) =>
          prev.map((item) =>
            item.id === id ? { ...item, status: "failed", errorReason: "uploadFailed" } : item,
          ),
        );
      }
      return;
    }

    uploadControllersRef.current.delete(id);
    if (controller.signal.aborted) {
      deletePendingAttachmentUpload({
        registry,
        remove: attachmentEnvironment.remove,
        environmentId,
        attachmentId,
      });
      return;
    }

    const chatAttachment: ChatAttachment =
      uploadType === "image"
        ? {
            type: "image",
            id: attachmentId,
            name: attachmentName,
            mimeType: classified.mimeType,
            sizeBytes: file.size,
          }
        : {
            type: "file",
            id: attachmentId,
            name: attachmentName,
            mimeType: classified.mimeType,
            sizeBytes: file.size,
          };

    updateLocalAttachments((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              status: "ready",
              progressPercent: 100,
              attachmentId,
              chatAttachment,
            }
          : item,
      ),
    );
    if (router.state.location === location) await pinEnvironment();
  }

  function handleAttachFiles(files: FileList | ReadonlyArray<File>) {
    for (const file of Array.from(files)) {
      void attach(file);
    }
  }

  function removeAttachment(id: string) {
    if (id.startsWith("material:")) {
      const index = Number(id.slice("material:".length));
      if (Number.isInteger(index) && index >= 0) {
        silanDrafts.editMaterials(registry, environmentId, conversationId, (materials) =>
          materials.filter((_, position) => position !== index),
        );
      }
      return;
    }
    const controller = uploadControllersRef.current.get(id);
    if (controller) {
      controller.abort();
      uploadControllersRef.current.delete(id);
    }
    const target = localAttachmentsRef.current.find((item) => item.id === id);
    if (target?.attachmentId) {
      deletePendingAttachmentUpload({
        registry,
        remove: attachmentEnvironment.remove,
        environmentId,
        attachmentId: target.attachmentId,
      });
    }
    if (target?.previewUrl) {
      URL.revokeObjectURL(target.previewUrl);
      blobUrlsRef.current.delete(target.previewUrl);
    }
    updateLocalAttachments((prev) => prev.filter((item) => item.id !== id));
  }

  function removeReadyImages() {
    const imagesToRemove = localAttachmentsRef.current.filter(
      (item) => item.kind === "image" && (item.status === "ready" || item.status === "uploading"),
    );
    for (const item of imagesToRemove) {
      const controller = uploadControllersRef.current.get(item.id);
      if (controller) {
        controller.abort();
        uploadControllersRef.current.delete(item.id);
      }
      if (item.attachmentId) {
        deletePendingAttachmentUpload({
          registry,
          remove: attachmentEnvironment.remove,
          environmentId,
          attachmentId: item.attachmentId,
        });
      }
      if (item.previewUrl) {
        URL.revokeObjectURL(item.previewUrl);
        blobUrlsRef.current.delete(item.previewUrl);
      }
    }
    const removedIds = new Set(imagesToRemove.map((item) => item.id));
    updateLocalAttachments((prev) => prev.filter((item) => !removedIds.has(item.id)));
  }

  function retryAttachment(id: string) {
    const target = localAttachments.find((item) => item.id === id);
    if (target?.file) {
      void attach(target.file, id);
    }
  }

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
    isSaving.current = true;
    setSaving(true);
    setError(null);
    const result = await appendUserMessage({ environmentId, input: pending.input });
    isSaving.current = false;
    setSaving(false);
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
    if (!serverQueueEnabled || !conversationId) {
      useSilanQueueStore.getState().withdraw(queueScopeKey, id);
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
    }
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
    useSilanQueueStore.getState().setMergedUndoSnapshot(queueScopeKey, null);
    setError(null);
    const first = snapshot[0]!;
    const editRes = await mutateQueue({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        conversationId,
        change: {
          action: "edit",
          queuedMessageId: SilanQueuedMessageId.make(mergedHead.id),
          expectedRevision: SilanRevision.make(mergedHead.revision),
          content: first.content,
          ...(first.attachments ? { attachments: first.attachments } : {}),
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
    const timeZone = resolveSilanClientTimeZone();
    for (const item of snapshot.slice(1)) {
      const enqRes = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId,
          change: {
            action: "enqueue",
            content: item.content,
            ...(item.attachments?.length ? { attachments: item.attachments } : {}),
            clientMetadata: {
              surface: isElectron ? "desktop" : "web",
              ...(timeZone === undefined ? {} : { timeZone }),
            },
            mode: "queue",
          },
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
    latestRun?.status,
    queueScopeKey,
    queueState.editingId,
    queueState.items,
    serverQueueEnabled,
  ]);

  async function save(continueFromRunId?: SilanRunId) {
    if (!canSubmit || isSaving.current || hasBlockingAttachments) return;
    const current = registry.get(draftAtom);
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
      setSelectedMentions([]);
      updateOverrideState((prev) => resetOnceComposerOverrides(prev));
      updateLocalAttachments((prev) => {
        for (const item of prev) {
          if (item.previewUrl) {
            URL.revokeObjectURL(item.previewUrl);
            blobUrlsRef.current.delete(item.previewUrl);
          }
        }
        return [];
      });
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
      setSelectedMentions([]);
      const nextOverrides = resetOnceComposerOverrides(activeOverrideState);
      if (pending._tag === "Create") {
        const createdKey = `${environmentId}:${result.value.conversation.id}`;
        if (nextOverrides.topicModel !== null || nextOverrides.topicEffort !== "default") {
          composerOverridesByScope.set(createdKey, nextOverrides);
        }
        composerOverridesByScope.delete(overrideScopeKey);
        setOverrideStateByKey({
          key: overrideScopeKey,
          state: INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
        });
      } else {
        updateOverrideState(() => nextOverrides);
      }
      updateLocalAttachments((prev) => {
        for (const item of prev) {
          if (item.previewUrl) {
            URL.revokeObjectURL(item.previewUrl);
            blobUrlsRef.current.delete(item.previewUrl);
          }
        }
        return [];
      });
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
      (failure.reason === "invalidNoteReference" || failure.reason === "invalidAttachments")
    ) {
      settleDraft(false);
      setError(
        failure.reason === "invalidAttachments"
          ? gt("One or more attachments expired or could not be used. Remove and re-attach them.")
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

  const materialAttachmentItems: ReadonlyArray<SilanComposerAttachmentItem> = (
    draft.materials ?? []
  ).map((material, index) => ({
    id: `material:${index}`,
    kind: "document",
    name: material.name,
    mimeType: "text/plain",
    sizeBytes: new TextEncoder().encode(material.text).byteLength,
    extension: extractFileExtensionBadge(material.name),
    status: "ready",
    materialIndex: index,
  }));
  const allAttachments: ReadonlyArray<SilanComposerAttachmentItem> = [
    ...localAttachments,
    ...materialAttachmentItems,
  ];
  const readyChatAttachments: ReadonlyArray<ChatAttachment> = localAttachments
    .filter((item) => item.status === "ready" && item.chatAttachment !== undefined)
    .map((item) => item.chatAttachment!);
  const hasBlockingAttachments = hasBlockingComposerAttachments(allAttachments);
  const readyImageCount = allAttachments.filter(
    (item) => item.kind === "image" && (item.status === "ready" || item.status === "uploading"),
  ).length;
  const showNonVisionGuard =
    readyImageCount > 0 && isKnownNonVisionSilanModel(resolvedSelection.activeModelId);

  const { showPendingBanner } = resolveSilanPendingDisplay({
    hasPending: draft.pending !== null,
    saving,
  });
  const visibleMentions = selectedMentions.filter((mention) => draft.text.includes(mention.token));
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
      onChange={(event) => {
        const nextValue = event.target.value;
        setCaretOffset(event.target.selectionStart ?? nextValue.length);
        setActiveOptionIndex(0);
        setDismissedTriggerKey(null);
        if (openPopover !== null) setOpenPopover(null);
        silanDrafts.setText(registry, environmentId, conversationId, nextValue);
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
        if (activeTrigger && menuOptions.length > 0 && !event.nativeEvent.isComposing) {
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
            isComposing: event.nativeEvent.isComposing,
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
      {activeTrigger && menuOptions.length > 0 ? (
        <div
          role="listbox"
          aria-label={activeTrigger.mode === "mention" ? gt("Mention") : gt("Actions")}
          className="absolute inset-x-0 bottom-full z-30 mb-2 w-64 rounded-xl bg-popover p-1.5 text-popover-foreground shadow-silan-overlay"
        >
          <div className="relative">
            <span
              aria-hidden="true"
              data-silan-glide-highlight=""
              style={{
                top: `${clampedOptionIndex * 32}px`,
                height: "30px",
              }}
              className="pointer-events-none absolute inset-x-0 rounded-md bg-silan-row"
            />
            {menuOptions.map((option, index) => (
              <button
                key={option.id}
                type="button"
                role="option"
                aria-selected={index === clampedOptionIndex}
                onMouseEnter={() => setActiveOptionIndex(index)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  applyMenuOption(option);
                }}
                className={cn(
                  "relative z-10 flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-start text-xs text-foreground outline-none",
                  index === clampedOptionIndex && "font-medium",
                )}
              >
                {option.kind === "bot" ? (
                  <SilanCompanionAvatar avatar={option.avatar} state="idle" diameterPx={16} />
                ) : option.kind === "note" ? (
                  <FileTextIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
                ) : option.kind === "memory" ? (
                  <BookOpenIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
                ) : (
                  <SlashIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
                )}
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                <span className="ms-auto shrink-0 text-xs text-muted-foreground">
                  {option.kindLabel}
                </span>
              </button>
            ))}
          </div>
          <div
            data-silan-mono=""
            className="mt-1 flex items-center justify-between border-t border-border/70 px-2 pt-1.5 pb-0.5 text-xs text-muted-foreground"
          >
            <span>{gt("↑↓ Navigate")}</span>
            <span className="inline-flex items-center gap-1">
              <CornerDownLeftIcon aria-hidden="true" className="size-3" />
              <span>{gt("Insert")}</span>
            </span>
          </div>
        </div>
      ) : null}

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
              {pendingMessage ? (
                <>
                  <T>
                    A previous message is awaiting confirmation. Retry confirms that exact message;
                    your edits below are kept separately.
                  </T>
                  <p className="mt-1 whitespace-pre-wrap">{pendingMessage.content}</p>
                </>
              ) : (
                <T>Continue</T>
              )}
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
                      onClick={() =>
                        useRightPanelStore
                          .getState()
                          .updateSilanNotesPanel(environmentId, { reference: null })
                      }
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
                      onClick={() => {
                        const nextText = draft.text
                          .replace(mention.token, "")
                          .replace(/\s{2,}/gu, " ");
                        silanDrafts.setText(registry, environmentId, conversationId, nextText);
                        setSelectedMentions((prev) =>
                          prev.filter((item) => item.key !== mention.key),
                        );
                      }}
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
                updateOverrideState((prev) => applyComposerModelSelection(prev, modelId, "topic"))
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
