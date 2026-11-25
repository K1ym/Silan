import { SILAN_FLOWER_PATH } from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { SilanBotId } from "@t3tools/contracts/silan/bots";
import type {
  SilanConversation,
  SilanConversationId,
  SilanMemory,
  SilanUnderstanding,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleDotIcon,
  CircleIcon,
  FileCodeIcon,
  FileTextIcon,
  FolderKanbanIcon,
  GlobeIcon,
  SearchIcon,
  WrenchIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { SilanCompanionAvatar } from "../../silan/silanAvatars";
import { SilanSpaceSeal } from "../../silan/spaces/SilanSpaceSeal";
import { useProjects } from "../../state/entities";
import type { ChatFileAttachment } from "../../types";
import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import type { SilanCitationEntity } from "./SilanEntityChip";
import {
  computeSilanFlowerSettleAngles,
  projectSilanTurnTrace,
  type SilanFlowerStage,
  type SilanLiveToolInput,
  type SilanReasoningSegmentInput,
  type SilanTraceItem,
  type SilanTracePillTarget,
  type SilanTraceSummaryMetrics,
  type SilanTraceVerbKind,
} from "./SilanTurnTrace.logic";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const PAGINATED_DOC_EXT_RE = /\.(?:pdf|docx?|pptx?|xlsx?|odt|odp|ods|epub)$/iu;

export function SilanTurnTrace({
  hostRef,
  explicitEnvironmentId,
  run,
  hasVisibleText,
  bufferDraining,
  hideBudgetOutcome,
  conversationId,
  conversations,
  messageCreatedAt,
  nextMessageCreatedAt,
  combinedText,
  notes,
  memories,
  understandings,
  bots,
  anchoredWorks,
  conversationTitles,
  spacesById,
  fileAttachments,
  canPauseMemory,
  canPauseUnderstanding,
  onOpenNotes,
  onOpenWorkInPanel,
  onOpenEntity,
  onSkipEntityThisTime,
  onPauseEntity,
  onSelectTopic,
  reasoningText,
  liveReasoningRound,
  reasoningSegments,
  thinkingDurationMs,
  liveTools,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly run: SilanRunSummary;
  readonly hasVisibleText: boolean;
  readonly bufferDraining: boolean;
  readonly hideBudgetOutcome?: boolean | undefined;
  readonly conversationId: SilanConversationId;
  readonly conversations?: ReadonlyArray<SilanConversation> | undefined;
  readonly messageCreatedAt: string;
  readonly nextMessageCreatedAt?: string | undefined;
  readonly combinedText: string;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemory>;
  readonly understandings: ReadonlyArray<SilanUnderstanding>;
  readonly bots: ReadonlyArray<{
    readonly id: SilanBotId;
    readonly name: string;
    readonly summary: string;
    readonly avatar: { readonly seed: string };
    readonly defaultRunner: { readonly instanceId: string };
  }>;
  readonly anchoredWorks?: ReadonlyArray<SilanWork> | undefined;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly spacesById?: ReadonlyMap<string, { readonly title: string }> | undefined;
  readonly fileAttachments?: ReadonlyArray<ChatFileAttachment> | undefined;
  readonly canPauseMemory: boolean;
  readonly canPauseUnderstanding: boolean;
  readonly onOpenNotes: (pageId?: SilanWorkObjectId, title?: string) => void;
  readonly onOpenWorkInPanel: (work: SilanWork) => void;
  readonly onOpenEntity: (entity: SilanCitationEntity) => void;
  readonly onSkipEntityThisTime: (entity: SilanCitationEntity) => void;
  readonly onPauseEntity?: ((entity: SilanCitationEntity) => void) | undefined;
  readonly onSelectTopic?: ((conversationId: SilanConversationId) => void) | undefined;
  readonly reasoningText?: string | undefined;
  readonly liveReasoningRound?: number | undefined;
  readonly reasoningSegments?: ReadonlyArray<SilanReasoningSegmentInput> | undefined;
  readonly thinkingDurationMs?: number | undefined;
  readonly liveTools?: ReadonlyArray<SilanLiveToolInput> | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const reducedMotion = useMediaQuery(REDUCED_MOTION_QUERY);
  const allProjects = useProjects();
  const hasWorkspaceProject = allProjects.some(
    (project) => project.environmentId === hostRef.environmentId,
  );

  const findMatchingAttachment = (rawPath: string): ChatFileAttachment | undefined => {
    if (!fileAttachments || fileAttachments.length === 0) return undefined;
    const trimmed = rawPath.trim();
    const base = trimmed.split(/[\\/]/u).pop() ?? trimmed;
    return fileAttachments.find((att) => att.name === trimmed || att.name === base);
  };

  const [trackedReasoningRound, setTrackedReasoningRound] = useState<number | undefined>(
    liveReasoningRound,
  );
  const [liveRoundTenths, setLiveRoundTenths] = useState(0);
  if (trackedReasoningRound !== liveReasoningRound) {
    setTrackedReasoningRound(liveReasoningRound);
    if (liveRoundTenths !== 0) {
      setLiveRoundTenths(0);
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures elapsed time for the active streaming reasoning round until the server persists round durationMs
  useEffect(() => {
    if (liveReasoningRound === undefined) {
      return;
    }
    const startedAt = performance.now();
    const timer = window.setInterval(() => {
      setLiveRoundTenths(Math.max(1, Math.floor((performance.now() - startedAt) / 100)));
    }, 100);
    return () => window.clearInterval(timer);
  }, [liveReasoningRound]);

  const liveReasoningElapsedMs = liveReasoningRound !== undefined ? liveRoundTenths * 100 : 0;

  const trace = projectSilanTurnTrace({
    run,
    hasVisibleText,
    bufferDraining,
    ...(hideBudgetOutcome ? { hideBudgetOutcome: true } : {}),
    conversationId,
    messageCreatedAt,
    ...(nextMessageCreatedAt === undefined ? {} : { nextMessageCreatedAt }),
    combinedText,
    notes,
    memories,
    understandings,
    bots,
    ...(anchoredWorks === undefined ? {} : { anchoredWorks }),
    conversationTitles,
    ...(spacesById === undefined ? {} : { spacesById }),
    canPauseMemory,
    canPauseUnderstanding,
    ...(reasoningText === undefined ? {} : { reasoningText }),
    ...(liveReasoningRound === undefined ? {} : { liveReasoningRound }),
    ...(liveReasoningElapsedMs > 0 ? { liveReasoningElapsedMs } : {}),
    ...(reasoningSegments === undefined ? {} : { reasoningSegments }),
    ...(thinkingDurationMs === undefined ? {} : { thinkingDurationMs }),
    ...(liveTools === undefined ? {} : { liveTools }),
  });

  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);
  const [openInlineKeys, setOpenInlineKeys] = useState<ReadonlySet<string>>(() => new Set());

  const [wasLive, setWasLive] = useState(() => trace.stage !== "settled");
  if (trace.stage !== "settled" && !wasLive) {
    setWasLive(true);
  }

  const [greetingFadeStep, setGreetingFadeStep] = useState<"idle" | "fading" | "hidden">("idle");
  if (!trace.isPureGreeting && greetingFadeStep !== "idle") {
    setGreetingFadeStep("idle");
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds pure casual reply trace bar for 250ms after settling, then fades out cleanly
  useEffect(() => {
    if (!trace.isPureGreeting || !wasLive) {
      return;
    }
    if (reducedMotion) {
      const hideId = window.setTimeout(() => setGreetingFadeStep("hidden"), 250);
      return () => window.clearTimeout(hideId);
    }
    const fadeId = window.setTimeout(() => setGreetingFadeStep("fading"), 250);
    const hideId = window.setTimeout(() => setGreetingFadeStep("hidden"), 430);
    return () => {
      window.clearTimeout(fadeId);
      window.clearTimeout(hideId);
    };
  }, [reducedMotion, trace.isPureGreeting, wasLive]);

  const greetingFadePhase: "visible" | "fading" | "hidden" = !trace.isPureGreeting
    ? "visible"
    : !wasLive
      ? "hidden"
      : greetingFadeStep === "idle"
        ? "visible"
        : greetingFadeStep;

  const [prevStage, setPrevStage] = useState(trace.stage);
  const [liveThinkingTenths, setLiveThinkingTenths] = useState(0);
  if (prevStage !== trace.stage) {
    setPrevStage(trace.stage);
    if (liveThinkingTenths !== 0) {
      setLiveThinkingTenths(0);
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- updates pre-speech elapsed timer only while waiting for first words and stops immediately on streaming/settle
  useEffect(() => {
    if (trace.stage !== "thinking") {
      return;
    }
    const startedAt = performance.now();
    const timer = window.setInterval(() => {
      setLiveThinkingTenths(Math.floor((performance.now() - startedAt) / 100));
    }, 100);
    return () => window.clearInterval(timer);
  }, [trace.stage]);

  const autoExpanded =
    trace.stage === "thinking" &&
    trace.canExpand &&
    ((liveTools?.length ?? 0) > 0 ||
      trace.items.some((item) => item.kind === "step") ||
      liveThinkingTenths >= 6);
  const expanded = manualExpanded ?? autoExpanded;

  const primaryPathRef = useRef<SVGPathElement | null>(null);
  const ochrePathRef = useRef<SVGPathElement | null>(null);
  const stageTimingRef = useRef<{ stage: SilanFlowerStage; startedAtMs: number }>({
    stage: trace.stage,
    startedAtMs: 0,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- glides the 5-petal flower to rest over 320ms via a one-shot Web Animation that detaches completely when finished
  useLayoutEffect(() => {
    const prev = stageTimingRef.current;
    const nowMs = performance.now();
    stageTimingRef.current = { stage: trace.stage, startedAtMs: nowMs };

    if (
      reducedMotion ||
      trace.stage !== "settled" ||
      (prev.stage !== "thinking" && prev.stage !== "streaming")
    ) {
      return;
    }

    const elapsedMs = prev.startedAtMs > 0 ? nowMs - prev.startedAtMs : 450;
    const angles = computeSilanFlowerSettleAngles({
      previousStage: prev.stage,
      elapsedMs,
    });
    const options: KeyframeAnimationOptions = {
      duration: 320,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      fill: "none",
    };

    const primaryAnim = primaryPathRef.current?.animate?.(
      [
        { transform: `rotate(${angles.primaryFromDeg}deg)` },
        { transform: `rotate(${angles.targetDeg}deg)` },
      ],
      options,
    );
    const ochreAnim = ochrePathRef.current?.animate?.(
      [
        { transform: `rotate(${angles.ochreFromDeg}deg)` },
        { transform: `rotate(${angles.targetDeg}deg)` },
      ],
      options,
    );

    return () => {
      primaryAnim?.cancel();
      ochreAnim?.cancel();
    };
  }, [reducedMotion, trace.stage]);

  if (greetingFadePhase === "hidden") {
    return null;
  }

  const toggleInlineDrawer = (drawerKey: string) => {
    setOpenInlineKeys((prev) => {
      const next = new Set(prev);
      if (next.has(drawerKey)) next.delete(drawerKey);
      else next.add(drawerKey);
      return next;
    });
  };

  const renderVerb = (verb: SilanTraceVerbKind): string => {
    switch (verb) {
      case "checkingMemory":
        return gt("Checking memory");
      case "checkedMemory":
        return gt("Checked memory");
      case "savedMemory":
        return gt("Saved memory");
      case "savedRemembrance":
        return gt("Saved remembrance");
      case "revisedMemory":
        return gt("Revised memory");
      case "checkedUnderstanding":
        return gt("Checked understanding");
      case "recordedUnderstanding":
        return gt("Recorded understanding");
      case "revisedUnderstanding":
        return gt("Revised understanding");
      case "retractedUnderstanding":
        return gt("Retracted understanding");
      case "updatedRule":
        return gt("Updated working default");
      case "blockedInference":
        return gt("Blocked inference");
      case "unblockedInference":
        return gt("Unblocked inference");
      case "readingNote":
        return gt("Reading note");
      case "writingNote":
        return gt("Writing note");
      case "readNote":
        return gt("Read note");
      case "createdNote":
        return gt("Created note");
      case "updatedNote":
        return gt("Updated note");
      case "readingFile":
        return gt("Reading file");
      case "readFile":
        return gt("Read file", { $context: "silan turn trace verb" });
      case "searchingNotes":
        return gt("Searching notes");
      case "searchedNotes":
        return gt("Searched notes");
      case "searchingTopics":
        return gt("Searching topics");
      case "searchedTopics":
        return gt("Searched topics");
      case "searchingRecords":
        return gt("Searching records");
      case "searchedRecords":
        return gt("Searched records");
      case "draftingBot":
        return gt("Drafting bot");
      case "draftedBot":
        return gt("Drafted bot");
      case "dispatchingTask":
        return gt("Dispatching task");
      case "dispatchedTask":
        return gt("Dispatched check");
      case "checkedTask":
        return gt("Checked task");
      case "cancelledTask":
        return gt("Cancelled task");
      case "verifiedTask":
        return gt("Verified task");
      case "recordedJudgement":
        return gt("Recorded judgement");
      case "completedSubtask":
        return gt("Completed subtask");
      case "failedSubtask":
        return gt("Subtask failed");
      case "updatedSpace":
        return gt("Updated space");
      case "updatedMatter":
        return gt("Updated progress");
      case "renamedTopic":
        return gt("Renamed topic");
      case "callingTool":
        return gt("Calling tool");
      case "calledTool":
        return gt("Called tool");
      case "failedTool":
        return gt("Tool failed");
    }
  };

  const buildToolSummaryClauses = (metrics: SilanTraceSummaryMetrics): string[] => {
    const clauses: string[] = [];
    if (metrics.readCount > 0) {
      clauses.push(
        gt("{count, plural, one {Read # source} other {Read # sources}}", {
          count: metrics.readCount,
        }),
      );
    }
    if (metrics.searchCount > 0) {
      clauses.push(
        gt("{count, plural, one {Searched # time} other {Searched # times}}", {
          count: metrics.searchCount,
        }),
      );
    }
    if (metrics.wroteNote) {
      clauses.push(gt("Updated note"));
    }
    if (metrics.savedMemory) {
      clauses.push(gt("Saved memory"));
    }
    if (metrics.updatedUnderstanding) {
      clauses.push(gt("Updated understanding"));
    }
    if (metrics.updatedSpace) {
      clauses.push(gt("Updated space"));
    } else if (metrics.updatedMatter) {
      clauses.push(gt("Updated progress"));
    }
    if (metrics.draftedBotName) {
      clauses.push(gt("Drafted bot"));
    }
    if (metrics.dispatchedTask) {
      clauses.push(gt("Dispatched check"));
    }
    if (metrics.failedToolCount > 0) {
      clauses.push(
        gt("{count, plural, one {# tool error} other {# tool errors}}", {
          count: metrics.failedToolCount,
        }),
      );
    } else if (clauses.length === 0 && metrics.otherToolCount > 0) {
      clauses.push(
        gt("{count, plural, one {Used # tool} other {Used # tools}}", {
          count: metrics.otherToolCount,
        }),
      );
    }
    return clauses.slice(0, 3);
  };

  const summaryText = (() => {
    if (trace.stage === "thinking") {
      if (trace.preSpeechHint) {
        if (trace.preSpeechHint.kind === "step") {
          return `${trace.preSpeechHint.text}…`;
        }
        const verbLabel = renderVerb(trace.preSpeechHint.verb);
        return trace.preSpeechHint.target
          ? `${verbLabel} ${trace.preSpeechHint.target}…`
          : `${verbLabel}…`;
      }
      return gt("Thinking…");
    }

    const toolClauses = buildToolSummaryClauses(trace.metrics);

    if (trace.stage === "streaming") {
      const lead = gt("Replying");
      return toolClauses.length > 0 ? `${lead} · ${toolClauses.slice(0, 2).join(" · ")}` : lead;
    }

    const settledClauses: string[] = [];
    if (trace.hasThinking && trace.thinkingSeconds) {
      settledClauses.push(gt("Thought for {seconds}s", { seconds: trace.thinkingSeconds }));
    }
    settledClauses.push(...toolClauses);
    if (!trace.hasThinking && trace.totalSeconds && toolClauses.length > 0) {
      settledClauses.push(`${trace.totalSeconds}s`);
    }
    if (settledClauses.length === 0) {
      return trace.hasThinking
        ? gt("Thought briefly")
        : gt("Done", { $context: "silan status label" });
    }
    return settledClauses.join(" · ");
  })();

  const flowerSvg = (
    <svg
      aria-hidden="true"
      data-silan-trace-flower=""
      data-stage={trace.stage}
      viewBox="-1.12 -1.12 2.24 2.24"
      className="size-4.5 shrink-0 overflow-visible"
    >
      <g data-plate-group="ochre">
        <path
          ref={ochrePathRef}
          data-plate="ochre"
          d={SILAN_FLOWER_PATH}
          fill="none"
          stroke="var(--color-silan-ochre)"
          strokeWidth="1.15"
          vectorEffect="non-scaling-stroke"
        />
      </g>
      <path
        ref={primaryPathRef}
        data-plate="primary"
        d={SILAN_FLOWER_PATH}
        fill="none"
        stroke="var(--primary)"
        strokeWidth="1.35"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );

  const liveTimerLabel =
    trace.stage === "thinking" && liveThinkingTenths >= 3
      ? `${(liveThinkingTenths / 10).toFixed(1)}s`
      : null;

  const triggerInner = (
    <>
      {flowerSvg}
      <span
        className={cn(
          "min-w-0 truncate",
          trace.stage === "settled" ? "font-normal" : "font-medium text-foreground",
        )}
      >
        {summaryText}
      </span>
      {liveTimerLabel ? (
        <span data-silan-mono="" className="shrink-0 text-xs text-muted-foreground">
          {liveTimerLabel}
        </span>
      ) : null}
      {trace.canExpand ? (
        <ChevronRightIcon
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 ease-out rtl:rotate-180",
            expanded && "rotate-90 rtl:rotate-90",
          )}
        />
      ) : null}
    </>
  );

  const renderPill = (pill: SilanTracePillTarget, itemKey: string) => {
    switch (pill.kind) {
      case "note": {
        const displayLabel = pill.label || `《${gt("Untitled note")}》`;
        return (
          <button
            type="button"
            data-silan-trace-pill=""
            data-pill-kind="note"
            onClick={() =>
              onOpenNotes(
                pill.objectId,
                pill.label ? pill.label.replace(/^《|》$/gu, "") : undefined,
              )
            }
          >
            <FileTextIcon aria-hidden="true" className="size-3 shrink-0" />
            <span className="max-w-52 truncate">{displayLabel}</span>
            <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
          </button>
        );
      }
      case "memory":
      case "understanding": {
        const fallbackLabel =
          pill.label || (pill.kind === "memory" ? gt("Remembers") : gt("Her understanding"));
        const source = pill.source;
        if (!source) {
          return (
            <button
              type="button"
              data-silan-trace-pill=""
              data-pill-kind="memory"
              onClick={() =>
                void navigate({
                  to: "/her",
                  search: {
                    tab: "about",
                    ...(explicitEnvironmentId ? { environmentId: explicitEnvironmentId } : {}),
                  },
                })
              }
            >
              <BookOpenIcon aria-hidden="true" className="size-3 shrink-0" />
              <span className="max-w-52 truncate">{fallbackLabel}</span>
              <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
            </button>
          );
        }

        const originShortLabel =
          source.origin === "userStated" ? gt("You said") : gt("She noticed");
        const spaceScope = source.spaceScope;
        const headerTitle =
          spaceScope !== undefined
            ? `${spaceScope.kind === "global" ? gt("Global", { $context: "silan her space scope" }) : spaceScope.title} · ${originShortLabel}`
            : source.origin === "userStated"
              ? gt("What you said on {date}", {
                  date: source.dateLabel,
                  $context: "silan entity hover card header",
                })
              : gt("She noticed on {date}", {
                  date: source.dateLabel,
                  $context: "silan entity hover card header",
                });

        const citationEntity: SilanCitationEntity =
          source.kind === "memory"
            ? {
                kind: "memory",
                key: `trace-mem:${source.memoryId}`,
                memoryId: source.memoryId,
                revision: source.revision,
                label: source.label,
                origin: source.origin,
                dateLabel: source.dateLabel,
                quote: source.quote,
                ...(source.fromTopicTitle ? { fromTopicTitle: source.fromTopicTitle } : {}),
                ...(spaceScope ? { spaceScope } : {}),
                canPause: source.canPause,
              }
            : {
                kind: "understanding",
                key: `trace-und:${source.understandingId}`,
                understandingId: source.understandingId,
                revision: source.revision,
                label: source.label,
                origin: source.origin,
                dateLabel: source.dateLabel,
                quote: source.quote,
                ...(source.fromTopicTitle ? { fromTopicTitle: source.fromTopicTitle } : {}),
                ...(spaceScope ? { spaceScope } : {}),
                canPause: source.canPause,
              };

        return (
          <Popover>
            <PopoverTrigger
              render={
                <button type="button" data-silan-trace-pill="" data-pill-kind="memory">
                  <BookOpenIcon aria-hidden="true" className="size-3 shrink-0" />
                  <span className="max-w-52 truncate">{fallbackLabel}</span>
                  <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
                </button>
              }
            />
            <PopoverPopup
              side="top"
              align="start"
              sideOffset={6}
              padding="none"
              className="w-76 overflow-hidden"
            >
              <div className="flex min-h-8 items-center gap-1.5 border-b border-border/70 bg-silan-mist/65 px-3 py-1 text-xs font-medium text-foreground">
                {spaceScope?.kind === "space" ? (
                  <SilanSpaceSeal
                    space={{ id: spaceScope.spaceId, title: spaceScope.title }}
                    size="xs"
                  />
                ) : spaceScope?.kind === "global" ? (
                  <GlobeIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
                ) : (
                  <BookOpenIcon aria-hidden="true" className="size-3 shrink-0 text-primary" />
                )}
                <span className="min-w-0 truncate">{headerTitle}</span>
                <span className="ms-auto shrink-0 text-xs">
                  <InlineButton tone="default" onClick={() => onOpenEntity(citationEntity)}>
                    <span>{gt("Open in Remembers")}</span>
                    <ArrowUpRightIcon aria-hidden="true" className="size-3" />
                  </InlineButton>
                </span>
              </div>
              <div className="px-3 py-2.5 text-xs leading-4.5">
                <blockquote className="border-s-2 border-silan-ochre ps-2 text-foreground wrap-anywhere">
                  {source.quote}
                </blockquote>
                {source.fromTopicTitle || spaceScope !== undefined || source.canPause ? (
                  <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="min-w-0 truncate">
                      {source.fromTopicTitle
                        ? spaceScope !== undefined
                          ? `${gt("From “{topic}”", {
                              topic: source.fromTopicTitle,
                              $context: "silan entity hover card source topic",
                            })} · ${source.dateLabel}`
                          : gt("From “{topic}”", {
                              topic: source.fromTopicTitle,
                              $context: "silan entity hover card source topic",
                            })
                        : spaceScope !== undefined
                          ? source.dateLabel
                          : null}
                    </span>
                    {source.canPause ? (
                      <span className="inline-flex shrink-0 items-center gap-2.5 text-xs">
                        <InlineButton
                          tone="muted"
                          onClick={() => onSkipEntityThisTime(citationEntity)}
                        >
                          {gt("Don't use this time")}
                        </InlineButton>
                        {onPauseEntity ? (
                          <InlineButton
                            tone="default"
                            onClick={() => onPauseEntity(citationEntity)}
                          >
                            {gt("Pause this")}
                          </InlineButton>
                        ) : null}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </PopoverPopup>
          </Popover>
        );
      }
      case "file": {
        const matchedAttachment = findMatchingAttachment(pill.path);
        const canOpenInFilePanel =
          matchedAttachment !== undefined || (hasWorkspaceProject && !pill.isMaterialAttachment);
        const inlineDrawerKey = `file-inline:${itemKey}`;
        const isOpen = openInlineKeys.has(inlineDrawerKey);
        const FileIcon = PAGINATED_DOC_EXT_RE.test(pill.path) ? FileTextIcon : FileCodeIcon;
        return (
          <button
            type="button"
            data-silan-trace-pill=""
            data-pill-kind="file"
            data-silan-mono=""
            aria-expanded={canOpenInFilePanel ? undefined : isOpen}
            onClick={() => {
              if (matchedAttachment) {
                useRightPanelStore
                  .getState()
                  .openAttachment(hostRef, matchedAttachment, pill.page ?? pill.line);
                return;
              }
              if (canOpenInFilePanel) {
                useRightPanelStore.getState().openFile(hostRef, pill.path, pill.line ?? pill.page);
                return;
              }
              toggleInlineDrawer(inlineDrawerKey);
            }}
          >
            <FileIcon aria-hidden="true" className="size-3 shrink-0" />
            <span className="max-w-72 truncate">{pill.label}</span>
            {canOpenInFilePanel ? (
              <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
            ) : (
              <ChevronDownIcon
                aria-hidden="true"
                className={cn(
                  "size-3 shrink-0 opacity-75 transition-transform duration-150",
                  isOpen && "rotate-180",
                )}
              />
            )}
          </button>
        );
      }
      case "bot": {
        const matchedWork = pill.workId
          ? anchoredWorks?.find((w) => w.id === pill.workId)
          : anchoredWorks?.[0];
        return (
          <button
            type="button"
            data-silan-trace-pill=""
            data-pill-kind="bot"
            onClick={() => {
              if (matchedWork) {
                onOpenWorkInPanel(matchedWork);
                return;
              }
              if (pill.botId) {
                onOpenEntity({
                  kind: "bot",
                  key: `trace-bot:${pill.botId}`,
                  botId: pill.botId,
                  label: pill.label,
                  summary: pill.summary,
                  avatar: {
                    seed: pill.avatarSeed,
                    title: pill.label,
                    summary: pill.summary ?? pill.label,
                    runnerInstanceId: pill.runnerInstanceId,
                  },
                });
              }
            }}
          >
            <SilanCompanionAvatar
              avatar={{
                seed: pill.avatarSeed,
                title: pill.label,
                summary: pill.summary ?? pill.label,
                runnerInstanceId: pill.runnerInstanceId,
              }}
              state="idle"
              diameterPx={16}
            />
            <span className="max-w-56 truncate">{pill.label}</span>
            <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
          </button>
        );
      }
      case "space": {
        return (
          <button
            type="button"
            data-silan-trace-pill=""
            data-pill-kind="space"
            onClick={() => {
              if (pill.spaceId) {
                void navigate({
                  to: "/spaces/$spaceId",
                  params: { spaceId: pill.spaceId },
                  ...(explicitEnvironmentId
                    ? { search: { environmentId: explicitEnvironmentId } }
                    : {}),
                });
                return;
              }
              void navigate({
                to: "/her",
                search: {
                  tab: "matters",
                  ...(explicitEnvironmentId ? { environmentId: explicitEnvironmentId } : {}),
                },
              });
            }}
          >
            <SilanSpaceSeal space={{ id: pill.spaceId, title: pill.label }} size="2xs" />
            <span className="max-w-52 truncate">{pill.label}</span>
            <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
          </button>
        );
      }
      case "matter": {
        return (
          <button
            type="button"
            data-silan-trace-pill=""
            data-pill-kind="matter"
            onClick={() =>
              void navigate({
                to: "/her",
                search: {
                  tab: "matters",
                  ...(explicitEnvironmentId ? { environmentId: explicitEnvironmentId } : {}),
                },
              })
            }
          >
            <FolderKanbanIcon aria-hidden="true" className="size-3 shrink-0" />
            <span className="max-w-52 truncate">{pill.label}</span>
            <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
          </button>
        );
      }
      case "inline": {
        const isOpen = openInlineKeys.has(pill.drawerKey);
        const displayLabel =
          pill.label ||
          (pill.detailKind === "notes"
            ? gt("{count, plural, one {# note} other {# notes}}", { count: notes.length })
            : pill.detailKind === "topics"
              ? gt("{count, plural, one {# topic} other {# topics}}", {
                  count: conversations?.length ?? 0,
                })
              : gt("Details"));
        const Icon =
          pill.detailKind === "notes" || pill.detailKind === "topics" ? SearchIcon : WrenchIcon;
        return (
          <button
            type="button"
            data-silan-trace-pill=""
            data-pill-kind="inline"
            aria-expanded={isOpen}
            onClick={() => toggleInlineDrawer(pill.drawerKey)}
          >
            <Icon aria-hidden="true" className="size-3 shrink-0" />
            <span
              data-silan-mono={
                pill.detailKind === "tool" || pill.detailKind === "error" ? "" : undefined
              }
              className="max-w-52 truncate"
            >
              {displayLabel}
            </span>
            <ChevronDownIcon
              aria-hidden="true"
              className={cn(
                "size-3 shrink-0 opacity-75 transition-transform duration-150",
                isOpen && "rotate-180",
              )}
            />
          </button>
        );
      }
    }
  };

  const renderInlineDrawerContent = (item: Extract<SilanTraceItem, { kind: "step" }>) => {
    const pill = item.pill;
    if (!pill) return null;

    if (pill.kind === "file") {
      const matchedAttachment = findMatchingAttachment(pill.path);
      const canOpenInFilePanel =
        matchedAttachment !== undefined || (hasWorkspaceProject && !pill.isMaterialAttachment);
      const inlineDrawerKey = `file-inline:${item.key}`;
      if (canOpenInFilePanel || !openInlineKeys.has(inlineDrawerKey)) return null;
      return (
        <div
          data-silan-card-inset=""
          className="ms-5 mt-1.5 flex items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground"
        >
          <span data-silan-mono="" className="min-w-0 truncate text-foreground">
            {pill.path}
          </span>
          {pill.byteRange ? (
            <span data-silan-mono="" className="shrink-0">
              {pill.byteRange.start}–{pill.byteRange.end} B
            </span>
          ) : (
            <span className="shrink-0">
              <T>Saved attachment</T>
            </span>
          )}
        </div>
      );
    }

    if (pill.kind !== "inline" || !openInlineKeys.has(pill.drawerKey)) {
      return null;
    }

    if (pill.detailKind === "notes") {
      const previewNotes = notes.slice(0, 4);
      return (
        <div data-silan-card-inset="" className="ms-5 mt-1.5 space-y-1 p-2 text-xs">
          {previewNotes.length > 0 ? (
            previewNotes.map((page) => (
              <button
                key={page.id}
                type="button"
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-start text-foreground hover:bg-silan-row"
                onClick={() => onOpenNotes(page.id, page.title.trim() || undefined)}
              >
                <span className="min-w-0 truncate">
                  {page.title.trim() ? `《${page.title.trim()}》` : gt("Untitled note")}
                </span>
                <ArrowUpRightIcon
                  aria-hidden="true"
                  className="size-3 shrink-0 text-muted-foreground"
                />
              </button>
            ))
          ) : (
            <p className="px-2 py-1 text-muted-foreground">
              <T>No matching notes in this space yet.</T>
            </p>
          )}
        </div>
      );
    }

    if (pill.detailKind === "topics") {
      const previewTopics = (conversations ?? [])
        .filter((itemTopic) => itemTopic.id !== conversationId)
        .slice(0, 4);
      return (
        <div data-silan-card-inset="" className="ms-5 mt-1.5 space-y-1 p-2 text-xs">
          {previewTopics.length > 0 ? (
            previewTopics.map((topic) => (
              <button
                key={topic.id}
                type="button"
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-start text-foreground hover:bg-silan-row"
                onClick={() => onSelectTopic?.(topic.id)}
              >
                <span className="min-w-0 truncate">{topic.title || gt("Untitled topic")}</span>
                <ArrowUpRightIcon
                  aria-hidden="true"
                  className="size-3 shrink-0 text-muted-foreground"
                />
              </button>
            ))
          ) : (
            <p className="px-2 py-1 text-muted-foreground">
              <T>Searched recent topics.</T>
            </p>
          )}
        </div>
      );
    }

    return (
      <div
        data-silan-card-inset=""
        className="ms-5 mt-1.5 flex flex-wrap items-center gap-2 px-3 py-2 text-xs text-muted-foreground"
      >
        {pill.toolName ? (
          <code data-silan-mono="" className="text-foreground">
            {pill.toolName}
          </code>
        ) : null}
        {pill.errorText ? <span className="text-destructive">· {pill.errorText}</span> : null}
      </div>
    );
  };

  const renderItem = (item: SilanTraceItem) => {
    switch (item.kind) {
      case "thought":
        return (
          <p key={item.key} className="text-xs leading-relaxed text-muted-foreground">
            {item.text}
          </p>
        );
      case "plan": {
        const statuses = {
          pending: { icon: CircleIcon, label: gt("Pending") },
          in_progress: { icon: CircleDotIcon, label: gt("In progress") },
          done: { icon: CheckIcon, label: gt("Done") },
        };
        return (
          <ol
            key={item.key}
            aria-label={gt("Run plan")}
            className="space-y-1 text-xs text-muted-foreground"
          >
            {item.steps.map(({ step, status }, index) => {
              const { icon: Icon, label } = statuses[status];
              return (
                // oxlint-disable-next-line react/no-array-index-key -- ordered checklist steps can repeat text
                <li key={index} className="flex items-center gap-1.5">
                  <Icon
                    aria-hidden="true"
                    className={cn(
                      "size-3.5 shrink-0",
                      status === "done" && "text-silan-ok",
                      status === "in_progress" && "text-primary",
                    )}
                  />
                  <span className="sr-only">{label} </span>
                  <span className={cn(status === "in_progress" && "font-medium text-foreground")}>
                    {step}
                  </span>
                </li>
              );
            })}
          </ol>
        );
      }
      case "recovery":
        return (
          <p key={item.key} className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              <T>Recovered after restart</T>
            </span>
            <span>
              <T>Committed</T>: {item.recovered.committed}
            </span>
            <span>
              <T>Retried</T>: {item.recovered.retried}
            </span>
            <span>
              <T>Needs checking</T>: {item.recovered.unknown}
            </span>
          </p>
        );
      case "budget":
        return (
          <p key={item.key} className="text-xs text-muted-foreground">
            <T>The response reached its generation limit.</T>
          </p>
        );
      case "step":
        return (
          <div key={item.key}>
            <div className="flex min-h-6 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {item.status === "running" ? (
                <span data-silan-spin-ring="" aria-hidden="true" className="size-3 shrink-0" />
              ) : item.status === "error" ? (
                <AlertCircleIcon
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-destructive"
                />
              ) : (
                <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-silan-ok" />
              )}
              <span className="font-medium text-foreground">{renderVerb(item.verb)}</span>
              {item.pill ? renderPill(item.pill, item.key) : null}
              {item.durationSeconds ? (
                <span data-silan-mono="" className="ms-auto text-2xs text-muted-foreground">
                  {item.durationSeconds}s
                </span>
              ) : null}
            </div>
            {renderInlineDrawerContent(item)}
          </div>
        );
    }
  };

  return (
    <div
      data-silan-turn-trace=""
      data-stage={trace.stage}
      className={cn(
        "flex flex-col transition-opacity duration-180 ease-out",
        greetingFadePhase === "fading" && "opacity-0",
      )}
    >
      {trace.canExpand ? (
        <button
          type="button"
          data-silan-trace-trigger=""
          aria-expanded={expanded}
          onClick={() => setManualExpanded(!expanded)}
        >
          {triggerInner}
        </button>
      ) : (
        <div data-silan-trace-trigger="" role="status">
          {triggerInner}
        </div>
      )}

      {trace.canExpand ? (
        <div
          data-silan-trace-drawer=""
          data-open={expanded ? "" : undefined}
          aria-hidden={!expanded}
          inert={!expanded}
          className={cn(!expanded && "pointer-events-none invisible")}
        >
          <div className="overflow-hidden">
            <div data-silan-trace-rail="" className="flex flex-col gap-2">
              {trace.items.map((item) => renderItem(item))}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
