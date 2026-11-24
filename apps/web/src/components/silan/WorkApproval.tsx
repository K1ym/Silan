import { Link } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type { SilanDelegationAskRule } from "@t3tools/contracts/silan/delegation";
import type {
  SilanWork,
  SilanWorkId,
  SilanWorkPendingReason,
  SilanWorkProgress,
} from "@t3tools/contracts/silan/work";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { useNowSecond } from "../../hooks/useNowSecond";
import { useClientSettings } from "../../hooks/useSettings";
import { cn, randomUUID } from "../../lib/utils";
import { SilanCompanionAvatar } from "../../silan/silanAvatars";
import { silan } from "../../state/silan";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button, InlineButton } from "../ui/button";
import { Kbd } from "../ui/kbd";
import {
  classifySilanWork,
  formatWorkRunnerName,
  selectDefaultExpandedWorkId,
  workAskKeyboardAction,
  type WorkAvatarState,
  type WorkDecisionReceipt,
  type WorkRowTone,
} from "./WorkApproval.logic";

export function useConversationWorks(
  environmentId: EnvironmentId,
  conversationId: SilanConversationId | null,
  followEnd: () => void,
) {
  const supported = useAtomValue(silan.workCapability(environmentId));
  const query = useEnvironmentQuery(
    supported && conversationId ? silan.workAtom(environmentId, conversationId) : null,
  );
  const works = query.data?.works ?? emptyWorks;
  const newest = works[0]?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows a newly proposed or started Work when the conversation is already at the bottom
  useLayoutEffect(followEnd, [newest, followEnd]);
  const defaultExpandedId = selectDefaultExpandedWorkId(works);
  const [expandedOverrides, setExpandedOverrides] = useState<ReadonlyMap<SilanWorkId, boolean>>(
    () => new Map(),
  );
  const isExpanded = (id: SilanWorkId) => expandedOverrides.get(id) ?? id === defaultExpandedId;
  const toggleExpanded = (id: SilanWorkId) => {
    setExpandedOverrides((previous) => {
      const current = previous.get(id) ?? id === defaultExpandedId;
      const next = new Map(previous);
      next.set(id, !current);
      return next;
    });
  };
  return {
    works,
    error: query.error !== null,
    refresh: query.refresh,
    isExpanded,
    toggleExpanded,
  };
}

const emptyWorks: ReadonlyArray<SilanWork> = [];

export function WorkListError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
      <T>Could not load tasks.</T>
      <span className="text-xs">
        <InlineButton tone="default" onClick={onRetry}>
          <T>Try again</T>
        </InlineButton>
      </span>
    </div>
  );
}

export function WorkEntries({
  environmentId,
  works,
  refresh,
  isExpanded,
  onToggleExpanded,
}: {
  readonly environmentId: EnvironmentId;
  readonly works: ReadonlyArray<SilanWork>;
  readonly refresh: () => void;
  readonly isExpanded: (id: SilanWorkId) => boolean;
  readonly onToggleExpanded: (id: SilanWorkId) => void;
}) {
  if (works.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      {works.map((work) => (
        <WorkEntry
          key={work.id}
          environmentId={environmentId}
          work={work}
          refresh={refresh}
          expanded={isExpanded(work.id)}
          onToggleExpanded={() => onToggleExpanded(work.id)}
        />
      ))}
    </div>
  );
}

type WorkAction = "approve" | "revoke" | "cancel" | "accept" | "reject";

