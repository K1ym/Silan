import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  formatSilanRunnerName,
  SILAN_FLOWER_PATH,
  type SilanNowDecisionAction,
  type SilanNowDoneFact,
  type SilanNowErrorFact,
  type SilanNowJumpTarget,
  type SilanNowRetryAction,
  type SilanNowWaitFact,
  type SilanNowWorkFact,
} from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanDelegationAskRule } from "@t3tools/contracts/silan/delegation";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { useGT, useLocale } from "gt-react";
import { CornerDownLeftIcon } from "lucide-react";
import { useState } from "react";

import { InlineButton } from "../../components/ui/button";
import { useSidebar } from "../../components/ui/sidebar";
import { environmentCatalog } from "../../connection/catalog";
import { cn, randomUUID } from "../../lib/utils";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { SilanCompanionAvatar } from "../silanAvatars";
import { resolveSilanTopicDisplayTitle } from "../spaces/silanSpaces.logic";
import { useSilanSpacesState } from "../spaces/silanSpacesState";
import { parseActiveSilanSpaceId } from "./silanCompanionNavigation";
import { resolveSilanMachineDisplayLabel } from "./silanMachineLabel.logic";
import {
  dismissSilanNowDoneItem,
  focusSilanComposer,
  rememberSilanRouteSelection,
  setSilanActivePanel,
  useSilanRememberedConversationId,
  useSilanShellEnvironmentState,
} from "./silanShellState";
import { recordSilanExpandToThread } from "./silanThreadReturn";

const noPermissionAtom = Atom.make(false);
const emptyConvStateAtom = Atom.make<{
  readonly conversations: ReadonlyArray<{
    readonly id: SilanConversationId;
    readonly title: string | null;
    readonly spaceId?: string | null | undefined;
  }>;
  readonly details: ReadonlyMap<
    SilanConversationId,
    { readonly messages: ReadonlyArray<{ readonly content: string }> }
  >;
}>({ conversations: [], details: new Map() });

type CornerFlowerKind = "idle" | "off" | "wait" | "work" | "err";

function NowCornerFlower({ kind }: { readonly kind: CornerFlowerKind }) {
  return (
    <svg
      aria-hidden="true"
      data-silan-now-flower={kind}
      viewBox="-1.06 -1.06 1.06 1.06"
      className="pointer-events-none absolute right-0 bottom-0 select-none"
    >
      {kind === "wait" ? (
        <>
          <path d={SILAN_FLOWER_PATH} fill="var(--silan-ochre-400)" />
          <g transform="scale(0.94)">
            <path d={SILAN_FLOWER_PATH} fill="var(--silan-white)" />
          </g>
        </>
      ) : kind === "work" ? (
        <>
          <g transform="translate(-0.055 -0.055)">
            <path d={SILAN_FLOWER_PATH} fill="var(--silan-ochre-400)" />
          </g>
          <path d={SILAN_FLOWER_PATH} fill="var(--silan-white)" />
        </>
      ) : kind === "err" ? (
        <>
          <g transform="translate(-0.055 -0.055)">
            <path d={SILAN_FLOWER_PATH} fill="var(--silan-brick-600)" />
          </g>
          <path d={SILAN_FLOWER_PATH} fill="var(--silan-white)" />
        </>
      ) : (
        <path
          d={SILAN_FLOWER_PATH}
          fill={kind === "off" ? "var(--silan-now-off-flower)" : "var(--silan-now-idle-flower)"}
        />
      )}
    </svg>
  );
}

function formatSyncTime(iso: string | null, locale: string): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(parsed);
}

function formatAskRuleLabel(rule: SilanDelegationAskRule, gt: ReturnType<typeof useGT>): string {
  switch (rule.kind) {
    case "action":
      return {
        send: gt("sending outside"),
        pay: gt("spending money"),
        deleteOutsideWorkdir: gt("deleting files outside the workspace"),
      }[rule.action];
    case "executor":
      return formatSilanRunnerName(rule.instanceId);
    case "path":
      return rule.glob;
    case "mcp":
      return rule.tool ? `${rule.server}/${rule.tool}` : rule.server;
    case "unknown":
      return rule.rawKind;
  }
}

