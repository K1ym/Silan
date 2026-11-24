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
import { BookIcon, ChevronDownIcon, InboxIcon, SquarePenIcon } from "lucide-react";
import { useState, type ReactElement } from "react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { useSidebar } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { useEnvironments } from "../../state/environments";
import { silan } from "../../state/silan";
import {
  rememberSilanRouteSelection,
  setSilanActivePanel,
  silanActivePanelAtom,
  toggleSilanActivePanel,
  useSilanShellEnvironmentState,
  type SilanPanel,
} from "./silanShellState";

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

export function SilanSidebarHeader() {
  const gt = useGT();
  const locale = useLocale();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const { environments } = useEnvironments();
  const activePanel = useAtomValue(silanActivePanelAtom);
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
  const selectedEnvironmentKnown = selectedEnvironment !== undefined;
  const showEnvironmentSwitcher =
    environments.length > 1 || (!selectedEnvironmentKnown && environments.length > 0);
  const machineLabel = selectedEnvironment?.label ?? gt("This machine");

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
        if (sentence.noBots) {
          return sentence.morning
            ? gt("Morning. Just me right now, tell me anytime and I'll bring help if needed.", {
                $context: "silan header idle morning no bots sentence",
              })
            : gt("Just me right now, tell me anytime and I'll bring help if needed.", {
                $context: "silan header idle no bots sentence",
              });
        }
        return sentence.morning
          ? gt("Morning. Nothing on my plate, tell me anytime.", {
              $context: "silan header idle morning sentence",
            })
          : gt("Nothing on my plate, tell me anytime.", {
              $context: "silan header idle sentence",
            });
    }
  })();

  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

  const openHeaderPanel = (panel: Extract<SilanPanel, "matters" | "memory">) => {
    closeMobile();
    if (onSilanRoute) {
      toggleSilanActivePanel(panel);
      return;
    }
    setSilanActivePanel(panel);
    void navigate({
      to: "/silan",
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        ...(activeConversationId === undefined ? {} : { conversationId: activeConversationId }),
      },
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
    const destination = pathname === "/notes" ? "/notes" : "/silan";
    void navigate({
      to: destination,
      search: { environmentId: nextEnvironmentId },
    });
  };

  const needsYouLabel = gt("Needs you", { $context: "silan sidebar header button" });
  const remembersLabel = gt("Remembers", { $context: "silan sidebar header button" });
  const newTopicLabel = gt("New topic");
  const panelReady = environmentId !== null && selection.status === "ready";

  return (
    <header
      data-silan-header=""
      data-selected={onSilanRoute ? "" : undefined}
      className={cn(
        "relative shrink-0 overflow-hidden px-5 pt-4 pb-2",
        isElectron && "drag-region",
      )}
    >
      <svg
        key={`flower-${fadeState.signature}`}
        data-silan-header-flower=""
        data-flower-state={headerState.kind}
        data-silan-header-fade={fadeState.faded ? "" : undefined}
        role="img"
        aria-label={flowerStatusLabels[headerState.kind]}
        viewBox="-1 -1 2 2"
        className="pointer-events-none absolute -top-17.5 -right-17.5 size-[150px] overflow-visible"
      >
        {headerState.flower.layers.map(renderFlowerLayer)}
      </svg>

      <div className="relative z-10 flex min-w-0 items-baseline gap-2 pr-10">
        <span
          data-silan-wordmark=""
          className="text-3xl leading-8 font-normal tracking-tight text-foreground"
        >
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product name, never translated */}
          {"Silan"}
        </span>
        {showEnvironmentSwitcher ? (
          <div className="[-webkit-app-region:no-drag] min-w-0">
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    aria-label={gt("Switch machine", { $context: "silan machine switcher" })}
                  />
                }
              >
                <span className="max-w-24 truncate font-normal">
                  {selectedEnvironmentKnown ? machineLabel : gt("Choose machine")}
                </span>
                {otherMachineNeedsAttention ? (
                  <span
                    aria-hidden
                    data-silan-machine-attention=""
                    className="size-1.5 shrink-0 rounded-full bg-silan-ochre"
                  />
                ) : null}
                <ChevronDownIcon className="size-3 shrink-0" />
              </MenuTrigger>
              <MenuPopup align="start">
                {environments.map((env) => {
                  const attentionCount = attentionByEnvironment.get(env.environmentId) ?? 0;
                  const isCurrent = env.environmentId === environmentId;
                  const phase = env.connection.phase;
                  const statusNote =
                    !isCurrent && attentionCount > 0
                      ? {
                          text: gt("{count} waiting", {
                            count: attentionCount,
                            $context: "silan machine switcher attention count",
                          }),
                          ochre: true,
                        }
                      : phase === "connecting" || phase === "reconnecting"
                        ? { text: gt("Connecting…"), ochre: false }
                        : phase !== "connected"
                          ? {
                              text: gt("Offline", { $context: "silan status label" }),
                              ochre: false,
                            }
                          : isCurrent
                            ? {
                                text: gt("Current", {
                                  $context: "silan machine switcher current",
                                }),
                                ochre: false,
                              }
                            : null;
                  return (
                    <MenuItem
                      key={env.environmentId}
                      onClick={() => switchEnvironment(env.environmentId)}
                    >
                      <span className="truncate">{env.label}</span>
                      {statusNote ? (
                        <span
                          className={cn(
                            "ms-auto ps-3 text-xs",
                            statusNote.ochre
                              ? "text-silan-ochre-foreground"
                              : "text-muted-foreground",
                          )}
                        >
                          {statusNote.text}
                        </span>
                      ) : null}
                    </MenuItem>
                  );
                })}
                <MenuSeparator />
                <MenuItem
                  onClick={() => {
                    closeMobile();
                    void navigate({ to: "/settings/connections" });
                  }}
                >
                  {gt("Manage machines…", { $context: "silan machine switcher" })}
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
        ) : null}
      </div>

      <p className="relative z-10 mt-2 text-xs leading-4 text-muted-foreground">{dayLine}</p>
      <p
        key={`sentence-${fadeState.signature}`}
        data-silan-header-sentence=""
        data-silan-header-fade={fadeState.faded ? "" : undefined}
        className={cn(
          "relative z-10 mt-1 pr-9 text-sm leading-5.5",
          headerState.kind === "off" ? "text-muted-foreground" : "text-foreground",
        )}
      >
        {sentenceText}
      </p>

      <div className="[-webkit-app-region:no-drag] relative z-10 mt-1.5 -ms-1.5 flex items-center gap-0.5">
        <HeaderIconTooltip label={needsYouLabel}>
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={needsYouLabel}
            aria-expanded={onSilanRoute && activePanel === "matters"}
            disabled={!panelReady || !canViewMatters}
            onClick={() => openHeaderPanel("matters")}
          >
            <InboxIcon strokeWidth={1.5} />
          </Button>
        </HeaderIconTooltip>
        <HeaderIconTooltip label={remembersLabel}>
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={remembersLabel}
            aria-expanded={onSilanRoute && activePanel === "memory"}
            disabled={!panelReady || !canViewMemory}
            onClick={() => openHeaderPanel("memory")}
          >
            <BookIcon strokeWidth={1.5} />
          </Button>
        </HeaderIconTooltip>
        <HeaderIconTooltip label={newTopicLabel}>
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={newTopicLabel}
            onClick={startNewTopic}
          >
            <SquarePenIcon strokeWidth={1.5} />
          </Button>
        </HeaderIconTooltip>
      </div>
    </header>
  );
}
