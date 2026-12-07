// @effect-diagnostics globalDate:off -- Inbox relative day/time labels follow the user's device calendar.
import { useAtomValue } from "@effect/atom-react";
import {
  resolveSilanSurfaceGate,
  selectPendingSilanCredentialRequests,
} from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId, type ProjectId } from "@t3tools/contracts";
import type {
  SilanCredentialRequestRecord,
  SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { PanelRightIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { SilanPaper, SilanPaperCallout } from "../../components/silan/SilanPaper";
import { SilanRightPanelHost } from "../../components/silan/SilanRightPanelHost";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SidebarInset } from "../../components/ui/sidebar";
import { Toggle } from "../../components/ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import {
  selectThreadRightPanelState,
  silanInboxPanelRef,
  useRightPanelStore,
} from "../../rightPanelStore";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  extractBotCommandErrorMessage,
  silanBots,
  useSilanBotWorkspace,
} from "../bots/botOperations";
import { silanMemoryEntriesQueryAtom, silanOwnerWorkQueryAtom } from "../her/silanHerQueries";
import { openSilanNote } from "../shell/silanNavigation";
import {
  rememberSilanRouteSelection,
  silanEnvironmentSelectionAtom,
} from "../shell/silanShellState";
import { SilanEmptyIllustration } from "../silanEmptyIllustration";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import { SilanInboxCardItem } from "./SilanInboxCardItem";
import { SilanInboxCalmEmptyState, SilanInboxFooterStrip } from "./SilanInboxEmptyAndFooter";
import {
  parseSilanInboxSpaceFilter,
  projectSilanInboxView,
  resolveSilanInboxCardShortcutButtons,
  resolveSilanInboxKeyboardAction,
  stepSilanInboxSelection,
  type SilanInboxActionMutation,
  type SilanInboxSearch,
  type SilanInboxSourceLink,
} from "./silanInbox.logic";
import "./silanInbox.css";

const noCapability = Atom.make(false);
const emptyCredentialRequestsAtom = Atom.make<ReadonlyArray<SilanCredentialRequestRecord>>([]);
const emptyCredentialsAtom = Atom.make(
  AsyncResult.initial<{ readonly credentials: ReadonlyArray<SilanCredentialSummary> }, never>(),
);

export function SilanInboxPage({ search }: { readonly search: SilanInboxSearch }) {
  const gt = useGT();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const workSupported = useAtomValue(
    environmentId === null ? noCapability : silan.workCapability(environmentId),
  );
  const gate = resolveSilanSurfaceGate(selection, workSupported);
  const unavailableMessage =
    gate === "select-environment"
      ? gt("Choose a computer for Silan.")
      : gate === "connecting"
        ? gt("Connecting to Silan…")
        : gate === "no-computer"
          ? gt("No computer connected", { $context: "silan unconnected capsule" })
          : gate === "unavailable"
            ? gt("Pending items are not available on this computer.")
            : null;
  if (unavailableMessage !== null || environmentId === null) {
    const inboxTitle = gt("Pending", { $context: "silan inbox page title" });
    return (
      <SidebarInset
        role="main"
        aria-label={gt("Pending", { $context: "silan inbox page main label" })}
        className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
      >
        <WorkspacePageHeader electron={isElectron}>
          <h1 className="min-w-0 truncate text-sm font-medium">{inboxTitle}</h1>
        </WorkspacePageHeader>
        <div className="flex flex-1 items-center justify-center overflow-auto scrollbar-gutter-both">
          <SilanPaper width="note" className="flex flex-col items-center gap-4 text-center">
            <SilanEmptyIllustration
              id={selection.status === "offline" ? "offline" : "inbox-clear"}
              maxWidthPx={180}
            />
            <SilanPaperCallout className="justify-center text-center text-muted-foreground">
              {unavailableMessage}
            </SilanPaperCallout>
          </SilanPaper>
        </div>
      </SidebarInset>
    );
  }

  return (
    <SilanInboxConnectedView
      key={environmentId}
      environmentId={environmentId}
      explicitEnvironmentId={search.environmentId}
      search={search}
    />
  );
}

