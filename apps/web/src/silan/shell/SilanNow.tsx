import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  formatSilanRunnerName,
  resolveSilanSurfaceGate,
  SILAN_FLOWER_PATH,
  type SilanNowDecisionAction,
  type SilanNowDoneFact,
  type SilanNowErrorFact,
  type SilanNowJumpTarget,
  type SilanNowRetryAction,
  type SilanNowWaitFact,
  type SilanNowWorkFact,
} from "@t3tools/client-runtime/state/silan";
import {
  AuthSettingsWriteScope,
  CommandId,
  DEFAULT_SILAN_DELEGATION_SETTINGS,
  type EnvironmentId,
} from "@t3tools/contracts";
import type { SilanDelegationAskRule } from "@t3tools/contracts/silan/delegation";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { useGT, useLocale } from "gt-react";
import { CheckIcon, ChevronDownIcon, CornerDownLeftIcon } from "lucide-react";
import { useState } from "react";

import { exitHostedPreview, useCloudAuthSnapshot } from "../../cloud/cloudAuthBridge";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { AddEnvironmentDialog } from "../../components/settings/AddEnvironmentDialog";
import { InlineButton } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { useSidebar } from "../../components/ui/sidebar";
import { environmentCatalog } from "../../connection/catalog";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { cn, randomUUID } from "../../lib/utils";
import { useEnvironments, useRelayEnvironmentDiscovery } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useEnvironmentScope } from "../../state/session";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  buildSilanAutonomySettingsPatch,
  resolveSilanAutonomyLevel,
  type SilanAutonomyLevel,
} from "../settings/silanDelegation.logic";
import { SilanCompanionAvatar } from "../silanAvatars";
import { resolveSilanTopicDisplayTitle } from "../spaces/silanSpaces.logic";
import { useSilanSpacesState } from "../spaces/silanSpacesState";
import { parseActiveSilanSpaceId } from "./silanCompanionNavigation";
import { resolveSilanMachineDisplayLabel } from "./silanMachineLabel.logic";
import { useSilanReturnToChat } from "./silanNavigation";
import {
  dismissSilanNowDoneItem,
  rememberSilanRouteSelection,
  setSilanActivePanel,
  useSilanRememberedConversationId,
  useSilanShellEnvironmentState,
} from "./silanShellState";
import { recordSilanExpandToThread } from "./silanThreadReturn";
import { resolveSilanUnconnectedNowMode } from "./silanUnconnectedSidebar.logic";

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

type CornerFlowerKind = "idle" | "off" | "wait" | "work" | "err" | "signed-out";

