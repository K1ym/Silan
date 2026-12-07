import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";
import {
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  CommandId,
  type EnvironmentId,
  type ResolvedKeybindingsConfig,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { SilanBotGroupId } from "@t3tools/contracts/silan/bots";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { projectScriptCwd } from "@t3tools/shared/projectScripts";
import { Link } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import {
  ArrowUpIcon,
  ArrowUpRightIcon,
  CheckIcon,
  CircleIcon,
  FileTextIcon,
  GitBranchIcon,
  TerminalSquareIcon,
} from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";

import type { DraftId } from "../../composerDraftStore";
import { useNowSecond } from "../../hooks/useNowSecond";
import { focusTerminal } from "../../lib/terminalFocus";
import { cn, newMessageId, randomUUID } from "../../lib/utils";
import {
  parseSilanPanelRef,
  type SilanWorkSubtab,
  type SilanWorkSurface,
  useRightPanelStore,
} from "../../rightPanelStore";
import {
  rememberSilanRouteSelection,
  useSilanShellEnvironmentState,
} from "../../silan/shell/silanShellState";
import { recordSilanExpandToThread } from "../../silan/shell/silanThreadReturn";
import { SILAN_USER_BUBBLE_CLASS } from "../../silan/chat/stream/SilanUserBubble";
import { SilanCompanionAvatar } from "../../silan/silanAvatars";
import { useProject, useQuietThreadShell, useThreadVisibleTurnItems } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { silan } from "../../state/silan";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import ChatMarkdown from "../ChatMarkdown";
import { useThreadTerminalActions } from "../terminal/useThreadTerminalActions";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  classifySilanWork,
  extractWorkFileBasename,
  formatWorkRunnerName,
  splitWorkStepCommand,
  type WorkAvatarState,
} from "../../silan/chat/thinking/WorkApproval.logic";
import { SilanWorkGitHandoffPanel } from "./SilanWorkGitHandoffPanel";
import { isWorkResultReviewable } from "./SilanWorkGitHandoffPanel.logic";

const DiffPanel = lazy(() => import("../DiffPanel"));

const emptyWorksQuery = Atom.make(AsyncResult.initial<{ works: readonly SilanWork[] }, never>());
const emptyRosterQuery = Atom.make(AsyncResult.initial<never, never>());
const emptyProgressAtom = Atom.make(undefined);
const emptyFiles: ReadonlyArray<string> = [];

function withUniqueKeys<T>(
  items: ReadonlyArray<T>,
  describe: (item: T) => string,
): ReadonlyArray<{ readonly item: T; readonly itemKey: string }> {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const base = describe(item);
    const seen = (counts.get(base) ?? 0) + 1;
    counts.set(base, seen);
    return { item, itemKey: seen === 1 ? base : `${base}#${seen}` };
  });
}

