import type { Deliberation, FlipCondition } from "../../contracts/src/index.ts";
import { DeliberationSchema } from "../../contracts/src/index.ts";
import {
  boundTriggerEvidence,
  evaluateFlipConditionMatch,
  prepareEvidenceForMatching,
  type FlipConditionMatchKind,
  type PreparedEvidence,
  type RegexTimeBudget,
} from "./flip-matcher.ts";
import type {
  AuthorityFlipEvent,
  CognitiveRuntimeOptions,
  EvidenceObservation,
  FlipDetectionOutcome,
  ReflectionBeatInput,
  ReviewFlaggedDeliberation,
} from "./runtime-types.ts";

const MAX_REFLECTION_BEAT_MS = 80;
const MAX_BEAT_REGEX_MS = 40;

interface PendingMatch {
  cond: FlipCondition;
  ev: EvidenceObservation;
  kind: FlipConditionMatchKind;
}

function isAuthoritativeFlipMatch(
  kind: FlipConditionMatchKind,
  ev: EvidenceObservation,
  inputAllowBump: boolean | undefined,
): boolean {
  const meets = ev.strictPatternOnly ? kind === "strict_pattern" : kind === "strict_pattern" || kind === "exact_condition";
  return meets && inputAllowBump !== false && ev.allowAuthorityEpochBump !== false;
}

/**
 * Two-pass bounded Reflection Beat matcher:
 * - Pass 1 evaluates ALL authoritative human evidence (direct -> queued) across ALL active
 *   deliberations BEFORE touching any non-human evidence, guaranteeing bots can NEVER starve
 *   human overturns via decoy deliberations or signal floods.
 * - Pass 2 evaluates non-human evidence only within remaining wall-clock/regex budget.
 * - Unevaluated queued items are NEVER silently dropped when `budgetExhausted` is true.
 */
