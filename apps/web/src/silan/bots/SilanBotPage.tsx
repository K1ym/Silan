import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import type {
  SilanBotMembershipPatch,
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanBotSpaceMembershipPatch,
  SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { Link, useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import {
  EllipsisIcon,
  NotebookPenIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SidebarInset, useSidebarInsetBackground } from "../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { newMessageId, randomUUID } from "../../lib/utils";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { useProjects, useThreadShells, useThreadVisibleTurnItems } from "../../state/entities";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { silanEnvironmentSelectionAtom } from "../shell/silanShellState";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import { CreateBotDialog, KeepTemporaryBotDialog, formatBotSourceBadge } from "./BotFlows";
import {
  extractBotCommandErrorMessage,
  isBotProviderUnavailableFailure,
  silanBots,
  useSilanBotWorkspace,
} from "./botOperations";
import {
  clearBotDetailDialogSearch,
  isTemporaryBotSpaceLocked,
  resolveBotDetailDialogState,
  resolveBotDirectDispatchReadiness,
  resolveBotJoinedSpaces,
  resolveBotLaunchTarget,
  type BotDetailDialog,
  type BotDetailSearch,
  type BotDetailTab,
} from "./botState.logic";
import {
  BotDirectComposerFooter,
  BotMasthead,
  BotRemoveDialog,
  BotRenameDialog,
  BotTasksTab,
  resolveAssignmentSpaceAndMount,
} from "./detail/BotDetailSections";
import {
  BotDirectChatTab,
  BotDirectThreadMessagesView,
  NEW_THREAD_SENTINEL,
} from "./detail/BotDirectChatTab";
import { BotSkillsAndNotesTab } from "./detail/BotSkillsAndNotesTab";
import { BotSpacesAndPermissionsTab } from "./detail/BotSpacesAndPermissionsTab";
import {
  describeBotRunnerUnavailable,
  formatBotRunnerLabel,
  type BotRunnerUnavailableNotice,
} from "./SilanBotAvatar";
import { CreateGroupDialog } from "./SilanGroupPage";

const emptyProvidersAtom = Atom.make<ReadonlyArray<never>>([]);

function isThreadRunning(status: string): boolean {
  return (
    status === "preparing" || status === "queued" || status === "starting" || status === "running"
  );
}

function BotDirectThreadMessages({
  environmentId,
  threadId,
  bot,
  spaceTitle,
  mountLabel,
  branch,
  cwd,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly bot: SilanBotRosterEntry;
  readonly spaceTitle: string | null;
  readonly mountLabel: string | null;
  readonly branch: string | null;
  readonly cwd: string | undefined;
}) {
  const threadRef = scopeThreadRef(environmentId, threadId);
  const turnItems = useThreadVisibleTurnItems(threadRef);
  return (
    <BotDirectThreadMessagesView
      environmentId={environmentId}
      threadId={threadId}
      turnItems={turnItems}
      bot={bot}
      spaceTitle={spaceTitle}
      mountLabel={mountLabel}
      branch={branch}
      cwd={cwd}
    />
  );
}

export function SilanBotPage({
  botId,
  search,
}: {
  readonly botId: string;
  readonly search: BotDetailSearch;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const workspace = useSilanBotWorkspace(environmentId);
  const spacesQuery = useSilanSpaces(environmentId);
  const spaces = spacesQuery.spaces;
  const rawProviders = useAtomValue(
    environmentId === null ? emptyProvidersAtom : providersIgnoringCheckedAtAtom(environmentId),
  );
  const providerEntries = deriveProviderInstanceEntries(rawProviders);
  const allProjects = useProjects();
  const threadShells = useThreadShells(environmentId !== null);

  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const setSpaceGovernance = useAtomCommand(silanBots.setSpaceGovernance, {
    reportFailure: false,
  });
  const launchBotThread = useAtomCommand(silanBots.launchBotThread, { reportFailure: false });
  const stopBot = useAtomCommand(silanBots.stopBot, { reportFailure: false });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });

  const activeTab: BotDetailTab = search.tab ?? "chat";
  const [selectedThreadKey, setSelectedThreadKey] = useState<string>("");
  const [preferredSpaceId, setPreferredSpaceId] = useState<SilanSpaceId | null>(null);
  const [composerText, setComposerText] = useState<string>("");
  const [composerError, setComposerError] = useState<string | null>(null);
  const [sending, setSending] = useState<boolean>(false);
  const [updatingRunner, setUpdatingRunner] = useState<boolean>(false);
  const [runnerNotice, setRunnerNotice] = useState<string | null>(null);
  const [runnerUnavailableError, setRunnerUnavailableError] =
    useState<BotRunnerUnavailableNotice | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [groupDialogOpen, setGroupDialogOpen] = useState<boolean>(false);
  const [localDialog, setLocalDialog] = useState<BotDetailDialog | null>(null);
  const [removeDialogOpen, setRemoveDialogOpen] = useState<boolean>(false);
  const [removingBot, setRemovingBot] = useState<boolean>(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [customizeProposalOpen, setCustomizeProposalOpen] = useState<boolean>(false);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  // Kept alive behind Settings: URL-driven dialogs must not portal over it.
  const { background } = useSidebarInsetBackground();
  const activeDialog = background ? null : resolveBotDetailDialogState(search, localDialog);
  const keepDialogOpen = activeDialog === "keep";
  const renameDialogOpen = activeDialog === "rename";

  const handleDetailDialogOpenChange = (target: BotDetailDialog, nextOpen: boolean) => {
    setLocalDialog((prev) => (nextOpen ? target : prev === target ? null : prev));
    if (!nextOpen && search.dialog === target) {
      void navigate({
        to: "/bots/$botId",
        params: { botId },
        search: clearBotDetailDialogSearch(search),
        replace: true,
      });
    }
  };

  if (selection.status === "select-environment" || environmentId === null) {
    return (
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <WorkspacePageHeader electron={isElectron}>
          <h1 data-silan-display="" className="text-sm font-medium">
            {gt("Bot")}
          </h1>
        </WorkspacePageHeader>
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              {selection.status === "select-environment"
                ? gt("Choose a connected computer for Silan.")
                : selection.status === "loading"
                  ? gt("Connecting to Silan…")
                  : gt("No computer connected", { $context: "silan unconnected capsule" })}
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      </SidebarInset>
    );
  }

  const roster = workspace.roster;
  const bot = roster?.bots.find((candidate) => candidate.id === botId) ?? null;

  if (workspace.isPending && bot === null) {
    return (
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <WorkspacePageHeader electron={isElectron}>
          <h1 data-silan-display="" className="text-sm font-medium">
            {gt("Loading Bot…")}
          </h1>
        </WorkspacePageHeader>
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>{gt("Loading Bot…")}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </SidebarInset>
    );
  }

  if (!bot) {
    return (
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <WorkspacePageHeader electron={isElectron}>
          <h1 data-silan-display="" className="text-sm font-medium">
            {gt("Bot not found")}
          </h1>
        </WorkspacePageHeader>
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>{gt("This Bot could not be found or has been archived.")}</EmptyTitle>
          </EmptyHeader>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void navigate({ to: "/bots", search: { environmentId } })}
          >
            {gt("Back to Bots")}
          </Button>
        </Empty>
      </SidebarInset>
    );
  }

  const botsById = new Map((roster?.bots ?? []).map((item) => [item.id, item] as const));
  const categories = roster?.categories ?? [];
  const groupsById = new Map((roster?.groups ?? []).map((item) => [item.id, item] as const));
  const envProjects = allProjects.filter((p) => p.environmentId === environmentId);
  const projectNamesById = new Map(envProjects.map((p) => [p.id, p.title] as const));

  const joinedSpaces = resolveBotJoinedSpaces(bot, spaces);
  const joinedSpaceIds = new Set(joinedSpaces.map((s) => s.spaceId));
  const unjoinedSpaces = spaces.filter((s) => !joinedSpaceIds.has(s.id));
  const spaceLocked = isTemporaryBotSpaceLocked(bot);
  const mountedJoinedSpaces = joinedSpaces.filter((s) => !s.isPureResearch);

  const launchTarget = resolveBotLaunchTarget({
    bot,
    spaces,
    preferredSpaceId,
    fallbackProjectId: envProjects[0]?.id ?? null,
  });

  const shellsByThreadId = new Map<ThreadId, (typeof threadShells)[number]>();
  for (const shell of threadShells) {
    if (shell.environmentId === environmentId) {
      shellsByThreadId.set(shell.id, shell);
    }
  }

  const botAssignments: ReadonlyArray<SilanBotThreadAssignment> = (roster?.threadAssignments ?? [])
    .filter((assignment) => assignment.botId === bot.id)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));

  const directAssignments = botAssignments.filter((assignment) => assignment.groupId === null);
  const activeAssignments = botAssignments.filter((assignment) => {
    const shell = shellsByThreadId.get(assignment.threadId);
    if (shell?.latestRun && isThreadRunning(shell.latestRun.status)) return true;
    return (
      (bot.activity.state === "thinking" ||
        bot.activity.state === "working" ||
        bot.activity.state === "needsYou") &&
      bot.activity.threadId === assignment.threadId
    );
  });
  const recentAssignments = botAssignments.filter(
    (assignment) => !activeAssignments.some((active) => active.threadId === assignment.threadId),
  );

  const botDecisions = (roster?.pendingDecisions ?? []).filter(
    (decision) => decision.botId === bot.id && decision.verdict === "pendingUser",
  );

  const defaultDirectThreadId = directAssignments[0]?.threadId ?? NEW_THREAD_SENTINEL;
  const effectiveThreadKey =
    selectedThreadKey &&
    (selectedThreadKey === NEW_THREAD_SENTINEL ||
      directAssignments.some((a) => a.threadId === selectedThreadKey))
      ? selectedThreadKey
      : defaultDirectThreadId;

  const activeDirectAssignment =
    effectiveThreadKey === NEW_THREAD_SENTINEL
      ? null
      : (directAssignments.find((a) => a.threadId === effectiveThreadKey) ?? null);

  const dispatchReadiness = resolveBotDirectDispatchReadiness({
    hasActiveDirectAssignment: activeDirectAssignment !== null,
    launchTarget,
  });

  const setTab = (nextTab: BotDetailTab) => {
    void navigate({
      to: "/bots/$botId",
      params: { botId: bot.id },
      search: { environmentId, tab: nextTab },
      replace: true,
    });
  };

  const handleQuickJoinSpace = async (spaceId: SilanSpaceId) => {
    setPageError(null);
    const res = await setSpaceGovernance({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        spaceId,
        memberships: [
          {
            operation: "upsert",
            botId: bot.id,
            role: "member",
            access: "workspaceWrite",
          },
        ],
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setPageError(err);
  };

  const handleUpdateRunner = async (nextRunner: SilanBotRunner) => {
    if (updatingRunner) return;
    if (
      nextRunner.instanceId === bot.defaultRunner.instanceId &&
      nextRunner.model === bot.defaultRunner.model
    ) {
      return;
    }
    setUpdatingRunner(true);
    setPageError(null);
    setRunnerNotice(null);
    setRunnerUnavailableError(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          botId: bot.id,
          expectedRevision: bot.revision,
          defaultRunner: nextRunner,
        },
      },
    });
    setUpdatingRunner(false);
    if (isBotProviderUnavailableFailure(res)) {
      setRunnerUnavailableError(describeBotRunnerUnavailable(nextRunner, providerEntries, gt));
      return;
    }
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setPageError(err);
      return;
    }
    const { fullLabel } = formatBotRunnerLabel(nextRunner, providerEntries);
    setRunnerNotice(
      gt("Switched to {runner}. Running tasks will finish this turn before switching.", {
        runner: fullLabel,
      }),
    );
  };

  const handlePauseBot = async () => {
    setPageError(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "pause",
          botId: bot.id,
          expectedRevision: bot.revision,
        },
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setPageError(err);
  };

  const handleResumeBot = async () => {
    setPageError(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "resume",
          botId: bot.id,
          expectedRevision: bot.revision,
        },
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setPageError(err);
  };

  const handleStopRunningWork = async () => {
    setPageError(null);
    const res = await stopBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        botId: bot.id,
        hold: false,
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setPageError(err);
  };

  const handleAcceptProposal = async () => {
    setPageError(null);
    const spacePatches: ReadonlyArray<SilanBotSpaceMembershipPatch> = (
      bot.proposal?.suggestedSpaceMemberships ?? []
    ).map((m) => ({
      spaceId: m.spaceId,
      role: m.role,
      access: m.access,
      maxHelpers: m.maxHelpers,
    }));
    const legacyPatches: ReadonlyArray<SilanBotMembershipPatch> = (
      bot.proposal?.suggestedMemberships ?? []
    ).map((m) => ({
      projectId: m.projectId,
      role: m.role,
      access: m.access,
      maxHelpers: m.maxHelpers,
    }));
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "acceptProposal",
          botId: bot.id,
          expectedRevision: bot.revision,
          ...(spacePatches.length > 0 ? { spaceMemberships: spacePatches } : {}),
          ...(spacePatches.length === 0 && legacyPatches.length > 0
            ? { memberships: legacyPatches }
            : {}),
        },
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setPageError(err);
  };

  const handleRejectProposal = async () => {
    setPageError(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "rejectProposal",
          botId: bot.id,
          expectedRevision: bot.revision,
        },
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setPageError(err);
      return;
    }
    void navigate({ to: "/bots", search: { environmentId } });
  };

  const handleRenameSubmit = async (
    nextName: string,
    nextSummary: string,
  ): Promise<string | null> => {
    if (nextName.trim().length === 0) return null;
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          botId: bot.id,
          expectedRevision: bot.revision,
          name: nextName.trim(),
          ...(nextSummary.trim().length > 0 ? { summary: nextSummary.trim() } : {}),
        },
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      return err;
    }
    handleDetailDialogOpenChange("rename", false);
    return null;
  };

  const handleArchiveBot = async () => {
    if (removingBot) return;
    setRemovingBot(true);
    setRemoveError(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "archive",
          botId: bot.id,
          expectedRevision: bot.revision,
        },
      },
    });
    setRemovingBot(false);
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setRemoveError(err);
      return;
    }
    setRemoveDialogOpen(false);
    void navigate({ to: "/bots", search: { environmentId } });
  };

  const handleSendDirectMessage = async () => {
    const trimmed = composerText.trim();
    if (!trimmed || sending) return;

    setSending(true);
    setComposerError(null);

    if (activeDirectAssignment) {
      const turnRes = await startThreadTurn({
        environmentId,
        input: {
          threadId: activeDirectAssignment.threadId,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: trimmed,
            attachments: [],
          },
          runtimeMode:
            activeDirectAssignment.effectiveAccess === "readOnly"
              ? "approval-required"
              : "auto-accept-edits",
          interactionMode: "default",
        },
      });
      setSending(false);
      const err = extractBotCommandErrorMessage(turnRes, gt);
      if (err !== null) {
        setComposerError(err);
        return;
      }
      setComposerText("");
      return;
    }

    if (launchTarget.kind === "pureResearchOnly") {
      setSending(false);
      setComposerError(
        gt(
          '"{space}" has no mount yet. Add a mount to assign direct tasks here, or chat together with Silan in the space.',
          { space: launchTarget.spaceTitle },
        ),
      );
      return;
    }

    if (launchTarget.kind === "none") {
      setSending(false);
      setComposerError(gt("Add this Bot to a space with a mount before assigning a direct task."));
      return;
    }

    const res = await launchBotThread({
      environmentId,
      input:
        launchTarget.kind === "spaceMount"
          ? {
              commandId: SilanCommandId.make(randomUUID()),
              botId: bot.id,
              spaceId: launchTarget.spaceId,
              mountId: launchTarget.mountId,
              projectId: launchTarget.projectId,
              title: trimmed.slice(0, 72),
              initialMessage: trimmed,
              ...(launchTarget.alreadyMember ? {} : { autoJoinRole: "member" }),
            }
          : {
              commandId: SilanCommandId.make(randomUUID()),
              botId: bot.id,
              projectId: launchTarget.projectId,
              title: trimmed.slice(0, 72),
              initialMessage: trimmed,
              autoJoinRole: "member",
            },
    });
    setSending(false);
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setComposerError(err);
      return;
    }
    if (AsyncResult.isSuccess(res)) {
      setSelectedThreadKey(res.value.threadId);
    }
    setComposerText("");
  };

  const categoryName = categories.find((c) => c.id === bot.categoryId)?.name ?? null;
  const sourceBadge = formatBotSourceBadge(bot, gt);
  const combinedSourcePill = categoryName ? `${sourceBadge} · ${categoryName}` : sourceBadge;
  const reportsToLabel =
    bot.reportsTo.kind === "silan" ? "Silan" : (botsById.get(bot.reportsTo.botId)?.name ?? "Silan");
  const isPausedOrHeld = bot.holds.length > 0 || bot.lifecycle === "paused";
  const isActivelyRunning = bot.activity.state === "thinking" || bot.activity.state === "working";
  const tasksBadgeCount =
    activeAssignments.length > 0 ? activeAssignments.length : botAssignments.length;

  const activeDirectSpaceMeta = activeDirectAssignment
    ? resolveAssignmentSpaceAndMount(activeDirectAssignment, spaces, projectNamesById)
    : null;

  return (
    <SidebarInset
      role="main"
      data-testid="silan-bot-profile-page"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron}>
        <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
            <Link
              to="/bots"
              search={{ environmentId }}
              className="hover:text-foreground hover:underline"
            >
              {gt("Bot")}
            </Link>
            <span className="opacity-60">/</span>
            <span className="truncate font-medium text-foreground">{bot.name}</span>
          </div>
          {bot.lifecycle !== "proposed" ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt("More Bot actions")}
                  />
                }
              >
                <EllipsisIcon className="size-4" />
              </MenuTrigger>
              <MenuPopup align="end">
                {isPausedOrHeld ? (
                  <MenuItem onClick={() => void handleResumeBot()}>
                    <PlayIcon className="size-4" />
                    {gt("Resume", { $context: "silan bot delegation" })}
                  </MenuItem>
                ) : (
                  <MenuItem onClick={() => void handlePauseBot()}>
                    <PauseIcon className="size-4" />
                    {gt("Pause", { $context: "silan bot delegation" })}
                  </MenuItem>
                )}
                {bot.tenancy === "temporary" ? (
                  <MenuItem onClick={() => handleDetailDialogOpenChange("keep", true)}>
                    <PlusIcon className="size-4" />
                    {gt("Keep as permanent…")}
                  </MenuItem>
                ) : null}
                <MenuItem onClick={() => handleDetailDialogOpenChange("rename", true)}>
                  <NotebookPenIcon className="size-4" />
                  {gt("Rename…")}
                </MenuItem>
                <MenuSeparator />
                <MenuItem variant="destructive" onClick={() => setRemoveDialogOpen(true)}>
                  <Trash2Icon className="size-4" />
                  {gt("Remove Bot…")}
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
      </WorkspacePageHeader>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <ScrollArea className="min-h-0 flex-1">
          <div className="relative flex flex-col pt-3 pb-6">
            <BotMasthead
              environmentId={environmentId}
              explicitEnvironmentId={search.environmentId}
              bot={bot}
              combinedSourcePill={combinedSourcePill}
              reportsToLabel={reportsToLabel}
              providerEntries={providerEntries}
              updatingRunner={updatingRunner}
              runnerNotice={runnerNotice}
              runnerUnavailableError={runnerUnavailableError}
              isActivelyRunning={isActivelyRunning}
              isPausedOrHeld={isPausedOrHeld}
              joinedSpaces={joinedSpaces}
              unjoinedSpaces={unjoinedSpaces}
              spaceLocked={spaceLocked}
              botDecisions={botDecisions}
              pageError={pageError}
              onUpdateRunner={handleUpdateRunner}
              onOpenKeepDialog={() => handleDetailDialogOpenChange("keep", true)}
              onRejectProposal={handleRejectProposal}
              onCustomizeProposal={() => setCustomizeProposalOpen(true)}
              onAcceptProposal={handleAcceptProposal}
              onStopRunningWork={handleStopRunningWork}
              onAssignTask={() => {
                setSelectedThreadKey(NEW_THREAD_SENTINEL);
                if (activeTab !== "chat") {
                  setTab("chat");
                }
                setTimeout(() => composerRef.current?.focus(), 0);
              }}
              onOpenGroupDialog={() => setGroupDialogOpen(true)}
              onQuickJoinSpace={handleQuickJoinSpace}
              onOpenAccessTab={() => setTab("access")}
              onResumeBot={handleResumeBot}
            />

            <div className="border-b border-border">
              <div data-silan-bot-lane="">
                <nav
                  role="tablist"
                  aria-label={gt("Bot sections")}
                  data-h-scroll-fade=""
                  className="flex items-center gap-6 overflow-x-auto"
                >
                  {(
                    [
                      { id: "chat", label: gt("Chat", { $context: "silan bot tab label" }) },
                      {
                        id: "tasks",
                        label:
                          tasksBadgeCount > 0
                            ? gt("Active work · {count}", { count: tasksBadgeCount })
                            : gt("Active work", { $context: "silan bot tab label" }),
                      },
                      { id: "skills", label: gt("Skills & notes") },
                      { id: "access", label: gt("Spaces & access") },
                    ] as const
                  ).map((tab) => {
                    const selected = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        data-silan-bot-tab=""
                        data-active={selected ? "true" : undefined}
                        onClick={() => setTab(tab.id)}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </nav>
              </div>
            </div>

            <div data-silan-bot-lane="" className="pt-5">
              {activeTab === "chat" ? (
                <BotDirectChatTab
                  botName={bot.name}
                  directAssignments={directAssignments}
                  effectiveThreadKey={effectiveThreadKey}
                  activeDirectAssignment={activeDirectAssignment}
                  mountedJoinedSpaces={mountedJoinedSpaces}
                  launchTarget={launchTarget}
                  dispatchReadiness={dispatchReadiness}
                  shellsByThreadId={shellsByThreadId}
                  onSelectThreadKey={setSelectedThreadKey}
                  onSelectPreferredSpaceId={setPreferredSpaceId}
                  messagesNode={
                    activeDirectAssignment ? (
                      <BotDirectThreadMessages
                        environmentId={environmentId}
                        threadId={activeDirectAssignment.threadId}
                        bot={bot}
                        spaceTitle={activeDirectSpaceMeta?.spaceTitle ?? null}
                        mountLabel={activeDirectSpaceMeta?.mountLabel ?? null}
                        branch={
                          shellsByThreadId.get(activeDirectAssignment.threadId)?.branch ?? null
                        }
                        cwd={
                          envProjects.find((p) => p.id === activeDirectAssignment.projectId)
                            ?.workspaceRoot
                        }
                      />
                    ) : null
                  }
                />
              ) : activeTab === "tasks" ? (
                <BotTasksTab
                  environmentId={environmentId}
                  activeAssignments={activeAssignments}
                  recentAssignments={recentAssignments}
                  shellsByThreadId={shellsByThreadId}
                  groupsById={groupsById}
                  spaces={spaces}
                  projectNamesById={projectNamesById}
                />
              ) : activeTab === "skills" ? (
                <BotSkillsAndNotesTab
                  environmentId={environmentId}
                  explicitEnvironmentId={search.environmentId}
                  bot={bot}
                />
              ) : (
                <BotSpacesAndPermissionsTab
                  environmentId={environmentId}
                  bot={bot}
                  spaces={spaces}
                  joinedSpaces={joinedSpaces}
                  providerEntries={providerEntries}
                  updatingRunner={updatingRunner}
                  runnerNotice={runnerNotice}
                  runnerUnavailableError={runnerUnavailableError}
                  onUpdateRunner={handleUpdateRunner}
                  onResumeBot={handleResumeBot}
                  onPauseBot={handlePauseBot}
                  onOpenKeepDialog={() => handleDetailDialogOpenChange("keep", true)}
                />
              )}
            </div>
          </div>
        </ScrollArea>

        {activeTab === "chat" && bot.lifecycle !== "proposed" ? (
          <BotDirectComposerFooter
            explicitEnvironmentId={search.environmentId}
            botName={bot.name}
            dispatchReadiness={dispatchReadiness}
            isPausedOrHeld={isPausedOrHeld}
            composerRef={composerRef}
            composerText={composerText}
            composerError={composerError}
            sending={sending}
            onChangeComposerText={(next) => {
              setComposerText(next);
              if (composerError !== null) setComposerError(null);
            }}
            onSubmit={() => {
              void handleSendDirectMessage();
            }}
            onSelectTab={setTab}
          />
        ) : null}
      </div>

      {groupDialogOpen ? (
        <CreateGroupDialog
          open
          onOpenChange={setGroupDialogOpen}
          environmentId={environmentId}
          bots={(roster?.bots ?? []).filter((candidate) => candidate.lifecycle === "active")}
          initialMemberBotId={bot.id}
          initialSpaceId={joinedSpaces[0]?.spaceId ?? null}
        />
      ) : null}

      {keepDialogOpen ? (
        <KeepTemporaryBotDialog
          open
          onOpenChange={(nextOpen) => handleDetailDialogOpenChange("keep", nextOpen)}
          environmentId={environmentId}
          bot={bot}
          categories={categories}
        />
      ) : null}

      {customizeProposalOpen && bot.lifecycle === "proposed" ? (
        <CreateBotDialog
          open
          onOpenChange={setCustomizeProposalOpen}
          environmentId={environmentId}
          categories={categories}
          providerEntries={providerEntries}
          proposalBot={bot}
        />
      ) : null}

      {renameDialogOpen ? (
        <BotRenameDialog
          key={`${bot.id}:${bot.revision}`}
          initialName={bot.name}
          initialSummary={bot.summary}
          onOpenChange={(nextOpen) => handleDetailDialogOpenChange("rename", nextOpen)}
          onSubmit={handleRenameSubmit}
        />
      ) : null}

      <BotRemoveDialog
        open={removeDialogOpen}
        botName={bot.name}
        removing={removingBot}
        errorMessage={removeError}
        onOpenChange={(nextOpen) => {
          setRemoveDialogOpen(nextOpen);
          if (!nextOpen) setRemoveError(null);
        }}
        onConfirm={() => void handleArchiveBot()}
      />
    </SidebarInset>
  );
}
