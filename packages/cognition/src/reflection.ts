import crypto from "node:crypto";
import type { Commitment, Deliberation, TensionCard, TensionPredicate } from "../../contracts/src/index.ts";
import { DeliberationSchema, TensionCardSchema } from "../../contracts/src/index.ts";
import { SpaceIdSchema } from "../../contracts/src/common.ts";
import {
  ReflectionDigestSchema,
  ReflectionWindowKindSchema,
} from "../../contracts/src/v03-cognition.ts";
import type {
  ReflectionDigest,
  ReflectionWindowKind,
} from "../../contracts/src/v03-cognition.ts";
import { PREDICATE_ONTOLOGY } from "./tension-ontology.ts";

export type { ReflectionDigest, ReflectionWindowKind };

const WEEKLY_WINDOW_MS = 7 * 86_400_000;
const CLOSED_COMMITMENTS = new Set<Commitment["status"]>(["fulfilled", "released", "cancelled"]);

export interface BuildReflectionDigestInput {
  id?: string;
  spaceId?: string | null;
  windowKind: ReflectionWindowKind;
  windowStartMs?: number;
  windowEndMs?: number;
  nowMs?: number;
  deliberations: readonly Deliberation[];
  commitments: readonly Commitment[];
  tensionCards: readonly TensionCard[];
  /** Optional explicit per-deliberation assumption outcomes when recorded outside flipConditions. */
  assumptionOutcomes?: Readonly<Record<string, { validated: number; falsified: number }>>;
}

function roundRatio(num: number, den: number): number {
  if (den <= 0) return 0;
  return Number(Math.min(1, Math.max(0, num / den)).toFixed(4));
}

function inWindow(ts: number, startMs: number, endMs: number): boolean {
  return ts >= startMs && ts <= endMs;
}

/**
 * Periodic Reflection Digest (`F-02.09`):
 * Deterministically aggregates Deliberation decisions & assumption hit/flip ratios,
 * Commitment fulfillment & overdue rates, and recurring domain-abstracted TensionCard predicates.
 */
