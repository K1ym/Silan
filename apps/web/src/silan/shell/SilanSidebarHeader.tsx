import { useAtomValue } from "@effect/atom-react";
import {
  formatSilanChineseCount,
  SILAN_FLOWER_PATH,
  summarizeSilanEnvironmentFacts,
  type SilanDayPeriod,
  type SilanFlowerStrokeTone,
  type SilanHeaderFlowerLayer,
  type SilanHeaderState,
} from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { useGT, useLocale } from "gt-react";
import { BookIcon, ChevronDownIcon, InboxIcon, SquarePenIcon, XIcon } from "lucide-react";
import { useEffect, useState, type ReactElement, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { useSidebar } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { isElectron } from "../../env";
import { cn, isMacPlatform } from "../../lib/utils";
import { useEnvironments } from "../../state/environments";
import { silan } from "../../state/silan";
import { SilanWordmark } from "../onboarding/SilanBrandMarks";
import { SilanComputerGatePopover } from "./SilanComputerGatePopover";
import { SilanMachineMenu } from "./SilanMachineMenu";
import { resolveSilanMachineDisplayLabel } from "./silanMachineLabel.logic";
import {
  rememberSilanRouteSelection,
  setSilanActivePanel,
  useSilanShellEnvironmentState,
} from "./silanShellState";
import { isSilanComputerGated } from "./silanUnconnectedSidebar.logic";

const noCapability = Atom.make(false);

const STROKE_VAR_BY_TONE: Record<SilanFlowerStrokeTone, string> = {
  cobalt: "var(--silan-header-cobalt)",
  ochre: "var(--silan-header-ochre)",
  brick: "var(--silan-header-brick)",
  idleGrey: "var(--silan-header-idle-grey)",
  errorGrey: "var(--silan-header-error-grey)",
};

function HeaderIconTooltip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}

function formatLocalSyncClock(iso: string | null, locale: string): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(parsed);
}

function renderFlowerLayer(layer: SilanHeaderFlowerLayer, index: number) {
  const stroke = STROKE_VAR_BY_TONE[layer.tone];
  const commonProps = {
    d: SILAN_FLOWER_PATH,
    stroke,
    strokeWidth: layer.strokeWidth,
    opacity: layer.opacity,
    fill: "none" as const,
    vectorEffect: "non-scaling-stroke" as const,
    strokeLinejoin: "round" as const,
    ...(layer.dashed ? { strokeDasharray: "3 4" } : {}),
  };

  if (layer.rotationDelaySeconds !== undefined) {
    const rotatingPath = (
      <path
        data-rotating=""
        style={{ animationDelay: `${layer.rotationDelaySeconds}s` }}
        {...commonProps}
      />
    );
    if (layer.translate) {
      return (
        <g key={index} transform={`translate(${layer.translate[0]} ${layer.translate[1]})`}>
          {rotatingPath}
        </g>
      );
    }
    return <g key={index}>{rotatingPath}</g>;
  }

  const transform = layer.translate
    ? `translate(${layer.translate[0]} ${layer.translate[1]})`
    : layer.scale !== undefined
      ? `scale(${layer.scale})`
      : undefined;

  return <path key={index} transform={transform} {...commonProps} />;
}

