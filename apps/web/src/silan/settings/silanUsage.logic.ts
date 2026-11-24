export interface SilanUsageSample {
  readonly actorId: string;
  readonly actorLabel: string;
  readonly actorSubtitle: string;
  readonly isSilanSelf: boolean;
  readonly occurredAt: string;
  readonly modelCalls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Undefined when the provider did not report cached input tokens. Never coerce undefined to 0. */
  readonly cachedInputTokens?: number | undefined;
  /** Undefined when the provider did not report cost in USD. Never coerce undefined to 0. */
  readonly costUsd?: number | undefined;
}

interface SilanActorUsageSummary {
  readonly actorId: string;
  readonly actorLabel: string;
  readonly actorSubtitle: string;
  readonly isSilanSelf: boolean;
  readonly runCount: number;
  readonly modelCalls: number;
  readonly totalTokens: number;
  /** Null when zero runs for this actor reported `costUsd`. */
  readonly costUsd: number | null;
  readonly pricedRunCount: number;
  /** Null when zero runs with positive input tokens reported `cachedInputTokens`. */
  readonly cacheHitRate: number | null;
}

interface SilanDailyUsageBucket {
  readonly dayKey: string;
  readonly runCount: number;
  readonly totalTokens: number;
  /** Null when zero runs on this day reported `costUsd`. */
  readonly costUsd: number | null;
  readonly pricedRunCount: number;
  /** Null when zero runs on this day reported `cachedInputTokens` over positive input. */
  readonly cacheHitRate: number | null;
  readonly actors: ReadonlyArray<SilanActorUsageSummary>;
}

interface SilanSevenDayUsageSummary {
  readonly days: ReadonlyArray<SilanDailyUsageBucket>;
  readonly totalRuns: number;
  readonly totalTokens: number;
  /** Null when zero runs in the 7-day window reported `costUsd`. */
  readonly totalCostUsd: number | null;
  readonly pricedRunCount: number;
  readonly unpricedRunCount: number;
  /** Null when zero runs in the 7-day window reported `cachedInputTokens` over positive input. */
  readonly cacheHitRate: number | null;
  readonly actors: ReadonlyArray<SilanActorUsageSummary>;
}

interface MutableAccumulator {
  runCount: number;
  modelCalls: number;
  totalTokens: number;
  costUsdSum: number;
  pricedRunCount: number;
  cachedTokensSum: number;
  cachedDenominatorTokens: number;
  cachedSampleCount: number;
}

function emptyAccumulator(): MutableAccumulator {
  return {
    runCount: 0,
    modelCalls: 0,
    totalTokens: 0,
    costUsdSum: 0,
    pricedRunCount: 0,
    cachedTokensSum: 0,
    cachedDenominatorTokens: 0,
    cachedSampleCount: 0,
  };
}

function addSample(acc: MutableAccumulator, sample: SilanUsageSample): void {
  acc.runCount += 1;
  acc.modelCalls += sample.modelCalls;
  acc.totalTokens += sample.inputTokens + sample.outputTokens;
  if (sample.costUsd !== undefined && Number.isFinite(sample.costUsd)) {
    acc.costUsdSum += sample.costUsd;
    acc.pricedRunCount += 1;
  }
  if (
    sample.cachedInputTokens !== undefined &&
    Number.isFinite(sample.cachedInputTokens) &&
    sample.inputTokens > 0
  ) {
    acc.cachedTokensSum += Math.min(sample.cachedInputTokens, sample.inputTokens);
    acc.cachedDenominatorTokens += sample.inputTokens;
    acc.cachedSampleCount += 1;
  }
}

function resolveCacheHitRate(acc: MutableAccumulator): number | null {
  if (acc.cachedSampleCount === 0 || acc.cachedDenominatorTokens <= 0) {
    return null;
  }
  return Math.min(1, Math.max(0, acc.cachedTokensSum / acc.cachedDenominatorTokens));
}

function resolveCostUsd(acc: MutableAccumulator): number | null {
  return acc.pricedRunCount > 0 ? acc.costUsdSum : null;
}

function formatLocalDayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function enumerateLastSevenLocalDays(referenceNow: Date): ReadonlyArray<string> {
  const days: string[] = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const day = new Date(
      referenceNow.getFullYear(),
      referenceNow.getMonth(),
      referenceNow.getDate() - offset,
    );
    days.push(formatLocalDayKey(day));
  }
  return days;
}

function finalizeActors(
  actorMap: ReadonlyMap<
    string,
    {
      readonly actorId: string;
      readonly actorLabel: string;
      readonly actorSubtitle: string;
      readonly isSilanSelf: boolean;
      readonly acc: MutableAccumulator;
    }
  >,
): ReadonlyArray<SilanActorUsageSummary> {
  return [...actorMap.values()]
    .map(({ actorId, actorLabel, actorSubtitle, isSilanSelf, acc }) => ({
      actorId,
      actorLabel,
      actorSubtitle,
      isSilanSelf,
      runCount: acc.runCount,
      modelCalls: acc.modelCalls,
      totalTokens: acc.totalTokens,
      costUsd: resolveCostUsd(acc),
      pricedRunCount: acc.pricedRunCount,
      cacheHitRate: resolveCacheHitRate(acc),
    }))
    .toSorted(
      (left, right) =>
        Number(right.isSilanSelf) - Number(left.isSilanSelf) ||
        (right.costUsd ?? -1) - (left.costUsd ?? -1) ||
        right.totalTokens - left.totalTokens,
    );
}