function NowCornerFlower({ kind }: { readonly kind: CornerFlowerKind }) {
  return (
    <svg
      aria-hidden="true"
      data-silan-now-flower={kind}
      viewBox="-1.06 -1.06 1.06 1.06"
      className="pointer-events-none absolute right-0 bottom-0 select-none"
    >
      {kind === "signed-out" ? (
        <path d={SILAN_FLOWER_PATH} fill="var(--silan-white)" />
      ) : kind === "wait" ? (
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
        case "credentialUse":
          return gt("Uses saved credentials");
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
      return fact.text ?? gt("Needs your input before continuing", { $context: "silan now" });
    case "botDecisionKind":
      return {
        command: gt("Wants to run an external command", { $context: "silan now" }),
        fileChange: gt("Wants to change files outside usual bounds", { $context: "silan now" }),
        clarification: gt("Needs your decision to continue", { $context: "silan now" }),
        boundary: gt("Touched files outside the workspace", { $context: "silan now" }),
        delegation: gt("Wants to involve another companion", { $context: "silan now" }),
      }[fact.decisionKind];
    case "threadPending":
      return {
        approval: gt("Waiting for approval in thread", { $context: "silan now" }),
        input: gt("Waiting for your reply in thread", { $context: "silan now" }),
        plan: gt("Plan ready for your approval", { $context: "silan now" }),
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

function SilanNowAutonomyTrigger({
  environmentId,
}: {
  readonly environmentId: EnvironmentId | null;
}) {
  const gt = useGT();
  if (environmentId === null) {
    return (
      <span className="inline-flex items-center gap-0.5 text-2xs leading-3.75 text-muted-foreground">
        {gt("Autonomy: {level}", {
          level: gt("Usual", { $context: "silan autonomy tier" }),
          $context: "silan now autonomy label",
        })}
      </span>
    );
  }
  return <SilanNowAutonomyPopover environmentId={environmentId} />;
}

function SilanNowAutonomyPopover({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const delegation = settings.silanDelegation ?? DEFAULT_SILAN_DELEGATION_SETTINGS;
  const activeLevel = resolveSilanAutonomyLevel(delegation);

  const tiers: ReadonlyArray<{
    readonly level: SilanAutonomyLevel;
    readonly label: string;
    readonly description: string;
  }> = [
    {
      level: "askAll",
      label: gt("Ask me more", { $context: "silan autonomy tier" }),
      description: gt("Always confirm before changes or delegation", {
        $context: "silan autonomy tier description",
      }),
    },
    {
      level: "normal",
      label: gt("Usual", { $context: "silan autonomy tier" }),
      description: gt("Auto-approve routine steps, ask before external or out-of-bounds actions", {
        $context: "silan autonomy tier description",
      }),
    },
    {
      level: "autonomous",
      label: gt("Ask me less", { $context: "silan autonomy tier" }),
      description: gt("Act within boundaries and log decisions in Decided for you", {
        $context: "silan autonomy tier description",
      }),
    },
  ];

  const activeTier = tiers.find((tier) => tier.level === activeLevel) ?? tiers[1]!;

  const selectLevel = (nextLevel: SilanAutonomyLevel) => {
    setOpen(false);
    if (!canWrite || nextLevel === activeLevel) return;
    updateSettings({
      silanDelegation: buildSilanAutonomySettingsPatch(delegation, nextLevel),
    });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-silan-now-autonomy-trigger=""
            aria-label={gt("Autonomy: {level}", {
              level: activeTier.label,
              $context: "silan now autonomy label",
            })}
            onClick={(event) => event.stopPropagation()}
            className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1 py-px text-2xs leading-3.75 text-muted-foreground transition-colors outline-none hover:bg-silan-accent-surface hover:text-primary focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
          />
        }
      >
        <span>
          {gt("Autonomy: {level}", {
            level: activeTier.label,
            $context: "silan now autonomy label",
          })}
        </span>
        <ChevronDownIcon
          aria-hidden="true"
          className="size-3 shrink-0 opacity-75"
          strokeWidth={1.6}
        />
      </PopoverTrigger>
      <PopoverPopup align="start" side="bottom" sideOffset={6} padding="none">
        <div
          role="radiogroup"
          aria-label={gt("Autonomy level", { $context: "silan autonomy menu" })}
          className="flex w-56 flex-col gap-0.5 p-1.5"
        >
          {tiers.map((tier) => {
            const selected = tier.level === activeLevel;
            return (
              <button
                key={tier.level}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={!canWrite}
                onClick={() => selectLevel(tier.level)}
                className={cn(
                  "flex w-full cursor-pointer items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-start outline-none transition-colors disabled:pointer-events-none disabled:opacity-50",
                  selected
                    ? "bg-silan-accent-surface"
                    : "hover:bg-silan-row focus-visible:bg-silan-row",
                )}
              >
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      "block text-xs leading-4 font-medium",
                      selected ? "text-primary" : "text-foreground",
                    )}
                  >
                    {tier.label}
                  </span>
                  <span className="mt-0.5 block text-2xs leading-3.75 text-muted-foreground">
                    {tier.description}
                  </span>
                </span>
                {selected ? (
                  <CheckIcon
                    aria-hidden="true"
                    className="mt-0.5 size-3.5 shrink-0 text-primary"
                    strokeWidth={1.8}
                  />
                ) : null}
              </button>
            );
          })}
        </div>
      </PopoverPopup>
    </Popover>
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
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  const discovery = useRelayEnvironmentDiscovery();
  const cloudAuth = useCloudAuthSnapshot();

  const [selectedIndexByKind, setSelectedIndexByKind] = useState<Record<string, number>>({});
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);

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
      if (onSilanRoute && activeConversationId === target.conversationId) {
        const pendingCard = document.querySelector<HTMLElement>(
          "[data-silan-credential-request-card='pending'], [data-silan-ask]",
        );
        if (pendingCard) {
          pendingCard.scrollIntoView({ behavior: "smooth", block: "center" });
          return;
        }
      }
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

  const returnToChat = useSilanReturnToChat();

  const handleIdleClick = () => {
    void returnToChat({
      fallbackConversationId: targetTopic?.id,
      onBeforeNavigate: closeSurfaces,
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

  const lookLabel = gt("View", { $context: "silan now jump action" });
  const compactDrawer = isMobile && surface === "sidebar";
  const unconnectedMode = resolveSilanUnconnectedNowMode({
    surfaceGate: resolveSilanSurfaceGate(selection, true),
    cloudEnabled: hasCloudPublicConfig(),
    clerkLoaded: cloudAuth.loaded,
    clerkSignedIn: cloudAuth.signedIn,
  });

  if (unconnectedMode !== "connected") {
    const openPairing = () => {
      setPairingError(null);
      setPairingOpen(true);
    };

    const handleSignIn = () => {
      closeSurfaces();
      if (cloudAuth.openSignIn) {
        cloudAuth.openSignIn();
      } else {
        exitHostedPreview();
      }
    };

    return (
      <>
        {unconnectedMode === "signed-out" ? (
          <section
            aria-label={gt("Now", { $context: "silan now region" })}
            data-silan-now="signed-out"
            className="relative isolate"
          >
            <div
              data-silan-now-card="cobalt"
              className="relative z-10 flex flex-col gap-1 overflow-hidden"
            >
              <div
                data-silan-now-sub="cobalt"
                className="flex items-center gap-1.5 text-2xs leading-3.75"
              >
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-white" />
                <span>
                  {gt("Now · Not signed in", { $context: "silan now signed out eyebrow" })}
                </span>
              </div>
              <div data-silan-now-hl="" className="relative z-10 wrap-anywhere">
                {gt("Sign in to reach your computer", {
                  $context: "silan now signed out headline",
                })}
              </div>
              <div
                data-silan-now-sub="cobalt"
                className="relative z-10 text-xs leading-4.5 wrap-anywhere"
              >
                {gt("Browse only until you sign in", {
                  $context: "silan now signed out subtitle",
                })}
              </div>
              <div className="relative z-10 flex flex-wrap items-center gap-1.5 pt-1.5">
                <button type="button" data-silan-now-btn="primary" onClick={handleSignIn}>
                  {gt("Sign in", { $context: "silan now sign in button" })}
                </button>
                <button type="button" data-silan-now-btn="secondary" onClick={openPairing}>
                  {gt("Pairing code", { $context: "silan pairing code action" })}
                </button>
              </div>
              <NowCornerFlower kind="signed-out" />
            </div>
          </section>
        ) : (
          <section
            aria-label={gt("Now", { $context: "silan now region" })}
            data-silan-now="no-computer"
            className="relative isolate"
          >
            <div
              data-silan-now-card="paper"
              className="relative z-10 flex flex-col gap-1 overflow-hidden"
            >
              <div className="flex items-center gap-1.5 text-2xs leading-3.75 text-muted-foreground">
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full border border-muted-foreground/80"
                />
                <span>
                  {gt("Now · No computer online", {
                    $context: "silan now no online computer eyebrow",
                  })}
                </span>
              </div>
              <div data-silan-now-hl="" className="relative z-10 text-foreground wrap-anywhere">
                {gt("Open Silan on your computer to connect", {
                  $context: "silan now no online computer headline",
                })}
              </div>
              <div className="relative z-10 flex flex-wrap items-center gap-3 pt-1 text-xs">
                <InlineButton
                  tone="default"
                  disabled={discovery.refreshing}
                  onClick={() => void refreshRelayEnvironments()}
                >
                  {discovery.refreshing
                    ? gt("Refreshing…", { $context: "silan now refreshing" })
                    : gt("Refresh", { $context: "silan now refresh" })}
                </InlineButton>
                <InlineButton tone="muted" onClick={openPairing}>
                  {gt("Pairing code", { $context: "silan pairing code action" })}
                </InlineButton>
              </div>
              <NowCornerFlower kind="idle" />
            </div>
          </section>
        )}

        {pairingOpen ? (
          <AddEnvironmentDialog
            open
            routeTarget={null}
            error={pairingError}
            savedEnvironments={[]}
            showTrigger={false}
            initialAdvancedOpen
            onOpenChange={setPairingOpen}
            onErrorChange={setPairingError}
          />
        ) : null}
      </>
    );
  }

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
            className="relative z-10 flex flex-col justify-center gap-1 overflow-hidden"
          >
            <div className="flex flex-wrap items-center gap-1 text-2xs leading-3.75 text-muted-foreground">
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
              <span>{gt("Now", { $context: "silan now eyebrow prefix" })}</span>
              <span aria-hidden="true">·</span>
              <SilanNowAutonomyTrigger environmentId={environmentId} />
            </div>
            {rememberedTopicTitle && !compactDrawer ? (
              <div data-silan-now-hl="" className="truncate text-foreground">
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
                <span>{gt("Return to chat", { $context: "silan now back to chat" })}</span>
              </InlineButton>
            </div>
            <NowCornerFlower kind="idle" />
          </div>
        </section>
      );
    }

    const idleHeadline =
      activeSpaceCount > 0
        ? gt("Nothing urgent · {count, plural, one {# active space} other {# active spaces}}", {
            count: activeSpaceCount,
            $context: "silan now idle spaces headline",
          })
        : gt("Nothing urgent, ready when you are", {
            $context: "silan now idle empty headline",
          });

    return (
      <section
        aria-label={gt("Now", { $context: "silan now region" })}
        data-silan-now="idle"
        className="relative isolate"
      >
        <div
          data-silan-now-card="paper"
          className="relative z-10 flex w-full flex-col justify-center gap-1 overflow-hidden text-start"
        >
          <div className="flex flex-wrap items-center gap-1 text-2xs leading-3.75 text-muted-foreground">
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
            <span>{gt("Now", { $context: "silan now eyebrow prefix" })}</span>
            <span aria-hidden="true">·</span>
            <SilanNowAutonomyTrigger environmentId={environmentId} />
          </div>
          <button
            type="button"
            data-silan-now-hl=""
            onClick={handleIdleClick}
            className="min-w-0 cursor-pointer truncate rounded-sm text-start text-foreground outline-none hover:text-primary focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {idleHeadline}
          </button>
          <NowCornerFlower kind="idle" />
        </div>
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
          className="relative z-10 flex flex-col gap-1 overflow-hidden"
        >
          <div data-silan-now-hl="" className="text-foreground wrap-anywhere">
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
          className="relative z-10 flex flex-col gap-1 overflow-hidden"
        >
          <div data-silan-now-hl="" className="text-foreground wrap-anywhere">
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
          className="relative z-10 flex flex-col gap-1 overflow-hidden"
        >
          <div
            data-silan-now-sub="cobalt"
            className="flex items-center gap-1.5 text-2xs leading-3.75"
          >
            <span>{gt("Now · Needs approval", { $context: "silan now wait eyebrow" })}</span>
            {itemCount > 1 ? (
              <span data-silan-mono="" className="ms-auto tabular-nums">
                {`${activeIndex + 1}/${itemCount}`}
              </span>
            ) : null}
          </div>
          <div className="flex items-start gap-2 min-w-0">
            {item.avatar ? (
              <SilanCompanionAvatar
                avatar={item.avatar}
                state="wait"
                surface="cobalt"
                className="mt-0.5"
              />
            ) : null}
            <span data-silan-now-hl="" className="min-w-0 flex-1 wrap-anywhere">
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
      ? gt("{actor} could not finish: {task}", {
          actor: item.actorName,
          task: item.taskTitle,
          $context: "silan now error headline with actor",
        })
      : gt("Could not finish: {task}", {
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
          className="relative z-10 flex flex-col gap-1 overflow-hidden"
        >
          <div
            data-silan-now-sub="cobalt"
            className="flex items-center gap-1.5 text-2xs leading-3.75"
          >
            <span>{gt("Now · Needs attention", { $context: "silan now err eyebrow" })}</span>
            {itemCount > 1 ? (
              <span data-silan-mono="" className="ms-auto tabular-nums">
                {`${activeIndex + 1}/${itemCount}`}
              </span>
            ) : null}
          </div>
          <div className="flex items-start gap-2 min-w-0">
            {item.avatar ? (
              <SilanCompanionAvatar
                avatar={item.avatar}
                state="err"
                surface="cobalt"
                className="mt-0.5"
              />
            ) : null}
            <span data-silan-now-hl="" className="min-w-0 flex-1 wrap-anywhere">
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
                {gt("Retry", { $context: "silan now retry action" })}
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
    ? gt("Waiting on {actor}: {task}", {
        actor: item.actorName,
        task: item.taskTitle,
        $context: "silan now working headline with actor",
      })
    : gt("Following {task}", {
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
        className="relative z-10 flex flex-col gap-1 overflow-hidden"
      >
        <div
          data-silan-now-sub="cobalt"
          className="flex items-center gap-1.5 text-2xs leading-3.75"
        >
          <span>{gt("Now · In progress", { $context: "silan now work eyebrow" })}</span>
          {itemCount > 1 ? (
            <button
              type="button"
              data-silan-now-count=""
              aria-label={gt("Next item", { $context: "silan now pagination next" })}
              className="ms-auto shrink-0 cursor-pointer bg-transparent p-0 text-2xs leading-3.75 tabular-nums outline-none focus-visible:underline"
              onClick={() => setActiveIndex(activeIndex + 1)}
            >
              +{itemCount - 1}
            </button>
          ) : null}
        </div>
        <div className="flex items-center gap-2 min-w-0">
          <SilanCompanionAvatar avatar={item.avatar} state="work" surface="cobalt" />
          <span data-silan-now-hl="" className="min-w-0 flex-1 truncate">
            {workingHeadline}
          </span>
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
