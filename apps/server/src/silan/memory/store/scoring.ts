import type {
  SilanConversationId,
  SilanMemoryId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanMemoryEntryKind,
  SilanMemoryEntryOrigin,
  SilanMemoryScopeKind,
} from "@t3tools/contracts/silan/memory";
import * as Effect from "effect/Effect";

const MS_PER_DAY = 86_400_000;
const LN2 = Math.LN2;
const DEFAULT_HALF_LIFE_DAYS = 60;
const CONVERSATION_HALF_LIFE_DAYS = 7;

const BM25_WEIGHT = 0.55;
const TIME_DECAY_WEIGHT = 0.25;
const SCOPE_BOOST_WEIGHT = 0.1;
const HIT_BOOST_WEIGHT = 0.1;
const USER_STATED_BONUS = 0.04;
const CONFIRMED_BONUS = 0.02;

export interface MemoryRankingContext {
  readonly nowMs: number;
  readonly spaceId?: SilanSpaceId | null | undefined;
  readonly conversationId?: SilanConversationId | null | undefined;
}

export interface MemoryRankingInput {
  readonly scopeKind: SilanMemoryScopeKind;
  readonly spaceId: string | null;
  readonly conversationId: string | null;
  readonly kind: SilanMemoryEntryKind;
  readonly origin: SilanMemoryEntryOrigin;
  readonly confirmed: boolean;
  readonly hitCount: number;
  readonly lastUsedAt: string | null;
  readonly updatedAt: string;
  readonly normBm25: number;
}

export interface MemoryRetrieverChannelHit {
  readonly memoryId: SilanMemoryId;
  readonly score: number;
}

/** Pluggable secondary retrieval channel (reserved for Phase 2 vector embeddings). */
export interface SilanMemoryRetrieverChannel {
  readonly name: string;
  readonly retrieve: (input: {
    readonly query: string;
    readonly limit: number;
  }) => Effect.Effect<ReadonlyArray<MemoryRetrieverChannelHit>>;
}

export const noopVectorRetrieverChannel: SilanMemoryRetrieverChannel = {
  name: "vector-noop",
  retrieve: () => Effect.succeed([]),
};

export function normalizeBm25Scores(rawBm25Scores: ReadonlyArray<number>): ReadonlyArray<number> {
  if (rawBm25Scores.length === 0) return [];
  let maxMagnitude = 0;
  const magnitudes = rawBm25Scores.map((raw) => {
    const magnitude = Number.isFinite(raw) ? Math.max(0, -raw) : 0;
    if (magnitude > maxMagnitude) maxMagnitude = magnitude;
    return magnitude;
  });
  if (maxMagnitude <= 0) return magnitudes.map(() => 1);
  return magnitudes.map((magnitude) => magnitude / maxMagnitude);
}

function computeMemoryTimeDecay(
  input: Pick<MemoryRankingInput, "kind" | "scopeKind" | "lastUsedAt" | "updatedAt">,
  nowMs: number,
): number {
  if (input.kind === "commemorative" || input.kind === "witness") return 1;
  const updatedMs = Date.parse(input.updatedAt);
  const lastUsedMs = input.lastUsedAt !== null ? Date.parse(input.lastUsedAt) : Number.NaN;
  const refMs =
    Number.isFinite(lastUsedMs) && Number.isFinite(updatedMs)
      ? Math.max(lastUsedMs, updatedMs)
      : Number.isFinite(lastUsedMs)
        ? lastUsedMs
        : updatedMs;
  if (!Number.isFinite(refMs)) return 1;
  const deltaDays = Math.max(0, (nowMs - refMs) / MS_PER_DAY);
  const halfLifeDays =
    input.scopeKind === "conversation" ? CONVERSATION_HALF_LIFE_DAYS : DEFAULT_HALF_LIFE_DAYS;
  return Math.exp((-LN2 / halfLifeDays) * deltaDays);
}

function computeMemoryScopeBoost(
  input: Pick<MemoryRankingInput, "scopeKind" | "spaceId" | "conversationId">,
  context: Pick<MemoryRankingContext, "spaceId" | "conversationId">,
): number {
  switch (input.scopeKind) {
    case "conversation":
      return context.conversationId != null && input.conversationId === context.conversationId
        ? 1
        : 0.9;
    case "space":
      return context.spaceId != null && input.spaceId === context.spaceId ? 0.85 : 0.3;
    case "botInSpace":
      return context.spaceId != null && input.spaceId === context.spaceId ? 0.7 : 0.3;
    case "global":
      return 0.5;
    case "bot":
      return 0.4;
  }
}

function computeMemoryHitBoost(hitCount: number): number {
  if (!Number.isFinite(hitCount) || hitCount <= 0) return 0;
  return Math.min(1, Math.log(1 + hitCount) / 3);
}

export function computeCompositeMemoryScore(
  input: MemoryRankingInput,
  context: MemoryRankingContext,
): number {
  const normBm25 = Math.min(1, Math.max(0, input.normBm25));
  const timeDecay = computeMemoryTimeDecay(input, context.nowMs);
  const scopeBoost = computeMemoryScopeBoost(input, context);
  const hitBoost = computeMemoryHitBoost(input.hitCount);
  const confidenceBonus =
    (input.origin === "userStated" ? USER_STATED_BONUS : 0) +
    (input.confirmed ? CONFIRMED_BONUS : 0);
  return (
    BM25_WEIGHT * normBm25 +
    TIME_DECAY_WEIGHT * timeDecay +
    SCOPE_BOOST_WEIGHT * scopeBoost +
    HIT_BOOST_WEIGHT * hitBoost +
    confidenceBonus
  );
}

export function compareRankedMemories<
  T extends { readonly score: number; readonly updatedAt: string; readonly position: number },
>(left: T, right: T): number {
  const delta = Math.round((right.score - left.score) * 1e9);
  if (delta !== 0) return delta;
  if (right.updatedAt !== left.updatedAt) return right.updatedAt.localeCompare(left.updatedAt);
  return right.position - left.position;
}
