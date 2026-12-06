import { T, useGT, useLocale } from "gt-react";
import { InfoIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { cn } from "../../lib/utils";
import {
  INITIAL_SILAN_USAGE_CHART_SELECTION,
  INITIAL_USAGE_CHART_POINTER_DRAG_STATE,
  beginUsageChartPointerDrag,
  clearUsageChartClickSuppression,
  computeBarHeightPx,
  consumeUsageChartBarClick,
  endUsageChartPointerDrag,
  formatSilanCacheHitRate,
  formatSilanCompactTokens,
  formatSilanCostUsd,
  isUsageChartSelectionLocked,
  moveUsageChartPointerDrag,
  reduceUsageChartSelection,
  resolveUsageChartActiveBucketIndex,
  type SilanUnifiedUsageSummary,
  type SilanUsagePeriod,
  type UsageChartPointerDragState,
} from "./silanUsage.logic";

function parseLocalDayKey(dayKey: string): Date {
  const [year, month, day] = dayKey.split("-").map(Number);
  return new Date(year ?? 2026, (month ?? 1) - 1, day ?? 1);
}

export function SilanUsageOverviewCard({
  summary,
  period,
  periodLabel,
  isLoading,
}: {
  readonly summary: SilanUnifiedUsageSummary;
  readonly period: SilanUsagePeriod;
  readonly periodLabel: string;
  readonly isLoading: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [chartSelection, setChartSelection] = useState(INITIAL_SILAN_USAGE_CHART_SELECTION);
  const activeBucketIndex = resolveUsageChartActiveBucketIndex(summary.buckets, chartSelection);
  const isSelectionLocked = isUsageChartSelectionLocked(summary.buckets, chartSelection);
  const activeBucket =
    summary.buckets[activeBucketIndex] ?? summary.buckets[summary.buckets.length - 1]!;

  const barsContainerRef = useRef<HTMLDivElement>(null);
  const pointerDragRef = useRef<UsageChartPointerDragState>(INITIAL_USAGE_CHART_POINTER_DRAG_STATE);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- unlock pinned chart day and reset drag click-suppression on global pointer/click/key events
  useEffect(() => {
    const onGlobalPointerDown = (event: globalThis.PointerEvent) => {
      pointerDragRef.current = clearUsageChartClickSuppression(pointerDragRef.current);
      const target = event.target as Node | null;
      if (target && barsContainerRef.current?.contains(target)) return;
      setChartSelection((current) => reduceUsageChartSelection(current, { type: "clickOutside" }));
    };
    const onGlobalPointerEnd = (event: globalThis.PointerEvent) => {
      const eventType = event.type === "pointercancel" ? "pointercancel" : "pointerup";
      const ended = endUsageChartPointerDrag(pointerDragRef.current, {
        pointerId: event.pointerId,
        eventType,
        endedInsideChart: false,
        onBarButton: false,
      });
      pointerDragRef.current =
        eventType === "pointercancel" ? clearUsageChartClickSuppression(ended.state) : ended.state;
    };
    const onGlobalResetSuppression = () => {
      pointerDragRef.current = clearUsageChartClickSuppression(pointerDragRef.current);
    };
    window.addEventListener("pointerdown", onGlobalPointerDown);
    window.addEventListener("pointerup", onGlobalPointerEnd);
    window.addEventListener("pointercancel", onGlobalPointerEnd);
    window.addEventListener("click", onGlobalResetSuppression);
    window.addEventListener("keydown", onGlobalResetSuppression);
    return () => {
      window.removeEventListener("pointerdown", onGlobalPointerDown);
      window.removeEventListener("pointerup", onGlobalPointerEnd);
      window.removeEventListener("pointercancel", onGlobalPointerEnd);
      window.removeEventListener("click", onGlobalResetSuppression);
      window.removeEventListener("keydown", onGlobalResetSuppression);
    };
  }, []);

  const bucketKeyFromClientX = (clientX: number): string | null => {
    const container = barsContainerRef.current;
    if (!container || summary.buckets.length === 0) return null;
    const bounds = container.getBoundingClientRect();
    if (bounds.width <= 0) return null;
    const ratio = Math.min(0.999, Math.max(0, (clientX - bounds.left) / bounds.width));
    const nextIndex = Math.floor(ratio * summary.buckets.length);
    return summary.buckets[nextIndex]?.key ?? null;
  };

  const handleBarsPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    pointerDragRef.current = beginUsageChartPointerDrag(
      event.pointerId,
      bucketKeyFromClientX(event.clientX),
    );
  };

  const handleBarsPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (pointerDragRef.current.activeDrag !== null) {
      const moved = moveUsageChartPointerDrag(pointerDragRef.current, {
        pointerId: event.pointerId,
        targetKey: bucketKeyFromClientX(event.clientX),
      });
      pointerDragRef.current = moved.state;
      if (moved.shouldCapture) {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Synthetic pointer events in tests may not carry a capturable pointerId.
        }
      }
      if (moved.scrubKey !== null) {
        setChartSelection((current) =>
          reduceUsageChartSelection(current, { type: "scrub", key: moved.scrubKey! }),
        );
      }
      return;
    }
    if (event.pointerType !== "mouse" || isSelectionLocked) return;
    const targetKey = bucketKeyFromClientX(event.clientX);
    if (targetKey) {
      setChartSelection((current) =>
        reduceUsageChartSelection(current, { type: "hover", key: targetKey }),
      );
    }
  };

  const handleBarsPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const container = barsContainerRef.current;
    const bounds = container?.getBoundingClientRect();
    const endedInsideChart =
      bounds === undefined ||
      bounds.width <= 0 ||
      (event.clientX >= bounds.left &&
        event.clientX <= bounds.right &&
        event.clientY >= bounds.top &&
        event.clientY <= bounds.bottom);
    const ended = endUsageChartPointerDrag(pointerDragRef.current, {
      pointerId: event.pointerId,
      eventType: event.type === "pointercancel" ? "pointercancel" : "pointerup",
      endedInsideChart,
      onBarButton:
        event.target instanceof Element && event.target.closest("[data-silan-day-button]") !== null,
    });
    pointerDragRef.current = ended.state;
    if (ended.clickKey !== null) {
      setChartSelection((current) =>
        reduceUsageChartSelection(current, { type: "click", key: ended.clickKey! }),
      );
    }
  };

  const handleBarsPointerLeave = () => {
    if (pointerDragRef.current.activeDrag !== null) return;
    setChartSelection((current) => reduceUsageChartSelection(current, { type: "leave" }));
  };

  const handleBarClick = (bucketKey: string) => {
    const result = consumeUsageChartBarClick(pointerDragRef.current);
    pointerDragRef.current = result.state;
    if (result.suppressed) return;
    setChartSelection((current) =>
      reduceUsageChartSelection(current, { type: "click", key: bucketKey }),
    );
  };

  const handleBarKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      const prev = Math.max(0, index - 1);
      const target = summary.buckets[prev];
      if (target) {
        setChartSelection((current) =>
          reduceUsageChartSelection(current, { type: "scrub", key: target.key }),
        );
      }
      barsContainerRef.current
        ?.querySelectorAll<HTMLButtonElement>("[data-silan-day-button]")
        .item(prev)
        ?.focus();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      const next = Math.min(summary.buckets.length - 1, index + 1);
      const target = summary.buckets[next];
      if (target) {
        setChartSelection((current) =>
          reduceUsageChartSelection(current, { type: "scrub", key: target.key }),
        );
      }
      barsContainerRef.current
        ?.querySelectorAll<HTMLButtonElement>("[data-silan-day-button]")
        .item(next)
        ?.focus();
    } else if (event.key === "Escape" && isSelectionLocked) {
      event.preventDefault();
      setChartSelection((current) => reduceUsageChartSelection(current, { type: "clickOutside" }));
    }
  };

  const weekdayFormatter = new Intl.DateTimeFormat(locale, { weekday: "short" });
  const shortMonthDayFormatter = new Intl.DateTimeFormat(locale, {
    month: "numeric",
    day: "numeric",
  });
  const fullMonthDayFormatter = new Intl.DateTimeFormat(locale, {
    month: "numeric",
    day: "numeric",
    weekday: "short",
  });

  const activeBucketLabel = (() => {
    if (activeBucket.kind === "hour") {
      const hour = activeBucket.hour ?? 0;
      const start = `${String(hour).padStart(2, "0")}:00`;
      const end = `${String((hour + 1) % 24).padStart(2, "0")}:00`;
      return `${shortMonthDayFormatter.format(parseLocalDayKey(activeBucket.dayKey))} ${start}–${end}`;
    }
    return fullMonthDayFormatter.format(parseLocalDayKey(activeBucket.dayKey));
  })();

  return (
    <section className="space-y-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-0.5">
        <h2 className="text-sm font-medium text-foreground">
          {summary.mode === "token-only" ? <T>Usage overview</T> : <T>Spend overview</T>}
        </h2>
      </div>

      <div className="rounded-xl bg-silan-mist p-4">
        {isLoading && summary.totalRuns === 0 ? (
          <p className="py-2 text-xs text-muted-foreground">
            <T>Loading recent conversations, Bot runs, and local CLI usage…</T>
          </p>
        ) : null}

        {/* Hero KPIs */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {summary.mode === "token-only" ? (
            <>
              <div>
                <div
                  data-silan-settings-display=""
                  className="text-2xl leading-8 font-medium text-foreground tabular-nums"
                >
                  {gt("{tokens} tokens", {
                    tokens: formatSilanCompactTokens(summary.totalTokens),
                  })}
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                  {gt("{period} total · {runs} chats & tasks", {
                    period: periodLabel,
                    runs: summary.totalRuns,
                  })}
                </div>
              </div>

              <div>
                <div
                  data-silan-settings-display=""
                  className="text-2xl leading-8 font-medium text-foreground tabular-nums"
                >
                  {formatSilanCacheHitRate(summary.cacheHitRate)}
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  <T>Cache hit rate</T>
                </div>
              </div>

              <div>
                <div
                  data-silan-settings-display=""
                  className="text-2xl leading-8 font-medium text-muted-foreground"
                >
                  <T>Unreported</T>
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  <T>Cost status</T>
                </div>
              </div>
            </>
          ) : (
            <>
              <div>
                <div
                  data-silan-settings-display=""
                  className="text-2xl leading-8 font-medium text-foreground tabular-nums"
                >
                  {formatSilanCostUsd(summary.totalCostUsd)}
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                  {gt("{period} estimate", { period: periodLabel })}
                  {summary.unpricedTokens > 0
                    ? ` · ${gt("{tokens} Token unpriced", {
                        tokens: formatSilanCompactTokens(summary.unpricedTokens),
                      })}`
                    : ""}
                </div>
              </div>

              <div>
                <div
                  data-silan-settings-display=""
                  className="text-2xl leading-8 font-medium text-foreground tabular-nums"
                >
                  {summary.totalTokens === 0 ? "–" : formatSilanCompactTokens(summary.totalTokens)}
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                  {gt("Total tokens · {runs} runs", { runs: summary.totalRuns })}
                </div>
              </div>

              <div>
                <div
                  data-silan-settings-display=""
                  className="text-2xl leading-8 font-medium text-foreground tabular-nums"
                >
                  {formatSilanCacheHitRate(summary.cacheHitRate)}
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                  <T>Cache hit rate</T>
                  {summary.tokenBreakdown.cacheSavingsUsd !== null
                    ? ` · ${gt("saved ~{amount}", {
                        amount: formatSilanCostUsd(summary.tokenBreakdown.cacheSavingsUsd),
                      })}`
                    : ""}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Token-only unified notice banner */}
        {summary.mode === "token-only" ? (
          <div className="mt-3.5 flex items-start gap-2.5 rounded-lg bg-silan-accent-surface px-3 py-2.5 text-xs text-foreground ring-1 ring-inset ring-primary/20">
            <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
            <p className="leading-relaxed">
              <strong className="font-medium">
                <T>Unreported costs show token usage only.</T>
              </strong>{" "}
              <span className="text-muted-foreground">
                <T>
                  Local models and custom endpoints without rate cards will never fabricate $0.00.
                  To estimate spend, add reference prices under Token breakdown & reference prices
                  below.
                </T>
              </span>
            </p>
          </div>
        ) : null}

        {/* Single-line active bucket readout bar */}
        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-(--silan-paper) px-3 py-1.5 text-xs text-muted-foreground ring-1 ring-inset ring-border">
          <span className="tabular-nums">
            <strong className="font-medium text-primary">{activeBucketLabel}</strong>
            {" · "}
            {activeBucket.costUsd !== null
              ? gt("Estimated {cost} · {tokens} Token", {
                  cost: formatSilanCostUsd(activeBucket.costUsd),
                  tokens: formatSilanCompactTokens(activeBucket.totalTokens),
                })
              : activeBucket.totalTokens > 0
                ? gt("{tokens} Token", {
                    tokens: formatSilanCompactTokens(activeBucket.totalTokens),
                  })
                : gt("No recorded usage")}
          </span>
          <span className="tabular-nums">
            {activeBucket.runCount > 0
              ? gt("{runs} chats & tasks", { runs: activeBucket.runCount })
              : gt("No runs")}
          </span>
        </div>

        {/* Interactive scrubbable bar chart */}
        <div
          ref={barsContainerRef}
          role="group"
          aria-label={gt("Usage trend chart")}
          onPointerDown={handleBarsPointerDown}
          onPointerMove={handleBarsPointerMove}
          onPointerUp={handleBarsPointerEnd}
          onPointerCancel={handleBarsPointerEnd}
          onPointerLeave={handleBarsPointerLeave}
          style={{
            gridTemplateColumns: `repeat(${summary.buckets.length}, minmax(0, 1fr))`,
          }}
          className={cn(
            "mt-3 grid h-20 items-end px-0.5 pt-1 select-none",
            period === "7d" ? "gap-2.5" : "gap-1",
          )}
        >
          {summary.buckets.map((bucket, index) => {
            const isLast = index === summary.buckets.length - 1;
            const isSelected = index === activeBucketIndex;
            const barHeight = computeBarHeightPx(bucket, summary.buckets, 52);

            const tickLabel = (() => {
              if (bucket.kind === "hour") {
                if (isLast) return gt("Now", { $context: "silan usage chart axis now" });
                if (index % 4 === 0) {
                  return `${String(bucket.hour ?? 0).padStart(2, "0")}:00`;
                }
                return "";
              }
              if (period === "30d") {
                if (isLast) return gt("Today");
                if (index === 0 || index % 7 === 0) {
                  return shortMonthDayFormatter.format(parseLocalDayKey(bucket.dayKey));
                }
                return "";
              }
              return isLast
                ? gt("Today")
                : weekdayFormatter.format(parseLocalDayKey(bucket.dayKey));
            })();

            return (
              <button
                key={bucket.key}
                type="button"
                data-silan-day-button=""
                aria-pressed={isSelected}
                aria-label={`${bucket.key}: ${bucket.costUsd !== null ? formatSilanCostUsd(bucket.costUsd) : `${formatSilanCompactTokens(bucket.totalTokens)} tok`}`}
                onFocus={() =>
                  setChartSelection((current) =>
                    reduceUsageChartSelection(current, { type: "hover", key: bucket.key }),
                  )
                }
                onKeyDown={(event) => handleBarKeyDown(event, index)}
                onClick={() => handleBarClick(bucket.key)}
                className="flex h-full cursor-pointer flex-col items-center justify-end gap-1.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span
                  data-silan-usage-bar=""
                  data-active={isSelected ? "true" : undefined}
                  style={{ height: `${barHeight}px` }}
                  className={cn(
                    "w-full transition-colors",
                    period === "7d" ? "max-w-12" : "max-w-5",
                  )}
                />
                <span
                  data-silan-settings-mono=""
                  className={cn(
                    "h-3.5 truncate text-2xs leading-none",
                    isSelected ? "text-primary" : "text-muted-foreground",
                  )}
                >
                  {tickLabel}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
