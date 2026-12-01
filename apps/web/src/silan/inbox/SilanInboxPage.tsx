// @effect-diagnostics globalDate:off -- Inbox relative day/time labels follow the user's device calendar.
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  SILAN_FLOWER_PATH,
  summarizeSilanEnvironmentFacts,
  resolveSilanSurfaceGate,
} from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId, type ProjectId } from "@t3tools/contracts";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, Code2Icon, FileTextIcon, PanelRightIcon } from "lucide-react";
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
import { useDelegatedUnderParent, useProjects, useVisibleThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { type TimestampFormat } from "@t3tools/contracts/settings";
import { formatDayAwareTimestamp, parseTimestampDate } from "../../timestampFormat";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  extractBotCommandErrorMessage,
  silanBots,
  useSilanBotWorkspace,
} from "../bots/botOperations";
import { SilanBotAvatar, SilanMonogramAvatar } from "../bots/SilanBotAvatar";
import { silanOwnerUnderstandingQueryAtom, silanOwnerWorkQueryAtom } from "../her/silanHerQueries";
import {
  rememberSilanRouteSelection,
  silanEnvironmentSelectionAtom,
} from "../shell/silanShellState";
import { recordSilanExpandToThread } from "../shell/silanThreadReturn";
import { SilanEmptyIllustration } from "../silanEmptyIllustration";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import {
  parseSilanInboxSpaceFilter,
  projectSilanInboxView,
  resolveSilanInboxCardShortcutButtons,
  resolveSilanInboxKeyboardAction,
  stepSilanInboxSelection,
  type SilanInboxActionMutation,
  type SilanInboxCard,
  type SilanInboxCardButton,
  type SilanInboxCategory,
  type SilanInboxSearch,
  type SilanInboxSourceLink,
} from "./silanInbox.logic";
import "./silanInbox.css";
import { openSilanNote } from "../shell/silanNavigation";

const noCapability = Atom.make(false);

