import crypto from "node:crypto";
import { CompartmentIdSchema, IdSchema, SpaceIdSchema } from "../../contracts/src/common.ts";
import {
  PREFERENCE_DIMENSIONS,
  PreferenceDimensionSchema,
  PreferenceSampleSetSchema,
} from "../../contracts/src/v03-cognition.ts";
import type {
  ComparisonSample,
  PreferenceDimension,
  PreferenceSampleSet,
} from "../../contracts/src/v03-cognition.ts";
import type { MemoryProjectionStore, ProjectedMemoryEntry } from "../../memory/src/index.ts";
import { detectPreferredLocale } from "./bilingual-tokens.ts";
import { DEFAULT_CORE_POINT, DIMENSION_SPECS_BY_LOCALE } from "./preference-sample-specs.ts";

export type { ComparisonSample, PreferenceDimension, PreferenceSampleSet };

const FORBIDDEN_UNTRUSTED_AUTH_FIELDS = new Set([
  "isHuman",
  "humanStated",
  "userStated",
  "selfStated",
  "bypassAuth",
  "authenticated",
  "provenance",
]);

export class PreferenceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreferenceValidationError";
  }
}

export class PreferenceAuthError extends Error {
  constructor(message: string) {
    super(`PreferenceAuthError: ${message}`);
    this.name = "PreferenceAuthError";
  }
}

export interface CallerAuthVerificationResult {
  ok: boolean;
  actorId?: string;
  principal?: string;
  isHuman?: boolean;
  allowedSpaceIds?: readonly string[] | null;
}

export type PreferenceCallerAuthenticator<TCredentials = unknown> = (
  credentials: TCredentials,
) => Promise<CallerAuthVerificationResult> | CallerAuthVerificationResult;

export interface VerifiedPreferenceCaller {
  readonly actorId: string;
  readonly principal: string;
  readonly isHuman: true;
  readonly allowedSpaceIds: readonly string[] | null;
}

function assertNoForgedClientFlags(obj: unknown, label: string): void {
  if (!obj || typeof obj !== "object") return;
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    if (FORBIDDEN_UNTRUSTED_AUTH_FIELDS.has(key)) {
      throw new PreferenceAuthError(
        `Untrusted client auth/provenance field '${key}' is forbidden in ${label}; derive identity strictly from bound server authenticator`,
      );
    }
  }
}

