import { describe, expect, it } from "vite-plus/test";

import {
  aggregateSilanSevenDayUsage,
  computeBarHeightPx,
  enumerateLastSevenLocalDays,
  formatSilanCacheHitRate,
  formatSilanCompactTokens,
  formatSilanCostUsd,
} from "./silanUsage.logic";

describe("silanUsage.logic", () => {
  const referenceDate = new Date(2026, 10, 24, 15, 0, 0);
  const days = enumerateLastSevenLocalDays(referenceDate);

  it("never coerces missing costUsd or cachedInputTokens to zero", () => {
    const summary = aggregateSilanSevenDayUsage(
      [
        {
          actorId: "silan-self",
          actorLabel: "Silan",
          actorSubtitle: "gpt-5.4",
          isSilanSelf: true,
          occurredAt: new Date(2026, 10, 24, 10, 0, 0).toISOString(),
          modelCalls: 2,
          inputTokens: 12_000,
          outputTokens: 3_000,
        },
      ],
      days,
    );

    expect(summary.totalRuns).toBe(1);
    expect(summary.totalTokens).toBe(15_000);
    expect(summary.totalCostUsd).toBeNull();
    expect(summary.cacheHitRate).toBeNull();
    expect(formatSilanCostUsd(summary.totalCostUsd)).toBe("–");
    expect(formatSilanCacheHitRate(summary.cacheHitRate)).toBe("–");
    expect(formatSilanCompactTokens(summary.totalTokens)).toBe("15.0K");
  });

  it("computes cache hit rate strictly over runs that report cachedInputTokens", () => {
    const summary = aggregateSilanSevenDayUsage(
      [
        {
          actorId: "silan-self",
          actorLabel: "Silan",
          actorSubtitle: "gpt-5.4",
          isSilanSelf: true,
          occurredAt: new Date(2026, 10, 23, 11, 0, 0).toISOString(),
          modelCalls: 1,
          inputTokens: 10_000,
          outputTokens: 2_000,
          cachedInputTokens: 6_000,
          costUsd: 0.25,
        },
        {
          actorId: "bot:eng",
          actorLabel: "Engineer",
          actorSubtitle: "Codex · gpt-5.4",
          isSilanSelf: false,
          occurredAt: new Date(2026, 10, 24, 12, 0, 0).toISOString(),
          modelCalls: 1,
          inputTokens: 90_000,
          outputTokens: 10_000,
          // Unreported cachedInputTokens & costUsd — must NOT dilute the 60% cache hit rate!
        },
      ],
      days,
    );

    expect(summary.totalRuns).toBe(2);
    expect(summary.pricedRunCount).toBe(1);
    expect(summary.unpricedRunCount).toBe(1);
    expect(summary.totalCostUsd).toBeCloseTo(0.25);
    expect(summary.cacheHitRate).toBeCloseTo(0.6);
    expect(formatSilanCacheHitRate(summary.cacheHitRate)).toBe("60%");
    expect(summary.actors.map((actor) => actor.actorId)).toEqual(["silan-self", "bot:eng"]);
    expect(summary.actors[1]?.costUsd).toBeNull();
    expect(computeBarHeightPx(summary.days[5]!, summary.days)).toBe(46);
  });
});
