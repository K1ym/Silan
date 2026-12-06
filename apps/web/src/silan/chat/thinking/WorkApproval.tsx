import { Link } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, CheckIcon, RotateCcwIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { ProviderInstanceIcon } from "../../../components/chat/ProviderInstanceIcon";
import { InlineButton } from "../../../components/ui/button";
import { useDeadlinePassed } from "../../../hooks/useDeadline";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { useClientSettings } from "../../../hooks/useSettings";
import { observeResize } from "../../../lib/observeResize";
import { randomUUID } from "../../../lib/utils";
import { useEnvironmentQuery } from "../../../state/query";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../../timestampFormat";
import { rememberSilanRouteSelection } from "../../shell/silanShellState";
import { recordSilanExpandToThread } from "../../shell/silanThreadReturn";
import { SilanCompanionAvatar } from "../../silanAvatars";
import {
  classifySilanWork,
  formatWorkRunnerName,
  groupWorkEntryItems,
  resolveWorkProviderDriverKind,
  selectDefaultExpandedWorkId,
  type WorkDecisionReceipt,
} from "./WorkApproval.logic";
import { formatWorkFailureReason, WorkAskBlock, type WorkAskPagerProps } from "./WorkAskBlock";
import { WorkItemRow } from "./WorkItemRow";

export { WorkAskBlock, type WorkAskPagerProps } from "./WorkAskBlock";

export function useConversationWorks(
  environmentId: EnvironmentId,
  conversationId: SilanConversationId | null,
  followEnd: (countAsUpdate?: boolean) => void,
) {
  const supported = useAtomValue(silan.workCapability(environmentId));
  const query = useEnvironmentQuery(
    supported && conversationId ? silan.workAtom(environmentId, conversationId) : null,
  );
  const works = query.data?.works ?? emptyWorks;
  const newest = works[0]?.id;
  const worksKey = conversationId ? `${environmentId}:${conversationId}` : null;
  const hydratedWorksRef = useRef<{ key: string | null; newest: SilanWorkId | undefined }>({
    key: null,
    newest: undefined,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows newly proposed or started Work without counting initial hydration as behind updates
  useLayoutEffect(() => {
    if (worksKey === null || query.data === undefined) {
      return;
    }
    const prev = hydratedWorksRef.current;
    const isInitialHydration = prev.key !== worksKey;
    hydratedWorksRef.current = { key: worksKey, newest };
    followEnd(!isInitialHydration && newest !== undefined && newest !== prev.newest);
  }, [followEnd, newest, query.data, worksKey]);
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
  explicitEnvironmentId,
  works,
  refresh,
  isExpanded,
  onToggleExpanded,
  onRetryFailedWork,
  onOpenWorkInPanel,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly works: ReadonlyArray<SilanWork>;
  readonly refresh: () => void;
  readonly isExpanded: (id: SilanWorkId) => boolean;
  readonly onToggleExpanded: (id: SilanWorkId) => void;
  readonly onRetryFailedWork?: ((work: SilanWork) => void) | undefined;
  readonly onOpenWorkInPanel?:
    | ((work: SilanWork, subtab?: "steps" | "diff" | "terminal") => void)
    | undefined;
}) {
  const now = useNowSecond();
  if (works.length === 0) return null;
  const grouped = groupWorkEntryItems(works, now);
  return (
    <div className="flex flex-col gap-3">
      {grouped.map((item) =>
        item.kind === "askGroup" ? (
          <WorkAskGroup
            key={`ask-group:${item.works[0]!.id}`}
            environmentId={environmentId}
            explicitEnvironmentId={explicitEnvironmentId}
            works={item.works}
            refresh={refresh}
            onOpenWorkInPanel={onOpenWorkInPanel}
          />
        ) : (
          <WorkEntry
            key={item.work.id}
            environmentId={environmentId}
            explicitEnvironmentId={explicitEnvironmentId}
            work={item.work}
            refresh={refresh}
            expanded={isExpanded(item.work.id)}
            onToggleExpanded={() => onToggleExpanded(item.work.id)}
            onRetryFailedWork={onRetryFailedWork}
            onOpenWorkInPanel={onOpenWorkInPanel}
          />
        ),
      )}
    </div>
  );
}

type WorkAction = "approve" | "revoke" | "cancel" | "accept" | "reject";

function WorkAskGroup({
  environmentId,
  explicitEnvironmentId,
  works,
  refresh,
  onOpenWorkInPanel,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly works: ReadonlyArray<SilanWork>;
  readonly refresh: () => void;
  readonly onOpenWorkInPanel?:
    | ((work: SilanWork, subtab?: "steps" | "diff" | "terminal") => void)
    | undefined;
}) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const clampedIndex = Math.min(selectedIndex, Math.max(0, works.length - 1));
  const current = works[clampedIndex] ?? works[0];
  const bodyMeasureRef = useRef<HTMLDivElement>(null);
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null);

  const activeWorkId = current?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures active approval body height so the card adapts smoothly on page/resolve transitions
  useLayoutEffect(() => {
    const el = activeWorkId ? bodyMeasureRef.current : null;
    if (!el) return;
    setMeasuredHeight(el.offsetHeight);
    return observeResize(el, () => {
      setMeasuredHeight(el.offsetHeight);
    });
  }, [activeWorkId]);

  if (!current) return null;

  return (
    <WorkEntry
      key={current.id}
      environmentId={environmentId}
      explicitEnvironmentId={explicitEnvironmentId}
      work={current}
      refresh={refresh}
      expanded={false}
      onToggleExpanded={() => {}}
      onOpenWorkInPanel={onOpenWorkInPanel}
      pager={
        works.length > 1
          ? {
              index: clampedIndex,
              total: works.length,
              onPrevious: () =>
                setSelectedIndex((prev) => (prev <= 0 ? works.length - 1 : prev - 1)),
              onNext: () => setSelectedIndex((prev) => (prev + 1) % works.length),
              bodyRef: bodyMeasureRef,
              measuredHeight,
            }
          : undefined
      }
    />
  );
}

