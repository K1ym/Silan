import { z } from "zod";
import {
  CompartmentIdSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  ProvenanceTierSchema,
  ShortHashSchema,
  SpaceIdSchema,
  WorldScopeSchema,
} from "./common.ts";
import { CommitmentPostureSchema } from "./domain.ts";
import { LifecycleStateSchema } from "./v04-bots.ts";

export const MEMORY_SCOPES = ["global", "space", "conversation", "bot", "botInSpace"] as const;
export const MemoryScopeSchema = z.enum(MEMORY_SCOPES);
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;

export const MemoryLayerSchema = z.enum(["L0", "L1", "L2"]);
export type MemoryLayer = z.infer<typeof MemoryLayerSchema>;

export const MemoryEntrySchema = z
  .object({
    id: IdSchema,
    compartmentId: CompartmentIdSchema,
    scope: MemoryScopeSchema,
    spaceId: SpaceIdSchema.nullable().optional(),
    conversationId: IdSchema.nullable().optional(),
    botId: IdSchema.nullable().optional(),
    layer: MemoryLayerSchema,
    title: z.string().trim().min(1).max(200),
    content: z.string().trim().min(1).max(16_000),
    /** Bitemporal event-time start (when the fact became true in the world). */
    validFromMs: NonNegativeEpochMsSchema,
    /** Bitemporal event-time end (null while still valid). */
    validToMs: NonNegativeEpochMsSchema.nullable().default(null),
    /** Bitemporal transaction-time ingestion (when Silan recorded it). */
    recordedAtMs: NonNegativeEpochMsSchema,
    /** Bitemporal transaction-time supersession (null while current). */
    supersededAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    provenance: ProvenanceTierSchema,
    worldScope: WorldScopeSchema,
    evidenceQuote: z.string().trim().min(1).max(1500),
    sourceRef: z.string().trim().min(1).max(512).optional(),
    confidence: z.number().min(0).max(1),
    pinned: z.boolean().default(false),
    decayScore: z.number().min(0).max(1).default(1),
    lifecycleState: LifecycleStateSchema.default("active"),
    archivedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.validToMs !== null && val.validToMs < val.validFromMs) {
      ctx.addIssue({ code: "custom", path: ["validToMs"], message: "validToMs must be >= validFromMs" });
    }
    if (val.supersededAtMs !== null && val.supersededAtMs < val.recordedAtMs) {
      ctx.addIssue({
        code: "custom",
        path: ["supersededAtMs"],
        message: "supersededAtMs must be >= recordedAtMs",
      });
    }
    if ((val.scope === "space" || val.scope === "botInSpace") && !val.spaceId) {
      ctx.addIssue({
        code: "custom",
        path: ["spaceId"],
        message: `scope '${val.scope}' requires spaceId`,
      });
    }
    if (val.scope === "conversation" && !val.conversationId) {
      ctx.addIssue({
        code: "custom",
        path: ["conversationId"],
        message: "scope 'conversation' requires conversationId",
      });
    }
    if ((val.scope === "bot" || val.scope === "botInSpace") && !val.botId) {
      ctx.addIssue({
        code: "custom",
        path: ["botId"],
        message: `scope '${val.scope}' requires botId`,
      });
    }
  });
export type MemoryEntry = z.infer<typeof MemoryEntrySchema>;

export const SynthesisLineSchema = z
  .object({
    id: IdSchema,
    text: z.string().trim().min(1).max(1000),
    lineHash: ShortHashSchema,
    evidenceQuote: z.string().trim().min(1).max(1000),
    humanStated: z.boolean().default(false),
    revision: z.number().int().min(1),
  })
  .strict();
export type SynthesisLine = z.infer<typeof SynthesisLineSchema>;

export const LIVING_SYNTHESIS_SECTIONS = [
  "goalAndJudgment",
  "verifiedFacts",
  "openTensions",
  "rejectedOptions",
  "blockersAndNextStep",
  "knownGaps",
] as const;

export const LivingSynthesisSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    revision: z.number().int().min(1),
    /** Section 1: Goal & current judgment */
    goalAndJudgment: z.array(SynthesisLineSchema).max(64),
    /** Section 2: Verified facts */
    verifiedFacts: z.array(SynthesisLineSchema).max(128),
    /** Section 3: Open tensions */
    openTensions: z.array(SynthesisLineSchema).max(64),
    /** Section 4: Rejected options & why (Deliberation) */
    rejectedOptions: z.array(SynthesisLineSchema).max(64),
    /** Section 5: Blockers & next step */
    blockersAndNextStep: z.array(SynthesisLineSchema).max(64),
    /** Section 6: Known gaps */
    knownGaps: z.array(SynthesisLineSchema).max(64),
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type LivingSynthesis = z.infer<typeof LivingSynthesisSchema>;