function SilanInboxCalmFlower() {
  return (
    <svg
      viewBox="-1 -1 2 2"
      aria-hidden="true"
      data-silan-inb-calm-flower=""
      className="pointer-events-none absolute -right-13.5 -bottom-13.5 size-52.5 overflow-visible select-none"
    >
      <path d={SILAN_FLOWER_PATH} fill="currentColor" />
      <path
        d={SILAN_FLOWER_PATH}
        fill="none"
        stroke="var(--color-silan-ochre)"
        strokeWidth={1.1}
        vectorEffect="non-scaling-stroke"
        opacity={0.55}
        transform="translate(-0.04 -0.04)"
      />
    </svg>
  );
}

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
            ? gt("Needs-you items are not available on this computer.")
            : null;

  if (unavailableMessage !== null || environmentId === null) {
    return (
      <SidebarInset
        role="main"
        aria-label={gt("Needs you", { $context: "silan inbox page main label" })}
        className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
      >
        <WorkspacePageHeader electron={isElectron}>
          <h1 className="min-w-0 truncate text-sm font-medium">{gt("Needs you")}</h1>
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

function formatInboxCardTimestamp(
  isoDate: string,
  timestampFormat: TimestampFormat,
  nowMs: number,
  gt: ReturnType<typeof useGT>,
): string {
  const date = parseTimestampDate(isoDate);
  if (!date) return "";
  const nowDate = new Date(nowMs);
  const sameDay =
    date.getFullYear() === nowDate.getFullYear() &&
    date.getMonth() === nowDate.getMonth() &&
    date.getDate() === nowDate.getDate();
  if (sameDay) {
    const time = formatDayAwareTimestamp(isoDate, timestampFormat, nowMs);
    return nowMs - date.getTime() >= 15 * 60_000 ? gt("today at {time}", { time }) : time;
  }
  return formatDayAwareTimestamp(isoDate, timestampFormat, nowMs);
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
  const projects = useProjects();
  const allThreads = useVisibleThreadShells();
  const delegatedUnderParentKeys = useDelegatedUnderParent();

  const memorySupported = useAtomValue(silan.memoryCapability(environmentId));
  const understandingSupported = useAtomValue(silan.understandingCapability(environmentId));
  const notesSupported = useAtomValue(silan.notesCapability(environmentId));

  useEnvironmentQuery(silan.listAtom(environmentId));
  const silanEnvState = useAtomValue(silan.stateAtom(environmentId));
  const environmentWorks = useAtomValue(silan.environmentWorksAtom(environmentId));

  const ownerWorksQuery = useEnvironmentQuery(
    silanOwnerWorkQueryAtom({ environmentId, input: { environmentId } }),
  );
  const memoriesQuery = useEnvironmentQuery(
    memorySupported ? silan.memoryAtom(environmentId, null) : null,
  );
  const understandingsQuery = useEnvironmentQuery(
    understandingSupported
      ? silanOwnerUnderstandingQueryAtom({ environmentId, input: { environmentId } })
      : null,
  );
  const notesQuery = useEnvironmentQuery(
    notesSupported
      ? silan.notes.list({ environmentId, input: { lifecycle: "active", limit: 32 } })
      : null,
  );

  const botWorkspace = useSilanBotWorkspace(environmentId);
  const { spaces } = useSilanSpaces(environmentId);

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

  const envThreads = allThreads.filter((thread) => thread.environmentId === environmentId);
  const envProjects = projects.filter((project) => project.environmentId === environmentId);
  const panelProject =
    (activePanelProjectId
      ? envProjects.find((project) => project.id === activePanelProjectId)
      : undefined) ??
    envProjects[0] ??
    null;

  const spaceFilter = parseSilanInboxSpaceFilter(search.space);
  const roster = botWorkspace.roster;

  const view = projectSilanInboxView({
    now,
    bots: roster?.bots,
    botDecisions: roster?.pendingDecisions,
    threadAssignments: roster?.threadAssignments,
    groups: roster?.groups,
    works: mergedWorks,
    threads: envThreads,
    delegatedUnderParentKeys,
    spaces,
    conversations: silanEnvState.conversations,
    notes: notesQuery.data?.pages,
    memories: memoriesQuery.data?.entries,
    understandings: understandingsQuery.data?.entries,
    spaceFilter,
  });

  // Cross-machine pending count for footer strip
  const remoteMachineAttention = (() => {
    for (const env of environments) {
      if (env.environmentId === environmentId) continue;
      const summary = summarizeSilanEnvironmentFacts({
        now,
        threads: allThreads.filter((thread) => thread.environmentId === env.environmentId),
        delegatedUnderParentKeys,
      });
      const count = summary.waitingCount + summary.failedCount;
      if (count > 0) {
        return {
          environmentId: env.environmentId,
          label: env.label,
          count,
        };
      }
    }
    return null;
  })();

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

    if (mutation.kind === "openThread") {
      const threadRef = scopeThreadRef(environmentId, mutation.threadId);
      recordSilanExpandToThread({
        threadRef,
        origin: {
          kind: "inbox",
          explicitEnvironmentId,
          ...(search.space === undefined ? {} : { space: search.space }),
        },
        scrollEnvironmentId: environmentId,
      });
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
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
      if (err !== null) {
        setActionError(err);
      }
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
      if (err !== null) {
        setActionError(err);
      }
      return;
    }

    // `workDecision`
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
      canPrimary: busyCardKey === null && selectedShortcuts.primary !== null,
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
        if (element && document.activeElement === element) {
          element.blur();
        }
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
      case "thread": {
        const threadRef = scopeThreadRef(environmentId, sourceLink.threadId);
        recordSilanExpandToThread({
          threadRef,
          origin: {
            kind: "inbox",
            explicitEnvironmentId,
            ...(search.space === undefined ? {} : { space: search.space }),
          },
          scrollEnvironmentId: environmentId,
        });
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(threadRef),
        });
        return;
      }
      case "workDiff":
        if (sourceLink.projectId) {
          setActivePanelProjectId(sourceLink.projectId);
        }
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

  const renderKindLabel = (category: SilanInboxCategory): string => {
    switch (category) {
      case "approve":
        return gt("Delegation approval");
      case "propose":
        return gt("Bot proposal");
      case "ask":
        return gt("Bot question");
      case "accept":
        return gt("Acceptance");
    }
  };

  const renderActionButtonLabel = (btn: SilanInboxCardButton): string => {
    switch (btn.labelKind) {
      case "allow":
        return gt("Allow");
      case "allowDelete":
        return gt("Allow delete");
      case "deny":
        return gt("Deny", { $context: "silan inbox" });
      case "dismissProposal":
        return gt("Dismiss", { $context: "silan inbox" });
      case "editProposal":
        return gt("Edit details…");
      case "acceptProposal":
        return gt("Create and enable");
      case "customChoice":
        return btn.customLabel ?? gt("Confirm");
      case "confirmContinue":
        return gt("Confirm and continue");
      case "replyInTopic":
        return gt("Reply in topic");
      case "openThread":
        return gt("Open thread");
      case "keepOnBranch":
        return gt("Keep on branch");
      case "acceptMergeMain":
        return gt("Accept and merge to main");
      case "returnForChanges":
        return gt("Return for changes");
      case "acceptKeep":
        return gt("Accept and keep");
    }
  };

  const renderProposalDescription = (card: SilanInboxCard) => {
    const meta = card.proposalMeta;
    if (!meta) return card.description;
    const roleClause =
      meta.role === "reviewer" || meta.access === "readOnly"
        ? gt("strictly read-only review, no file edits")
        : meta.role === "lead"
          ? gt("space lead")
          : gt("isolated worktree read & write");
    return (
      <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span>{gt("Default runner")}</span>
        <span className="inline-flex items-center gap-1 text-foreground">
          <Code2Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span data-silan-mono="">
            {meta.runnerLabel} · {meta.model}
          </span>
        </span>
        {meta.targetSpaceTitle ? (
          <span>
            ·{" "}
            {gt("Suggested for space “{space}” ({role}).", {
              space: meta.targetSpaceTitle,
              role: roleClause,
            })}
          </span>
        ) : null}
      </span>
    );
  };

  const renderCardDescription = (card: SilanInboxCard) => {
    if (card.proposalMeta) {
      return <div data-silan-inb-card-desc="">{renderProposalDescription(card)}</div>;
    }
    if (!card.description && !card.branchChip) return null;
    return (
      <div data-silan-inb-card-desc="">
        {card.branchChip ? (
          <>
            <span>{gt("Branch")} </span>
            <span data-silan-mono="" className="text-foreground">
              {card.branchChip}
            </span>
            {card.description ? <span> · {card.description}</span> : null}
          </>
        ) : (
          card.description
        )}
      </div>
    );
  };

  const renderSourceLink = (sourceLink: SilanInboxSourceLink | null) => {
    if (!sourceLink) return null;
    if (sourceLink.kind === "workDiff") {
      return (
        <button
          type="button"
          data-silan-inb-txt-btn=""
          className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
          onClick={() => handleOpenSourceLink(sourceLink)}
        >
          <span>{gt("View diff in panel")}</span>
        </button>
      );
    }
    if (sourceLink.kind === "note") {
      return (
        <button
          type="button"
          data-silan-inb-txt-btn={sourceLink.style === "compareNote" ? "muted" : ""}
          className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
          onClick={() => handleOpenSourceLink(sourceLink)}
        >
          <span>
            {sourceLink.style === "compareNote"
              ? gt("View comparison note")
              : gt("Open in Notes", { $context: "silan inbox" })}
          </span>
          <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
        </button>
      );
    }
    if (sourceLink.kind === "conversation") {
      return (
        <button
          type="button"
          data-silan-inb-txt-btn="muted"
          className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
          onClick={() => handleOpenSourceLink(sourceLink)}
        >
          <span className="max-w-72 truncate">
            {sourceLink.relation === "fromTopic"
              ? gt("From “{topic}”", { topic: sourceLink.title })
              : gt("In “{topic}”", { topic: sourceLink.title })}
          </span>
          <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
        </button>
      );
    }
    if (sourceLink.kind === "group") {
      return (
        <button
          type="button"
          data-silan-inb-txt-btn="muted"
          className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
          onClick={() => handleOpenSourceLink(sourceLink)}
        >
          <span className="max-w-72 truncate">
            {gt("In group “{group}”", { group: sourceLink.title })}
          </span>
          <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
        </button>
      );
    }
    return (
      <button
        type="button"
        data-silan-inb-txt-btn="muted"
        className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
        onClick={() => handleOpenSourceLink(sourceLink)}
      >
        <span>{gt("Inspect in thread")}</span>
        <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
      </button>
    );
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
          "Most urgent: approval in “{space}”, where {actor} is paused waiting on your call; remaining proposals, questions, and acceptances can be wrapped up by space.",
          {
            space: view.topUrgentCard.space.title,
            actor: actorLabel,
          },
        );
      }
      return gt(
        "Most urgent: {actor} is paused on an approval waiting for your call; remaining proposals, questions, and acceptances follow below.",
        { actor: actorLabel },
      );
    }
    return gt(
      "Proposals, questions, and finished work across your spaces, ordered so you can wrap them up in one place.",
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
        aria-label={gt("Needs you", { $context: "silan inbox page main label" })}
        className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
      >
        <WorkspacePageHeader
          electron={isElectron}
          className="justify-between border-b border-border min-[960px]:hidden"
        >
          <span className="min-w-0 truncate text-sm font-medium text-foreground">
            {gt("Needs you")}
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
                <div data-silan-inb-calm="" data-testid="silan-inbox-calm-empty">
                  <SilanInboxCalmFlower />
                  <h1
                    data-silan-display=""
                    className="text-2xl font-medium tracking-tight text-foreground"
                  >
                    {gt("Nothing waiting on you")}
                  </h1>
                  <p className="max-w-110 text-sm leading-relaxed text-muted-foreground">
                    {view.completedTodayCount > 0
                      ? gt(
                          "All {count} items from today are wrapped up. When a new approval, proposal, or acceptance arrives, it will land here first and show up in Now on the left.",
                          { count: view.completedTodayCount },
                        )
                      : gt(
                          "Nothing needs your call right now. When a new approval, proposal, or acceptance arrives, it will land here first and show up in Now on the left.",
                        )}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-4">
                    <button
                      type="button"
                      data-silan-inb-txt-btn=""
                      className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                      onClick={() =>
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
                    >
                      {gt("See finished today")}
                    </button>
                    <button
                      type="button"
                      data-silan-inb-txt-btn="muted"
                      className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                      onClick={() =>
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
                    >
                      {gt("See what she decided for you")}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {/* Editorial Masthead */}
                  <header className="flex flex-wrap items-end justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <h1 data-silan-inb-h1="">
                        {view.activeSpaceTitle
                          ? gt("{space} · {count} waiting on you", {
                              space: view.activeSpaceTitle,
                              count: view.stats.totalCount,
                            })
                          : gt(
                              "{count, plural, one {# item waiting on you} other {# items waiting on you}}",
                              { count: view.stats.totalCount },
                            )}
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

                  {/* Space Filter Bar */}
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

                  {/* Filtered Empty State (when other spaces still have items) */}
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
                      {view.visibleCards.map((card) => {
                        const busy = busyCardKey === card.key;
                        const isSelected = selectedCard?.key === card.key;
                        const cardShortcuts = resolveSilanInboxCardShortcutButtons(card);

                        return (
                          <article
                            key={card.key}
                            ref={(node) => {
                              if (node) cardElementsRef.current.set(card.key, node);
                              else cardElementsRef.current.delete(card.key);
                            }}
                            tabIndex={-1}
                            data-silan-inb-card={card.urgent ? "urgent" : ""}
                            data-silan-inb-category={card.category}
                            data-selected={isSelected ? "" : undefined}
                            onClick={() => setSelectedCardKey(card.key)}
                          >
                            {/* 1. Card Top Bar */}
                            <div data-silan-inb-card-top="">
                              <span data-silan-inb-kind={card.category}>
                                {renderKindLabel(card.category)}
                              </span>

                              {card.actor.kind === "bot" ? (
                                <>
                                  <SilanBotAvatar
                                    seed={card.actor.avatarSeed}
                                    state={card.actor.ringState}
                                    size={18}
                                  />
                                  <span className="truncate font-medium text-foreground">
                                    {card.actor.isDraftProposal
                                      ? gt("{name} (draft)", { name: card.actor.name })
                                      : card.actor.name}
                                  </span>
                                </>
                              ) : (
                                <>
                                  <SilanMonogramAvatar size={18} />
                                  <span className="font-medium text-foreground">Silan</span>
                                </>
                              )}

                              {card.space ? (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span data-silan-inb-space-pill="">
                                    <SilanSpaceSeal
                                      space={{
                                        id: card.space.spaceId,
                                        title: card.space.title,
                                      }}
                                      state={card.space.sealState}
                                      size="2xs"
                                    />
                                    <span className="truncate">{card.space.title}</span>
                                  </span>
                                </>
                              ) : null}

                              {card.headerRightMeta.kind === "testSummary" ? (
                                <span
                                  data-silan-mono=""
                                  className="ms-auto shrink-0 text-2xs text-silan-ok"
                                >
                                  {card.headerRightMeta.diffSummary
                                    ? gt("{passed}/{total} passed · {diff}", {
                                        passed: card.headerRightMeta.passed,
                                        total: card.headerRightMeta.total,
                                        diff: card.headerRightMeta.diffSummary,
                                      })
                                    : gt("{passed}/{total} passed", {
                                        passed: card.headerRightMeta.passed,
                                        total: card.headerRightMeta.total,
                                      })}
                                </span>
                              ) : (
                                <span
                                  data-silan-mono=""
                                  className="ms-auto shrink-0 text-2xs text-muted-foreground"
                                >
                                  {formatInboxCardTimestamp(
                                    card.headerRightMeta.iso,
                                    timestampFormat,
                                    now.getTime(),
                                    gt,
                                  )}
                                </span>
                              )}
                            </div>

                            {/* 2. Card Body */}
                            <div data-silan-inb-card-body="">
                              <div data-silan-inb-card-title="">{card.title}</div>
                              {renderCardDescription(card)}
                              {card.fileChips.length > 0 ? (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {card.fileChips.map((filePath) => (
                                    <span key={filePath} data-silan-inb-fchip="">
                                      <FileTextIcon
                                        className="size-3 shrink-0"
                                        aria-hidden="true"
                                      />
                                      <span>{filePath}</span>
                                    </span>
                                  ))}
                                </div>
                              ) : null}
                            </div>

                            {/* 3. Card Footer */}
                            <div data-silan-inb-card-foot="">
                              {renderSourceLink(card.sourceLink)}
                              <span className="flex-1" />
                              {card.actions.map((actionBtn) => {
                                const label = renderActionButtonLabel(actionBtn);
                                const shortcutKeycap = !isSelected
                                  ? null
                                  : cardShortcuts.primary?.id === actionBtn.id
                                    ? "⏎"
                                    : cardShortcuts.reject?.id === actionBtn.id
                                      ? "D"
                                      : null;
                                if (actionBtn.tone === "mutedText") {
                                  return (
                                    <button
                                      key={actionBtn.id}
                                      type="button"
                                      disabled={busy}
                                      data-silan-inb-txt-btn="muted"
                                      className="me-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                                      onClick={() =>
                                        void executeMutation(card.key, actionBtn.mutation)
                                      }
                                    >
                                      <span>{label}</span>
                                      {shortcutKeycap ? (
                                        <span
                                          data-silan-mono=""
                                          className="ms-0.5 text-2xs opacity-80"
                                        >
                                          {shortcutKeycap}
                                        </span>
                                      ) : null}
                                    </button>
                                  );
                                }
                                return (
                                  <button
                                    key={actionBtn.id}
                                    type="button"
                                    disabled={busy}
                                    data-silan-inb-btn={actionBtn.tone}
                                    className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                                    onClick={() =>
                                      void executeMutation(card.key, actionBtn.mutation)
                                    }
                                  >
                                    <span>{label}</span>
                                    {shortcutKeycap ? (
                                      <span
                                        data-silan-mono=""
                                        className="ms-0.5 text-2xs opacity-80"
                                      >
                                        {shortcutKeycap}
                                      </span>
                                    ) : null}
                                  </button>
                                );
                              })}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </>
              )}

              {/* Cross-machine & Her Memory Footer Strip */}
              {remoteMachineAttention || view.candidateGuessCount > 0 ? (
                <footer
                  data-testid="silan-inbox-footer"
                  className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-border pt-2.5 text-xs text-muted-foreground"
                >
                  {remoteMachineAttention ? (
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className="inline-block size-1.75 shrink-0 rounded-full bg-silan-ochre"
                      />
                      <span>
                        {gt("Remote machine {machine} has {count} waiting", {
                          machine: remoteMachineAttention.label,
                          count: remoteMachineAttention.count,
                        })}
                      </span>
                      <button
                        type="button"
                        data-silan-inb-txt-btn=""
                        className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                        onClick={() => {
                          rememberSilanRouteSelection({
                            explicitEnvironmentId: remoteMachineAttention.environmentId,
                            resolvedEnvironmentId: remoteMachineAttention.environmentId,
                            conversationId: undefined,
                          });
                          void navigate({
                            to: "/inbox",
                            search: { environmentId: remoteMachineAttention.environmentId },
                          });
                        }}
                      >
                        <span>{gt("Switch over")}</span>
                        <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
                      </button>
                    </span>
                  ) : (
                    <span />
                  )}

                  {view.candidateGuessCount > 0 ? (
                    <span className="inline-flex flex-wrap items-center gap-1">
                      <span>
                        {gt(
                          "{count, plural, one {She also noticed # thing about you ·} other {She also noticed # things about you ·}}",
                          { count: view.candidateGuessCount },
                        )}
                      </span>
                      <button
                        type="button"
                        data-silan-inb-txt-btn=""
                        className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                        onClick={() =>
                          void navigate({
                            to: "/her",
                            search:
                              explicitEnvironmentId === undefined
                                ? {}
                                : { environmentId: explicitEnvironmentId },
                          })
                        }
                      >
                        {gt("Open What she remembers")}
                      </button>
                    </span>
                  ) : null}
                </footer>
              ) : null}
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