function WorkEntry({
  environmentId,
  explicitEnvironmentId,
  work,
  refresh,
  expanded,
  onToggleExpanded,
  pager,
  onRetryFailedWork,
  onOpenWorkInPanel,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly work: SilanWork;
  readonly refresh: () => void;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
  readonly pager?: WorkAskPagerProps | undefined;
  readonly onRetryFailedWork?: ((work: SilanWork) => void) | undefined;
  readonly onOpenWorkInPanel?:
    | ((work: SilanWork, subtab?: "steps" | "diff" | "terminal") => void)
    | undefined;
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
    workId: SilanWorkId;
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

  const rememberTopicSelection = () => {
    rememberSilanRouteSelection({
      explicitEnvironmentId,
      resolvedEnvironmentId: environmentId,
      conversationId: work.conversationId,
    });
    const threadId = work.delegation?.threadId;
    if (threadId) {
      recordSilanExpandToThread({
        threadRef: scopeThreadRef(environmentId, threadId),
        origin: {
          kind: "topic",
          explicitEnvironmentId,
          conversationId: work.conversationId,
        },
        scrollEnvironmentId: environmentId,
      });
    }
  };

  async function decide(action: WorkAction) {
    if (pending || !available[action]) return;
    const attemptAction = action === "cancel" || action === "accept" || action === "reject";
    const attempt = attemptAction ? delegation?.attempt : undefined;
    if (attemptAction && attempt === undefined) return;
    if (
      lastCommand.current?.workId !== work.id ||
      lastCommand.current.revision !== work.revision ||
      lastCommand.current.action !== action ||
      lastCommand.current.attempt !== attempt
    ) {
      lastCommand.current = {
        workId: work.id,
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
          companionAvatar={companionAvatar}
          actorName={assignedBot?.name}
          pager={pager}
          onRememberSelection={rememberTopicSelection}
          onOpenWorkInPanel={onOpenWorkInPanel}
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
      {surface.kind === "failure" ? (
        <WorkFailureCard
          environmentId={environmentId}
          work={work}
          stateLabel={state.label}
          companionAvatar={companionAvatar}
          actorName={assignedBot?.name}
          onRememberSelection={rememberTopicSelection}
          onOpenWorkInPanel={onOpenWorkInPanel}
          onRetry={onRetryFailedWork ? () => onRetryFailedWork(work) : undefined}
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
          actorName={assignedBot?.name}
          stateLabel={state.label}
          running={state.running}
          expanded={expanded}
          onToggleExpanded={onToggleExpanded}
          onRememberSelection={rememberTopicSelection}
          onOpenWorkInPanel={onOpenWorkInPanel}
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

/**
 * Shared 492px 3-part Recovery Card used by both failed delegated Work (`WorkFailureCard`)
 * and failed Silan turns (`SilanRunFailureNotice`, copy.md section 5).
 */
export function SilanRecoveryCard({
  ariaLabel,
  headerLead,
  headline,
  timestampLabel,
  reason,
  errorDetail,
  leftLinks,
  actions,
}: {
  readonly ariaLabel: string;
  readonly headerLead?: ReactNode;
  readonly headline: string;
  readonly timestampLabel?: string | undefined;
  readonly reason: string;
  readonly errorDetail?: string | null | undefined;
  readonly leftLinks?: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <article data-silan-card="err" aria-label={ariaLabel} role="status" className="min-w-0">
      <div data-silan-card-bar="err" className="flex items-center gap-1.5 px-3.5 py-1 text-xs">
        {headerLead}
        <span className="shrink-0 font-medium text-destructive-foreground">{headline}</span>
        {timestampLabel ? (
          <span data-silan-mono="" className="ms-auto shrink-0 text-xs text-muted-foreground">
            {timestampLabel}
          </span>
        ) : null}
      </div>
      <div className="px-3.5 py-3">
        <p className="text-sm leading-5.5 font-medium text-foreground wrap-anywhere">{reason}</p>
        {errorDetail ? (
          <div
            data-silan-card-inset=""
            className="mt-2.5 flex items-center gap-2 px-2.5 py-1.5 text-xs text-muted-foreground"
          >
            <span data-silan-mono="" className="min-w-0 truncate">
              {errorDetail}
            </span>
          </div>
        ) : null}
      </div>
      {leftLinks || actions ? (
        <div
          data-silan-card-foot=""
          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-1.5"
        >
          <span className="inline-flex flex-wrap items-center gap-3 text-xs">{leftLinks}</span>
          {actions ? <div className="ms-auto inline-flex items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
    </article>
  );
}

function WorkFailureCard({
  environmentId,
  work,
  stateLabel,
  companionAvatar,
  actorName,
  onRememberSelection,
  onOpenWorkInPanel,
  onRetry,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: SilanWork;
  readonly stateLabel: string;
  readonly companionAvatar: SilanCompanionAvatarInput;
  readonly actorName?: string | undefined;
  readonly onRememberSelection: () => void;
  readonly onOpenWorkInPanel?:
    | ((work: SilanWork, subtab?: "steps" | "diff" | "terminal") => void)
    | undefined;
  readonly onRetry?: (() => void) | undefined;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const delegation = work.delegation;
  const recordedAt = delegation?.finishedAt ?? delegation?.requestedAt ?? work.expiresAt;
  const timeLabel = formatDayAwareTimestamp(recordedAt, timestampFormat);
  const runnerName = delegation ? formatWorkRunnerName(delegation.instanceId) : null;
  const driverKind = delegation ? resolveWorkProviderDriverKind(delegation.instanceId) : null;
  const fallbackReason = formatWorkFailureReason(work, stateLabel, gt);
  const rawEvent = delegation?.events.at(-1)?.text?.trim();
  const failedCriterion = delegation?.result?.verification?.criteria.find(
    (criterion) => criterion.status === "fail",
  );
  const reason = rawEvent ? work.title : fallbackReason;
  const errorDetail = rawEvent
    ? rawEvent
    : failedCriterion
      ? `${failedCriterion.path}${failedCriterion.reason ? ` · ${failedCriterion.reason}` : ""}`
      : work.title !== reason
        ? work.title
        : null;

  return (
    <SilanRecoveryCard
      ariaLabel={`${gt("Failed", { $context: "silan status label" })} · ${work.title}`}
      headerLead={
        <>
          <SilanCompanionAvatar avatar={companionAvatar} state="err" diameterPx={18} />
          <span className="min-w-0 truncate font-medium text-foreground">
            {actorName ?? work.title}
          </span>
          {runnerName ? (
            <>
              <span aria-hidden="true" className="text-muted-foreground">
                ·
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 text-foreground">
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
            </>
          ) : null}
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
        </>
      }
      headline={gt("Failed", { $context: "silan status label" })}
      timestampLabel={timeLabel}
      reason={reason}
      errorDetail={errorDetail}
      leftLinks={
        onOpenWorkInPanel || delegation?.threadId ? (
          <>
            {onOpenWorkInPanel ? (
              <InlineButton tone="muted" onClick={() => onOpenWorkInPanel(work, "terminal")}>
                <T>Open in panel</T>
              </InlineButton>
            ) : null}
            {delegation?.threadId ? (
              <InlineButton
                tone="muted"
                onClick={onRememberSelection}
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
          </>
        ) : undefined
      }
      actions={
        <>
          {onRetry ? (
            <button type="button" data-silan-card-btn="secondary" onClick={onRetry}>
              <RotateCcwIcon aria-hidden="true" className="size-3" />
              <span>{gt("Retry")}</span>
            </button>
          ) : null}
          <Link
            to="/settings/providers"
            data-silan-card-btn={onRetry ? "primary" : "secondary"}
            onClick={onRememberSelection}
          >
            <span>{gt("Sign in or check runner")}</span>
            <ArrowUpRightIcon aria-hidden="true" className="size-3" />
          </Link>
        </>
      }
    />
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
