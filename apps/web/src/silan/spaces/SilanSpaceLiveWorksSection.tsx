import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanBotId, SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import type { SilanConversationId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { T, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GitBranchIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useState } from "react";

import { PullRequestGlyph } from "../../components/pullRequest/pullRequestIcons";
import { SilanWorkGitHandoffPanel } from "../../components/silan/SilanWorkGitHandoffPanel";
import {
  isWorkResultReviewable,
  resolveWorkGateStatus,
  shortGitSha,
} from "../../components/silan/SilanWorkGitHandoffPanel.logic";
import { Button, InlineButton } from "../../components/ui/button";
import { useNowSecond } from "../../hooks/useNowSecond";
import { cn, randomUUID } from "../../lib/utils";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { formatWorkRunnerName } from "../chat/thinking/WorkApproval.logic";
import type { SpaceLiveWorksPartition } from "./silanSpaceLiveWorks.logic";

function RunningDuration({ startedAt }: { readonly startedAt: string }) {
  const now = useNowSecond();
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return null;
  return <span data-silan-mono="">{formatDuration(Math.max(0, now - startMs))}</span>;
}

export function SilanSpaceLiveWorksSection({
  environmentId,
  spaceId,
  partition,
  botsById,
  onOpenTopic,
  onOpenInboxForSpace,
  onWorksChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly spaceId: SilanSpaceId;
  readonly partition: SpaceLiveWorksPartition;
  readonly botsById: ReadonlyMap<SilanBotId, SilanBotRosterEntry>;
  readonly onOpenTopic: (conversationId: SilanConversationId) => void;
  readonly onOpenInboxForSpace: (spaceId: SilanSpaceId) => void;
  readonly onWorksChanged: () => void;
}) {
  const gt = useGT();
  const [expandedWorkId, setExpandedWorkId] = useState<SilanWorkId | null>(null);
  const [decisionBusyWorkId, setDecisionBusyWorkId] = useState<SilanWorkId | null>(null);

  const acceptWork = useAtomCommand(silan.acceptWork, { reportFailure: false });
  const rejectWork = useAtomCommand(silan.rejectWork, { reportFailure: false });

  const totalCount =
    partition.running.length + partition.attention.length + partition.recentlyMergedOrDone.length;

  const describeActor = (work: SilanWork): string => {
    const bot = work.botId ? botsById.get(work.botId) : undefined;
    if (bot) {
      const model = work.delegation?.model;
      return model ? `${bot.name} · ${model}` : bot.name;
    }
    if (work.delegation) {
      const runner = formatWorkRunnerName(work.delegation.instanceId);
      return `${runner} · ${work.delegation.model}`;
    }
    return "Silan";
  };

  const handleFallbackDecision = async (work: SilanWork, action: "accept" | "reject") => {
    if (!work.delegation || decisionBusyWorkId !== null) return;
    setDecisionBusyWorkId(work.id);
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
    setDecisionBusyWorkId(null);
    onWorksChanged();
  };

  return (
    <section data-silan-space-live-works="" aria-label={gt("Live works")} className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-medium text-muted-foreground">
            <T>Works</T>
          </h2>
          {partition.running.length > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-silan-mist px-2 py-0.5 text-2xs text-foreground">
              <span aria-hidden="true" data-silan-spin-ring="" className="shrink-0" />
              <span>{gt("{count} running", { count: partition.running.length })}</span>
            </span>
          ) : null}
          {partition.attention.length > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-silan-ochre-surface px-2 py-0.5 text-2xs text-silan-ochre-foreground">
              <span>{gt("{count} awaiting review", { count: partition.attention.length })}</span>
            </span>
          ) : null}
        </div>
        {partition.attention.length > 0 ? (
          <InlineButton tone="default" onClick={() => onOpenInboxForSpace(spaceId)}>
            <span>{gt("Open in Pending")}</span>
            <ArrowUpRightIcon aria-hidden="true" className="size-3" />
          </InlineButton>
        ) : null}
      </div>

      {totalCount === 0 ? (
        <div
          data-silan-space-live-works-empty=""
          className="rounded-xl bg-silan-mist px-4 py-3 text-xs text-muted-foreground"
        >
          <T>No delegated tasks in this space yet.</T>
        </div>
      ) : (
        <div className="space-y-2">
          {/* 1. Running works */}
          {partition.running.map((work) => {
            const runningStep = work.delegation?.progress?.steps?.find(
              (step) => step.status === "running",
            );
            const tests = work.delegation?.progress?.tests;
            const startedAt = work.delegation?.startedAt ?? work.delegation?.requestedAt;
            return (
              <div
                key={work.id}
                data-silan-space-work-row="running"
                className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border/75 bg-background px-3.5 py-2.5 text-xs"
              >
                <button
                  type="button"
                  onClick={() => onOpenTopic(work.conversationId)}
                  className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-start outline-none"
                >
                  <span aria-hidden="true" data-silan-spin-ring="" className="mt-1 shrink-0" />
                  <span className="min-w-0 flex-1 space-y-0.5">
                    <span className="block truncate text-sm font-medium text-foreground">
                      {work.title}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-muted-foreground">
                      <span>{describeActor(work)}</span>
                      {runningStep ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="truncate text-foreground">{runningStep.text}</span>
                        </>
                      ) : null}
                      {tests && tests.total > 0 ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span data-silan-mono="" className="text-primary">
                            {tests.passed}/{tests.total}
                          </span>
                        </>
                      ) : null}
                    </span>
                  </span>
                </button>
                <div className="flex shrink-0 items-center gap-2 text-2xs text-muted-foreground">
                  {startedAt ? <RunningDuration startedAt={startedAt} /> : null}
                  <ArrowUpRightIcon aria-hidden="true" className="size-3.5" />
                </div>
              </div>
            );
          })}

          {/* 2. Needs approval / needs acceptance works */}
          {partition.attention.map((work) => {
            const gitHandoff = work.delegation?.result?.gitHandoff;
            const gateStatus = gitHandoff
              ? resolveWorkGateStatus(
                  gitHandoff,
                  work.delegation?.result?.verification?.gateReceipts,
                )
              : null;
            const reviewState = isWorkResultReviewable(work);
            const isExpanded = expandedWorkId === work.id;
            const statusText =
              work.status === "proposed"
                ? gt("Awaiting approval")
                : work.delegation?.status === "clarification"
                  ? gt("Waiting for answer")
                  : gt("Ready for acceptance");

            return (
              <div
                key={work.id}
                data-silan-space-work-row="attention"
                className="overflow-hidden rounded-xl border border-silan-ochre/40 bg-background text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      gitHandoff
                        ? setExpandedWorkId(isExpanded ? null : work.id)
                        : onOpenTopic(work.conversationId)
                    }
                    className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-start outline-none"
                  >
                    {gitHandoff ? (
                      isExpanded ? (
                        <ChevronDownIcon
                          aria-hidden="true"
                          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                        />
                      ) : (
                        <ChevronRightIcon
                          aria-hidden="true"
                          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                        />
                      )
                    ) : (
                      <span
                        aria-hidden="true"
                        className="mt-1.5 size-1.75 shrink-0 rounded-full bg-silan-ochre"
                      />
                    )}
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium text-foreground">
                          {work.title}
                        </span>
                        <span className="rounded-full bg-silan-ochre-surface px-2 py-0.5 text-2xs text-silan-ochre-foreground">
                          {statusText}
                        </span>
                      </span>
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-muted-foreground">
                        <span>{describeActor(work)}</span>
                        {gitHandoff ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span data-silan-mono="" className="inline-flex items-center gap-1">
                              <GitBranchIcon aria-hidden="true" className="size-3" />
                              <span>{gitHandoff.branch ?? shortGitSha(gitHandoff.headCommit)}</span>
                            </span>
                            <span data-silan-mono="">
                              +{gitHandoff.diffStat.insertions} −{gitHandoff.diffStat.deletions}
                            </span>
                            {gateStatus?.kind === "passed" ? (
                              <span className="text-silan-ok-foreground">{gt("Gate passed")}</span>
                            ) : null}
                            {gitHandoff.highRiskPaths.length > 0 ? (
                              <span className="inline-flex items-center gap-0.5 text-silan-ochre-foreground">
                                <ShieldAlertIcon aria-hidden="true" className="size-3" />
                                <span>
                                  {gt("{count} high-risk", {
                                    count: gitHandoff.highRiskPaths.length,
                                  })}
                                </span>
                              </span>
                            ) : null}
                          </>
                        ) : null}
                      </span>
                    </span>
                  </button>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {gitHandoff ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        onClick={() => setExpandedWorkId(isExpanded ? null : work.id)}
                      >
                        {isExpanded ? <T>Hide review</T> : <T>Review & merge</T>}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => onOpenTopic(work.conversationId)}
                      >
                        <T>Open topic</T>
                      </Button>
                    )}
                  </div>
                </div>

                {gitHandoff && isExpanded ? (
                  <div className="border-t border-border/70 p-3">
                    <SilanWorkGitHandoffPanel
                      environmentId={environmentId}
                      work={work}
                      compact
                      onWorkUpdated={onWorksChanged}
                      canAcceptWithoutMerge={reviewState.canAccept}
                      onAcceptWithoutMerge={() => void handleFallbackDecision(work, "accept")}
                      canReturnForChanges={reviewState.canReject}
                      onReturnForChanges={() => void handleFallbackDecision(work, "reject")}
                      externalBusy={decisionBusyWorkId === work.id}
                    />
                  </div>
                ) : null}
              </div>
            );
          })}

          {/* 3. Recently merged / completed works */}
          {partition.recentlyMergedOrDone.map((work) => {
            const mergeReceipt = work.delegation?.result?.mergeReceipt;
            const at = mergeReceipt?.mergedAt ?? work.delegation?.finishedAt ?? work.approval?.at;
            return (
              <div
                key={work.id}
                data-silan-space-work-row="done"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-background/70 px-3.5 py-2 text-xs"
              >
                <button
                  type="button"
                  onClick={() => onOpenTopic(work.conversationId)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-start outline-none"
                >
                  {mergeReceipt ? (
                    <PullRequestGlyph.merged
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-silan-ok-foreground"
                    />
                  ) : (
                    <CheckIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-silan-ok-foreground"
                    />
                  )}
                  <span className="min-w-0 truncate text-foreground">{work.title}</span>
                  {mergeReceipt ? (
                    <span
                      data-silan-mono=""
                      className={cn(
                        "shrink-0 rounded-md bg-silan-mist px-1.5 py-0.5 text-2xs text-silan-ok-foreground",
                      )}
                    >
                      {shortGitSha(mergeReceipt.mergedCommit)} → {mergeReceipt.targetBranch}
                    </span>
                  ) : null}
                </button>
                {at ? (
                  <span className="shrink-0 text-2xs text-muted-foreground">
                    {formatDayAwareTimestamp(at, "locale")}
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