function formatWaitFact(fact: SilanNowWaitFact, gt: ReturnType<typeof useGT>): string {
  switch (fact.kind) {
    case "reasonText":
      return fact.text;
    case "pendingReason":
      switch (fact.reason) {
        case "approvalMode":
          return gt("You set “Ask me every time”");
        case "userRequested":
          return gt("You asked to check with you first");
        case "askBefore":
          return fact.askRule
            ? gt("Matched an “Ask me first” rule: {rule}", {
                rule: formatAskRuleLabel(fact.askRule, gt),
              })
            : gt("Matched an “Ask me first” rule");
        case "attemptsExceeded":
          return gt("Exceeds the {count}-attempt limit", { count: fact.count ?? 1 });
        case "minutesExceeded":
          return gt("Exceeds the {count}-minute limit", { count: fact.count ?? 60 });
        case "concurrencyLimit":
          return gt("{count} tasks already running", { count: fact.count ?? 1 });
        case "noEnabledExecutors":
          return gt("No runners enabled. Enable one in Settings.");
        case "mcpWrite":
          return gt("Uses a tool to write");
      }
      break;
    case "boundary":
      return fact.paths.length > 0
        ? gt("It may have touched files outside the workspace: {paths}", {
            paths: fact.paths.join(", "),
          })
        : (fact.summary ?? gt("It may have touched files outside the workspace."));
    case "review":
      return fact.allPassed
        ? gt("All acceptance checks passed")
        : gt("Some acceptance checks did not pass");
    case "clarification":
      return fact.text ?? gt("Needs a quick answer before continuing", { $context: "silan now" });
    case "botDecisionKind":
      return {
        command: gt("Wants to run an outward command", { $context: "silan now" }),
        fileChange: gt("Wants to change files outside usual bounds", { $context: "silan now" }),
        clarification: gt("Needs your call to continue", { $context: "silan now" }),
        boundary: gt("Touched files outside the workspace", { $context: "silan now" }),
        delegation: gt("Wants to bring in another helper", { $context: "silan now" }),
      }[fact.decisionKind];
    case "threadPending":
      return {
        approval: gt("Waiting for approval in thread", { $context: "silan now" }),
        input: gt("Waiting for your reply in thread", { $context: "silan now" }),
        plan: gt("Plan ready for your OK", { $context: "silan now" }),
      }[fact.pendingKind];
    case "category":
      return fact.writes ? gt("Writes files") : gt("Reads files");
  }
}

function formatErrorFact(fact: SilanNowErrorFact, gt: ReturnType<typeof useGT>): string {
  switch (fact.kind) {
    case "detail":
      return fact.text;
    case "verificationFailed":
      return fact.criterion
        ? gt("Verification check did not pass: {criterion}", { criterion: fact.criterion })
        : gt("Acceptance checks did not pass.");
    case "needsVerification":
      return gt("The outcome could not be confirmed. Silan stopped here without retrying.");
    case "boundaryViolation":
      return gt("It may have touched files outside the workspace.");
    case "executionFailed":
      return gt("Stopped after an execution error.");
  }
}

function formatWorkFact(fact: SilanNowWorkFact, gt: ReturnType<typeof useGT>): string {
  switch (fact.kind) {
    case "step":
      return fact.testsTotal && fact.testsTotal > 0
        ? `${fact.text} · ${fact.testsPassed ?? 0}/${fact.testsTotal}`
        : fact.text;
    case "tests":
      return gt("Tests {passed}/{total} passed", { passed: fact.passed, total: fact.total });
    case "files":
      return gt("{count, plural, one {# file} other {# files}}", { count: fact.count });
    case "runner":
      return fact.name;
    case "active":
      return gt("In progress", { $context: "silan now working fact" });
  }
}