function SilanInboxConnectedView({
  environmentId,
  explicitEnvironmentId,
  search,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly search: SilanInboxSearch;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const timestampFormat = useEnvironmentSettings(environmentId, (s) => s.timestampFormat);
  const { environments } = useEnvironments();

  const memorySupported = useAtomValue(silan.memoryCapability(environmentId));
  const notesSupported = useAtomValue(silan.notesCapability(environmentId));
  const spacesSupported = useAtomValue(
    typeof silan.spacesCapability === "function"
      ? silan.spacesCapability(environmentId)
      : noCapability,
  );

  useEnvironmentQuery(silan.listAtom(environmentId));
  const silanEnvState = useAtomValue(silan.stateAtom(environmentId));
  const environmentWorks = useAtomValue(silan.environmentWorksAtom(environmentId));
  const syncedPendingCredentialRequests = useAtomValue(
    typeof silan.pendingCredentialRequestsAtom === "function"
      ? silan.pendingCredentialRequestsAtom(environmentId)
      : emptyCredentialRequestsAtom,
  );
  const credentialsResult = useAtomValue(
    typeof silan.credentialsAtom === "function"
      ? silan.credentialsAtom(environmentId)
      : emptyCredentialsAtom,
  );
  const credentials = AsyncResult.isSuccess(credentialsResult)
    ? credentialsResult.value.credentials
    : [];

  const mountableProjectsQuery = useEnvironmentQuery(
    spacesSupported && typeof silan.mountableProjectsAtom === "function"
      ? silan.mountableProjectsAtom(environmentId, null)
      : null,
  );
  const ownerWorksQuery = useEnvironmentQuery(
    silanOwnerWorkQueryAtom({ environmentId, input: { environmentId } }),
  );
  const memoryEntriesQuery = useEnvironmentQuery(
    memorySupported
      ? silanMemoryEntriesQueryAtom({
          environmentId,
          input: {
            environmentId,
            filterKey: "inbox:waiting",
            params: { statuses: ["candidate"], limit: 1 },
          },
        })
      : null,
  );
  const notesQuery = useEnvironmentQuery(
    notesSupported
      ? silan.notes.list({ environmentId, input: { lifecycle: "active", limit: 32 } })
      : null,
  );

  const botWorkspace = useSilanBotWorkspace(environmentId);
  const { spaces, spacesById } = useSilanSpaces(environmentId);

  const decideBotRequest = useAtomCommand(silanBots.decideBotRequest, { reportFailure: false });
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const approveWork = useAtomCommand(silan.approveWork, { reportFailure: false });
  const revokeWork = useAtomCommand(silan.revokeWork, { reportFailure: false });
  const acceptWork = useAtomCommand(silan.acceptWork, { reportFailure: false });
  const rejectWork = useAtomCommand(silan.rejectWork, { reportFailure: false });

  const [busyCardKey, setBusyCardKey] = useState<string | null>(null);
  const [selectedCardKey, setSelectedCardKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [activePanelProjectId, setActivePanelProjectId] = useState<ProjectId | null>(null);
  const [now] = useState(() => new Date());
  const mainRef = useRef<HTMLElement | null>(null);
  const cardElementsRef = useRef<Map<string, HTMLElement>>(new Map());

  const hostRef = silanInboxPanelRef(environmentId);
  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, hostRef),
  );

  const mergedWorks = (() => {
    const fromOwner = ownerWorksQuery.data?.works ?? [];
    if (fromOwner.length === 0) return environmentWorks;
    if (environmentWorks.length === 0) return fromOwner;
    const seen = new Set(fromOwner.map((work) => work.id));
    return [...fromOwner, ...environmentWorks.filter((work) => !seen.has(work.id))];
  })();

  const pendingCredentialRequests =
    syncedPendingCredentialRequests.length > 0
      ? syncedPendingCredentialRequests
      : silanEnvState.credentialRequests !== undefined
        ? selectPendingSilanCredentialRequests(silanEnvState)
        : [];

  const mountableProjects = mountableProjectsQuery.data?.projects ?? [];
  const resolvePanelProject = (projectId: ProjectId | null) => {
    if (projectId !== null) {
      const fromMountable = mountableProjects.find((p) => p.projectId === projectId);
      if (fromMountable) {
        return {
          id: fromMountable.projectId,
          title: fromMountable.title,
          workspaceRoot: fromMountable.workspaceRoot,
        };
      }
      for (const space of spaces) {
        const mount = space.mounts.find((m) => m.projectId === projectId);
        if (mount && mount.workspaceRoot) {
          return {
            id: mount.projectId,
            title: mount.label ?? mount.repoTitle ?? mount.projectId,
            workspaceRoot: mount.workspaceRoot,
          };
        }
      }
    }
    const firstMountable = mountableProjects[0];
    if (firstMountable) {
      return {
        id: firstMountable.projectId,
        title: firstMountable.title,
        workspaceRoot: firstMountable.workspaceRoot,
      };
    }
    for (const space of spaces) {
      const firstMount = space.mounts.find((m) => Boolean(m.workspaceRoot));
      if (firstMount && firstMount.workspaceRoot) {
        return {
          id: firstMount.projectId,
          title: firstMount.label ?? firstMount.repoTitle ?? firstMount.projectId,
          workspaceRoot: firstMount.workspaceRoot,
        };
      }
    }
    return null;
  };
  const panelProject = resolvePanelProject(activePanelProjectId);

  const spaceFilter = parseSilanInboxSpaceFilter(search.space);
  const roster = botWorkspace.roster;

  const view = projectSilanInboxView({
    now,
    bots: roster?.bots,
    botDecisions: roster?.pendingDecisions,
    threadAssignments: roster?.threadAssignments,
    groups: roster?.groups,
    works: mergedWorks,
    credentialRequests: pendingCredentialRequests,
    spaces,
    conversations: silanEnvState.conversations,
    notes: notesQuery.data?.pages,
    memoryEntries: memoryEntriesQuery.data?.entries,
    waitingMemoryCount: memoryEntriesQuery.data?.stats?.waitingCount,
    spaceFilter,
  });

  const remoteEnvironments = environments
    .filter((env) => env.environmentId !== environmentId)
    .map((env) => ({ environmentId: env.environmentId, label: env.label }));

  const setSpaceFilter = (nextSpace: string) => {
    void navigate({
      to: "/inbox",
      replace: true,
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        ...(nextSpace && nextSpace !== "all" ? { space: nextSpace } : {}),
      },
    });
  };

  const openConversation = (conversationId: SilanConversationId) => {
    rememberSilanRouteSelection({
      explicitEnvironmentId,
      resolvedEnvironmentId: environmentId,
      conversationId,
    });
    void navigate({
      to: "/silan",
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        conversationId,
      },
    });
  };

  const executeMutation = async (cardKey: string, mutation: SilanInboxActionMutation) => {
    if (busyCardKey !== null) return;

    if (mutation.kind === "openProposalEditor") {
      void navigate({
        to: "/bots",
        search: {
          ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
          proposalBotId: mutation.botId,
        },
      });
      return;
    }

    if (mutation.kind === "openConversation") {
      openConversation(mutation.conversationId);
      return;
    }

    if (mutation.kind === "openGroup") {
      void navigate({
        to: "/groups/$groupId",
        params: { groupId: mutation.groupId },
        search: explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId },
      });
      return;
    }

    if (mutation.kind === "openBot") {
      void navigate({
        to: "/bots/$botId",
        params: { botId: mutation.botId },
        search: explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId },
      });
      return;
    }

    if (mutation.kind === "openSpace") {
      void navigate({
        to: "/spaces/$spaceId",
        params: { spaceId: mutation.spaceId },
        search: explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId },
      });
      return;
    }

    setBusyCardKey(cardKey);
    setActionError(null);

    if (mutation.kind === "botDecision") {
      const res = await decideBotRequest({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          decisionId: mutation.decisionId,
          decision: mutation.decision,
          ...(mutation.reason ? { reason: mutation.reason } : {}),
        },
      });
      setBusyCardKey(null);
      const err = extractBotCommandErrorMessage(res, gt);
      if (err !== null) setActionError(err);
      return;
    }

    if (mutation.kind === "botProposal") {
      const res = await mutateBot({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          change: mutation.accept
            ? {
                action: "acceptProposal",
                botId: mutation.botId,
                expectedRevision: mutation.expectedRevision,
              }
            : {
                action: "rejectProposal",
                botId: mutation.botId,
                expectedRevision: mutation.expectedRevision,
              },
        },
      });
      setBusyCardKey(null);
      const err = extractBotCommandErrorMessage(res, gt);
      if (err !== null) setActionError(err);
      return;
    }

    const commandId = CommandId.make(randomUUID());
    const baseInput = {
      conversationId: mutation.conversationId,
      workId: mutation.workId,
      expectedRevision: mutation.expectedRevision,
      commandId,
    };
    const res =
      mutation.action === "approve"
        ? await approveWork({ environmentId, input: baseInput })
        : mutation.action === "revoke"
          ? await revokeWork({ environmentId, input: baseInput })
          : mutation.action === "accept"
            ? await acceptWork({
                environmentId,
                input: { ...baseInput, attempt: mutation.attempt ?? 1 },
              })
            : await rejectWork({
                environmentId,
                input: { ...baseInput, attempt: mutation.attempt ?? 1 },
              });
    setBusyCardKey(null);
    ownerWorksQuery.refresh();
    if (!AsyncResult.isSuccess(res)) {
      setActionError(gt("Could not update this item. Refresh and try again."));
    }
  };

  const selectedCard =
    selectedCardKey === null
      ? null
      : (view.visibleCards.find((card) => card.key === selectedCardKey) ?? null);
  const selectedShortcuts = selectedCard
    ? resolveSilanInboxCardShortcutButtons(selectedCard)
    : { primary: null, reject: null };

  const hasVisibleCards = view.visibleCards.length > 0;
  const handleInboxKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (rightPanelState.isOpen && event.key === "Escape") return;
    const targetNode = event.target instanceof Node ? event.target : null;
    const target =
      targetNode instanceof HTMLElement
        ? targetNode
        : targetNode !== null
          ? targetNode.parentElement
          : null;
    const mainElement = mainRef.current;
    if (
      target !== null &&
      target !== document.body &&
      target !== document.documentElement &&
      (!mainElement || !mainElement.contains(target))
    ) {
      return;
    }
    const onTextInput = Boolean(
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable ||
        target.closest(
          "[contenteditable='true'], [contenteditable=''], [role='dialog'], [role='menu'], [role='listbox']",
        )),
    );
    const onInteractiveChild = Boolean(
      target?.closest(
        "button, a[href], [role='button'], [role='link'], [role='tab'], [role='menuitem'], [role='checkbox'], [role='radio'], [role='switch'], summary",
      ),
    );
    const action = resolveSilanInboxKeyboardAction({
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      isComposing: event.isComposing,
      defaultPrevented: event.defaultPrevented,
      onTextInput,
      onInteractiveChild,
      hasSelectedCard: selectedCard !== null,
      canPrimary:
        busyCardKey === null &&
        selectedShortcuts.primary !== null &&
        !selectedCard?.work?.delegation?.result?.gitHandoff,
      canReject: busyCardKey === null && selectedShortcuts.reject !== null,
      cardCount: view.visibleCards.length,
    });
    if (action === null) return;

    if (action === "selectNext" || action === "selectPrev") {
      event.preventDefault();
      const nextKey = stepSilanInboxSelection(
        view.visibleCards.map((card) => card.key),
        selectedCard?.key ?? null,
        action === "selectNext" ? "next" : "prev",
      );
      setSelectedCardKey(nextKey);
      if (nextKey !== null) {
        const element = cardElementsRef.current.get(nextKey);
        element?.focus({ preventScroll: true });
        element?.scrollIntoView({ block: "nearest" });
      }
      return;
    }

    if (action === "clearSelection") {
      event.preventDefault();
      const previousKey = selectedCard?.key ?? null;
      setSelectedCardKey(null);
      if (previousKey !== null) {
        const element = cardElementsRef.current.get(previousKey);
        if (element && document.activeElement === element) element.blur();
      }
      return;
    }

    if (action === "primary" && selectedCard && selectedShortcuts.primary) {
      event.preventDefault();
      void executeMutation(selectedCard.key, selectedShortcuts.primary.mutation);
      return;
    }

    if (action === "reject" && selectedCard && selectedShortcuts.reject) {
      event.preventDefault();
      void executeMutation(selectedCard.key, selectedShortcuts.reject.mutation);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Attaches a window keydown listener for J/K/arrow selection, Esc clear, and Enter/D/Backspace decisions while cards are visible.
  useEffect(() => {
    if (!hasVisibleCards) return;
    window.addEventListener("keydown", handleInboxKeyDown);
    return () => window.removeEventListener("keydown", handleInboxKeyDown);
  }, [hasVisibleCards]);

  const handleOpenSourceLink = (sourceLink: SilanInboxSourceLink) => {
    switch (sourceLink.kind) {
      case "conversation":
        openConversation(sourceLink.conversationId);
        return;
      case "note":
        void openSilanNote(navigate, {
          environmentId,
          explicitEnvironmentId,
          pageId: sourceLink.pageId,
        });
        return;
      case "group":
        void navigate({
          to: "/groups/$groupId",
          params: { groupId: sourceLink.groupId },
          search:
            explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId },
        });
        return;
      case "bot":
        void navigate({
          to: "/bots/$botId",
          params: { botId: sourceLink.botId },
          search:
            explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId },
        });
        return;
      case "space":
        void navigate({
          to: "/spaces/$spaceId",
          params: { spaceId: sourceLink.spaceId },
          search:
            explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId },
        });
        return;
      case "workDiff":
        if (sourceLink.projectId) setActivePanelProjectId(sourceLink.projectId);
        useRightPanelStore.getState().openSilanWork(hostRef, {
          workKey: `work:${sourceLink.workId}`,
          workId: sourceLink.workId,
          conversationId: sourceLink.conversationId,
          ...(sourceLink.threadId ? { threadId: sourceLink.threadId } : {}),
          ...(sourceLink.botId ? { botId: sourceLink.botId } : {}),
          ...(sourceLink.avatarSeed ? { avatarSeed: sourceLink.avatarSeed } : {}),
          title: sourceLink.title,
          subtab: "diff",
        });
        return;
    }
  };

  const mastheadSentence = (() => {
    if (view.activeSpaceTitle) {
      return gt(
        "Filtered to this space: decisions made here sync immediately with Now in the sidebar.",
      );
    }
    if (view.topUrgentCard) {
      const actorLabel =
        view.topUrgentCard.actor.kind === "bot" ? view.topUrgentCard.actor.name : "Silan";
      if (view.topUrgentCard.space) {
        return gt(
          "Most urgent: approval in “{space}”, where {actor} is paused waiting on your decision; remaining proposals, questions, and reviews can be handled by space.",
          { space: view.topUrgentCard.space.title, actor: actorLabel },
        );
      }
      return gt(
        "Most urgent: {actor} is paused on an approval waiting for your decision; remaining proposals, questions, and reviews follow below.",
        { actor: actorLabel },
      );
    }
    return gt(
      "Proposals, questions, and finished work across your spaces, ordered for review in one place.",
    );
  })();

  const workDiffSource = view.visibleCards.find(
    (card) => card.sourceLink?.kind === "workDiff",
  )?.sourceLink;

  return (
    <>
      <SidebarInset
        ref={mainRef}
        role="main"
        aria-label={gt("Pending", { $context: "silan inbox page main label" })}
        className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
      >
        <WorkspacePageHeader
          electron={isElectron}
          className="justify-between border-b border-border min-[960px]:hidden"
        >
          <span className="min-w-0 truncate text-sm font-medium text-foreground">
            {gt("Pending", { $context: "silan inbox page title" })}
          </span>
        </WorkspacePageHeader>

        <ScrollArea className="min-h-0 flex-1">
          <div className="flex min-h-full flex-col px-5 py-6 sm:px-9 sm:pt-7 sm:pb-6">
            <div data-silan-inb-lane="" className="min-h-full flex-1">
              {rightPanelState.isOpen ? (
                <div className="flex justify-end">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Toggle
                          size="sm"
                          variant="ghost"
                          pressed={rightPanelState.isOpen}
                          onPressedChange={() =>
                            useRightPanelStore.getState().toggleVisibility(hostRef)
                          }
                          aria-label={gt("Toggle side panel")}
                        >
                          <PanelRightIcon className="size-4" />
                        </Toggle>
                      }
                    />
                    <TooltipPopup side="bottom">{gt("Toggle side panel")}</TooltipPopup>
                  </Tooltip>
                </div>
              ) : null}

              {view.totalUnfilteredCount === 0 ? (
                <SilanInboxCalmEmptyState
                  completedTodayCount={view.completedTodayCount}
                  onOpenCompletedToday={() =>
                    void navigate({
                      to: "/her",
                      search: {
                        ...(explicitEnvironmentId === undefined
                          ? {}
                          : { environmentId: explicitEnvironmentId }),
                        tab: "done",
                      },
                    })
                  }
                  onOpenDecidedForYou={() =>
                    void navigate({
                      to: "/her",
                      search: {
                        ...(explicitEnvironmentId === undefined
                          ? {}
                          : { environmentId: explicitEnvironmentId }),
                        tab: "decided",
                      },
                    })
                  }
                />
              ) : (
                <>
                  <header className="flex flex-wrap items-end justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <h1 data-silan-inb-h1="">
                        {view.activeSpaceTitle
                          ? gt("{space} · {count} pending", {
                              space: view.activeSpaceTitle,
                              count: view.stats.totalCount,
                            })
                          : gt("{count, plural, one {# pending item} other {# pending items}}", {
                              count: view.stats.totalCount,
                            })}
                      </h1>
                      <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                        {mastheadSentence}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-end gap-4.5">
                      <div className="text-right">
                        <b
                          data-silan-inb-stat-num={
                            view.stats.urgentApprovalCount > 0 ? "urgent" : ""
                          }
                        >
                          {view.stats.urgentApprovalCount}
                        </b>
                        <span className="text-2xs text-muted-foreground">
                          {gt("Urgent approvals")}
                        </span>
                      </div>
                      <div className="text-right">
                        <b data-silan-inb-stat-num="">{view.stats.proposalAndAskCount}</b>
                        <span className="text-2xs text-muted-foreground">
                          {gt("Proposals / Questions")}
                        </span>
                      </div>
                      <div className="text-right">
                        <b data-silan-inb-stat-num="">{view.stats.acceptanceCount}</b>
                        <span className="text-2xs text-muted-foreground">{gt("To accept")}</span>
                      </div>
                    </div>
                  </header>

                  <div
                    role="tablist"
                    aria-label={gt("Filter by space")}
                    className="flex flex-wrap items-center gap-1.5 border-b border-border pb-3"
                  >
                    {view.spaceChips.map((chip) => {
                      const active =
                        (chip.kind === "all" && spaceFilter.kind === "all") ||
                        (chip.kind === "other" && spaceFilter.kind === "other") ||
                        (chip.kind === "space" &&
                          spaceFilter.kind === "space" &&
                          spaceFilter.spaceId === chip.spaceId);
                      const label =
                        chip.kind === "all"
                          ? gt("All", { $context: "silan inbox space filter" })
                          : chip.kind === "other"
                            ? gt("Other", { $context: "silan inbox space filter" })
                            : (chip.title ?? "");

                      return (
                        <button
                          key={chip.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          data-silan-inb-spf-chip=""
                          data-active={active ? "" : undefined}
                          className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                          onClick={() => setSpaceFilter(chip.filterValue)}
                        >
                          <span className="max-w-44 truncate">{label}</span>
                          <span data-silan-mono="" className="text-2xs opacity-80">
                            {chip.count}
                          </span>
                        </button>
                      );
                    })}
                    <span className="ms-auto text-xs text-muted-foreground">
                      {gt("Sorted by urgency")}
                    </span>
                  </div>

                  {actionError ? (
                    <p role="alert" className="text-xs text-destructive">
                      {actionError}
                    </p>
                  ) : null}

                  {view.visibleCards.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-border px-6 py-10 text-center text-sm text-muted-foreground">
                      <p>{gt("No items waiting in this space.")}</p>
                      <button
                        type="button"
                        data-silan-inb-txt-btn=""
                        className="mt-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                        onClick={() => setSpaceFilter("all")}
                      >
                        {gt("Show all spaces")}
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2.75" data-testid="silan-inbox-list">
                      {view.visibleCards.map((card) => (
                        <SilanInboxCardItem
                          key={card.key}
                          environmentId={environmentId}
                          card={card}
                          busy={busyCardKey === card.key}
                          isSelected={selectedCard?.key === card.key}
                          nowMs={now.getTime()}
                          timestampFormat={timestampFormat}
                          credentials={credentials}
                          spacesById={spacesById}
                          onRegisterNode={(node) => {
                            if (node) cardElementsRef.current.set(card.key, node);
                            else cardElementsRef.current.delete(card.key);
                          }}
                          onSelect={() => setSelectedCardKey(card.key)}
                          onOpenSourceLink={handleOpenSourceLink}
                          onExecuteMutation={(cardKey, mutation) =>
                            void executeMutation(cardKey, mutation)
                          }
                          onWorkUpdated={() => ownerWorksQuery.refresh()}
                        />
                      ))}
                    </div>
                  )}
                </>
              )}

              <SilanInboxFooterStrip
                remoteEnvironments={remoteEnvironments}
                now={now}
                candidateGuessCount={view.candidateGuessCount}
                onSwitchEnvironment={(targetId) => {
                  rememberSilanRouteSelection({
                    explicitEnvironmentId: targetId,
                    resolvedEnvironmentId: targetId,
                    conversationId: undefined,
                  });
                  void navigate({
                    to: "/inbox",
                    search: { environmentId: targetId },
                  });
                }}
                onOpenMemory={() =>
                  void navigate({
                    to: "/her",
                    search:
                      explicitEnvironmentId === undefined
                        ? {}
                        : { environmentId: explicitEnvironmentId },
                  })
                }
              />
            </div>
          </div>
        </ScrollArea>
      </SidebarInset>

      <SilanRightPanelHost
        hostRef={hostRef}
        environmentId={environmentId}
        project={panelProject}
        onAddSilanWork={
          workDiffSource && workDiffSource.kind === "workDiff"
            ? () => handleOpenSourceLink(workDiffSource)
            : () => {}
        }
        silanWorkAvailable={Boolean(workDiffSource)}
      />
    </>
  );
}