export default function SilanWorkSurfacePanel({
  hostRef,
  environmentId,
  surface,
  visible,
  composerDraftTarget,
  workspaceMutationId,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly surface: SilanWorkSurface;
  readonly visible: boolean;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly workspaceMutationId: string | null;
}) {
  const gt = useGT();
  const now = useNowSecond();
  const { explicitEnvironmentId } = useSilanShellEnvironmentState();
  const conversationId = (surface.conversationId as SilanConversationId | undefined) ?? null;
  const workId = (surface.workId as SilanWorkId | undefined) ?? null;

  const worksResult = useAtomValue(
    conversationId ? silan.workAtom(environmentId, conversationId) : emptyWorksQuery,
  );
  const work =
    workId && AsyncResult.isSuccess(worksResult)
      ? (worksResult.value.works.find((candidate) => candidate.id === workId) ?? null)
      : null;

  const streamedProgress = useAtomValue(
    conversationId && workId
      ? silan.workProgress(environmentId)(conversationId)(workId)
      : emptyProgressAtom,
  );

  const rosterResult = useAtomValue(
    environmentId ? silan.botRosterAtom(environmentId) : emptyRosterQuery,
  );
  const roster = AsyncResult.isSuccess(rosterResult) ? rosterResult.value : null;

  const resolvedBotId = work?.botId ?? surface.botId;
  const bot = resolvedBotId
    ? roster?.bots.find((candidate) => candidate.id === resolvedBotId)
    : undefined;

  const resolvedThreadId = work?.delegation?.threadId ?? surface.threadId ?? null;
  const workThreadRef = resolvedThreadId ? scopeThreadRef(environmentId, resolvedThreadId) : null;
  const threadShell = useQuietThreadShell(workThreadRef);
  const turnItems = useThreadVisibleTurnItems(workThreadRef);
  const projectRef = threadShell
    ? scopeProjectRef(environmentId, threadShell.projectId)
    : work?.projectId
      ? scopeProjectRef(environmentId, work.projectId)
      : null;
  const project = useProject(projectRef);

  const canOperateThread = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const terminalActions = useThreadTerminalActions(workThreadRef);
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const acceptWork = useAtomCommand(silan.acceptWork, { reportFailure: false });
  const rejectWork = useAtomCommand(silan.rejectWork, { reportFailure: false });
  const [workDecisionBusy, setWorkDecisionBusy] = useState(false);

  const [followUpText, setFollowUpText] = useState("");
  const [sendingFollowUp, setSendingFollowUp] = useState(false);
  const [followUpError, setFollowUpError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const delegation = work?.delegation;
  const progress =
    delegation && streamedProgress?.attempt === delegation.attempt
      ? streamedProgress.progress
      : delegation?.progress;

  const changedFiles =
    delegation?.result?.files.map(({ path }) => path) ??
    progress?.files ??
    work?.approval?.boundary?.writes ??
    (work && work.inputs.length > 0 ? work.inputs.map((inp) => inp.name) : emptyFiles);

  const commandItems = turnItems.flatMap((projected) =>
    projected.item.type === "command_execution" ? [projected.item] : [],
  );
  const conversationTurnMessages = turnItems.flatMap((projected) =>
    projected.item.type === "user_message" || projected.item.type === "assistant_message"
      ? [projected.item]
      : [],
  );

  const stepsCount = progress?.steps
    ? (progress.stepsBefore ?? 0) + progress.steps.length + (progress.stepsAfter ?? 0)
    : Math.max(commandItems.length, delegation?.events.length ?? 0);
  const fileCount = changedFiles.length;

  const classified = work ? classifySilanWork(work, false) : null;
  const running =
    classified?.state.running ??
    Boolean(
      threadShell?.latestRun &&
      (threadShell.latestRun.status === "preparing" ||
        threadShell.latestRun.status === "queued" ||
        threadShell.latestRun.status === "starting" ||
        threadShell.latestRun.status === "running"),
    );

  const hasGitHandoff = Boolean(work?.delegation?.result?.gitHandoff);
  const workReviewState = work
    ? isWorkResultReviewable(work)
    : { canAccept: false, canReject: false };

  const handleFallbackWorkDecision = async (action: "accept" | "reject") => {
    if (!work || !work.delegation || workDecisionBusy) return;
    setWorkDecisionBusy(true);
    const input = {
      conversationId: work.conversationId,
      workId: work.id,
      expectedRevision: work.revision,
      commandId: CommandId.make(randomUUID()),
      attempt: work.delegation.attempt,
    };
    if (action === "accept") {
      await acceptWork({ environmentId, input });
    } else {
      await rejectWork({ environmentId, input });
    }
    setWorkDecisionBusy(false);
  };

  const activeSubtab: SilanWorkSubtab =
    surface.subtab ?? ((fileCount > 0 || hasGitHandoff) && !running ? "diff" : "steps");

  const selectSubtab = (subtab: SilanWorkSubtab) => {
    useRightPanelStore.getState().setSilanWorkSubtab(hostRef, surface.id, subtab);
  };

  const branchName =
    threadShell?.branch ??
    (work?.resource.kind === "projectWorktree" ? work.resource.branch : null);

  const actorName =
    bot?.name ?? (delegation ? formatWorkRunnerName(delegation.instanceId) : null) ?? gt("Bot");

  const avatarState: WorkAvatarState =
    classified?.surface.kind === "ask"
      ? "wait"
      : classified?.surface.kind === "failure"
        ? "err"
        : running
          ? "work"
          : "idle";

  const companionAvatar: SilanCompanionAvatarInput = {
    seed: bot?.avatar.seed ?? surface.avatarSeed,
    title: bot?.name ?? work?.title ?? surface.title ?? actorName,
    summary: bot?.summary ?? work?.goal ?? surface.title ?? "",
    runnerInstanceId: delegation?.instanceId ?? work?.approval?.selectedInstanceId,
  };

  const title =
    work?.title ??
    threadShell?.title ??
    surface.title ??
    gt("Task", { $context: "silan right panel tab" });

  const startMs = delegation ? Date.parse(delegation.startedAt ?? delegation.requestedAt) : null;
  const durationLabel =
    startMs !== null && Number.isFinite(startMs)
      ? running
        ? formatDuration(Math.max(0, now - startMs))
        : delegation?.finishedAt
          ? formatDuration(Math.max(0, Date.parse(delegation.finishedAt) - startMs))
          : null
      : null;

  const handleOpenInteractiveTerminal = () => {
    if (!workThreadRef || !project || !canOperateTerminal) return;
    const cwd = projectScriptCwd({
      project: { cwd: project.workspaceRoot },
      worktreePath: threadShell?.worktreePath ?? null,
    });
    const launched = terminalActions.launchTerminal({
      place: (terminalId) => useRightPanelStore.getState().openTerminal(hostRef, terminalId),
      location: { cwd, worktreePath: threadShell?.worktreePath ?? null },
    });
    if (launched) {
      focusTerminal(hostRef, launched.terminalId);
      void launched.result;
    }
  };

  const handleSendFollowUp = async () => {
    const trimmed = followUpText.trim();
    if (!trimmed || !resolvedThreadId || sendingFollowUp || !canOperateThread) return;
    setSendingFollowUp(true);
    setFollowUpError(null);
    const result = await startThreadTurn({
      environmentId,
      input: {
        threadId: resolvedThreadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: trimmed,
          attachments: [],
        },
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
      },
    });
    setSendingFollowUp(false);
    if (result._tag === "Failure") {
      setFollowUpError(gt("Could not send follow-up to this task. Try again."));
      return;
    }
    setFollowUpText("");
    inputRef.current?.focus();
  };

  const rememberSelection = () => {
    if (!workThreadRef) return;
    const panelOrigin = parseSilanPanelRef(hostRef);
    if (panelOrigin?.kind === "group") {
      recordSilanExpandToThread({
        threadRef: workThreadRef,
        origin: {
          kind: "group",
          explicitEnvironmentId,
          groupId: SilanBotGroupId.make(panelOrigin.groupId),
        },
        scrollEnvironmentId: environmentId,
      });
      return;
    }
    const targetConversationId =
      conversationId ??
      (panelOrigin?.kind === "topic" && panelOrigin.conversationId
        ? (panelOrigin.conversationId as SilanConversationId)
        : undefined);
    rememberSilanRouteSelection({
      explicitEnvironmentId,
      resolvedEnvironmentId: environmentId,
      conversationId: targetConversationId,
    });
    recordSilanExpandToThread({
      threadRef: workThreadRef,
      origin: {
        kind: "topic",
        explicitEnvironmentId,
        ...(targetConversationId ? { conversationId: targetConversationId } : {}),
      },
      scrollEnvironmentId: environmentId,
    });
  };

  return (
    <div
      data-testid="silan-work-surface"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      {/* Subbar: 3 underline tabs + branch + Expand to thread */}
      <div className="flex h-9 shrink-0 items-center gap-4 border-b border-border/70 px-3.5 text-xs">
        <div
          role="tablist"
          aria-label={gt("Task inspector views")}
          className="flex h-full items-stretch gap-4"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeSubtab === "steps"}
            data-silan-subtab=""
            data-active={activeSubtab === "steps" ? "" : undefined}
            className="inline-flex cursor-pointer items-center gap-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => selectSubtab("steps")}
          >
            <span>{gt("Steps")}</span>
            <span data-silan-mono="" className="text-muted-foreground">
              · {stepsCount}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSubtab === "diff"}
            data-silan-subtab=""
            data-active={activeSubtab === "diff" ? "" : undefined}
            className="inline-flex cursor-pointer items-center gap-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => selectSubtab("diff")}
          >
            <span>{gt("Changes")}</span>
            <span data-silan-mono="" className="text-muted-foreground">
              · {fileCount}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSubtab === "terminal"}
            data-silan-subtab=""
            data-active={activeSubtab === "terminal" ? "" : undefined}
            className="inline-flex cursor-pointer items-center gap-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => selectSubtab("terminal")}
          >
            <span>{gt("Terminal")}</span>
          </button>
        </div>

        <div className="ms-auto flex min-w-0 items-center gap-2.5">
          {branchName ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    data-silan-mono=""
                    className="inline-flex max-w-40 items-center gap-1 truncate text-xs text-muted-foreground"
                  />
                }
              >
                <GitBranchIcon aria-hidden="true" className="size-3 shrink-0" />
                <span className="truncate">{branchName}</span>
              </TooltipTrigger>
              <TooltipPopup side="bottom">{branchName}</TooltipPopup>
            </Tooltip>
          ) : null}
          {resolvedThreadId ? (
            <Link
              to="/$environmentId/$threadId"
              params={{ environmentId, threadId: resolvedThreadId }}
              onClick={rememberSelection}
              className="inline-flex shrink-0 items-center gap-0.5 font-medium text-primary hover:underline"
            >
              <span>{gt("Expand to thread")}</span>
              <ArrowUpRightIcon aria-hidden="true" className="size-3" />
            </Link>
          ) : null}
        </div>
      </div>

      {/* Main subtab body */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {activeSubtab === "steps" ? (
          <ScrollArea className="min-h-0 flex-1">
            <div className="flex flex-col gap-4 p-4">
              <div className="flex items-start gap-2.5">
                <SilanCompanionAvatar
                  avatar={companionAvatar}
                  state={avatarState}
                  diameterPx={24}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium text-foreground">{title}</span>
                    {durationLabel ? (
                      <span data-silan-mono="" className="text-xs text-muted-foreground">
                        · {durationLabel}
                      </span>
                    ) : null}
                  </div>
                  {work?.goal && work.goal !== title ? (
                    <p className="mt-1 text-xs leading-5 text-muted-foreground whitespace-pre-wrap wrap-anywhere">
                      {work.goal}
                    </p>
                  ) : null}
                </div>
              </div>

              {changedFiles.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {changedFiles.map((filePath) => (
                    <Tooltip key={filePath}>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            data-silan-fchip=""
                            data-silan-mono=""
                            onClick={() => selectSubtab("diff")}
                            className="inline-flex h-6 max-w-60 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                          />
                        }
                      >
                        <FileTextIcon
                          aria-hidden="true"
                          className="size-3 shrink-0 text-muted-foreground"
                        />
                        <span className="truncate">{extractWorkFileBasename(filePath)}</span>
                      </TooltipTrigger>
                      <TooltipPopup side="bottom">{filePath}</TooltipPopup>
                    </Tooltip>
                  ))}
                </div>
              ) : null}

              {progress?.steps?.length ? (
                <div className="flex flex-col gap-1.5 text-xs leading-5">
                  {withUniqueKeys(progress.steps, (step) => `${step.status}:${step.text}`).map(
                    ({ item: step, itemKey }) => {
                      const { label, command } = splitWorkStepCommand(step.text);
                      return (
                        <div
                          key={itemKey}
                          className={cn(
                            "flex min-h-6 flex-wrap items-center gap-1.5 wrap-anywhere",
                            step.status === "running"
                              ? "font-medium text-foreground"
                              : "text-muted-foreground",
                          )}
                        >
                          {step.status === "completed" ? (
                            <CheckIcon
                              aria-hidden="true"
                              className="size-3.5 shrink-0 text-silan-ok-foreground"
                            />
                          ) : step.status === "running" ? (
                            <span aria-hidden="true" data-silan-spin-ring="" className="shrink-0" />
                          ) : (
                            <CircleIcon
                              aria-hidden="true"
                              className="size-3 shrink-0 text-muted-foreground/60"
                            />
                          )}
                          <span>{label}</span>
                          {command ? (
                            <code
                              data-silan-mono=""
                              className="rounded-sm bg-silan-mist px-1.5 py-0.5 text-xs text-muted-foreground"
                            >
                              {command}
                            </code>
                          ) : null}
                        </div>
                      );
                    },
                  )}
                </div>
              ) : null}

              {progress?.tests && progress.tests.total > 0 ? (
                <p data-silan-mono="" className="text-xs text-muted-foreground">
                  {gt("Tests {passed}/{total} passed", {
                    passed: progress.tests.passed,
                    total: progress.tests.total,
                  })}
                </p>
              ) : null}

              {conversationTurnMessages.length > 0 ? (
                <div className="flex flex-col gap-2.5 border-t border-border/60 pt-3">
                  {conversationTurnMessages.slice(-6).map((msgItem) =>
                    msgItem.type === "user_message" ? (
                      <div
                        key={msgItem.id}
                        dir="auto"
                        data-silan-prose=""
                        data-silan-user-bubble=""
                        className={cn(SILAN_USER_BUBBLE_CLASS, "ms-auto max-w-[85%]")}
                      >
                        {msgItem.text}
                      </div>
                    ) : (
                      <div key={msgItem.id} className="text-xs leading-5 text-foreground">
                        <ChatMarkdown text={msgItem.text} cwd={project?.workspaceRoot} />
                      </div>
                    ),
                  )}
                </div>
              ) : !progress?.steps?.length && delegation?.events.length ? (
                <div className="flex flex-col gap-1.5 border-t border-border/60 pt-3 text-xs text-muted-foreground">
                  {withUniqueKeys(
                    delegation.events,
                    (evt) => `${evt.type}:${evt.at}:${evt.text ?? ""}`,
                  ).map(({ item: evt, itemKey }) => (
                    <div key={itemKey} className="flex items-baseline gap-2">
                      <span data-silan-mono="" className="shrink-0 text-2xs">
                        {evt.type}
                      </span>
                      {evt.text ? <span className="wrap-anywhere">{evt.text}</span> : null}
                    </div>
                  ))}
                </div>
              ) : !progress?.steps?.length ? (
                <p className="text-xs text-muted-foreground">
                  {running ? (
                    <T>Running in an isolated workspace…</T>
                  ) : (
                    <T>No recorded steps yet.</T>
                  )}
                </p>
              ) : null}
            </div>
          </ScrollArea>
        ) : activeSubtab === "diff" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {work && hasGitHandoff ? (
              <div className="max-h-[60%] shrink-0 overflow-y-auto border-b border-border/70 p-3.5">
                <SilanWorkGitHandoffPanel
                  environmentId={environmentId}
                  work={work}
                  canAcceptWithoutMerge={workReviewState.canAccept}
                  onAcceptWithoutMerge={() => void handleFallbackWorkDecision("accept")}
                  canReturnForChanges={workReviewState.canReject}
                  onReturnForChanges={() => void handleFallbackWorkDecision("reject")}
                  externalBusy={workDecisionBusy}
                />
              </div>
            ) : null}
            {workThreadRef ? (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <Suspense fallback={null}>
                  <DiffPanel
                    key={`${environmentId}:${workThreadRef.threadId}`}
                    mode="embedded"
                    threadRef={workThreadRef}
                    composerDraftTarget={composerDraftTarget}
                    workspaceMutationId={workspaceMutationId}
                    visible={visible}
                  />
                </Suspense>
              </div>
            ) : !hasGitHandoff ? (
              <ScrollArea className="min-h-0 flex-1">
                <div className="flex flex-col gap-2 p-4 text-xs">
                  {changedFiles.length > 0 ? (
                    <>
                      <p className="text-muted-foreground">
                        <T>Recorded workspace files for this task:</T>
                      </p>
                      <ul className="flex flex-col gap-1">
                        {changedFiles.map((filePath) => (
                          <li
                            key={filePath}
                            data-silan-mono=""
                            className="rounded-md bg-silan-mist px-2.5 py-1.5 text-foreground wrap-anywhere"
                          >
                            {filePath}
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p className="text-muted-foreground">
                      <T>No file changes recorded yet.</T>
                    </p>
                  )}
                </div>
              </ScrollArea>
            ) : null}
          </div>
        ) : (
          <ScrollArea className="min-h-0 flex-1">
            <div className="flex flex-col gap-3 p-4">
              {workThreadRef && project && canOperateTerminal ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">
                    <T>Command output from this task</T>
                  </span>
                  <Button size="xs" variant="outline" onClick={handleOpenInteractiveTerminal}>
                    <TerminalSquareIcon className="size-3.5" />
                    <T>Open terminal tab</T>
                  </Button>
                </div>
              ) : null}

              {commandItems.length > 0 ? (
                <div className="flex flex-col gap-2">
                  {commandItems.map((item) => (
                    <div key={item.id} className="rounded-lg bg-silan-mist p-2.5 text-xs">
                      <div
                        data-silan-mono=""
                        className="flex items-center justify-between gap-2 text-foreground"
                      >
                        <span className="truncate">{item.input}</span>
                        <span className="shrink-0 text-muted-foreground">{item.status}</span>
                      </div>
                      {item.output ? (
                        <pre
                          data-silan-mono=""
                          className="mt-2 max-h-60 overflow-auto text-2xs leading-4.5 text-muted-foreground whitespace-pre-wrap wrap-anywhere"
                        >
                          {item.output}
                        </pre>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : delegation?.events.length ? (
                <div className="flex flex-col gap-1.5 rounded-lg bg-silan-mist p-3 text-xs">
                  {withUniqueKeys(
                    delegation.events,
                    (evt) => `${evt.type}:${evt.at}:${evt.text ?? ""}`,
                  ).map(({ item: evt, itemKey }) => (
                    <div
                      key={itemKey}
                      data-silan-mono=""
                      className="text-muted-foreground wrap-anywhere"
                    >
                      [{evt.type}] {evt.text ?? ""}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  <T>No terminal output recorded for this task yet.</T>
                </p>
              )}
            </div>
          </ScrollArea>
        )}
      </div>

      {/* Bottom direct Bot follow-up bar (continues in the same worktree) */}
      {resolvedThreadId && canOperateThread ? (
        <form
          className="shrink-0 border-t border-border/70 bg-silan-mist/45 px-3 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSendFollowUp();
          }}
        >
          {followUpError ? (
            <p role="alert" className="mb-1.5 text-xs text-destructive-foreground">
              {followUpError}
            </p>
          ) : null}
          <div className="flex items-center gap-2 rounded-lg bg-background px-2.5 py-1 ring-1 ring-inset ring-border">
            <SilanCompanionAvatar avatar={companionAvatar} state="idle" diameterPx={18} />
            <input
              ref={inputRef}
              type="text"
              value={followUpText}
              disabled={sendingFollowUp}
              onChange={(event) => setFollowUpText(event.target.value)}
              placeholder={gt("Follow up with {bot}…", {
                bot: actorName,
                $context: "silan work follow up input",
              })}
              aria-label={gt("Follow up with {bot}…", {
                bot: actorName,
                $context: "silan work follow up input",
              })}
              className="h-7 min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none"
            />
            <Button
              type="submit"
              size="icon-xs"
              variant="default"
              disabled={sendingFollowUp || followUpText.trim().length === 0}
              aria-label={gt("Send follow-up")}
            >
              <ArrowUpIcon className="size-3.5" />
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