export async function evaluateReflectionDeliberations(params: {
  input: ReflectionBeatInput;
  parsedDeliberations: readonly Deliberation[];
  queuedCandidates: readonly EvidenceObservation[];
  now: number;
  evaluatedCondKeysByEvidence?: WeakMap<EvidenceObservation, Set<string>>;
  onAuthorityFlip?: CognitiveRuntimeOptions["onAuthorityFlip"];
  setReviewStatus: (deliberationId: string, status: "ok" | "needs_review") => void;
}): Promise<{
  triggeredFlips: FlipDetectionOutcome[];
  reviewFlaggedDeliberations: ReviewFlaggedDeliberation[];
  updatedDeliberations: Deliberation[];
  consumedQueued: Set<EvidenceObservation>;
  budgetExhausted: boolean;
}> {
  const {
    input,
    parsedDeliberations,
    queuedCandidates,
    now,
    evaluatedCondKeysByEvidence,
    onAuthorityFlip,
    setReviewStatus,
  } = params;
  const callerCanAdvanceEpoch = input.allowAuthorityEpochBump !== false;
  // Identity is strictly by object reference (NEVER caller-controlled `ev.id`), defeating
  // cross-space/cross-lane `signal.id` collision and direct-vs-queued cache poisoning.
  const queuedSet = new Set<EvidenceObservation>(queuedCandidates);
  const directEvidence = input.evidence ?? [];

  const humanEvidence = callerCanAdvanceEpoch
    ? [
        ...directEvidence.filter((e) => e.allowAuthorityEpochBump !== false),
        ...queuedCandidates.filter((e) => e.allowAuthorityEpochBump !== false),
      ]
    : [];
  const nonHumanEvidence = callerCanAdvanceEpoch
    ? [
        ...directEvidence.filter((e) => e.allowAuthorityEpochBump === false),
        ...queuedCandidates.filter((e) => e.allowAuthorityEpochBump === false),
      ]
    : [
        ...directEvidence,
        ...queuedCandidates.filter((e) => e.allowAuthorityEpochBump === false),
      ];

  const beatStartMs = performance.now();
  const beatRegexBudget: RegexTimeBudget = { remainingMs: MAX_BEAT_REGEX_MS };
  const isBudgetDepleted = (): boolean =>
    beatRegexBudget.exhausted === true || performance.now() - beatStartMs >= MAX_REFLECTION_BEAT_MS;

  const preparedByEv = new Map<EvidenceObservation, PreparedEvidence>();
  const getPrepared = (ev: EvidenceObservation): PreparedEvidence => {
    let prep = preparedByEv.get(ev);
    if (!prep) {
      prep = prepareEvidenceForMatching(ev.text);
      preparedByEv.set(ev, prep);
    }
    return prep;
  };

  const matchByDelibId = new Map<string, PendingMatch>();
  const fullyEvaluatedQueued = new Set<EvidenceObservation>();
  const beatDonePairs = new Map<EvidenceObservation, string[]>();
  const recordDonePair = (ev: EvidenceObservation, pairKey: string): void => {
    if (!queuedSet.has(ev)) return;
    let list = beatDonePairs.get(ev);
    if (!list) {
      list = [];
      beatDonePairs.set(ev, list);
    }
    list.push(pairKey);
  };
  let budgetExhausted = false;

  const activeDelibs = parsedDeliberations.filter(
    (dlb) => (!input.spaceId || dlb.spaceId === input.spaceId) && dlb.status === "active",
  );

  // Pass 1 (Guaranteed Human Lane: direct -> queued, resumable per (delib, condition) across beats
  // so neither head-of-line livelock nor silent queue drops can ever occur!)
  for (const ev of humanEvidence) {
    if (isBudgetDepleted()) {
      budgetExhausted = true;
      break;
    }
    const prevDone = queuedSet.has(ev) ? evaluatedCondKeysByEvidence?.get(ev) : undefined;
    let evCompletedAllDelibs = true;
    for (const dlb of activeDelibs) {
      if (dlb.spaceId !== ev.spaceId) continue;
      const existing = matchByDelibId.get(dlb.id);
      if (existing && isAuthoritativeFlipMatch(existing.kind, existing.ev, input.allowAuthorityEpochBump)) {
        continue;
      }
      if (isBudgetDepleted()) {
        budgetExhausted = true;
        evCompletedAllDelibs = false;
        break;
      }
      for (const cond of dlb.flipConditions) {
        if (cond.triggered) continue;
        const pairKey = `${dlb.id}\u0000${cond.id}`;
        if (prevDone?.has(pairKey)) continue;
        if (isBudgetDepleted()) {
          budgetExhausted = true;
          evCompletedAllDelibs = false;
          break;
        }
        const kind = evaluateFlipConditionMatch(cond, ev.text, {
          regexBudget: beatRegexBudget,
          strictEnvelope: ev.strictPatternOnly === true,
          prepared: getPrepared(ev),
        });
        if (beatRegexBudget.exhausted) {
          budgetExhausted = true;
          evCompletedAllDelibs = false;
          break;
        }
        recordDonePair(ev, pairKey);
        if (kind === "none") continue;
        if (isAuthoritativeFlipMatch(kind, ev, input.allowAuthorityEpochBump)) {
          matchByDelibId.set(dlb.id, { cond, ev, kind });
          break;
        }
        if (!matchByDelibId.has(dlb.id)) {
          matchByDelibId.set(dlb.id, { cond, ev, kind });
        }
      }
      if (!evCompletedAllDelibs) break;
    }
    if (!evCompletedAllDelibs) break;
    if (queuedSet.has(ev)) {
      fullyEvaluatedQueued.add(ev);
    }
  }

  // Pass 2 (Non-Human Lane across remaining unmatched deliberations ONLY while budget remains)
  if (!budgetExhausted) {
    for (const ev of nonHumanEvidence) {
      if (isBudgetDepleted()) {
        budgetExhausted = true;
        break;
      }
      const prevDone = queuedSet.has(ev) ? evaluatedCondKeysByEvidence?.get(ev) : undefined;
      let evCompletedAllDelibs = true;
      for (const dlb of activeDelibs) {
        if (dlb.spaceId !== ev.spaceId) continue;
        if (matchByDelibId.has(dlb.id)) continue;
        if (isBudgetDepleted()) {
          budgetExhausted = true;
          evCompletedAllDelibs = false;
          break;
        }
        for (const cond of dlb.flipConditions) {
          if (cond.triggered) continue;
          const pairKey = `${dlb.id}\u0000${cond.id}`;
          if (prevDone?.has(pairKey)) continue;
          if (isBudgetDepleted()) {
            budgetExhausted = true;
            evCompletedAllDelibs = false;
            break;
          }
          const kind = evaluateFlipConditionMatch(cond, ev.text, {
            regexBudget: beatRegexBudget,
            strictEnvelope: ev.strictPatternOnly === true,
            prepared: getPrepared(ev),
          });
          if (beatRegexBudget.exhausted) {
            budgetExhausted = true;
            evCompletedAllDelibs = false;
            break;
          }
          recordDonePair(ev, pairKey);
          if (kind !== "none" && !matchByDelibId.has(dlb.id)) {
            matchByDelibId.set(dlb.id, { cond, ev, kind });
            break;
          }
        }
        if (!evCompletedAllDelibs) break;
      }
      if (!evCompletedAllDelibs) break;
      if (queuedSet.has(ev)) {
        fullyEvaluatedQueued.add(ev);
      }
    }
  }

  const triggeredFlips: FlipDetectionOutcome[] = [];
  const reviewFlaggedDeliberations: ReviewFlaggedDeliberation[] = [];
  const updatedDeliberations: Deliberation[] = [];
  const consumedQueued = new Set<EvidenceObservation>();

  for (const dlb of parsedDeliberations) {
    const match = matchByDelibId.get(dlb.id);
    if (!match) {
      updatedDeliberations.push(dlb);
      continue;
    }

    const canAdvanceEpoch = isAuthoritativeFlipMatch(match.kind, match.ev, input.allowAuthorityEpochBump);
    const safeEvidenceText = boundTriggerEvidence(match.ev.text);

    if (!canAdvanceEpoch) {
      setReviewStatus(dlb.id, "needs_review");
      const reviewReason =
        match.kind === "loose_text"
          ? "loose_text_match"
          : match.ev.strictPatternOnly && match.kind !== "strict_pattern"
            ? "chat_prompt_requires_explicit_evidence"
            : "non_human_evidence_or_caller";
      reviewFlaggedDeliberations.push({
        deliberationId: dlb.id,
        flipConditionId: match.cond.id,
        condition: match.cond.condition,
        triggerEvidence: safeEvidenceText,
        matchKind: match.kind,
        reviewStatus: "needs_review",
        reason: reviewReason,
      });
      updatedDeliberations.push(dlb);
      continue;
    }

    const flipEvent: AuthorityFlipEvent = {
      spaceId: dlb.spaceId,
      deliberationId: dlb.id,
      mandateId: dlb.mandateId,
      flipConditionId: match.cond.id,
      condition: match.cond.condition,
      triggerEvidence: safeEvidenceText,
      reviewStatus: "needs_review",
      triggeredAtMs: now,
      matchKind: match.kind,
      allowAuthorityEpochBump: true,
    };

    const maybeEpoch = onAuthorityFlip ? await onAuthorityFlip(flipEvent) : undefined;
    if (maybeEpoch === null) {
      updatedDeliberations.push(dlb);
      continue;
    }
    const newAuthorityEpoch =
      typeof maybeEpoch === "number" && Number.isInteger(maybeEpoch) && maybeEpoch >= 1
        ? maybeEpoch
        : undefined;

    setReviewStatus(dlb.id, "needs_review");

    const updatedConditions: FlipCondition[] = dlb.flipConditions.map((c) =>
      c.id === match.cond.id
        ? { ...c, triggered: true, triggeredAtMs: now, triggerEvidence: safeEvidenceText }
        : c,
    );

    const flippedDlb = DeliberationSchema.parse({
      ...dlb,
      status: "flipped",
      authorityEpoch: newAuthorityEpoch ?? dlb.authorityEpoch,
      flipConditions: updatedConditions,
      updatedAtMs: Math.max(dlb.updatedAtMs, now),
    });

    updatedDeliberations.push(flippedDlb);
    triggeredFlips.push({
      deliberation: flippedDlb,
      flipConditionId: match.cond.id,
      condition: match.cond.condition,
      triggerEvidence: safeEvidenceText,
      reviewStatus: "needs_review",
      authorityEpochAdvanced: newAuthorityEpoch !== undefined,
      newAuthorityEpoch,
    });
  }

  // Persist cross-beat resumable progress ONLY after `onAuthorityFlip` finishes without throwing.
  if (evaluatedCondKeysByEvidence) {
    for (const [ev, pairs] of beatDonePairs.entries()) {
      if (fullyEvaluatedQueued.has(ev)) continue;
      let set = evaluatedCondKeysByEvidence.get(ev);
      if (!set) {
        set = new Set<string>();
        evaluatedCondKeysByEvidence.set(ev, set);
      }
      for (const pairKey of pairs) set.add(pairKey);
    }
  }

  // Only consume queued evidence object references that completed evaluation across ALL active
  // deliberations in an authorized lane.
  for (const ev of queuedCandidates) {
    const isHumanEv = ev.allowAuthorityEpochBump !== false;
    if (isHumanEv && !callerCanAdvanceEpoch) continue;
    if (fullyEvaluatedQueued.has(ev)) {
      consumedQueued.add(ev);
    }
  }

  return {
    triggeredFlips,
    reviewFlaggedDeliberations,
    updatedDeliberations,
    consumedQueued,
    budgetExhausted,
  };
}