/** 30 domain-agnostic structural tension predicates for zero-keyword cross-domain analogy. */
export const TENSION_PREDICATES = [
  "local_opt_vs_global_opt",
  "speed_vs_reversibility",
  "precision_vs_recall",
  "exploration_vs_exploitation",
  "autonomy_vs_oversight",
  "privacy_vs_utility",
  "coupling_vs_cohesion",
  "abstraction_vs_transparency",
  "eager_vs_lazy_commitment",
  "centralized_vs_distributed_authority",
  "short_term_relief_vs_long_term_debt",
  "consistency_vs_availability",
  "generality_vs_specificity",
  "novelty_vs_proven_reliability",
  "breadth_vs_depth",
  "push_vs_pull_coordination",
  "fail_closed_vs_fail_open",
  "strict_gate_vs_iteration_velocity",
  "explicit_contract_vs_tacit_adaptation",
  "single_source_vs_redundant_resilience",
  "sunk_cost_vs_option_value",
  "proxy_metric_vs_true_objective",
  "hidden_assumption_vs_observable_fact",
  "bottleneck_shift_after_optimization",
  "incentive_misalignment_across_actors",
  "irreversible_threshold_under_uncertainty",
  "context_fragmentation_vs_cognitive_load",
  "silent_drift_vs_explicit_invalidation",
  "boundary_leakage_vs_workflow_friction",
  "verification_cost_vs_error_severity",
] as const;

export const TensionPredicateSchema = z.enum(TENSION_PREDICATES);
export type TensionPredicate = z.infer<typeof TensionPredicateSchema>;

const ENTITY_LIKE_URL_RX = /\bhttps?:\/\/\S+/i;
const RAW_FILE_PATH_RX =
  /(?:^|[\s"'(`])(?:(?:~|\.{1,2})?[\\/][A-Za-z0-9._-]+(?:[\\/][A-Za-z0-9._-]+)+|[A-Za-z]:[\\/][^\s"'`]+|[A-Za-z0-9._-]+[\\/][A-Za-z0-9._-]+\.[A-Za-z0-9]{1,8}\b)/;

export const TensionCardSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    predicate: TensionPredicateSchema,
    /** Domain-neutral de-nouned structural skeleton (no concrete URLs or raw file paths). */
    deNounedSkeleton: z
      .string()
      .trim()
      .min(8)
      .max(512)
      .refine((v) => !ENTITY_LIKE_URL_RX.test(v), "deNounedSkeleton must not contain concrete URLs")
      .refine((v) => !RAW_FILE_PATH_RX.test(v), "deNounedSkeleton must not contain raw file paths"),
    anchor: z.string().trim().min(1).max(240),
    evidenceQuote: z.string().trim().min(1).max(1000),
    confidence: z.number().min(0).max(1),
    silenceThreshold: z.number().min(0).max(1).default(0.72),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type TensionCard = z.infer<typeof TensionCardSchema>;

export const SITUATION_FRAME_MAX_BYTES = 1536;

export const SituationFileChangeSchema = z
  .object({
    path: z.string().trim().min(1).max(256),
    kind: z.enum(["added", "modified", "deleted"]),
    atMs: NonNegativeEpochMsSchema,
  })
  .strict();

export const SituationCommitmentRefSchema = z
  .object({
    id: IdSchema,
    title: z.string().trim().min(1).max(160),
    posture: CommitmentPostureSchema,
    dueAtMs: NonNegativeEpochMsSchema.optional(),
  })
  .strict();

export const SituationDeliberationRefSchema = z
  .object({
    id: IdSchema,
    chosenOption: z.string().trim().min(1).max(200),
    flipWarning: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

const utf8Encoder = new TextEncoder();

export function measureUtf8Bytes(value: unknown): number {
  return utf8Encoder.encode(JSON.stringify(value)).byteLength;
}

export const SituationFrameSchema = z
  .object({
    spaceId: SpaceIdSchema,
    generatedAtMs: NonNegativeEpochMsSchema,
    activeMandateSummary: z.string().trim().min(1).max(300).optional(),
    recentFileChanges: z.array(SituationFileChangeSchema).max(12).default([]),
    openCommitments: z.array(SituationCommitmentRefSchema).max(8).default([]),
    latestDeliberation: SituationDeliberationRefSchema.optional(),
    flipAlerts: z.array(z.string().trim().min(1).max(160)).max(4).optional(),
    activeBlockers: z.array(z.string().trim().min(1).max(160)).max(6).default([]),
  })
  .strict()
  .superRefine((val, ctx) => {
    const byteLength = measureUtf8Bytes(val);
    if (byteLength > SITUATION_FRAME_MAX_BYTES) {
      ctx.addIssue({
        code: "custom",
        message: `SituationFrame exceeds hard cap of ${SITUATION_FRAME_MAX_BYTES} bytes (actual: ${byteLength} bytes)`,
      });
    }
  });
export type SituationFrame = z.infer<typeof SituationFrameSchema>;
