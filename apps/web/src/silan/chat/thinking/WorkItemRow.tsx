import { Link } from "@tanstack/react-router";
import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanWork, SilanWorkProgress } from "@t3tools/contracts/silan/work";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  CircleIcon,
  FileTextIcon,
  GitBranchIcon,
  PanelRightIcon,
  SquareIcon,
} from "lucide-react";

import { ProviderInstanceIcon } from "../../../components/chat/ProviderInstanceIcon";
import { PullRequestGlyph } from "../../../components/pullRequest/pullRequestIcons";
import {
  resolveWorkGateStatus,
  shortGitSha,
} from "../../../components/silan/SilanWorkGitHandoffPanel.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../../components/ui/tooltip";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { cn } from "../../../lib/utils";
import { SilanCompanionAvatar } from "../../silanAvatars";
import {
  extractWorkFileBasename,
  formatWorkRunnerName,
  resolveWorkProviderDriverKind,
  splitWorkStepCommand,
  type WorkAvatarState,
  type WorkRowTone,
} from "./WorkApproval.logic";
import { WorkCriteria } from "./WorkAskBlock";

const emptyFiles: ReadonlyArray<string> = [];

function RunningTime({ start }: { readonly start: number }) {
  const now = useNowSecond();
  return <>{formatDuration(Math.max(0, now - start))}</>;
}

function WorkProgressSteps({
  steps,
  stepsBefore,
  stepsAfter,
  tests,
}: {
  readonly steps: NonNullable<SilanWorkProgress["steps"]>;
  readonly stepsBefore: number | undefined;
  readonly stepsAfter: number | undefined;
  readonly tests: SilanWorkProgress["tests"];
}) {
  const gt = useGT();
  const occurrences = new Map<string, number>();
  return (
    <div className="flex flex-col gap-1 text-xs leading-5">
      {stepsBefore ? (
        <p className="text-xs text-muted-foreground">
          {gt("{count, plural, one {# earlier step} other {# earlier steps}}", {
            count: stepsBefore,
          })}
        </p>
      ) : null}
      {steps.map((step) => {
        const identity = `${step.status}:${step.text}`;
        const occurrence = (occurrences.get(identity) ?? 0) + 1;
        occurrences.set(identity, occurrence);
        const { label, command } = splitWorkStepCommand(step.text);
        return (
          <div
            key={`${identity}:${occurrence}`}
            className={cn(
              "flex min-h-6 flex-wrap items-center gap-1.5 wrap-anywhere",
              step.status === "running" ? "font-medium text-foreground" : "text-muted-foreground",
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
              <CircleIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground/60" />
            )}
            <span>{label}</span>
            {command ? (
              <code
                data-silan-mono=""
                className="rounded-sm bg-silan-mist px-1.5 py-0.5 text-xs font-normal text-muted-foreground"
              >
                {command}
              </code>
            ) : null}
            {step.status === "running" && tests && tests.total > 0 ? (
              <span data-silan-mono="" className="text-xs text-primary">
                {tests.passed} / {tests.total}
              </span>
            ) : null}
          </div>
        );
      })}
      {stepsAfter ? (
        <p className="text-xs text-muted-foreground">
          {gt("{count, plural, one {# more step} other {# more steps}}", {
            count: stepsAfter,
          })}
        </p>
      ) : null}
    </div>
  );
}