function formatDoneFact(fact: SilanNowDoneFact, gt: ReturnType<typeof useGT>): string {
  switch (fact.kind) {
    case "tests":
      return gt("Tests {passed}/{total} passed", { passed: fact.passed, total: fact.total });
    case "checks":
      return gt("{passed}/{total} checks passed", { passed: fact.passed, total: fact.total });
    case "files":
      return gt("{count, plural, one {# file} other {# files}}", { count: fact.count });
    case "completed":
      return gt("Finished today", { $context: "silan now done fact" });
  }
}

function NowPaginationDots({
  count,
  activeIndex,
  onSelect,
}: {
  readonly count: number;
  readonly activeIndex: number;
  readonly onSelect: (index: number) => void;
}) {
  const gt = useGT();
  if (count <= 1) return null;
  const visibleCount = Math.min(count, 6);
  return (
    <div
      role="tablist"
      aria-label={gt("Items in Now", { $context: "silan now pagination" })}
      className="flex items-center gap-1 pt-0.5"
    >
      {Array.from({ length: visibleCount }, (_, index) => {
        const active = index === activeIndex;
        return (
          <button
            key={index}
            type="button"
            role="tab"
            aria-selected={active}
            aria-label={gt("Item {index} of {total}", {
              index: index + 1,
              total: count,
              $context: "silan now pagination item",
            })}
            className="grid size-4 cursor-pointer place-items-center rounded-full outline-none focus-visible:ring-1 focus-visible:ring-white focus-visible:ring-inset"
            onClick={() => onSelect(index)}
          >
            <span data-silan-now-dot="" data-active={active ? "" : undefined} />
          </button>
        );
      })}
    </div>
  );
}