function WorkEntry({
  environmentId,
  work,
  refresh,
  expanded,
  onToggleExpanded,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: SilanWork;
  readonly refresh: () => void;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
}) {
  const canApprove = useAtomValue(silan.approveWork.permissionAtom(environmentId));
  const canRevoke = useAtomValue(silan.revokeWork.permissionAtom(environmentId));
  const canAcceptResult = useAtomValue(silan.acceptWork.permissionAtom(environmentId));
  const canRejectResult = useAtomValue(silan.rejectWork.permissionAtom(environmentId));
  const canCancel = useAtomValue(silan.cancelWork.permissionAtom(environmentId));
  const approve = useAtomCommand(silan.approveWork, { reportFailure: false });
  const revoke = useAtomCommand(silan.revokeWork, { reportFailure: false });
  const cancel = useAtomCommand(silan.cancelWork, { reportFailure: false });
  const accept = useAtomCommand(silan.acceptWork, { reportFailure: false });
  const reject = useAtomCommand(silan.rejectWork, { reportFailure: false });
  const streamedProgress = useAtomValue(
    silan.workProgress(environmentId)(work.conversationId)(work.id),
  );
  const botRosterResult = useAtomValue(silan.botRosterAtom(environmentId));
  const assignedBot =
    work.botId !== undefined && AsyncResult.isSuccess(botRosterResult)
      ? botRosterResult.value.bots.find((entry) => entry.id === work.botId)
      : undefined;
  const companionAvatar: SilanCompanionAvatarInput = {
    seed: assignedBot?.avatar.seed,
    title: assignedBot?.name ?? work.title,
    summary: assignedBot?.summary ?? work.goal,
    runnerInstanceId: work.delegation?.instanceId ?? work.approval?.selectedInstanceId,
  };
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState(false);
  const lastCommand = useRef<{
    revision: number;
    action: WorkAction;
    attempt?: number;
    id: CommandId;
  } | null>(null);

  const active = work.status === "proposed" || work.status === "approved";
  const expiresAt = Date.parse(work.expiresAt);
  const expired = useDeadlinePassed(active ? expiresAt : null);
  const { state, surface, decision } = classifySilanWork(work, expired);
  const delegation = work.delegation;
  const progress =
    delegation && streamedProgress?.attempt === delegation.attempt
      ? streamedProgress.progress
      : delegation?.progress;

  const available = {
    approve: state.approval === "proposed" && canApprove,
    revoke: (state.approval === "proposed" || state.approval === "approved") && canRevoke,
    cancel: state.running && canCancel,
    accept: state.canAccept && canAcceptResult,
    reject: state.canReject && canRejectResult,
  };

  async function decide(action: WorkAction) {
    if (pending || !available[action]) return;
    const attemptAction = action === "cancel" || action === "accept" || action === "reject";
    const attempt = attemptAction ? delegation?.attempt : undefined;
    if (attemptAction && attempt === undefined) return;
    if (
      lastCommand.current?.revision !== work.revision ||
      lastCommand.current.action !== action ||
      lastCommand.current.attempt !== attempt
    ) {
      lastCommand.current = {
        revision: work.revision,
        action,
        ...(attempt === undefined ? {} : { attempt }),
        id: CommandId.make(randomUUID()),
      };
    }
    setPending(true);
    setFailure(false);
    const input = {
      conversationId: work.conversationId,
      workId: work.id,
      expectedRevision: work.revision,
      commandId: lastCommand.current.id,
    };
    const result =
      attemptAction && attempt !== undefined
        ? await { cancel, accept, reject }[action]({ environmentId, input: { ...input, attempt } })
        : await (action === "approve" ? approve : revoke)({ environmentId, input });
    setFailure(result._tag === "Failure");
    refresh();
    setPending(false);
  }

  return (
    <div className="min-w-0 space-y-2">
      {surface.kind === "ask" ? (
        <WorkAskBlock
          environmentId={environmentId}
          work={work}
          askKind={surface.askKind}
          resultLabel={state.label}
          pending={pending}
          failure={failure}
          onPrimary={
            surface.askKind === "proposal"
              ? available.approve
                ? () => void decide("approve")
                : undefined
              : surface.canPrimary && available.accept
                ? () => void decide("accept")
                : undefined
          }
          onSecondary={
            surface.askKind === "proposal"
              ? available.revoke
                ? () => void decide("revoke")
                : undefined
              : surface.canSecondary && available.reject
                ? () => void decide("reject")
                : undefined
          }
        />
      ) : null}
      {surface.kind === "row" ? (
        <WorkItemRow
          environmentId={environmentId}
          work={work}
          progress={progress}
          tone={surface.tone}
          avatar={surface.avatar}
          companionAvatar={companionAvatar}
          stateLabel={state.label}
          running={state.running}
          expanded={expanded}
          onToggleExpanded={onToggleExpanded}
          canStop={available.cancel}
          pending={pending}
          failure={failure}
          onStop={() => void decide("cancel")}
        />
      ) : null}
      {decision ? (
        <WorkDecisionLine
          work={work}
          decision={decision}
          pending={pending}
          canUndo={decision.kind !== "revoked" && decision.canUndo && available.revoke}
          onUndo={() => void decide("revoke")}
        />
      ) : null}
    </div>
  );
}