const AMBIGUOUS_FEEDBACK_PATTERNS: ReadonlyArray<{ rx: RegExp; dimension: PreferenceDimension; cue: string }> = [
  { rx: /(?:too\s+long|too\s+short|wordy|verbose|brief|concise|太长|太啰嗦|太简略|信息密度)/i, dimension: "density", cue: "density" },
  { rx: /(?:too\s+soft|too\s+blunt|beat\s+around|direct|委婉|太冲|直白|绕弯子|直接说)/i, dimension: "directness", cue: "directness" },
  { rx: /(?:tone|stiff|formal|casual|robotic|语气|太生硬|太官方|太客气|口吻)/i, dimension: "tone", cue: "tone" },
  { rx: /(?:layout|format|structure|bullets?|table|散乱|结构|排版|条理|分点)/i, dimension: "structure", cue: "structure" },
  { rx: /(?:doesn't\s+feel\s+right|not\s+quite|something\s+off|哪里不对|怪怪的|不对味|说不清|总觉得差)/i, dimension: "directness", cue: "ambiguous_feedback" },
];

export function shouldOfferComparisonSamples(feedbackText: string): {
  shouldOffer: boolean;
  suggestedDimension: PreferenceDimension;
  matchedCues: string[];
} {
  const cleaned = feedbackText.trim();
  if (!cleaned) {
    return { shouldOffer: false, suggestedDimension: "density", matchedCues: [] };
  }
  const matchedCues: string[] = [];
  let suggestedDimension: PreferenceDimension = "density";
  for (const p of AMBIGUOUS_FEEDBACK_PATTERNS) {
    if (p.rx.test(cleaned)) {
      if (matchedCues.length === 0) suggestedDimension = p.dimension;
      matchedCues.push(p.cue);
    }
  }
  return { shouldOffer: matchedCues.length > 0, suggestedDimension, matchedCues };
}

export interface BuildComparisonSamplesInput {
  id?: string;
  spaceId: string;
  compartmentId: string;
  dimension: PreferenceDimension;
  promptContext: string;
  topic?: string;
  corePoint?: string;
  feedbackText?: string;
  spaceName?: string;
  locale?: "zh" | "en";
  sampleCount?: 2 | 3;
  nowMs?: number;
}

/**
 * Preference Calibration Single-Dimension Contrast Sample Builder (`F-01.09`):
 * Produces 2-3 comparison samples varying STRICTLY ONE dimension while holding the other 3 axes fixed.
 */
export function buildComparisonSamples(input: BuildComparisonSamplesInput): PreferenceSampleSet {
  const spaceId = SpaceIdSchema.parse(input.spaceId);
  const compartmentId = CompartmentIdSchema.parse(input.compartmentId);
  const dimension = PreferenceDimensionSchema.parse(input.dimension);
  const count = input.sampleCount ?? 3;
  if (count !== 2 && count !== 3) {
    throw new PreferenceValidationError(`sampleCount must be 2 or 3, got ${String(count)}`);
  }

  const promptContext = input.promptContext.trim();
  if (!promptContext) throw new PreferenceValidationError("promptContext must be non-empty");
  const locale = detectPreferredLocale(
    [input.spaceName ?? "", input.feedbackText ?? "", input.topic ?? "", input.corePoint ?? "", promptContext].join("\n"),
    input.locale,
  );
  const specs = DIMENSION_SPECS_BY_LOCALE[locale];
  const topic = (input.topic?.trim() || promptContext).slice(0, 120);
  const corePoint = (input.corePoint?.trim() || DEFAULT_CORE_POINT[locale]).slice(0, 280);

  const fixedAxes: Record<string, string> = {};
  for (const dim of PREFERENCE_DIMENSIONS) {
    if (dim !== dimension) fixedAxes[dim] = specs[dim].defaultFixedValue;
  }

  const spec = specs[dimension];
  const selectedVariants = count === 2 ? [spec.variants[0], spec.variants[2]] : spec.variants;
  const setId = input.id ? IdSchema.parse(input.id) : `pset_${crypto.randomUUID().slice(0, 12)}`;
  const samples: ComparisonSample[] = selectedVariants.map((v, idx) => ({
    id: `smp_${setId.slice(-8)}_${idx + 1}`,
    label: v.label,
    dimension,
    level: v.level,
    text: v.render(topic, corePoint),
    dimensionSummary: v.summary,
  }));

  return PreferenceSampleSetSchema.parse({
    id: setId,
    spaceId,
    compartmentId,
    dimension,
    fixedAxes,
    promptContext,
    samples,
    createdAtMs: input.nowMs ?? Date.now(),
  });
}

export interface RecordSampleChoicePayload {
  chosenSampleId: string;
  userRemark?: string;
}

export interface RecordSampleChoiceResult {
  memoryEntry: ProjectedMemoryEntry;
  chosenSample: ComparisonSample;
  dimension: PreferenceDimension;
  recordedProvenance: "self_stated";
  actorId: string;
}

export interface PreferenceRecorderOptions<TCredentials = unknown> {
  /** Trusted server-side authenticator bound ONCE at daemon/runtime startup. */
  authenticator: PreferenceCallerAuthenticator<TCredentials>;
  memoryStore: Pick<MemoryProjectionStore, "upsertEntry">;
  nowMs?: () => number;
}

export interface PreferenceRecorder<TCredentials = unknown> {
  authorizeCaller(credentials: TCredentials): Promise<VerifiedPreferenceCaller>;
  recordSampleChoice(input: {
    sampleSet: PreferenceSampleSet;
    choice: RecordSampleChoicePayload;
    caller: VerifiedPreferenceCaller;
    layer?: "L0" | "L1";
    nowMs?: number;
  }): RecordSampleChoiceResult;
}

/**
 * Binds a trusted server authenticator once at startup and tracks verified human caller tokens
 * in a closure-private WeakSet (immune to Symbol copying, shallow cloning, or inline authenticator forging).
 */
export function createPreferenceRecorder<TCredentials = unknown>(
  opts: PreferenceRecorderOptions<TCredentials>,
): PreferenceRecorder<TCredentials> {
  if (typeof opts.authenticator !== "function") {
    throw new PreferenceValidationError("authenticator function is required");
  }
  const mintedCallers = new WeakSet<VerifiedPreferenceCaller>();
  const nowClock = opts.nowMs ?? (() => Date.now());

  return {
    async authorizeCaller(credentials: TCredentials): Promise<VerifiedPreferenceCaller> {
      const result = await opts.authenticator(credentials);
      if (!result || result.ok !== true) {
        throw new PreferenceAuthError("Caller authentication failed");
      }
      if (result.isHuman !== true) {
        throw new PreferenceAuthError("Only authenticated human callers may record self-stated space preferences");
      }
      const actorId = result.actorId?.trim() || (result.principal ? `human:${result.principal.trim()}` : "");
      if (!actorId) {
        throw new PreferenceAuthError("Authenticated caller identity is missing actorId/principal");
      }
      const allowedSpaceIds =
        result.allowedSpaceIds === undefined || result.allowedSpaceIds === null
          ? null
          : Object.freeze([...new Set(result.allowedSpaceIds.map((s) => SpaceIdSchema.parse(s)))]);

      const token: VerifiedPreferenceCaller = Object.freeze({
        actorId: IdSchema.parse(actorId),
        principal: (result.principal ?? actorId).trim(),
        isHuman: true as const,
        allowedSpaceIds,
      });
      mintedCallers.add(token);
      return token;
    },

    recordSampleChoice(input): RecordSampleChoiceResult {
      assertNoForgedClientFlags(input.choice, "choice");
      assertNoForgedClientFlags(input, "recordSampleChoice input");

      if (!input.caller || typeof input.caller !== "object" || !mintedCallers.has(input.caller)) {
        throw new PreferenceAuthError(
          "Invalid, cloned, or unverified caller token; obtain token from this recorder's bound authorizeCaller",
        );
      }
      const sampleSet = PreferenceSampleSetSchema.parse(input.sampleSet);
      const caller = input.caller;
      if (caller.allowedSpaceIds !== null && !caller.allowedSpaceIds.includes(sampleSet.spaceId)) {
        throw new PreferenceAuthError(
          `Caller '${caller.actorId}' is not authorized to write preferences to space '${sampleSet.spaceId}'`,
        );
      }

      const chosen = sampleSet.samples.find((s) => s.id === input.choice.chosenSampleId);
      if (!chosen) {
        throw new PreferenceValidationError(
          `Chosen sample '${input.choice.chosenSampleId}' does not belong to sample set '${sampleSet.id}'`,
        );
      }

      const remark = input.choice.userRemark?.trim();
      const excerpt = chosen.text.replace(/\s+/g, " ").trim().slice(0, 420);
      const evidenceQuote = [
        `Preference sample choice by ${caller.actorId} on ${sampleSet.dimension}=${chosen.level} (${chosen.label}):`,
        `"${excerpt}"`,
        ...(remark ? [`User remark: "${remark.slice(0, 300)}"`] : []),
      ].join(" ");

      const entry = opts.memoryStore.upsertEntry({
        lineageId: `pref_${sampleSet.spaceId}_${sampleSet.dimension}`,
        compartmentId: sampleSet.compartmentId,
        scope: "space",
        spaceId: sampleSet.spaceId,
        layer: input.layer ?? "L0",
        title: `Space style preference: ${sampleSet.dimension} = ${chosen.level}`,
        content: `Prefer '${chosen.level}' for ${sampleSet.dimension} (${chosen.dimensionSummary}) while keeping ${Object.entries(sampleSet.fixedAxes).map(([k, v]) => `${k}=${v}`).join(", ")}.`,
        provenance: "stated",
        worldScope: "real",
        evidenceQuote: evidenceQuote.slice(0, 1500),
        sourceRef: `pref_sample_set:${sampleSet.id}:${chosen.id}`,
        confidence: 0.96,
        pinned: true,
        tags: [
          "preference",
          "preference_sample",
          "provenance:self_stated",
          `dimension:${sampleSet.dimension}`,
          `level:${chosen.level}`,
        ],
        recordedAtMs: input.nowMs ?? nowClock(),
      });

      return {
        memoryEntry: entry,
        chosenSample: chosen,
        dimension: sampleSet.dimension,
        recordedProvenance: "self_stated",
        actorId: caller.actorId,
      };
    },
  };
}