function decisionButtonLabel(
  labelKind: SilanNowDecisionAction["labelKind"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (labelKind) {
    case "allow":
      return gt("Allow");
    case "no":
      return gt("No");
    case "accept":
      return gt("Accept");
    case "reject":
      return gt("Reject");
  }
}

export function SilanNow({
  surface = "sidebar",
  onAfterNavigate,
}: {
  readonly surface?: "sidebar" | "popover";
  readonly onAfterNavigate?: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const { environments } = useEnvironments();
  const {
    pathname,
    onSilanRoute,
    explicitEnvironmentId,
    environmentId,
    activeConversationId,
    selection,
    nowState,
  } = useSilanShellEnvironmentState();
  const { spaces } = useSilanSpacesState(environmentId);
  const envReady = environmentId !== null && selection.status === "ready";
  useEnvironmentQuery(
    envReady && typeof silan.listAtom === "function" ? silan.listAtom(environmentId) : null,
  );
  const rememberedConvId = useSilanRememberedConversationId(environmentId ?? ("" as EnvironmentId));
  const convState = useAtomValue(
    environmentId === null ? emptyConvStateAtom : silan.stateAtom(environmentId),
  );
  const activeSpaceId = parseActiveSilanSpaceId(pathname);
  const preferredTopicId =
    activeConversationId ?? (environmentId !== null ? rememberedConvId : undefined);
  const targetTopic =
    (preferredTopicId
      ? convState.conversations.find((c) => c.id === preferredTopicId)
      : undefined) ??
    (activeSpaceId
      ? convState.conversations.find((c) => c.spaceId === activeSpaceId)
      : undefined) ??
    convState.conversations[0];
  const awayTopicRawTitle = targetTopic
    ? resolveSilanTopicDisplayTitle({
        title: targetTopic.title,
        messages: convState.details.get(targetTopic.id)?.messages,
        fallback: gt("New topic"),
      })
    : null;
  const rememberedTopicTitle = awayTopicRawTitle
    ? awayTopicRawTitle.startsWith("《") && awayTopicRawTitle.endsWith("》")
      ? awayTopicRawTitle
      : `《${awayTopicRawTitle}》`
    : null;
  const activeSpaceCount = spaces.filter((s) => s.status === "active").length;

  const canApproveWork = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.approveWork.permissionAtom(environmentId),
  );
  const canRevokeWork = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.revokeWork.permissionAtom(environmentId),
  );
  const canAcceptWork = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.acceptWork.permissionAtom(environmentId),
  );
  const canRejectWork = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.rejectWork.permissionAtom(environmentId),
  );
  const canStartWork = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.startWork.permissionAtom(environmentId),
  );
  const canDecideBot = useAtomValue(
    environmentId === null
      ? noPermissionAtom
      : silan.decideBotRequest.permissionAtom(environmentId),
  );
  const canMutateBot = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.mutateBot.permissionAtom(environmentId),
  );

  const approveWork = useAtomCommand(silan.approveWork, { reportFailure: false });
  const revokeWork = useAtomCommand(silan.revokeWork, { reportFailure: false });
  const acceptWork = useAtomCommand(silan.acceptWork, { reportFailure: false });
  const rejectWork = useAtomCommand(silan.rejectWork, { reportFailure: false });
  const startWork = useAtomCommand(silan.startWork, { reportFailure: false });
  const decideBotRequest = useAtomCommand(silan.decideBotRequest, { reportFailure: false });
  const mutateBot = useAtomCommand(silan.mutateBot, { reportFailure: false });
  const retryConnection = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });

  const [selectedIndexByKind, setSelectedIndexByKind] = useState<Record<string, number>>({});
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);

  const selectedEnvironment = environments.find((env) => env.environmentId === environmentId);
  const machineLabel = resolveSilanMachineDisplayLabel(
    selectedEnvironment?.label,
    gt("This machine", { $context: "silan machine fallback label" }),
  );

  const closeSurfaces = () => {
    if (isMobile) setOpenMobile(false);
    onAfterNavigate?.();
  };

  const navigateToTarget = (target: SilanNowJumpTarget, targetEnvId: EnvironmentId | null) => {
    closeSurfaces();
    setSilanActivePanel(null);
    if (target.kind === "conversation") {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: targetEnvId,
        conversationId: target.conversationId,
      });
      void navigate({
        to: "/silan",
        search: {
          ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
          conversationId: target.conversationId,
        },
      });
      return;
    }
    if (targetEnvId === null) return;
    if (target.conversationId !== undefined) {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: targetEnvId,
        conversationId: target.conversationId,
      });
    }
    const originConversationId = target.conversationId ?? activeConversationId;
    recordSilanExpandToThread({
      threadRef: scopeThreadRef(targetEnvId, target.threadId),
      origin: {
        kind: "topic",
        explicitEnvironmentId,
        ...(originConversationId === undefined ? {} : { conversationId: originConversationId }),
      },
      scrollEnvironmentId: targetEnvId,
    });
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: targetEnvId, threadId: target.threadId },
    });
  };

  const handleIdleClick = () => {
    closeSurfaces();
    setSilanActivePanel(null);
    if (onSilanRoute) {
      focusSilanComposer();
      return;
    }
    const returnConvId = activeConversationId ?? targetTopic?.id;
    void navigate({
      to: "/silan",
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        ...(returnConvId === undefined ? {} : { conversationId: returnConvId }),
      },
    }).then(() => {
      focusSilanComposer();
    });
  };

  const canRunDecisionAction = (action: SilanNowDecisionAction | null): boolean => {
    if (!action || environmentId === null) return false;
    switch (action.kind) {
      case "work":
        return {
          approve: canApproveWork,
          revoke: canRevokeWork,
          accept: canAcceptWork,
          reject: canRejectWork,
        }[action.action];
      case "botDecision":
        return canDecideBot;
      case "botProposal":
        return canMutateBot;
    }
  };

  const executeDecision = async (itemKey: string, action: SilanNowDecisionAction) => {
    if (environmentId === null || pendingKey !== null) return;
    setPendingKey(itemKey);
    setFailedKey(null);
    const commandId = CommandId.make(randomUUID());

    const outcome = await (async () => {
      switch (action.kind) {
        case "work": {
          const baseInput = {
            conversationId: action.conversationId,
            workId: action.workId,
            expectedRevision: action.expectedRevision,
            commandId,
          };
          if (action.action === "approve") {
            return approveWork({ environmentId, input: baseInput });
          }
          if (action.action === "revoke") {
            return revokeWork({ environmentId, input: baseInput });
          }
          if (action.attempt === undefined) return { _tag: "Failure" as const };
          return (action.action === "accept" ? acceptWork : rejectWork)({
            environmentId,
            input: { ...baseInput, attempt: action.attempt },
          });
        }
        case "botDecision":
          return decideBotRequest({
            environmentId,
            input: {
              commandId,
              decisionId: action.decisionId,
              decision: action.decision,
            },
          });
        case "botProposal":
          return mutateBot({
            environmentId,
            input: {
              commandId,
              change: {
                action: action.accept ? "acceptProposal" : "rejectProposal",
                botId: action.botId,
                expectedRevision: action.expectedRevision,
              },
            },
          });
      }
    })();

    if (outcome._tag === "Failure") {
      setFailedKey(itemKey);
    }
    setPendingKey(null);
  };

  const executeRetry = async (itemKey: string, retry: SilanNowRetryAction) => {
    if (environmentId === null || pendingKey !== null || !canStartWork) return;
    setPendingKey(itemKey);
    setFailedKey(null);
    const outcome = await startWork({
      environmentId,
      input: {
        conversationId: retry.conversationId,
        workId: retry.workId,
        expectedRevision: retry.expectedRevision,
        commandId: CommandId.make(randomUUID()),
        instanceId: retry.instanceId,
        model: retry.model,
      },
    });
    if (outcome._tag === "Failure") {
      setFailedKey(itemKey);
    }
    setPendingKey(null);
  };

  const lookLabel = gt("Look", { $context: "silan now jump action" });
  const compactDrawer = isMobile && surface === "sidebar";

  if (nowState.kind === "idle") {
    if (!onSilanRoute) {
      return (
        <section
          aria-label={gt("Now", { $context: "silan now region" })}
          data-silan-now="idle"
          className="relative isolate"
        >
          <div
            data-silan-now-card="paper"
            className={cn(
              "relative z-10 flex flex-col justify-center overflow-hidden",
              compactDrawer ? "gap-0.5 py-2 ps-3" : "gap-1 py-3 ps-3.5",
            )}
          >
            <div className="text-xs leading-4 text-muted-foreground">
              {gt("Now · Topic in progress", { $context: "silan now away eyebrow" })}
            </div>
            {rememberedTopicTitle && !compactDrawer ? (
              <div className="truncate text-sm leading-5 font-medium text-foreground">
                {rememberedTopicTitle}
              </div>
            ) : null}
            <div className="text-xs leading-4">
              <InlineButton tone="default" onClick={handleIdleClick}>
                <CornerDownLeftIcon
                  aria-hidden="true"
                  className="size-3 shrink-0"
                  strokeWidth={1.6}
                />
                <span>{gt("Back to chat with her", { $context: "silan now back to chat" })}</span>
              </InlineButton>
            </div>
            <NowCornerFlower kind="idle" />
          </div>
        </section>
      );
    }

    return (
      <section
        aria-label={gt("Now", { $context: "silan now region" })}
        data-silan-now="idle"
        className="relative isolate"
      >
        <button
          type="button"
          data-silan-now-card="paper"
          onClick={handleIdleClick}
          className={cn(
            "relative z-10 flex w-full cursor-pointer flex-col justify-center overflow-hidden text-start outline-none hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            compactDrawer ? "gap-0.5 py-2 ps-3" : "gap-1 py-3 ps-3.5",
          )}
        >
          <span className="flex items-center gap-1.5 text-xs leading-4 text-muted-foreground">
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
            <span>{gt("Now · Autonomy: normal", { $context: "silan now idle eyebrow" })}</span>
          </span>
          <span className="min-w-0 truncate text-sm leading-5 font-medium text-foreground">
            {activeSpaceCount > 0
              ? gt("Nothing urgent · {count} spaces active", {
                  count: activeSpaceCount,
                  $context: "silan now idle spaces headline",
                })
              : gt("Nothing urgent, call me anytime", {
                  $context: "silan now idle empty headline",
                })}
          </span>
          <NowCornerFlower kind="idle" />
        </button>
      </section>
    );
  }

  if (nowState.kind === "off") {
    const syncTime = formatSyncTime(nowState.lastSyncedAt, locale);
    const offlineBusy = pendingKey === "offline-reconnect";
    return (
      <section
        aria-label={gt("Now", { $context: "silan now region" })}
        data-silan-now="off"
        className="relative isolate"
      >
        <div
          data-silan-now-card="paper"
          className={cn(
            "relative z-10 flex flex-col gap-1 overflow-hidden",
            compactDrawer ? "py-2 ps-3" : "py-3 ps-3",
          )}
        >
          <div className="text-sm leading-5 font-medium text-foreground wrap-anywhere">
            {gt("Can't reach {machine}", {
              machine: machineLabel,
              $context: "silan now offline title",
            })}
          </div>
          <div className="text-xs leading-4 text-muted-foreground wrap-anywhere">
            {syncTime
              ? gt("Last synced {time}, reconnecting", {
                  time: syncTime,
                  $context: "silan now offline fact",
                })
              : gt("Reconnecting", { $context: "silan now offline fact" })}
          </div>
          {environmentId !== null ? (
            <div className="pt-1 text-xs">
              <InlineButton
                tone="default"
                disabled={offlineBusy}
                onClick={() => {
                  setPendingKey("offline-reconnect");
                  void retryConnection(environmentId).finally(() => setPendingKey(null));
                }}
              >
                {gt("Reconnect now", { $context: "silan now offline action" })}
              </InlineButton>
            </div>
          ) : null}
          <NowCornerFlower kind="off" />
        </div>
      </section>
    );
  }

  if (nowState.kind === "done") {
    const { item } = nowState;
    return (
      <section
        aria-label={gt("Now", { $context: "silan now region" })}
        data-silan-now="done"
        className="relative isolate"
      >
        <div
          data-silan-now-card="paper"
          className={cn(
            "relative z-10 flex flex-col gap-1 overflow-hidden",
            compactDrawer ? "py-2 ps-3" : "py-3 ps-3",
          )}
        >
          <div className="text-sm leading-5 font-medium text-foreground wrap-anywhere">
            {item.title}
          </div>
          <div className="text-xs leading-4 text-muted-foreground wrap-anywhere">
            {formatDoneFact(item.fact, gt)}
          </div>
          <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
            {item.jumpTarget ? (
              <InlineButton
                tone="default"
                onClick={() => navigateToTarget(item.jumpTarget!, environmentId)}
              >
                {lookLabel}
              </InlineButton>
            ) : null}
            <InlineButton tone="muted" onClick={() => dismissSilanNowDoneItem(item.key)}>
              {gt("Got it", { $context: "silan now done dismiss" })}
            </InlineButton>
          </div>
          <NowCornerFlower kind="idle" />
        </div>
      </section>
    );
  }

  // Cobalt active states: `wait`, `err`, `work`.
  const itemCount = nowState.items.length;
  const rawIndex = selectedIndexByKind[nowState.kind] ?? 0;
  const activeIndex = itemCount > 0 ? Math.min(rawIndex, itemCount - 1) : 0;
  const setActiveIndex = (next: number) => {
    setSelectedIndexByKind((previous) => ({
      ...previous,
      [nowState.kind]: ((next % itemCount) + itemCount) % itemCount,
    }));
  };

  const showStackedLayers = surface === "sidebar" && itemCount > 1;
  const stackDepth = !showStackedLayers ? 0 : itemCount >= 3 ? 2 : 1;

  if (nowState.kind === "wait") {
    const item = nowState.items[activeIndex]!;
    const busy = pendingKey === item.key;
    const primaryReady = canRunDecisionAction(item.primaryAction);
    const secondaryReady = canRunDecisionAction(item.secondaryAction);
    const jumpAsPrimary = !primaryReady && !secondaryReady && item.jumpTarget !== null;

    return (
      <section
        aria-label={gt("Now", { $context: "silan now region" })}
        data-silan-now="wait"
        data-stack-depth={stackDepth > 0 ? String(stackDepth) : undefined}
        className={cn(
          "relative isolate",
          stackDepth === 1 && "pb-1.5",
          stackDepth === 2 && "pb-2.5",
        )}
      >
        <div
          data-silan-now-card="cobalt"
          className={cn(
            "relative z-10 flex flex-col gap-1 overflow-hidden",
            compactDrawer ? "py-2.5 ps-3" : "py-3 ps-3",
          )}
        >
          <div className="flex items-start gap-2 min-w-0">
            {item.avatar ? (
              <SilanCompanionAvatar
                avatar={item.avatar}
                state="wait"
                surface="cobalt"
                className="mt-0.5"
              />
            ) : null}
            <span className="min-w-0 flex-1 text-sm leading-5 font-medium wrap-anywhere">
              {item.title}
            </span>
          </div>
          <div data-silan-now-sub="cobalt" className="text-xs leading-4 wrap-anywhere">
            {item.actorName ? `${item.actorName} · ` : null}
            {formatWaitFact(item.fact, gt)}
          </div>
          {failedKey === item.key ? (
            <div role="alert" className="text-xs leading-4">
              {gt("Could not update this task. Try again.")}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5 pt-1.5">
            {primaryReady && item.primaryAction ? (
              <button
                type="button"
                data-silan-now-btn="primary"
                disabled={busy}
                onClick={() => void executeDecision(item.key, item.primaryAction!)}
              >
                {decisionButtonLabel(item.primaryAction.labelKind, gt)}
              </button>
            ) : jumpAsPrimary && item.jumpTarget ? (
              <button
                type="button"
                data-silan-now-btn="primary"
                onClick={() => navigateToTarget(item.jumpTarget!, environmentId)}
              >
                {lookLabel}
              </button>
            ) : null}
            {secondaryReady && item.secondaryAction ? (
              <button
                type="button"
                data-silan-now-btn="secondary"
                disabled={busy}
                onClick={() => void executeDecision(item.key, item.secondaryAction!)}
              >
                {decisionButtonLabel(item.secondaryAction.labelKind, gt)}
              </button>
            ) : null}
            {!jumpAsPrimary && item.jumpTarget ? (
              <button
                type="button"
                data-silan-now-btn="text"
                className="ms-1.5"
                onClick={() => navigateToTarget(item.jumpTarget!, environmentId)}
              >
                {lookLabel}
              </button>
            ) : null}
          </div>
          <NowPaginationDots
            count={itemCount}
            activeIndex={activeIndex}
            onSelect={setActiveIndex}
          />
          <NowCornerFlower kind="wait" />
        </div>
        {stackDepth >= 1 ? <span aria-hidden="true" data-silan-now-layer="1" /> : null}
        {stackDepth >= 2 ? <span aria-hidden="true" data-silan-now-layer="2" /> : null}
      </section>
    );
  }

  if (nowState.kind === "err") {
    const item = nowState.items[activeIndex]!;
    const busy = pendingKey === item.key;
    const headline = item.actorName
      ? gt("{actor} didn't finish: {task}", {
          actor: item.actorName,
          task: item.taskTitle,
          $context: "silan now error headline with actor",
        })
      : gt("Didn't work: {task}", {
          task: item.taskTitle,
          $context: "silan now error headline",
        });

    return (
      <section
        aria-label={gt("Now", { $context: "silan now region" })}
        data-silan-now="err"
        data-stack-depth={stackDepth > 0 ? String(stackDepth) : undefined}
        className={cn(
          "relative isolate",
          stackDepth === 1 && "pb-1.5",
          stackDepth === 2 && "pb-2.5",
        )}
      >
        <div
          data-silan-now-card="cobalt"
          className={cn(
            "relative z-10 flex flex-col gap-1 overflow-hidden",
            compactDrawer ? "py-2.5 ps-3" : "py-3 ps-3",
          )}
        >
          <div className="flex items-start gap-2 min-w-0">
            {item.avatar ? (
              <SilanCompanionAvatar
                avatar={item.avatar}
                state="err"
                surface="cobalt"
                className="mt-0.5"
              />
            ) : null}
            <span className="min-w-0 flex-1 text-sm leading-5 font-medium wrap-anywhere">
              {headline}
            </span>
          </div>
          <div data-silan-now-sub="cobalt" className="text-xs leading-4 wrap-anywhere">
            {formatErrorFact(item.fact, gt)}
          </div>
          {failedKey === item.key ? (
            <div role="alert" className="text-xs leading-4">
              {gt("Could not update this task. Try again.")}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5 pt-1.5">
            {item.jumpTarget ? (
              <button
                type="button"
                data-silan-now-btn="primary"
                onClick={() => navigateToTarget(item.jumpTarget!, environmentId)}
              >
                {lookLabel}
              </button>
            ) : null}
            {item.retryAction && canStartWork ? (
              <button
                type="button"
                data-silan-now-btn="secondary"
                disabled={busy}
                onClick={() => void executeRetry(item.key, item.retryAction!)}
              >
                {gt("Have them retry", { $context: "silan now retry action" })}
              </button>
            ) : null}
          </div>
          <NowPaginationDots
            count={itemCount}
            activeIndex={activeIndex}
            onSelect={setActiveIndex}
          />
          <NowCornerFlower kind="err" />
        </div>
        {stackDepth >= 1 ? <span aria-hidden="true" data-silan-now-layer="1" /> : null}
        {stackDepth >= 2 ? <span aria-hidden="true" data-silan-now-layer="2" /> : null}
      </section>
    );
  }

  // `work` state
  const item = nowState.items[activeIndex]!;
  const workingHeadline = item.actorName
    ? gt("I'm waiting on {actor}: {task}", {
        actor: item.actorName,
        task: item.taskTitle,
        $context: "silan now working headline with actor",
      })
    : gt("I'm following {task}", {
        task: item.taskTitle,
        $context: "silan now working headline",
      });

  return (
    <section
      aria-label={gt("Now", { $context: "silan now region" })}
      data-silan-now="work"
      data-stack-depth={stackDepth > 0 ? String(stackDepth) : undefined}
      className={cn("relative isolate", stackDepth === 1 && "pb-1.5", stackDepth === 2 && "pb-2.5")}
    >
      <div
        data-silan-now-card="cobalt"
        className={cn(
          "relative z-10 flex flex-col gap-1 overflow-hidden",
          compactDrawer ? "py-2.5 ps-3" : "py-3 ps-3",
        )}
      >
        <div className="flex items-center gap-2 min-w-0">
          <SilanCompanionAvatar avatar={item.avatar} state="work" surface="cobalt" />
          <span className="min-w-0 flex-1 truncate text-sm leading-5 font-medium">
            {workingHeadline}
          </span>
          {itemCount > 1 ? (
            <button
              type="button"
              data-silan-now-count=""
              aria-label={gt("Next item", { $context: "silan now pagination next" })}
              className="shrink-0 cursor-pointer bg-transparent p-0 text-xs tabular-nums outline-none focus-visible:underline"
              onClick={() => setActiveIndex(activeIndex + 1)}
            >
              +{itemCount - 1}
            </button>
          ) : null}
        </div>
        <div data-silan-now-sub="cobalt" className="text-xs leading-4 truncate">
          {formatWorkFact(item.fact, gt)}
        </div>
        <div className="flex items-center justify-between gap-2 pt-1">
          {item.jumpTarget ? (
            <button
              type="button"
              data-silan-now-btn="text"
              onClick={() => navigateToTarget(item.jumpTarget!, environmentId)}
            >
              {lookLabel}
            </button>
          ) : (
            <span />
          )}
          <NowPaginationDots
            count={itemCount}
            activeIndex={activeIndex}
            onSelect={setActiveIndex}
          />
        </div>
        <NowCornerFlower kind="work" />
      </div>
      {stackDepth >= 1 ? <span aria-hidden="true" data-silan-now-layer="1" /> : null}
      {stackDepth >= 2 ? <span aria-hidden="true" data-silan-now-layer="2" /> : null}
    </section>
  );
}