export function WorkAskBlock({
  environmentId,
  work,
  askKind,
  resultLabel,
  pending,
  failure,
  onPrimary,
  onSecondary,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: SilanWork;
  readonly askKind: "proposal" | "review" | "boundary";
  readonly resultLabel: string;
  readonly pending: boolean;
  readonly failure: boolean;
  readonly onPrimary: (() => void) | undefined;
  readonly onSecondary: (() => void) | undefined;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [inspectOpen, setInspectOpen] = useState(false);

  const recordedAt = work.approval?.boundary?.at ?? work.approval?.at ?? work.expiresAt;
  const formattedTime = formatDayAwareTimestamp(recordedAt, timestampFormat);
  const waitingFact =
    askKind === "boundary"
      ? formatBoundaryFact(work, gt)
      : askKind === "review"
        ? resultLabel === "verified"
          ? gt("All acceptance checks passed")
          : gt("Some acceptance checks did not pass")
        : formatPendingReasons(work, gt);

  const primaryLabel = askKind === "proposal" ? gt("Allow") : gt("Accept");
  const secondaryLabel = askKind === "proposal" ? gt("No") : gt("Reject");
  const needsSettingsLink =
    askKind === "proposal" && work.approval?.pendingReasons?.includes("noEnabledExecutors");

  return (
    <article
      data-silan-ask=""
      tabIndex={0}
      aria-label={`${gt("Needs your OK")} · ${work.title}`}
      className="min-w-0 rounded-s-xs rounded-e-xl bg-muted p-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onKeyDown={(event) => {
        const target = event.target;
        const onInteractiveChild =
          target !== event.currentTarget &&
          target instanceof HTMLElement &&
          target.closest("button, a, input, textarea, select, [role='button']") !== null;
        const action = workAskKeyboardAction({
          key: event.key,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          isComposing: event.nativeEvent.isComposing,
          onInteractiveChild,
          canPrimary: onPrimary !== undefined && !pending,
          canSecondary: onSecondary !== undefined && !pending,
        });
        if (action === "primary") {
          event.preventDefault();
          onPrimary?.();
        } else if (action === "secondary") {
          event.preventDefault();
          event.stopPropagation();
          onSecondary?.();
        }
      }}
    >
      <div className="text-xs font-medium text-silan-ochre-foreground">{gt("Needs your OK")}</div>
      <div className="mt-1 text-base leading-7 text-foreground wrap-anywhere">{work.title}</div>
      <div className="mt-0.5 text-xs leading-4 text-muted-foreground wrap-anywhere">
        {formattedTime}
        {waitingFact ? ` · ${waitingFact}` : null}
      </div>
      {inspectOpen ? (
        <div className="mt-3 space-y-2 text-xs text-muted-foreground">
          {work.goal !== work.title ? (
            <p className="text-sm leading-6 text-foreground whitespace-pre-wrap wrap-anywhere">
              {work.goal}
            </p>
          ) : null}
          {work.mcpOperation ? (
            <div className="space-y-1">
              <p className="text-foreground">
                <T>External MCP write</T>
                {" · "}
                {work.mcpOperation.label}
              </p>
              <pre className="rounded-md bg-background p-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
                {JSON.stringify(work.mcpOperation.arguments, null, 2)}
              </pre>
            </div>
          ) : null}
          {work.inputs.length > 0 ? (
            <p className="wrap-anywhere">
              <T>Read-only inputs</T>
              {" · "}
              {work.inputs.map(({ name }) => name).join(", ")}
            </p>
          ) : null}
          <WorkCriteria work={work} />
          {work.delegation?.result?.files.length ? (
            <ul className="space-y-0.5 font-mono text-xs text-foreground">
              {work.delegation.result.files.map(({ path }) => (
                <li key={path} className="wrap-anywhere">
                  {path}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {failure ? (
        <p role="alert" className="mt-2 text-xs text-destructive-foreground">
          <T>Could not update this task. Try again.</T>
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {onPrimary ? (
          <Button disabled={pending} onClick={onPrimary}>
            {primaryLabel}
          </Button>
        ) : null}
        {onSecondary ? (
          <Button variant="secondary" disabled={pending} onClick={onSecondary}>
            {secondaryLabel}
          </Button>
        ) : null}
        <span className="ms-2 inline-flex flex-wrap items-center gap-4 text-xs">
          <InlineButton tone="default" onClick={() => setInspectOpen((open) => !open)}>
            {inspectOpen ? <T>Hide details</T> : <T>Inspect</T>}
          </InlineButton>
          {work.delegation?.threadId ? (
            <InlineButton
              tone="default"
              render={
                <Link
                  to="/$environmentId/$threadId"
                  params={{ environmentId, threadId: work.delegation.threadId }}
                />
              }
            >
              <T>Open</T>
            </InlineButton>
          ) : null}
          {needsSettingsLink ? (
            <InlineButton tone="default" render={<Link to="/settings/providers" />}>
              <T context="silan action">Open settings</T>
            </InlineButton>
          ) : null}
        </span>
        {onPrimary || onSecondary ? (
          <span className="ms-auto inline-flex items-center gap-3 text-xs text-muted-foreground">
            {onPrimary ? (
              <span className="inline-flex items-center gap-1">
                <Kbd>⏎</Kbd>
                {primaryLabel}
              </span>
            ) : null}
            {onSecondary ? (
              <span className="inline-flex items-center gap-1">
                <Kbd>Esc</Kbd>
                {secondaryLabel}
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
    </article>
  );
}

function WorkDecisionLine({
  work,
  decision,
  pending,
  canUndo,
  onUndo,
}: {
  readonly work: SilanWork;
  readonly decision: WorkDecisionReceipt;
  readonly pending: boolean;
  readonly canUndo: boolean;
  readonly onUndo: () => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  if (decision.kind === "revoked") {
    return (
      <div className="flex items-baseline gap-2 text-sm leading-6 text-muted-foreground">
        <span>{gt("Withdrawn: “{title}”", { title: work.title })}</span>
      </div>
    );
  }
  return (
    <div className="flex items-baseline gap-2 text-sm leading-6 text-muted-foreground">
      <CheckIcon
        aria-hidden="true"
        className="relative top-0.5 size-4 shrink-0 text-silan-ok-foreground"
      />
      <span className="min-w-0 wrap-anywhere">
        {decision.kind === "silanApproved"
          ? gt("Silan approved “{title}”", { title: work.title })
          : gt("You approved “{title}”", { title: work.title })}
        {decision.kind === "silanApproved" && decision.reason ? ` · ${decision.reason}` : null}
        {decision.kind === "userApproved"
          ? ` · ${formatDayAwareTimestamp(decision.at, timestampFormat)}`
          : null}
        {canUndo ? (
          <span className="ms-2 text-xs">
            <InlineButton tone="muted" disabled={pending} onClick={onUndo}>
              <T context="silan decision">Undo</T>
            </InlineButton>
          </span>
        ) : decision.kind === "silanApproved" && decision.alreadyDone ? (
          <span className="ms-2 text-xs text-muted-foreground">
            <T>Already done</T>
          </span>
        ) : null}
      </span>
    </div>
  );
}

function WorkItemRow({
  environmentId,
  work,
  progress,
  tone,
  avatar,
  companionAvatar,
  stateLabel,
  running,
  expanded,
  onToggleExpanded,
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
  readonly stateLabel: string;
  readonly running: boolean;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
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
  const statusWord = {
    working: gt("Working", { $context: "silan status" }),
    waiting: gt("Needs your OK"),
    done: gt("Done", { $context: "silan status" }),
    failed: gt("Didn’t work"),
  }[tone];
  const statusColor = {
    working: "font-medium text-primary",
    waiting: "font-medium text-silan-ochre-foreground",
    done: "font-medium text-silan-ok-foreground",
    failed: "font-medium text-destructive-foreground",
  }[tone];

  const hasExpandableDetails = Boolean(
    progress?.steps?.length ||
    changedFiles.length > 0 ||
    work.acceptance?.length ||
    delegation?.threadId ||
    canStop,
  );
  const failureLine = tone === "failed" ? formatWorkFailureReason(work, stateLabel, gt) : null;

  return (
    <article className={cn("-mx-3 rounded-lg", running && "bg-muted")}>
      <div
        role={hasExpandableDetails ? "button" : undefined}
        tabIndex={hasExpandableDetails ? 0 : undefined}
        aria-expanded={hasExpandableDetails ? expanded : undefined}
        className={cn(
          "flex min-h-10 items-center gap-3 rounded-lg px-3 py-1.5",
          hasExpandableDetails &&
            "cursor-pointer hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none",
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
        <WorkAvatar avatar={companionAvatar} state={avatar} />
        <span className="min-w-0 truncate text-sm font-medium text-foreground">{work.title}</span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground tabular-nums">
          <span className={statusColor}>{statusWord}</span>
          {delegation ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{formatWorkRunnerName(delegation.instanceId)}</span>
            </>
          ) : null}
          {tone === "done" && changedFiles.length > 0 ? (
            <>
              <span aria-hidden="true">·</span>
              <span>
                {gt("{count, plural, one {# file} other {# files}}", {
                  count: changedFiles.length,
                })}
              </span>
            </>
          ) : null}
          {tone === "done" && tests && tests.total > 0 ? (
            <>
              <span aria-hidden="true">·</span>
              <span className={tests.failed === 0 ? "text-silan-ok-foreground" : undefined}>
                {gt("Tests {passed}/{total} passed", {
                  passed: tests.passed,
                  total: tests.total,
                })}
              </span>
            </>
          ) : tone === "done" && criteria && criteria.length > 0 ? (
            <>
              <span aria-hidden="true">·</span>
              <span>
                {gt("{passed}/{total} checks passed", {
                  passed: passedCriteria,
                  total: criteria.length,
                })}
              </span>
            </>
          ) : null}
          {running && start !== null && Number.isFinite(start) ? (
            <>
              <span aria-hidden="true">·</span>
              <RunningTime start={start} />
            </>
          ) : !running && start !== null && delegation?.finishedAt && Number.isFinite(start) ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{formatDuration(Math.max(0, Date.parse(delegation.finishedAt) - start))}</span>
            </>
          ) : null}
        </span>
        {hasExpandableDetails ? (
          <ChevronRightIcon
            aria-hidden="true"
            className={cn(
              "ms-auto size-4 shrink-0 text-muted-foreground transition-transform rtl:rotate-180",
              expanded && "rotate-90 rtl:rotate-90",
            )}
          />
        ) : null}
      </div>

      {failureLine ? (
        <div className="space-y-1 px-3 pb-2 ps-12">
          <p className="text-sm leading-6 text-foreground wrap-anywhere">{failureLine}</p>
          <div className="flex flex-wrap items-center gap-4 text-xs">
            {delegation?.threadId ? (
              <InlineButton
                tone="default"
                render={
                  <Link
                    to="/$environmentId/$threadId"
                    params={{ environmentId, threadId: delegation.threadId }}
                  />
                }
              >
                <T>View log</T>
              </InlineButton>
            ) : null}
            <InlineButton tone="muted" render={<Link to="/settings/providers" />}>
              <T>Runner settings</T>
            </InlineButton>
          </div>
        </div>
      ) : null}

      {expanded && hasExpandableDetails ? (
        <div className="space-y-2 px-3 pb-3 ps-12">
          {progress?.steps?.length ? (
            <WorkProgressSteps
              steps={progress.steps}
              stepsBefore={progress.stepsBefore}
              stepsAfter={progress.stepsAfter}
              tests={tests}
            />
          ) : delegation?.events.at(-1)?.text && tone !== "failed" ? (
            <p className="text-sm leading-6 text-muted-foreground whitespace-pre-wrap wrap-anywhere">
              {delegation.events.at(-1)?.text}
            </p>
          ) : null}

          {!progress?.steps?.some((step) => step.status === "running") &&
          tests &&
          tests.total > 0 &&
          tone !== "done" ? (
            <p className="text-xs text-muted-foreground tabular-nums">
              {gt("Tests {passed}/{total} passed", {
                passed: tests.passed,
                total: tests.total,
              })}
            </p>
          ) : null}

          {changedFiles.length > 0 ? (
            <div className="space-y-0.5">
              <div className="pt-1 text-xs text-muted-foreground">
                <T>Changed files</T>
              </div>
              <ul className="space-y-0.5">
                {changedFiles.map((path) => (
                  <li key={path} className="-mx-2">
                    {delegation?.threadId ? (
                      <Link
                        to="/$environmentId/$threadId"
                        params={{ environmentId, threadId: delegation.threadId }}
                        className="flex h-7 items-center rounded-md px-2 font-mono text-xs text-foreground hover:bg-silan-row"
                      >
                        <span className="min-w-0 flex-1 truncate">{path}</span>
                      </Link>
                    ) : (
                      <div className="flex h-7 items-center rounded-md px-2 font-mono text-xs text-foreground">
                        <span className="min-w-0 flex-1 truncate">{path}</span>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              {delegation?.result?.filesTruncated || progress?.filesTruncated ? (
                <p className="text-xs text-muted-foreground">
                  <T>Some changed files are omitted.</T>
                </p>
              ) : null}
              {progress?.filesOutside ? (
                <p className="text-xs text-silan-ochre-foreground">
                  {gt(
                    "{count, plural, one {# file outside the workspace} other {# files outside the workspace}}",
                    { count: progress.filesOutside },
                  )}
                </p>
              ) : null}
            </div>
          ) : null}

          <WorkCriteria work={work} />

          {failure ? (
            <p role="alert" className="text-xs text-destructive-foreground">
              <T>Could not update this task. Try again.</T>
            </p>
          ) : null}

          {delegation?.threadId || canStop ? (
            <div className="flex flex-wrap items-center gap-4 pt-1 text-xs">
              {delegation?.threadId ? (
                <InlineButton
                  tone="default"
                  render={
                    <Link
                      to="/$environmentId/$threadId"
                      params={{ environmentId, threadId: delegation.threadId }}
                    />
                  }
                >
                  <T>Open</T>
                </InlineButton>
              ) : null}
              {canStop ? (
                <InlineButton tone="default" disabled={pending} onClick={onStop}>
                  <T context="silan work">Stop</T>
                </InlineButton>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

const emptyFiles: ReadonlyArray<string> = [];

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
    <div className="space-y-0.5 text-sm leading-6">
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
        return (
          <div
            key={`${identity}:${occurrence}`}
            className={
              step.status === "running"
                ? "text-foreground wrap-anywhere"
                : "text-muted-foreground wrap-anywhere"
            }
          >
            {step.text}
            {step.status === "running" && tests && tests.total > 0
              ? ` · ${tests.passed}/${tests.total}`
              : null}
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

/** 24px paper-and-ink woodblock companion avatar with status lines (parts-spec section 8). */
function WorkAvatar({
  avatar,
  state,
}: {
  readonly avatar: SilanCompanionAvatarInput;
  readonly state: WorkAvatarState;
}) {
  return <SilanCompanionAvatar avatar={avatar} state={state} />;
}

function RunningTime({ start }: { readonly start: number }) {
  const now = useNowSecond();
  return <>{formatDuration(Math.max(0, now - start))}</>;
}

function formatAskRule(rule: SilanDelegationAskRule, gt: ReturnType<typeof useGT>): string {
  switch (rule.kind) {
    case "action":
      return {
        send: gt("sending outside"),
        pay: gt("spending money"),
        deleteOutsideWorkdir: gt("deleting files outside the workspace"),
      }[rule.action];
    case "executor":
      return formatWorkRunnerName(rule.instanceId);
    case "path":
      return rule.glob;
    case "mcp":
      return rule.tool ? `${rule.server}/${rule.tool}` : rule.server;
    case "unknown":
      return rule.rawKind;
  }
}

function formatPendingReasons(work: SilanWork, gt: ReturnType<typeof useGT>): string {
  const reasons = work.approval?.pendingReasons ?? [];
  const scope = work.approval?.scope;
  const parts: string[] = [];
  for (const reason of reasons) {
    parts.push(formatSinglePendingReason(reason, work, scope, gt));
  }
  if (parts.length > 0) return parts.join(" · ");
  if (work.approval?.reason) return work.approval.reason;
  return work.categories.includes("write") ? gt("Writes files") : gt("Reads files");
}

function formatSinglePendingReason(
  reason: SilanWorkPendingReason,
  work: SilanWork,
  scope: NonNullable<SilanWork["approval"]>["scope"] | undefined,
  gt: ReturnType<typeof useGT>,
): string {
  switch (reason) {
    case "approvalMode":
      return gt("You set “Ask me every time”");
    case "userRequested":
      return work.approval?.reason ?? gt("You asked to check with you first");
    case "askBefore":
      return work.approval?.matchedAskRule
        ? gt("Matched an “Ask me first” rule: {rule}", {
            rule: formatAskRule(work.approval.matchedAskRule, gt),
          })
        : gt("Matched an “Ask me first” rule");
    case "attemptsExceeded":
      return gt("Exceeds the {count}-attempt limit", {
        count: scope?.maxAttempts ?? work.budget,
      });
    case "minutesExceeded":
      return gt("Exceeds the {count}-minute limit", {
        count: scope?.maxMinutes ?? 60,
      });
    case "concurrencyLimit":
      return gt("{count} tasks already running", {
        count: scope?.maxConcurrent ?? 1,
      });
    case "noEnabledExecutors":
      return gt("No runners enabled. Enable one in Settings.");
    case "mcpWrite":
      return gt("Uses a tool to write");
  }
}

function formatBoundaryFact(work: SilanWork, gt: ReturnType<typeof useGT>): string {
  const boundary = work.approval?.boundary;
  if (boundary?.writes.length) {
    return gt("It may have touched files outside the workspace: {paths}", {
      paths: boundary.writes.join(", "),
    });
  }
  return boundary?.summary ?? gt("It may have touched files outside the workspace.");
}

function formatWorkFailureReason(
  work: SilanWork,
  stateLabel: string,
  gt: ReturnType<typeof useGT>,
): string {
  if (stateLabel === "needsVerification") {
    return gt("The outcome could not be confirmed. Silan stopped here without retrying.");
  }
  if (stateLabel === "expired") {
    return gt("Expired before running.");
  }
  if (stateLabel === "cancelled") {
    return gt("Stopped before finishing.");
  }
  if (stateLabel === "userRejected") {
    return gt("You rejected this result.");
  }
  if (stateLabel === "verificationFailed") {
    const failed = work.delegation?.result?.verification?.criteria.find(
      (criterion) => criterion.status === "fail",
    );
    if (failed) {
      return gt("Verification check did not pass: {criterion}", {
        criterion: failed.description,
      });
    }
    return gt("Acceptance checks did not pass.");
  }
  const latestEvent = work.delegation?.events.at(-1)?.text?.trim();
  return latestEvent || gt("Stopped after an execution error.");
}

function WorkCriteria({ work }: { readonly work: SilanWork }) {
  const gt = useGT();
  const result = work.delegation?.result;
  if (!work.acceptance?.length) return null;
  const occurrences = new Map<string, number>();
  const stateLabels = {
    pass: gt("Pass"),
    fail: gt("Fail"),
    needsJudgement: gt("Needs judgement"),
  };
  const checkLabels = {
    fileExists: gt("File exists"),
    csvColumns: gt("Expected columns"),
    csvRowCount: gt("Expected rows"),
    textContains: gt("Expected text"),
    jsonParses: gt("Valid JSON"),
  };
  const reasons = {
    checkMismatch: gt("Check did not match"),
    fileNotRecorded: gt("File was not recorded"),
    resultChanged: gt("File changed after execution"),
    fileTooLarge: gt("File exceeds the verification limit"),
    invalidText: gt("Invalid UTF-8"),
    invalidCsv: gt("Invalid CSV"),
    invalidJson: gt("Invalid JSON"),
  };
  return (
    <section className="space-y-1">
      <h4 className="text-xs font-medium text-muted-foreground">
        <T>Acceptance criteria</T>
      </h4>
      <ol className="space-y-1">
        {work.acceptance.map(({ description, check }, index) => {
          const identity = JSON.stringify([description, check]);
          const occurrence = (occurrences.get(identity) ?? 0) + 1;
          occurrences.set(identity, occurrence);
          const outcome = result?.verification?.criteria[index];
          const evidence =
            outcome?.status === "pass" || outcome?.status === "fail" ? outcome.evidence : undefined;
          const path = evidence?.path ?? check?.path;
          const state = outcome?.status ?? (result && !check ? "needsJudgement" : undefined);
          const expected =
            check?.kind === "csvColumns"
              ? check.columns.join(", ")
              : check?.kind === "textContains"
                ? check.text
                : check?.kind === "csvRowCount"
                  ? [
                      ...(check.min === undefined ? [] : [`≥${check.min}`]),
                      ...(check.max === undefined ? [] : [`≤${check.max}`]),
                    ].join(" ")
                  : undefined;
          return (
            <li key={`${identity}-${occurrence}`} className="text-xs wrap-anywhere">
              <div className="flex flex-wrap gap-x-2">
                <span className="text-foreground">{description}</span>
                {state ? (
                  <span
                    className={
                      state === "fail" ? "text-destructive-foreground" : "text-muted-foreground"
                    }
                  >
                    {stateLabels[state]}
                  </span>
                ) : null}
              </div>
              {path || evidence ? (
                <div className="flex flex-wrap gap-x-2 text-muted-foreground">
                  {path ? <code>{path}</code> : null}
                  {check ? (
                    <span>
                      {checkLabels[check.kind]} {expected}
                    </span>
                  ) : null}
                  {evidence ? <code className="break-all">{evidence.sha256}</code> : null}
                  {evidence?.rowCount !== undefined ? (
                    <span>
                      {gt("Rows")} {evidence.rowCount}
                    </span>
                  ) : null}
                  {evidence?.columns ? <span>{evidence.columns.join(", ")}</span> : null}
                  {evidence?.quote ? <q className="whitespace-pre-wrap">{evidence.quote}</q> : null}
                  {outcome?.status === "fail" && outcome.reason ? (
                    <span>{reasons[outcome.reason]}</span>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