export function WorkItemRow({
  environmentId,
  work,
  progress,
  tone,
  avatar,
  companionAvatar,
  actorName,
  stateLabel,
  running,
  expanded,
  onToggleExpanded,
  onRememberSelection,
  onOpenWorkInPanel,
  canStop,
  pending,
  failure,
  onStop,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: SilanWork;
  readonly progress: SilanWorkProgress | undefined;
  readonly tone: WorkRowTone;
  readonly avatar: WorkAvatarState;
  readonly companionAvatar: SilanCompanionAvatarInput;
  readonly actorName?: string | undefined;
  readonly stateLabel: string;
  readonly running: boolean;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
  readonly onRememberSelection: () => void;
  readonly onOpenWorkInPanel?:
    | ((work: SilanWork, subtab?: "steps" | "diff" | "terminal") => void)
    | undefined;
  readonly canStop: boolean;
  readonly pending: boolean;
  readonly failure: boolean;
  readonly onStop: () => void;
}) {
  const gt = useGT();
  const delegation = work.delegation;
  const start = delegation ? Date.parse(delegation.startedAt ?? delegation.requestedAt) : null;
  const changedFiles =
    delegation?.result?.files.map(({ path }) => path) ?? progress?.files ?? emptyFiles;
  const criteria = delegation?.result?.verification?.criteria;
  const passedCriteria = criteria?.filter(({ status }) => status === "pass").length ?? 0;
  const tests = progress?.tests;
  const gitHandoff = delegation?.result?.gitHandoff;
  const mergeReceipt = delegation?.result?.mergeReceipt;
  const gateStatus = gitHandoff
    ? resolveWorkGateStatus(gitHandoff, delegation?.result?.verification?.gateReceipts)
    : null;
  const runnerName = delegation ? formatWorkRunnerName(delegation.instanceId) : null;
  const driverKind = delegation ? resolveWorkProviderDriverKind(delegation.instanceId) : null;

  const gitBadgeNode = mergeReceipt ? (
    <span
      data-silan-mono=""
      data-silan-work-git-badge="merged"
      className="inline-flex shrink-0 items-center gap-1 rounded-md bg-silan-mist px-1.5 py-0.5 text-2xs text-silan-ok-foreground"
    >
      <PullRequestGlyph.merged aria-hidden="true" className="size-3 shrink-0" />
      <span>{shortGitSha(mergeReceipt.mergedCommit)}</span>
    </span>
  ) : gitHandoff ? (
    <span
      data-silan-mono=""
      data-silan-work-git-badge={gateStatus?.kind ?? "handoff"}
      className={cn(
        "inline-flex max-w-44 shrink-0 items-center gap-1 rounded-md bg-silan-mist px-1.5 py-0.5 text-2xs",
        gateStatus?.kind === "passed"
          ? "text-silan-ok-foreground"
          : gateStatus?.kind === "failed"
            ? "text-destructive-foreground"
            : gateStatus?.kind === "stale"
              ? "text-silan-ochre-foreground"
              : "text-muted-foreground",
      )}
    >
      <GitBranchIcon aria-hidden="true" className="size-3 shrink-0" />
      <span className="truncate">{gitHandoff.branch ?? shortGitSha(gitHandoff.headCommit)}</span>
      {gitHandoff.branch ? (
        <span className="shrink-0 opacity-80">· {shortGitSha(gitHandoff.headCommit)}</span>
      ) : null}
    </span>
  ) : null;

  const hasExpandableDetails = Boolean(
    progress?.steps?.length ||
    changedFiles.length > 0 ||
    gitHandoff ||
    work.acceptance?.length ||
    delegation?.threadId ||
    canStop ||
    stateLabel === "cancelled",
  );

  const displayTitle = actorName ? `${actorName} · ${work.title}` : work.title;
  const durationNode =
    running && start !== null && Number.isFinite(start) ? (
      <RunningTime start={start} />
    ) : !running && start !== null && delegation?.finishedAt && Number.isFinite(start) ? (
      <span>{formatDuration(Math.max(0, Date.parse(delegation.finishedAt) - start))}</span>
    ) : null;

  if (!expanded) {
    const inlineFiles = changedFiles.slice(0, 2);
    const remainingFiles = Math.max(0, changedFiles.length - inlineFiles.length);
    return (
      <article data-silan-trace="collapsed" className="min-w-0">
        <div
          role={hasExpandableDetails ? "button" : undefined}
          tabIndex={hasExpandableDetails ? 0 : undefined}
          aria-expanded={hasExpandableDetails ? false : undefined}
          className={cn(
            "group/trace -ms-1 inline-flex max-w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-xs",
            hasExpandableDetails &&
              "cursor-pointer hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none",
          )}
          onClick={hasExpandableDetails ? onToggleExpanded : undefined}
          onKeyDown={
            hasExpandableDetails
              ? (event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onToggleExpanded();
                  }
                }
              : undefined
          }
        >
          <span className="shrink-0">
            <SilanCompanionAvatar avatar={companionAvatar} state={avatar} diameterPx={20} />
          </span>
          <span
            className={cn(
              "min-w-0 truncate text-sm font-medium",
              running ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {displayTitle}
          </span>
          {inlineFiles.map((filePath) => (
            <span
              key={filePath}
              data-silan-fchip=""
              data-silan-mono=""
              className="inline-flex h-5.5 max-w-40 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-foreground"
            >
              <FileTextIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
              <span className="truncate">{extractWorkFileBasename(filePath)}</span>
            </span>
          ))}
          {remainingFiles > 0 ? (
            <span data-silan-mono="" className="shrink-0 text-xs text-muted-foreground">
              +{remainingFiles}
            </span>
          ) : null}
          {gitBadgeNode}
          {tone === "done" && tests && tests.total > 0 ? (
            <span
              data-silan-mono=""
              className={cn(
                "shrink-0 text-xs",
                tests.failed === 0 ? "text-silan-ok-foreground" : "text-muted-foreground",
              )}
            >
              {tests.passed}/{tests.total}
            </span>
          ) : tone === "done" && criteria && criteria.length > 0 ? (
            <span data-silan-mono="" className="shrink-0 text-xs text-muted-foreground">
              {passedCriteria}/{criteria.length}
            </span>
          ) : stateLabel === "cancelled" ? (
            <span className="shrink-0 text-xs text-muted-foreground">
              {gt("Stopped", { $context: "silan status" })}
            </span>
          ) : null}
          {durationNode ? (
            <span data-silan-mono="" className="shrink-0 text-xs text-muted-foreground">
              {durationNode}
            </span>
          ) : null}
          {hasExpandableDetails ? (
            <ChevronRightIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/trace:opacity-100 group-focus-visible/trace:opacity-100 rtl:rotate-180"
            />
          ) : null}
        </div>
      </article>
    );
  }

  return (
    <article data-silan-trace="expanded" className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-h-7 flex-wrap items-center gap-2">
        <button
          type="button"
          aria-expanded={true}
          onClick={onToggleExpanded}
          className="-ms-1 inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-1 py-0.5 text-start hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none"
        >
          <SilanCompanionAvatar avatar={companionAvatar} state={avatar} diameterPx={22} />
          <span className="min-w-0 truncate text-sm font-medium text-foreground">
            {displayTitle}
          </span>
        </button>
        {runnerName || durationNode ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            {runnerName ? (
              <span className="inline-flex items-center gap-1">
                {driverKind ? (
                  <ProviderInstanceIcon
                    driverKind={driverKind}
                    displayName={runnerName}
                    badgeContent="none"
                    size="compact"
                    iconClassName="size-3"
                  />
                ) : null}
                <span>{runnerName}</span>
              </span>
            ) : null}
            {runnerName && durationNode ? <span aria-hidden="true">·</span> : null}
            {durationNode ? <span data-silan-mono="">{durationNode}</span> : null}
          </span>
        ) : null}
        {gitBadgeNode}
        <div className="ms-auto inline-flex items-center gap-1.5">
          {onOpenWorkInPanel ? (
            <button
              type="button"
              data-silan-pill-btn=""
              onClick={() =>
                onOpenWorkInPanel(work, changedFiles.length > 0 || gitHandoff ? "diff" : "steps")
              }
              className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none"
            >
              <PanelRightIcon aria-hidden="true" className="size-3" />
              <span>
                {changedFiles.length > 0 || gitHandoff
                  ? gt("View diff in panel")
                  : gt("Open in panel")}
              </span>
            </button>
          ) : null}
          {!onOpenWorkInPanel && delegation?.threadId ? (
            <Link
              to="/$environmentId/$threadId"
              params={{ environmentId, threadId: delegation.threadId }}
              data-silan-pill-btn=""
              onClick={onRememberSelection}
              aria-label={gt("Expand to thread")}
              className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none"
            >
              <PanelRightIcon aria-hidden="true" className="size-3" />
              <span>
                {changedFiles.length > 0 ? gt("View diff in panel") : gt("Expand to thread")}
              </span>
            </Link>
          ) : null}
          {canStop ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt("Stop", { $context: "silan work" })}
                    disabled={pending}
                    onClick={onStop}
                    className="inline-grid size-6 cursor-pointer place-items-center rounded-md bg-silan-mist text-muted-foreground hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 outline-none"
                  />
                }
              >
                <SquareIcon aria-hidden="true" className="size-3 fill-current" />
              </TooltipTrigger>
              <TooltipPopup>{gt("Stop", { $context: "silan work" })}</TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      </div>

      <div className="grid grid-rows-[1fr] transition-[grid-template-rows] duration-150 ease-out motion-reduce:transition-none">
        <div className="overflow-hidden">
          <div className="grid grid-cols-[22px_minmax(0,1fr)] gap-2">
            <span aria-hidden="true" className="mx-auto h-full w-px bg-border" />
            <div className="flex min-w-0 flex-col gap-1.5 pb-0.5">
              {progress?.steps?.length ? (
                <WorkProgressSteps
                  steps={progress.steps}
                  stepsBefore={progress.stepsBefore}
                  stepsAfter={progress.stepsAfter}
                  tests={tests}
                />
              ) : delegation?.events.at(-1)?.text && tone !== "failed" ? (
                <p className="text-xs leading-5 text-muted-foreground whitespace-pre-wrap wrap-anywhere">
                  {delegation.events.at(-1)?.text}
                </p>
              ) : null}

              {!progress?.steps?.some((step) => step.status === "running") &&
              tests &&
              tests.total > 0 ? (
                <p data-silan-mono="" className="text-xs text-muted-foreground">
                  {gt("Tests {passed}/{total} passed", {
                    passed: tests.passed,
                    total: tests.total,
                  })}
                </p>
              ) : null}

              {changedFiles.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {changedFiles.map((filePath) => (
                    <Tooltip key={filePath}>
                      <TooltipTrigger
                        render={
                          onOpenWorkInPanel ? (
                            <button
                              type="button"
                              data-silan-fchip=""
                              data-silan-mono=""
                              onClick={() => onOpenWorkInPanel(work, "diff")}
                              className="inline-flex h-6 max-w-60 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none"
                            />
                          ) : delegation?.threadId ? (
                            <Link
                              to="/$environmentId/$threadId"
                              params={{ environmentId, threadId: delegation.threadId }}
                              data-silan-fchip=""
                              data-silan-mono=""
                              onClick={onRememberSelection}
                              className="inline-flex h-6 max-w-60 items-center gap-1.5 rounded-md px-2 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none"
                            />
                          ) : (
                            <span
                              data-silan-fchip=""
                              data-silan-mono=""
                              className="inline-flex h-6 max-w-60 items-center gap-1.5 rounded-md px-2 text-xs text-foreground"
                            />
                          )
                        }
                      >
                        <FileTextIcon
                          aria-hidden="true"
                          className="size-3 shrink-0 text-muted-foreground"
                        />
                        <span className="truncate">{extractWorkFileBasename(filePath)}</span>
                      </TooltipTrigger>
                      <TooltipPopup>{filePath}</TooltipPopup>
                    </Tooltip>
                  ))}
                  {delegation?.result?.filesTruncated || progress?.filesTruncated ? (
                    <span className="text-xs text-muted-foreground">
                      <T>Some changed files are omitted.</T>
                    </span>
                  ) : null}
                </div>
              ) : null}

              {progress?.filesOutside ? (
                <p className="text-xs text-silan-ochre-foreground">
                  {gt(
                    "{count, plural, one {# file outside the workspace} other {# files outside the workspace}}",
                    { count: progress.filesOutside },
                  )}
                </p>
              ) : null}

              <WorkCriteria work={work} />

              {failure ? (
                <p role="alert" className="text-xs text-destructive-foreground">
                  <T>Could not update this task. Try again.</T>
                </p>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </article>
  );
}
