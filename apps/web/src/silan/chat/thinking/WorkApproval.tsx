import { Link } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanCredentialSummary,
  SilanListCredentialsResult,
} from "@t3tools/contracts/silan/credentials";
import type { SilanConversationId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanDelegationAskRule } from "@t3tools/contracts/silan/delegation";
import type {
  SilanWork,
  SilanWorkId,
  SilanWorkPendingReason,
  SilanWorkProgress,
} from "@t3tools/contracts/silan/work";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleIcon,
  FileTextIcon,
  PanelRightIcon,
  RotateCcwIcon,
  SquareIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { useDeadlinePassed } from "../../../hooks/useDeadline";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { useClientSettings } from "../../../hooks/useSettings";
import { observeResize } from "../../../lib/observeResize";
import { cn, randomUUID } from "../../../lib/utils";
import { rememberSilanRouteSelection } from "../../shell/silanShellState";
import { recordSilanExpandToThread } from "../../shell/silanThreadReturn";
import { SilanCompanionAvatar } from "../../silanAvatars";
import { silan } from "../../../state/silan";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../../timestampFormat";
import { ProviderInstanceIcon } from "../../../components/chat/ProviderInstanceIcon";
import { InlineButton } from "../../../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../../components/ui/tooltip";
import { SilanCredentialRefChip } from "../credentials/SilanCredentialRefChip";
import { resolveWorkCredentialBindings } from "../credentials/silanChatCredentials.logic";
import {
  classifySilanWork,
  extractWorkFileBasename,
  formatWorkRunnerName,
  groupWorkEntryItems,
  resolveWorkProviderDriverKind,
  selectDefaultExpandedWorkId,
  splitWorkStepCommand,
  workAskKeyboardAction,
  type WorkAvatarState,
  type WorkDecisionReceipt,
  type WorkRowTone,
} from "./WorkApproval.logic";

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
const emptyCredentialsList: ReadonlyArray<SilanCredentialSummary> = [];
const noCredentialPermissionAtom = Atom.make(false);
const emptyCredentialsResultAtom = Atom.make(AsyncResult.initial<SilanListCredentialsResult>());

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
  credentials,
  spacesById,
  refresh,
  isExpanded,
  onToggleExpanded,
  onRetryFailedWork,
  onOpenWorkInPanel,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly works: ReadonlyArray<SilanWork>;
  readonly credentials?: ReadonlyArray<SilanCredentialSummary> | undefined;
  readonly spacesById?: ReadonlyMap<SilanSpaceId, { readonly title: string }> | undefined;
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
            credentials={credentials}
            spacesById={spacesById}
            refresh={refresh}
            onOpenWorkInPanel={onOpenWorkInPanel}
          />
        ) : (
          <WorkEntry
            key={item.work.id}
            environmentId={environmentId}
            explicitEnvironmentId={explicitEnvironmentId}
            work={item.work}
            credentials={credentials}
            spacesById={spacesById}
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
  credentials,
  spacesById,
  refresh,
  onOpenWorkInPanel,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly works: ReadonlyArray<SilanWork>;
  readonly credentials?: ReadonlyArray<SilanCredentialSummary> | undefined;
  readonly spacesById?: ReadonlyMap<SilanSpaceId, { readonly title: string }> | undefined;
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
  // Smooth 150ms container height adaptation when stepping across paged approvals (parts-spec section 6).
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
      credentials={credentials}
      spacesById={spacesById}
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

export interface WorkAskPagerProps {
  readonly index: number;
  readonly total: number;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
  readonly bodyRef?: React.RefObject<HTMLDivElement | null>;
  readonly measuredHeight?: number | null;
}

function WorkEntry({
  environmentId,
  explicitEnvironmentId,
  work,
  credentials,
  spacesById,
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
  readonly credentials?: ReadonlyArray<SilanCredentialSummary> | undefined;
  readonly spacesById?: ReadonlyMap<SilanSpaceId, { readonly title: string }> | undefined;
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
          credentials={credentials}
          spacesById={spacesById}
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

export function WorkAskBlock({
  environmentId,
  work,
  credentials,
  spacesById,
  askKind,
  resultLabel,
  pending,
  failure,
  onPrimary,
  onSecondary,
  companionAvatar,
  actorName,
  pager,
  onRememberSelection,
  onOpenWorkInPanel,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: SilanWork;
  readonly credentials?: ReadonlyArray<SilanCredentialSummary> | undefined;
  readonly spacesById?: ReadonlyMap<SilanSpaceId, { readonly title: string }> | undefined;
  readonly askKind: "proposal" | "review" | "boundary";
  readonly resultLabel: string;
  readonly pending: boolean;
  readonly failure: boolean;
  readonly onPrimary: (() => void) | undefined;
  readonly onSecondary: (() => void) | undefined;
  readonly companionAvatar?: SilanCompanionAvatarInput | undefined;
  readonly actorName?: string | undefined;
  readonly pager?: WorkAskPagerProps | undefined;
  readonly onRememberSelection?: (() => void) | undefined;
  readonly onOpenWorkInPanel?:
    | ((work: SilanWork, subtab?: "steps" | "diff" | "terminal") => void)
    | undefined;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [inspectOpen, setInspectOpen] = useState(false);
  const [focusScope, setFocusScope] = useState<"none" | "card" | "child">("none");

  const hasCredentialData =
    (work.credentialBindings?.length ?? 0) > 0 ||
    (work.approval?.credentialDisclosures?.length ?? 0) > 0;
  const canListCredentials = useAtomValue(
    hasCredentialData &&
      credentials === undefined &&
      typeof silan.listCredentials?.permissionAtom === "function"
      ? silan.listCredentials.permissionAtom(environmentId)
      : noCredentialPermissionAtom,
  );
  const credentialsResult = useAtomValue(
    hasCredentialData &&
      credentials === undefined &&
      canListCredentials &&
      typeof silan.credentialsAtom === "function"
      ? silan.credentialsAtom(environmentId)
      : emptyCredentialsResultAtom,
  );
  const resolvedCredentials =
    credentials ??
    (AsyncResult.isSuccess(credentialsResult)
      ? credentialsResult.value.credentials
      : emptyCredentialsList);
  const credentialBindings = resolveWorkCredentialBindings(work, resolvedCredentials);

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

  const avatarInput: SilanCompanionAvatarInput = companionAvatar ?? {
    title: actorName ?? work.title,
    summary: work.goal,
    runnerInstanceId: work.delegation?.instanceId ?? work.approval?.selectedInstanceId,
  };

  const filePaths =
    work.delegation?.result?.files.map(({ path }) => path) ??
    work.approval?.boundary?.writes ??
    work.inputs.map(({ name }) => name);
  const fileCount = filePaths.length;
  const insetPrimary =
    fileCount > 0
      ? filePaths.map(extractWorkFileBasename).slice(0, 3).join(", ")
      : work.mcpOperation
        ? work.mcpOperation.label
        : waitingFact;
  const insetSecondary = fileCount > 0 || work.mcpOperation ? waitingFact : null;

  const inspectLabel = inspectOpen
    ? gt("Hide details")
    : fileCount > 0
      ? gt("Inspect {count, plural, one {# file} other {# files}}", {
          count: fileCount,
          $context: "silan approval inspect files",
        })
      : gt("Inspect");

  return (
    <article
      data-silan-ask=""
      data-silan-card="ask"
      tabIndex={0}
      aria-label={`${gt("Needs your OK")} · ${work.title}`}
      className="outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onFocus={(event) => {
        setFocusScope(event.target === event.currentTarget ? "card" : "child");
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocusScope("none");
        }
      }}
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
      {/* Part 1: 35px warm paper top bar */}
      <div data-silan-card-bar="ask" className="flex items-center gap-1.5 px-3.5 py-1 text-xs">
        <SilanCompanionAvatar avatar={avatarInput} state="wait" diameterPx={18} />
        <span className="min-w-0 truncate font-medium text-foreground">{actorName ?? "Silan"}</span>
        <span aria-hidden="true" className="text-muted-foreground">
          ·
        </span>
        <span className="shrink-0 font-medium text-silan-ochre-foreground">
          {gt("Needs your OK")}
        </span>
        {pager ? (
          <span
            data-silan-mono=""
            className="ms-auto inline-flex items-center gap-1 text-xs text-muted-foreground"
          >
            <button
              type="button"
              aria-label={gt("Previous pending item")}
              className="inline-grid size-4.5 cursor-pointer place-items-center rounded-sm text-muted-foreground hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none"
              onClick={pager.onPrevious}
            >
              <ChevronLeftIcon className="size-3" />
            </button>
            <span>
              {pager.index + 1} / {pager.total}
            </span>
            <button
              type="button"
              aria-label={gt("Next pending item")}
              className="inline-grid size-4.5 cursor-pointer place-items-center rounded-sm text-muted-foreground hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none"
              onClick={pager.onNext}
            >
              <ChevronRightIcon className="size-3" />
            </button>
          </span>
        ) : (
          <span data-silan-mono="" className="ms-auto shrink-0 text-xs text-muted-foreground">
            {formattedTime}
          </span>
        )}
      </div>

      {/* Part 2: Paper body with 150ms smooth height transition when paging */}
      <div
        style={pager?.measuredHeight != null ? { height: `${pager.measuredHeight}px` } : undefined}
        className={cn(
          pager?.measuredHeight != null &&
            "overflow-hidden transition-[height] duration-150 ease-out motion-reduce:transition-none",
        )}
      >
        <div ref={pager?.bodyRef} className="px-3.5 py-3">
          <div className="text-sm leading-5.5 font-medium text-foreground wrap-anywhere">
            {work.title}
          </div>
          {insetPrimary &&
          (fileCount > 0 || Boolean(work.mcpOperation) || credentialBindings.length === 0) ? (
            <div
              data-silan-card-inset=""
              className="mt-2.5 flex items-center gap-2 px-2.5 py-1.5 text-xs text-muted-foreground"
            >
              <FileTextIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
              <span
                data-silan-mono={fileCount > 0 || Boolean(work.mcpOperation) ? "" : undefined}
                className="min-w-0 truncate text-foreground"
              >
                {insetPrimary}
              </span>
              {insetSecondary ? (
                <span className="ms-auto max-w-44 shrink-0 truncate text-muted-foreground">
                  {insetSecondary}
                </span>
              ) : null}
            </div>
          ) : null}
          {credentialBindings.length > 0 ? (
            <div
              data-silan-work-credential-bindings=""
              className="mt-2.5 flex flex-col gap-1.5 rounded-lg bg-silan-mist px-3.25 py-2.75 text-xs"
            >
              <div className="text-muted-foreground">
                {actorName
                  ? gt("This task will inject environment variables into “{actor}”:", {
                      actor: actorName,
                    })
                  : gt("This task will inject environment variables:")}
              </div>
              <div className="flex flex-col gap-1">
                {credentialBindings.map((binding) => (
                  <div
                    key={`${binding.envVar}:${binding.credentialId}`}
                    className="flex flex-wrap items-baseline gap-2"
                  >
                    <span data-silan-mono="" className="text-foreground">
                      {binding.envVar}
                    </span>
                    <span aria-hidden="true" className="text-muted-foreground">
                      ←
                    </span>
                    <SilanCredentialRefChip
                      credentialId={binding.credentialId}
                      credential={binding.credential}
                      slug={binding.slug}
                      fallbackName={binding.name}
                      fallbackDigest={binding.digest}
                      fallbackEnvVar={binding.envVar}
                      spacesById={spacesById}
                    />
                  </div>
                ))}
              </div>
              <p className="leading-4.5 text-muted-foreground">
                <T>
                  Injected via an in-memory lease only, never written to task logs or prompts, and
                  released when the task ends. Because the Bot has terminal access, scripts can read
                  this variable while running; outputs are redacted before returning.
                </T>
              </p>
            </div>
          ) : null}
          <div
            className="silan-collapse-row"
            data-collapsed={inspectOpen ? undefined : "true"}
            aria-hidden={!inspectOpen}
            inert={!inspectOpen}
          >
            <div>
              <div className="mt-3 space-y-2 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
                {work.goal !== work.title ? (
                  <p className="text-xs leading-5 text-foreground whitespace-pre-wrap wrap-anywhere">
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
                    <pre className="rounded-md bg-silan-mist p-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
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
            </div>
          </div>
          {failure ? (
            <p role="alert" className="mt-2 text-xs text-destructive-foreground">
              <T>Could not update this task. Try again.</T>
            </p>
          ) : null}
        </div>
      </div>

      {/* Part 3: 42px soft mist footer with embedded micro-keycaps */}
      <div
        data-silan-card-foot=""
        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-1.5"
      >
        <span className="inline-flex flex-wrap items-center gap-3 text-xs">
          <InlineButton
            tone="muted"
            aria-expanded={inspectOpen}
            onClick={() => setInspectOpen((open) => !open)}
          >
            {inspectLabel}
          </InlineButton>
          {onOpenWorkInPanel && (work.delegation?.threadId || fileCount > 0) ? (
            <InlineButton
              tone="default"
              onClick={() => onOpenWorkInPanel(work, fileCount > 0 ? "diff" : "steps")}
            >
              <T>View diff in panel</T>
            </InlineButton>
          ) : null}
          {work.delegation?.threadId ? (
            <InlineButton
              tone="default"
              onClick={onRememberSelection}
              render={
                <Link
                  to="/$environmentId/$threadId"
                  params={{ environmentId, threadId: work.delegation.threadId }}
                />
              }
            >
              <T>Expand to thread</T>
            </InlineButton>
          ) : null}
          {needsSettingsLink ? (
            <InlineButton tone="default" render={<Link to="/settings/providers" />}>
              <T context="silan action">Open settings</T>
            </InlineButton>
          ) : null}
        </span>
        {onPrimary || onSecondary ? (
          <div className="ms-auto inline-flex items-center gap-2">
            {onSecondary ? (
              <button
                type="button"
                data-silan-card-btn="secondary"
                disabled={pending}
                onClick={onSecondary}
              >
                <span>{secondaryLabel}</span>
                {focusScope !== "none" ? (
                  <kbd data-silan-card-kcap="" aria-hidden="true">
                    Esc
                  </kbd>
                ) : null}
              </button>
            ) : null}
            {onPrimary ? (
              <button
                type="button"
                data-silan-card-btn="primary"
                disabled={pending}
                onClick={onPrimary}
              >
                <span>{primaryLabel}</span>
                {focusScope === "card" ? (
                  <kbd data-silan-card-kcap="" aria-hidden="true">
                    ⏎
                  </kbd>
                ) : null}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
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
      ariaLabel={`${gt("Didn’t work")} · ${work.title}`}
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
      headline={gt("Didn’t work")}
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

function WorkItemRow({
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
  const runnerName = delegation ? formatWorkRunnerName(delegation.instanceId) : null;
  const driverKind = delegation ? resolveWorkProviderDriverKind(delegation.instanceId) : null;

  const hasExpandableDetails = Boolean(
    progress?.steps?.length ||
    changedFiles.length > 0 ||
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

  // Collapsed frameless single-line trace directly on the paper canvas (parts-spec section 7).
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

  // Expanded frameless paper trace with 22px woodblock avatar + 1px hairline vertical rail (parts-spec section 7).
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
        <div className="ms-auto inline-flex items-center gap-1.5">
          {onOpenWorkInPanel ? (
            <button
              type="button"
              data-silan-pill-btn=""
              onClick={() => onOpenWorkInPanel(work, changedFiles.length > 0 ? "diff" : "steps")}
              className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none"
            >
              <PanelRightIcon aria-hidden="true" className="size-3" />
              <span>
                {changedFiles.length > 0 ? gt("View diff in panel") : gt("Open in panel")}
              </span>
            </button>
          ) : null}
          {delegation?.threadId ? (
            onOpenWorkInPanel ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Link
                      to="/$environmentId/$threadId"
                      params={{ environmentId, threadId: delegation.threadId }}
                      data-silan-pill-btn=""
                      onClick={onRememberSelection}
                      aria-label={gt("Expand to thread")}
                      className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none"
                    />
                  }
                >
                  <ArrowUpRightIcon aria-hidden="true" className="size-3.5" />
                </TooltipTrigger>
                <TooltipPopup>{gt("Expand to thread")}</TooltipPopup>
              </Tooltip>
            ) : (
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
            )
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
    case "credentialUse":
      return gt("Uses saved credentials");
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
