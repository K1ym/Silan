import { useAtomValue } from "@effect/atom-react";
import { SILAN_FLOWER_PATH } from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { SilanBotId, SilanBotRunner } from "@t3tools/contracts/silan/bots";
import type {
  SilanConversation,
  SilanConversationId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { cn } from "../../../lib/utils";
import { useEnvironmentQuery } from "../../../state/query";
import { silan } from "../../../state/silan";
import type { ChatFileAttachment } from "../../../types";
import type { SilanCitationEntity, SilanEntityPauseState } from "../stream/SilanEntityChip";
import { formatSilanTraceVerb, SilanTraceExpandedItem } from "./SilanTraceExpandedItem";
import {
  computeSilanFlowerSettleAngles,
  projectSilanTurnTrace,
  type SilanFlowerStage,
  type SilanLiveToolInput,
  type SilanReasoningSegmentInput,
  type SilanTraceSummaryMetrics,
} from "./SilanTurnTrace.logic";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const noCapabilityAtom = Atom.make(false);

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
  bots,
  anchoredWorks,
  conversationTitles,
  spacesById,
  fileAttachments,
  canPauseMemory,
  retainedPausedEntityKeys,
  getEntityPauseState,
  onOpenNotes,
  onOpenWorkInPanel,
  onOpenEntity,
  onPauseEntity,
  onSelectTopic,
  reasoningText,
  liveReasoningRound,
  reasoningSegments,
  thinkingDurationMs,
  liveTools,
  forceSettled,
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
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
  readonly bots: ReadonlyArray<{
    readonly id: SilanBotId;
    readonly name: string;
    readonly summary: string;
    readonly avatar: { readonly seed: string };
    readonly defaultRunner: SilanBotRunner;
  }>;
  readonly anchoredWorks?: ReadonlyArray<SilanWork> | undefined;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly spacesById?: ReadonlyMap<string, { readonly title: string }> | undefined;
  readonly fileAttachments?: ReadonlyArray<ChatFileAttachment> | undefined;
  readonly canPauseMemory: boolean;
  readonly retainedPausedEntityKeys?: ReadonlySet<string> | undefined;
  readonly getEntityPauseState?:
    | ((entity: SilanCitationEntity) => SilanEntityPauseState | undefined)
    | undefined;
  readonly onOpenNotes: (pageId?: SilanWorkObjectId, title?: string) => void;
  readonly onOpenWorkInPanel: (work: SilanWork) => void;
  readonly onOpenEntity: (entity: SilanCitationEntity) => void;
  readonly onPauseEntity?:
    | ((entity: SilanCitationEntity, action: "pause" | "resume") => void)
    | undefined;
  readonly onSelectTopic?: ((conversationId: SilanConversationId) => void) | undefined;
  readonly reasoningText?: string | undefined;
  readonly liveReasoningRound?: number | undefined;
  readonly reasoningSegments?: ReadonlyArray<SilanReasoningSegmentInput> | undefined;
  readonly thinkingDurationMs?: number | undefined;
  readonly liveTools?: ReadonlyArray<SilanLiveToolInput> | undefined;
  readonly forceSettled?: boolean | undefined;
}) {
  const gt = useGT();
  const reducedMotion = useMediaQuery(REDUCED_MOTION_QUERY);
  const spacesSupported = useAtomValue(
    typeof silan.spacesCapability === "function"
      ? silan.spacesCapability(hostRef.environmentId)
      : noCapabilityAtom,
  );
  const mountableProjectsQuery = useEnvironmentQuery(
    spacesSupported && typeof silan.mountableProjectsAtom === "function"
      ? silan.mountableProjectsAtom(hostRef.environmentId, null)
      : null,
  );
  const hasWorkspaceProject = (mountableProjectsQuery.data?.projects.length ?? 0) > 0;

  const effectiveRun = forceSettled ? { ...run, status: "completed" as const } : run;
  const trace = projectSilanTurnTrace({
    run: effectiveRun,
    hasVisibleText: forceSettled ? true : hasVisibleText,
    bufferDraining: forceSettled ? false : bufferDraining,
    ...(hideBudgetOutcome ? { hideBudgetOutcome: true } : {}),
    conversationId,
    messageCreatedAt,
    ...(nextMessageCreatedAt === undefined ? {} : { nextMessageCreatedAt }),
    combinedText,
    notes,
    memories,
    bots,
    ...(anchoredWorks === undefined ? {} : { anchoredWorks }),
    conversationTitles,
    ...(spacesById === undefined ? {} : { spacesById }),
    canPauseMemory,
    retainedPausedEntityKeys,
    ...(reasoningText === undefined ? {} : { reasoningText }),
    ...(liveReasoningRound === undefined ? {} : { liveReasoningRound }),
    ...(reasoningSegments === undefined ? {} : { reasoningSegments }),
    ...(thinkingDurationMs === undefined ? {} : { thinkingDurationMs }),
    ...(liveTools === undefined ? {} : { liveTools }),
  });

  // Always default collapsed while thinking or settled; user clicks to expand.
  const [expanded, setExpanded] = useState(false);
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
    const prevActive = prev.stage === "thinking" || prev.stage === "streaming";
    const nextActive = trace.stage === "thinking" || trace.stage === "streaming";
    // Both active stages share the same continuous 1.3s/petal CSS rotation; keep startedAtMs across thinking <-> streaming so settle phase stays exact.
    const nextStartedAtMs =
      prevActive && nextActive && prev.startedAtMs > 0 ? prev.startedAtMs : nowMs;
    stageTimingRef.current = { stage: trace.stage, startedAtMs: nextStartedAtMs };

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
        if (trace.preSpeechHint.kind === "thoughtHeading") {
          return trace.preSpeechHint.text;
        }
        if (trace.preSpeechHint.kind === "step") {
          return `${trace.preSpeechHint.text}…`;
        }
        const verbLabel = formatSilanTraceVerb(trace.preSpeechHint.verb, gt);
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
          onClick={() => setExpanded((open) => !open)}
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
          className={cn(!expanded && "pointer-events-none")}
        >
          <div className="min-h-0 overflow-hidden">
            <div data-silan-trace-rail="" className="flex flex-col gap-2">
              {trace.items.map((item) => (
                <SilanTraceExpandedItem
                  key={item.key}
                  item={item}
                  hostRef={hostRef}
                  explicitEnvironmentId={explicitEnvironmentId}
                  conversationId={conversationId}
                  conversations={conversations}
                  notes={notes}
                  anchoredWorks={anchoredWorks}
                  hasWorkspaceProject={hasWorkspaceProject}
                  fileAttachments={fileAttachments}
                  openInlineKeys={openInlineKeys}
                  onToggleInlineDrawer={toggleInlineDrawer}
                  getEntityPauseState={getEntityPauseState}
                  onOpenNotes={onOpenNotes}
                  onOpenWorkInPanel={onOpenWorkInPanel}
                  onOpenEntity={onOpenEntity}
                  onPauseEntity={onPauseEntity}
                  onSelectTopic={onSelectTopic}
                />
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