export function SilanSidebarHeader({
  machineSlot,
}: {
  readonly machineSlot?: ReactNode;
} = {}) {
  const gt = useGT();
  const locale = useLocale();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const { environments } = useEnvironments();
  const {
    now,
    pathname,
    onSilanRoute,
    explicitEnvironmentId,
    environmentId,
    activeConversationId,
    selection,
    threads,
    delegatedUnderParentKeys,
    headerState,
  } = useSilanShellEnvironmentState();

  const canViewMatters = useAtomValue(
    environmentId === null ? noCapability : silan.mattersCapability(environmentId),
  );
  const canViewWork = useAtomValue(
    environmentId === null ? noCapability : (silan.workCapability?.(environmentId) ?? noCapability),
  );
  const canViewInbox = canViewWork || canViewMatters;
  const canViewMemory = useAtomValue(
    environmentId === null ? noCapability : silan.memoryCapability(environmentId),
  );

  // Fade ~150ms only when the header conclusion/count/period shifts after initial mount.
  const [fadeState, setFadeState] = useState({
    signature: headerState.signature,
    faded: false,
  });
  if (fadeState.signature !== headerState.signature) {
    setFadeState({ signature: headerState.signature, faded: true });
  }

  const selectedEnvironment = environments.find((env) => env.environmentId === environmentId);
  const isNoComputer = isSilanComputerGated(selection);
  const noComputerConnected = isNoComputer || environments.length === 0;
  const showEnvironmentSwitcher = environments.length > 0;
  const machineLabel = resolveSilanMachineDisplayLabel(
    selectedEnvironment?.label,
    gt("This machine", { $context: "silan machine fallback label" }),
  );

  const attentionByEnvironment = new Map<EnvironmentId, number>();
  if (showEnvironmentSwitcher) {
    for (const env of environments) {
      const summary = summarizeSilanEnvironmentFacts({
        now,
        threads: threads.filter((thread) => thread.environmentId === env.environmentId),
        delegatedUnderParentKeys,
      });
      attentionByEnvironment.set(env.environmentId, summary.waitingCount + summary.failedCount);
    }
  }
  const otherMachineNeedsAttention = environments.some(
    (env) =>
      env.environmentId !== environmentId &&
      (attentionByEnvironment.get(env.environmentId) ?? 0) > 0,
  );

  const periodLabels: Record<SilanDayPeriod, string> = {
    morning: gt("morning", { $context: "silan header time of day" }),
    afternoon: gt("afternoon", { $context: "silan header time of day" }),
    evening: gt("evening", { $context: "silan header time of day" }),
    lateNight: gt("late night", { $context: "silan header time of day" }),
  };
  const weekdayLabel = new Intl.DateTimeFormat(locale, { weekday: "short" }).format(now);
  const dayLine = `${weekdayLabel} · ${periodLabels[headerState.period]}`;

  const flowerStatusLabels: Record<SilanHeaderState["kind"], string> = {
    idle: gt("Idle", { $context: "silan status label" }),
    work: gt("Working", { $context: "silan status label" }),
    wait: gt("Needs your OK", { $context: "silan status label" }),
    done: gt("Done", { $context: "silan status label" }),
    err: gt("Didn't work", { $context: "silan status label" }),
    off: gt("Offline", { $context: "silan status label" }),
  };

  const isChinese = locale.toLowerCase().startsWith("zh");
  const countText = (count: number) => (isChinese ? formatSilanChineseCount(count) : String(count));

  const sentenceText = (() => {
    if (noComputerConnected) {
      return gt(
        "No computer connected yet. Once connected, your spaces and conversations will appear here.",
        { $context: "silan header no computer connected sentence" },
      );
    }
    const { sentence } = headerState;
    switch (sentence.kind) {
      case "offline": {
        const time = formatLocalSyncClock(sentence.lastSyncedAt, locale);
        return time
          ? gt("Can't reach {machine}. As of {time}.", {
              machine: machineLabel,
              time,
              $context: "silan header offline with timestamp",
            })
          : gt("Can't reach {machine}. Reconnecting.", {
              machine: machineLabel,
              $context: "silan header offline reconnecting",
            });
      }
      case "failed":
        return gt(
          "{count, plural, one {One thing didn't work. I stopped there for you.} other {{countText} things didn't work. I stopped there for you.}}",
          {
            count: sentence.count,
            countText: countText(sentence.count),
            $context: "silan header failed sentence",
          },
        );
      case "waiting":
        return gt(
          "{count, plural, one {One thing needs your call. The rest can wait.} other {{countText} things need your call. The rest can wait.}}",
          {
            count: sentence.count,
            countText: countText(sentence.count),
            $context: "silan header waiting sentence",
          },
        );
      case "working":
        return sentence.selfApprovedTodayCount > 0
          ? gt(
              "{count, plural, one {Handled one small call today. Watching the rest.} other {Handled {countText} small calls today. Watching the rest.}}",
              {
                count: sentence.selfApprovedTodayCount,
                countText: countText(sentence.selfApprovedTodayCount),
                $context: "silan header working self-approved sentence",
              },
            )
          : gt(
              "{count, plural, one {One thing is underway. I'm watching it.} other {{countText} things are underway. I'm watching them.}}",
              {
                count: sentence.count,
                countText: countText(sentence.count),
                $context: "silan header working sentence",
              },
            );
      case "done":
        return gt(
          "{count, plural, one {Finished one thing today. Say the word anytime.} other {Finished {countText} things today. Say the word anytime.}}",
          {
            count: sentence.count,
            countText: countText(sentence.count),
            $context: "silan header done sentence",
          },
        );
      case "idle":
        return null;
    }
  })();

  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

  const openInboxPage = () => {
    closeMobile();
    setSilanActivePanel(null);
    if (pathname === "/inbox") {
      void navigate({
        to: "/silan",
        search: {
          ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
          ...(activeConversationId === undefined ? {} : { conversationId: activeConversationId }),
        },
      });
      return;
    }
    if (onSilanRoute || pathname === "/notes") {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: activeConversationId,
      });
    }
    void navigate({
      to: "/inbox",
      search: explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId },
    });
  };

  const openRemembersPage = () => {
    closeMobile();
    setSilanActivePanel(null);
    if (pathname === "/her") {
      void navigate({
        to: "/silan",
        search: {
          ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
          ...(activeConversationId === undefined ? {} : { conversationId: activeConversationId }),
        },
      });
      return;
    }
    if (onSilanRoute || pathname === "/notes") {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: activeConversationId,
      });
    }
    void navigate({
      to: "/her",
      search: explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId },
    });
  };

  const startNewTopic = () => {
    closeMobile();
    setSilanActivePanel(null);
    rememberSilanRouteSelection({
      explicitEnvironmentId,
      resolvedEnvironmentId: environmentId,
      conversationId: undefined,
    });
    void navigate({
      to: "/silan",
      search: explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId },
    });
  };

  const switchEnvironment = (nextEnvironmentId: EnvironmentId) => {
    closeMobile();
    setSilanActivePanel(null);
    rememberSilanRouteSelection({
      explicitEnvironmentId: nextEnvironmentId,
      resolvedEnvironmentId: nextEnvironmentId,
      conversationId: undefined,
    });
    const destination =
      pathname === "/inbox"
        ? "/inbox"
        : pathname === "/notes"
          ? "/notes"
          : pathname === "/her"
            ? "/her"
            : "/silan";
    void navigate({
      to: destination,
      search: { environmentId: nextEnvironmentId },
    });
  };

  const needsYouLabel = gt("Needs you", { $context: "silan sidebar header button" });
  const remembersLabel = gt("Remembers", { $context: "silan sidebar header button" });
  const newTopicLabel = gt("New topic");
  const closeSidebarLabel = gt("Close sidebar");
  const panelReady = !noComputerConnected && environmentId !== null && selection.status === "ready";
  const effectiveFlowerKind: SilanHeaderState["kind"] = noComputerConnected
    ? "off"
    : headerState.kind;
  const effectiveFlowerLayers: ReadonlyArray<SilanHeaderFlowerLayer> = noComputerConnected
    ? [
        {
          tone: "idleGrey",
          strokeWidth: 1.1,
          opacity: 0.78,
          dashed: true,
        },
      ]
    : headerState.flower.layers;

  // Mod+Shift+I toggles the "Needs you" (/inbox) page (copy.md §7).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Attaches a window keydown listener for the Mod+Shift+I Needs-you page shortcut while mounted.
  useEffect(() => {
    if (!panelReady || !canViewInbox) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const mod = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
      const otherMod = isMacPlatform(navigator.platform) ? event.ctrlKey : event.metaKey;
      if (!mod || otherMod || event.altKey || !event.shiftKey) return;
      if (event.key.toLowerCase() !== "i") return;
      event.preventDefault();
      openInboxPage();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const machineMenuNode =
    machineSlot !== undefined ? (
      machineSlot
    ) : showEnvironmentSwitcher ? (
      <SilanMachineMenu
        environments={environments}
        environmentId={environmentId}
        selectedEnvironment={selectedEnvironment}
        attentionByEnvironment={attentionByEnvironment}
        otherMachineNeedsAttention={otherMachineNeedsAttention}
        isMobile={isMobile}
        onSwitchEnvironment={switchEnvironment}
        onConnectOtherDevices={() => {
          closeMobile();
          void navigate({ to: "/settings/connections" });
        }}
        onManageDevicesAndAccount={() => {
          closeMobile();
          void navigate({ to: "/settings/connections" });
        }}
      />
    ) : (
      <button
        type="button"
        data-silan-machine-pill="unconnected"
        onClick={() => {
          closeMobile();
          void navigate({ to: "/settings/connections" });
        }}
        className={cn(
          "[-webkit-app-region:no-drag] inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-silan-row px-2.5 font-medium whitespace-nowrap text-muted-foreground transition-colors outline-none hover:bg-silan-row-on hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isMobile ? "h-6 text-2xs" : "h-6 text-xs",
        )}
      >
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full border border-muted-foreground/80"
        />
        <span>{gt("No computer connected", { $context: "silan unconnected capsule" })}</span>
        <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0" />
      </button>
    );

  if (isNoComputer) {
    return (
      <header
        data-silan-header=""
        data-drawer={isMobile ? "true" : undefined}
        data-unconnected="true"
        className={cn(
          "relative flex h-11 shrink-0 items-center justify-between gap-2",
          isMobile ? "px-3.5" : "px-3.5",
          isElectron && "drag-region",
        )}
      >
        <SilanWordmark height={18} className="text-foreground" />
        <div className="[-webkit-app-region:no-drag] flex shrink-0 items-center gap-0.5">
          <SilanComputerGatePopover
            feature="inbox"
            side="bottom"
            align="end"
            onAfterAction={closeMobile}
            trigger={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={needsYouLabel}
                data-silan-gated="no-computer"
              >
                <InboxIcon className="opacity-45" strokeWidth={1.5} />
              </Button>
            }
          />
          <SilanComputerGatePopover
            feature="memories"
            side="bottom"
            align="end"
            onAfterAction={closeMobile}
            trigger={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={remembersLabel}
                data-silan-gated="no-computer"
              >
                <BookIcon className="opacity-45" strokeWidth={1.5} />
              </Button>
            }
          />
          {isMobile ? (
            <HeaderIconTooltip label={closeSidebarLabel}>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={closeSidebarLabel}
                onClick={() => setOpenMobile(false)}
              >
                <XIcon strokeWidth={1.6} />
              </Button>
            </HeaderIconTooltip>
          ) : null}
        </div>
      </header>
    );
  }

  if (isMobile) {
    return (
      <header
        data-silan-header=""
        data-drawer="true"
        data-selected={onSilanRoute ? "" : undefined}
        className={cn("relative shrink-0 px-4 pt-3.5 pb-2.5", isElectron && "drag-region")}
      >
        <svg
          key={`flower-${noComputerConnected ? "unconnected" : fadeState.signature}`}
          data-silan-header-flower=""
          data-flower-state={effectiveFlowerKind}
          data-silan-header-fade={!noComputerConnected && fadeState.faded ? "" : undefined}
          role="img"
          aria-label={flowerStatusLabels[effectiveFlowerKind]}
          viewBox="-1 -1 2 2"
          className="pointer-events-none absolute overflow-visible"
        >
          {effectiveFlowerLayers.map(renderFlowerLayer)}
        </svg>

        <div className="relative z-10 flex min-w-0 items-center gap-1.5">
          <span
            data-silan-wordmark=""
            className="text-xl leading-6.5 font-medium tracking-tight text-foreground"
          >
            {"Silan"}
          </span>
          {machineMenuNode}
          <div className="[-webkit-app-region:no-drag] ms-auto flex shrink-0 items-center gap-0.5">
            <HeaderIconTooltip label={needsYouLabel}>
              <Button
                size="icon-xs"
                variant={pathname === "/inbox" ? "secondary" : "ghost-muted"}
                aria-label={needsYouLabel}
                aria-current={pathname === "/inbox" ? "page" : undefined}
                disabled={!panelReady || !canViewInbox}
                onClick={openInboxPage}
              >
                <InboxIcon strokeWidth={1.5} />
              </Button>
            </HeaderIconTooltip>
            <HeaderIconTooltip label={remembersLabel}>
              <Button
                size="icon-xs"
                variant={pathname === "/her" ? "secondary" : "ghost-muted"}
                aria-label={remembersLabel}
                aria-current={pathname === "/her" ? "page" : undefined}
                disabled={!panelReady || !canViewMemory}
                onClick={openRemembersPage}
              >
                <BookIcon strokeWidth={1.5} />
              </Button>
            </HeaderIconTooltip>
            <HeaderIconTooltip label={newTopicLabel}>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={newTopicLabel}
                disabled={noComputerConnected}
                onClick={startNewTopic}
              >
                <SquarePenIcon strokeWidth={1.5} />
              </Button>
            </HeaderIconTooltip>
            <HeaderIconTooltip label={closeSidebarLabel}>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={closeSidebarLabel}
                onClick={() => setOpenMobile(false)}
              >
                <XIcon strokeWidth={1.6} />
              </Button>
            </HeaderIconTooltip>
          </div>
        </div>

        <p
          key={`sentence-${fadeState.signature}`}
          data-silan-header-fade={fadeState.faded ? "" : undefined}
          className="relative z-10 mt-1 truncate text-2xs leading-3.75 text-muted-foreground"
        >
          <span>{dayLine}</span>
          {sentenceText ? (
            <>
              <span aria-hidden="true">{" · "}</span>
              <span>{sentenceText}</span>
            </>
          ) : null}
        </p>
      </header>
    );
  }

  return (
    <header
      data-silan-header=""
      data-selected={onSilanRoute ? "" : undefined}
      className={cn(
        "relative shrink-0 px-(--silan-hdr-px) pt-(--silan-hdr-pt) pb-2.5",
        isElectron && "drag-region",
      )}
    >
      <svg
        key={`flower-${noComputerConnected ? "unconnected" : fadeState.signature}`}
        data-silan-header-flower=""
        data-flower-state={effectiveFlowerKind}
        data-silan-header-fade={!noComputerConnected && fadeState.faded ? "" : undefined}
        role="img"
        aria-label={flowerStatusLabels[effectiveFlowerKind]}
        viewBox="-1 -1 2 2"
        className="pointer-events-none absolute overflow-visible"
      >
        {effectiveFlowerLayers.map(renderFlowerLayer)}
      </svg>

      <div className="relative z-10 flex min-w-0 flex-wrap items-center gap-2 pr-10">
        <span
          data-silan-wordmark=""
          className="text-xl leading-6.5 font-medium tracking-tight text-foreground"
        >
          {"Silan"}
        </span>
        {machineMenuNode}
      </div>

      <p className="relative z-10 mt-1 text-2xs leading-3.75 text-muted-foreground">{dayLine}</p>
      {sentenceText ? (
        <p
          key={`sentence-${noComputerConnected ? "unconnected" : fadeState.signature}`}
          data-silan-header-sentence=""
          data-silan-header-fade={!noComputerConnected && fadeState.faded ? "" : undefined}
          className={cn(
            "relative z-10 mt-1 pr-9",
            noComputerConnected || headerState.kind === "off"
              ? "text-muted-foreground"
              : "text-foreground",
          )}
        >
          {sentenceText}
        </p>
      ) : null}

      <div
        className={cn(
          "[-webkit-app-region:no-drag] relative z-10 mt-1.5 -ms-1.5 flex items-center gap-0.5",
          noComputerConnected && "opacity-35",
        )}
      >
        <HeaderIconTooltip label={needsYouLabel}>
          <Button
            size="icon-sm"
            variant={pathname === "/inbox" ? "secondary" : "ghost-muted"}
            aria-label={needsYouLabel}
            aria-current={pathname === "/inbox" ? "page" : undefined}
            disabled={!panelReady || !canViewInbox}
            onClick={openInboxPage}
          >
            <InboxIcon strokeWidth={1.5} />
          </Button>
        </HeaderIconTooltip>
        <HeaderIconTooltip label={remembersLabel}>
          <Button
            size="icon-sm"
            variant={pathname === "/her" ? "secondary" : "ghost-muted"}
            aria-label={remembersLabel}
            aria-current={pathname === "/her" ? "page" : undefined}
            disabled={!panelReady || !canViewMemory}
            onClick={openRemembersPage}
          >
            <BookIcon strokeWidth={1.5} />
          </Button>
        </HeaderIconTooltip>
        <HeaderIconTooltip label={newTopicLabel}>
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={newTopicLabel}
            disabled={noComputerConnected}
            onClick={startNewTopic}
          >
            <SquarePenIcon strokeWidth={1.5} />
          </Button>
        </HeaderIconTooltip>
      </div>
    </header>
  );
}