export function buildReflectionDigest(input: BuildReflectionDigestInput): ReflectionDigest {
  const windowKind = ReflectionWindowKindSchema.parse(input.windowKind);
  const now = input.nowMs ?? Date.now();
  const windowEndMs = input.windowEndMs ?? now;
  let windowStartMs: number;
  if (input.windowStartMs !== undefined) {
    windowStartMs = input.windowStartMs;
  } else if (windowKind === "weekly") {
    windowStartMs = Math.max(0, windowEndMs - WEEKLY_WINDOW_MS);
  } else if (windowKind === "project") {
    windowStartMs = 0;
  } else {
    throw new Error("ReflectionDigestValidation: windowStartMs is required when windowKind is 'custom'");
  }
  if (windowStartMs > windowEndMs) {
    throw new Error(`ReflectionDigestValidation: windowStartMs (${windowStartMs}) must be <= windowEndMs (${windowEndMs})`);
  }

  const spaceFilter = input.spaceId ? SpaceIdSchema.parse(input.spaceId) : null;

  // 1. Deliberations & validated vs falsified assumptions
  const deliberationsInWindow = input.deliberations
    .map((d) => DeliberationSchema.parse(d))
    .filter((d) => (!spaceFilter || d.spaceId === spaceFilter) && (inWindow(d.updatedAtMs, windowStartMs, windowEndMs) || inWindow(d.createdAtMs, windowStartMs, windowEndMs)))
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id));

  let activeDelibs = 0;
  let flippedDelibs = 0;
  let validatedAssumptions = 0;
  let falsifiedAssumptions = 0;

  for (const d of deliberationsInWindow) {
    if (d.status === "active") activeDelibs += 1;
    if (d.status === "flipped") flippedDelibs += 1;

    const explicit = input.assumptionOutcomes?.[d.id];
    if (explicit) {
      validatedAssumptions += Math.max(0, Math.floor(explicit.validated));
      falsifiedAssumptions += Math.max(0, Math.floor(explicit.falsified));
      continue;
    }

    const triggeredCount = d.flipConditions.filter((fc) => fc.triggered).length;
    const assumptionCount = d.assumptions.length;
    if (d.status === "flipped" || triggeredCount > 0) {
      falsifiedAssumptions += assumptionCount > 0 ? assumptionCount : triggeredCount;
    } else if (d.status === "active" || d.status === "archived") {
      validatedAssumptions += assumptionCount > 0 ? assumptionCount : 1;
    }
  }

  const totalAssumptions = validatedAssumptions + falsifiedAssumptions;
  const validationRatio = totalAssumptions > 0 ? roundRatio(validatedAssumptions, totalAssumptions) : 1;

  // 2. Commitments fulfillment & overdue rates
  const commitmentsInWindow = input.commitments.filter((c) => {
    if (spaceFilter && c.spaceId !== spaceFilter) return false;
    return (
      inWindow(c.updatedAtMs, windowStartMs, windowEndMs) ||
      inWindow(c.createdAtMs, windowStartMs, windowEndMs) ||
      (c.dueAtMs !== undefined && inWindow(c.dueAtMs, windowStartMs, windowEndMs))
    );
  });

  let fulfilled = 0;
  let open = 0;
  let overdue = 0;
  let disputed = 0;
  let cancelled = 0;

  for (const c of commitmentsInWindow) {
    if (c.status === "fulfilled") fulfilled += 1;
    if (c.status === "disputed") disputed += 1;
    if (c.status === "cancelled") cancelled += 1;
    if (!CLOSED_COMMITMENTS.has(c.status)) {
      open += 1;
      if (c.dueAtMs !== undefined && c.dueAtMs <= windowEndMs) {
        overdue += 1;
      }
    }
  }

  const totalCommitments = commitmentsInWindow.length;
  const fulfillmentRate = roundRatio(fulfilled, totalCommitments);
  const overdueRate = roundRatio(overdue, totalCommitments);

  // 3. Recurring domain-abstracted TensionCard predicates (strictly de-nouned canonical skeletons)
  const tensionCounts = new Map<TensionPredicate, { count: number; spaces: Set<string> }>();
  for (const rawCard of input.tensionCards) {
    const card = TensionCardSchema.parse(rawCard);
    if (spaceFilter && card.spaceId !== spaceFilter) continue;
    if (!inWindow(card.createdAtMs, windowStartMs, windowEndMs)) continue;
    const prev = tensionCounts.get(card.predicate) ?? { count: 0, spaces: new Set<string>() };
    prev.count += 1;
    prev.spaces.add(card.spaceId);
    tensionCounts.set(card.predicate, prev);
  }

  const recurringTensions = [...tensionCounts.entries()]
    .map(([predicate, info]) => ({
      predicate,
      count: info.count,
      canonicalSkeleton: PREDICATE_ONTOLOGY[predicate].canonicalSkeleton,
      spaceCount: info.spaces.size,
    }))
    .sort((a, b) => b.count - a.count || b.spaceCount - a.spaceCount || a.predicate.localeCompare(b.predicate))
    .slice(0, 30);

  // 4. Concise summary lines
  const summaryLines: string[] = [
    `Decisions (${windowKind}): ${deliberationsInWindow.length} tracked (${activeDelibs} active, ${flippedDelibs} flipped); assumptions validated ${validatedAssumptions}/${totalAssumptions} (${Math.round(validationRatio * 100)}%).`,
    `Commitments: ${fulfilled}/${totalCommitments} fulfilled (${Math.round(fulfillmentRate * 100)}%), ${open} open, ${overdue} overdue (${Math.round(overdueRate * 100)}%).`,
  ];
  if (recurringTensions.length > 0) {
    const top = recurringTensions[0];
    summaryLines.push(
      `Top recurring structural tension: ${top.predicate} (${top.count}x across ${top.spaceCount} space(s)) — ${top.canonicalSkeleton}`,
    );
  } else {
    summaryLines.push("No recurring structural tensions recorded in this window.");
  }

  return ReflectionDigestSchema.parse({
    id: input.id ?? `rfl_${crypto.randomUUID().slice(0, 12)}`,
    spaceId: spaceFilter,
    windowKind,
    windowStartMs,
    windowEndMs,
    generatedAtMs: now,
    deliberations: {
      total: deliberationsInWindow.length,
      active: activeDelibs,
      flipped: flippedDelibs,
      validatedAssumptions,
      falsifiedAssumptions,
      validationRatio,
      keyDecisions: deliberationsInWindow.slice(0, 50).map((d) => ({
        id: d.id,
        question: d.question,
        chosenOption: d.chosenOption,
        status: d.status,
        updatedAtMs: d.updatedAtMs,
      })),
    },
    commitments: {
      total: totalCommitments,
      fulfilled,
      open,
      overdue,
      disputed,
      cancelled,
      fulfillmentRate,
      overdueRate,
    },
    recurringTensions,
    summaryLines,
  });
}