export function aggregateSilanSevenDayUsage(
  samples: ReadonlyArray<SilanUsageSample>,
  dayKeys: ReadonlyArray<string>,
): SilanSevenDayUsageSummary {
  const dayIndexByKey = new Map(dayKeys.map((key, idx) => [key, idx] as const));
  const dayAccumulators = dayKeys.map(() => emptyAccumulator());
  const dayActors = dayKeys.map(
    () =>
      new Map<
        string,
        {
          readonly actorId: string;
          readonly actorLabel: string;
          readonly actorSubtitle: string;
          readonly isSilanSelf: boolean;
          readonly acc: MutableAccumulator;
        }
      >(),
  );
  const windowAcc = emptyAccumulator();
  const windowActors = new Map<
    string,
    {
      readonly actorId: string;
      readonly actorLabel: string;
      readonly actorSubtitle: string;
      readonly isSilanSelf: boolean;
      readonly acc: MutableAccumulator;
    }
  >();

  for (const sample of samples) {
    const parsed = new Date(sample.occurredAt);
    if (Number.isNaN(parsed.getTime())) continue;
    const dayKey = formatLocalDayKey(parsed);
    const dayIdx = dayIndexByKey.get(dayKey);
    if (dayIdx === undefined) continue;

    addSample(windowAcc, sample);
    addSample(dayAccumulators[dayIdx]!, sample);

    let windowActor = windowActors.get(sample.actorId);
    if (!windowActor) {
      windowActor = {
        actorId: sample.actorId,
        actorLabel: sample.actorLabel,
        actorSubtitle: sample.actorSubtitle,
        isSilanSelf: sample.isSilanSelf,
        acc: emptyAccumulator(),
      };
      windowActors.set(sample.actorId, windowActor);
    }
    addSample(windowActor.acc, sample);

    const perDayMap = dayActors[dayIdx]!;
    let dayActor = perDayMap.get(sample.actorId);
    if (!dayActor) {
      dayActor = {
        actorId: sample.actorId,
        actorLabel: sample.actorLabel,
        actorSubtitle: sample.actorSubtitle,
        isSilanSelf: sample.isSilanSelf,
        acc: emptyAccumulator(),
      };
      perDayMap.set(sample.actorId, dayActor);
    }
    addSample(dayActor.acc, sample);
  }

  const days: SilanDailyUsageBucket[] = dayKeys.map((dayKey, idx) => {
    const acc = dayAccumulators[idx]!;
    return {
      dayKey,
      runCount: acc.runCount,
      totalTokens: acc.totalTokens,
      costUsd: resolveCostUsd(acc),
      pricedRunCount: acc.pricedRunCount,
      cacheHitRate: resolveCacheHitRate(acc),
      actors: finalizeActors(dayActors[idx]!),
    };
  });

  return {
    days,
    totalRuns: windowAcc.runCount,
    totalTokens: windowAcc.totalTokens,
    totalCostUsd: resolveCostUsd(windowAcc),
    pricedRunCount: windowAcc.pricedRunCount,
    unpricedRunCount: windowAcc.runCount - windowAcc.pricedRunCount,
    cacheHitRate: resolveCacheHitRate(windowAcc),
    actors: finalizeActors(windowActors),
  };
}

export function computeBarHeightPx(
  bucket: Pick<SilanDailyUsageBucket, "costUsd" | "totalTokens" | "runCount">,
  days: ReadonlyArray<Pick<SilanDailyUsageBucket, "costUsd" | "totalTokens" | "runCount">>,
): number {
  const anyPriced = days.some((day) => day.costUsd !== null && day.costUsd > 0);
  const metric = (day: Pick<SilanDailyUsageBucket, "costUsd" | "totalTokens" | "runCount">) =>
    anyPriced ? (day.costUsd ?? 0) : day.totalTokens > 0 ? day.totalTokens : day.runCount;
  const maxMetric = Math.max(0, ...days.map(metric));
  const value = metric(bucket);
  if (maxMetric <= 0 || value <= 0) return 6;
  return Math.max(10, Math.round((value / maxMetric) * 46));
}

export function formatSilanCostUsd(costUsd: number | null): string {
  if (costUsd === null) return "–";
  if (costUsd > 0 && costUsd < 0.01) return "<$0.01";
  return `$${costUsd.toFixed(2)}`;
}

export function formatSilanCompactTokens(tokens: number): string {
  if (tokens <= 0) return "0";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(tokens);
}

export function formatSilanCacheHitRate(rate: number | null): string {
  if (rate === null) return "–";
  return `${Math.round(rate * 100)}%`;
}
