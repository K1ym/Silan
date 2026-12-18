import { z } from "zod";
import {
  CompartmentIdSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  ShortHashSchema,
  SpaceIdSchema,
} from "./common.ts";
import { LivingSynthesisSchema, TensionPredicateSchema } from "./cognition.ts";
import {
  CommitmentDirectionSchema,
  CommitmentPostureSchema,
  CommitmentStatusSchema,
  DeliberationStatusSchema,
} from "./domain.ts";

// ============================================================================
// F-01.06: Canonical Block-Note Store
// ============================================================================

export const NOTE_BLOCK_AUTHORS = ["user", "silan", "persona"] as const;
export const NoteBlockAuthorSchema = z.enum(NOTE_BLOCK_AUTHORS);
export type NoteBlockAuthor = z.infer<typeof NoteBlockAuthorSchema>;

export const NOTE_BLOCK_KINDS = ["heading", "paragraph", "list", "code", "quote", "table", "divider"] as const;
export const NoteBlockKindSchema = z.enum(NOTE_BLOCK_KINDS);
export type NoteBlockKind = z.infer<typeof NoteBlockKindSchema>;

export const NoteBlockAttributionSchema = z
  .object({
    author: NoteBlockAuthorSchema,
    actorId: IdSchema,
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
    revision: z.number().int().min(1),
    sourceRef: z.string().trim().min(1).max(512).optional(),
  })
  .strict();
export type NoteBlockAttribution = z.infer<typeof NoteBlockAttributionSchema>;

export const NoteBlockSchema = z
  .object({
    id: IdSchema,
    noteId: IdSchema,
    sectionId: IdSchema.nullable().default(null),
    position: z.number().int().nonnegative(),
    kind: NoteBlockKindSchema,
    headingLevel: z.number().int().min(1).max(6).nullable().default(null),
    content: z.string().max(64_000),
    contentHash: ShortHashSchema,
    author: NoteBlockAuthorSchema,
    attribution: NoteBlockAttributionSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.kind === "heading" && val.headingLevel === null) {
      ctx.addIssue({ code: "custom", path: ["headingLevel"], message: "heading block requires headingLevel 1..6" });
    }
    if (val.kind !== "heading" && val.headingLevel !== null) {
      ctx.addIssue({ code: "custom", path: ["headingLevel"], message: "non-heading block must have headingLevel null" });
    }
    if (val.attribution.author !== val.author) {
      ctx.addIssue({ code: "custom", path: ["attribution", "author"], message: "attribution.author must match block.author" });
    }
  });
export type NoteBlock = z.infer<typeof NoteBlockSchema>;

export const NoteSectionSchema = z
  .object({
    id: IdSchema,
    noteId: IdSchema,
    headingBlockId: IdSchema.nullable().default(null),
    title: z.string().trim().min(1).max(300),
    level: z.number().int().min(0).max(6),
    position: z.number().int().nonnegative(),
    summary: z.string().max(500),
    blockCount: z.number().int().nonnegative(),
    estimatedTokens: z.number().int().nonnegative(),
  })
  .strict();
export type NoteSection = z.infer<typeof NoteSectionSchema>;

export const NoteDocumentSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    title: z.string().trim().min(1).max(300),
    revision: z.number().int().min(1),
    blocks: z.array(NoteBlockSchema).max(2048),
    sections: z.array(NoteSectionSchema).max(512),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type NoteDocument = z.infer<typeof NoteDocumentSchema>;

export const NoteBlockConflictDiffSchema = z
  .object({
    blockId: IdSchema,
    kind: z.enum(["modified", "deleted", "added", "human_protected", "revision_stale"]),
    currentAuthor: NoteBlockAuthorSchema.optional(),
    currentContent: z.string().max(64_000).optional(),
    attemptedContent: z.string().max(64_000).optional(),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type NoteBlockConflictDiff = z.infer<typeof NoteBlockConflictDiffSchema>;

// ============================================================================
// F-02.07: Cost-Capped Idle Consolidation
// ============================================================================

export const ConsolidationBudgetSchema = z
  .object({
    maxCostUsd: z.number().finite().nonnegative().max(100),
    dailyCostCapUsd: z.number().finite().positive().max(100),
    maxItemsPerRun: z.number().int().min(1).max(500),
    costPerItemUsd: z.number().finite().nonnegative().default(0.0005),
    summaryMinLength: z.number().int().min(80).max(8000).default(280),
    nearDuplicateThreshold: z.number().min(0.5).max(0.99).default(0.75),
  })
  .strict();
export type ConsolidationBudget = z.infer<typeof ConsolidationBudgetSchema>;

export const MemoryConflictCandidateStatusSchema = z.enum(["pending", "resolved", "dismissed"]);
export type MemoryConflictCandidateStatus = z.infer<typeof MemoryConflictCandidateStatusSchema>;

export const MemoryConflictCandidateSchema = z
  .object({
    id: IdSchema,
    compartmentId: CompartmentIdSchema,
    spaceId: SpaceIdSchema.nullable(),
    entryAId: IdSchema,
    entryBId: IdSchema,
    topicKey: z.string().trim().min(1).max(200),
    reason: z.string().trim().min(1).max(500),
    status: MemoryConflictCandidateStatusSchema,
    createdAtMs: NonNegativeEpochMsSchema,
    resolvedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
  })
  .strict();
export type MemoryConflictCandidate = z.infer<typeof MemoryConflictCandidateSchema>;

export const ConsolidationBatchStatusSchema = z.enum(["applied", "undone"]);
export type ConsolidationBatchStatus = z.infer<typeof ConsolidationBatchStatusSchema>;

export const ConsolidationStoppedReasonSchema = z.enum([
  "completed",
  "item_cap",
  "run_cost_cap",
  "daily_cost_cap",
]);
export type ConsolidationStoppedReason = z.infer<typeof ConsolidationStoppedReasonSchema>;

export const ConsolidationBatchSummarySchema = z
  .object({
    batchId: IdSchema,
    compartmentId: CompartmentIdSchema.nullable(),
    dayKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    status: ConsolidationBatchStatusSchema,
    summarizedCount: z.number().int().nonnegative(),
    mergedClusterCount: z.number().int().nonnegative(),
    conflictCandidateCount: z.number().int().nonnegative(),
    skippedSuppressedCount: z.number().int().nonnegative(),
    processedItems: z.number().int().nonnegative(),
    estimatedCostUsd: z.number().finite().nonnegative(),
    stoppedReason: ConsolidationStoppedReasonSchema,
    createdAtMs: NonNegativeEpochMsSchema,
    undoneAtMs: NonNegativeEpochMsSchema.nullable().default(null),
  })
  .strict();
export type ConsolidationBatchSummary = z.infer<typeof ConsolidationBatchSummarySchema>;

// ============================================================================
// F-01.02: Minute-1 Messy Folder Icebreaker
// ============================================================================

export const ICEBREAKER_FILE_CATEGORIES = ["doc", "sheet", "pdf", "code", "media", "misc"] as const;
export const IcebreakerFileCategorySchema = z.enum(ICEBREAKER_FILE_CATEGORIES);
export type IcebreakerFileCategory = z.infer<typeof IcebreakerFileCategorySchema>;

export const FolderManifestEntrySchema = z
  .object({
    relativePath: z
      .string()
      .trim()
      .min(1)
      .max(1024)
      .refine((p) => !p.includes("\u0000"), "relativePath must not contain NUL"),
    sizeBytes: z.number().int().nonnegative(),
    modifiedAtMs: NonNegativeEpochMsSchema,
    mimeType: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export type FolderManifestEntry = z.infer<typeof FolderManifestEntrySchema>;

export const IcebreakerActionSchema = z
  .object({
    id: IdSchema,
    priority: z.enum(["high", "medium", "low"]),
    label: z.string().trim().min(1).max(160),
    description: z.string().trim().min(1).max(500),
    targetPaths: z.array(z.string().trim().min(1).max(1024)).max(16).default([]),
    actionKind: z.enum(["clarify", "summarize", "recalc", "organize", "review"]),
  })
  .strict();
export type IcebreakerAction = z.infer<typeof IcebreakerActionSchema>;

export const IcebreakerAnchorSchema = z
  .object({
    path: z.string().trim().min(1).max(1024),
    category: IcebreakerFileCategorySchema,
    reason: z.string().trim().min(1).max(240),
  })
  .strict();
export type IcebreakerAnchor = z.infer<typeof IcebreakerAnchorSchema>;

export const IcebreakerProposalSchema = z
  .object({
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    generatedAtMs: NonNegativeEpochMsSchema,
    totalFiles: z.number().int().nonnegative(),
    categoryCounts: z.object({
      doc: z.number().int().nonnegative(),
      sheet: z.number().int().nonnegative(),
      pdf: z.number().int().nonnegative(),
      code: z.number().int().nonnegative(),
      media: z.number().int().nonnegative(),
      misc: z.number().int().nonnegative(),
    }),
    keyAnchors: z.array(IcebreakerAnchorSchema).max(16),
    ambiguities: z.array(z.string().trim().min(1).max(300)).max(16),
    synthesisDraft: LivingSynthesisSchema,
    actions: z.array(IcebreakerActionSchema).max(12),
    tokenBudget: z.number().int().positive(),
    estimatedTokensUsed: z.number().int().nonnegative(),
  })
  .strict();
export type IcebreakerProposal = z.infer<typeof IcebreakerProposalSchema>;

// ============================================================================
// F-01.09: Preference Calibration Single-Dimension Comparison Samples
// ============================================================================

export const PREFERENCE_DIMENSIONS = ["density", "directness", "tone", "structure"] as const;
export const PreferenceDimensionSchema = z.enum(PREFERENCE_DIMENSIONS);
export type PreferenceDimension = z.infer<typeof PreferenceDimensionSchema>;

export const PREFERENCE_DIMENSION_LEVELS: Readonly<Record<PreferenceDimension, readonly string[]>> = {
  density: ["concise", "balanced", "detailed"],
  directness: ["blunt", "diplomatic", "exploratory"],
  tone: ["analytical", "warm", "formal"],
  structure: ["bullets", "narrative", "decision_matrix"],
};

export const ComparisonSampleSchema = z
  .object({
    id: IdSchema,
    label: z.string().trim().min(1).max(80),
    dimension: PreferenceDimensionSchema,
    level: z.string().trim().min(1).max(64),
    text: z.string().trim().min(1).max(4000),
    dimensionSummary: z.string().trim().min(1).max(240),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!PREFERENCE_DIMENSION_LEVELS[val.dimension].includes(val.level)) {
      ctx.addIssue({
        code: "custom",
        path: ["level"],
        message: `Invalid level '${val.level}' for dimension '${val.dimension}'`,
      });
    }
  });
export type ComparisonSample = z.infer<typeof ComparisonSampleSchema>;

export const PreferenceSampleSetSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    dimension: PreferenceDimensionSchema,
    fixedAxes: z.record(z.string(), z.string().trim().min(1).max(64)),
    promptContext: z.string().trim().min(1).max(1000),
    samples: z.array(ComparisonSampleSchema).min(2).max(3),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    const expectedFixed = PREFERENCE_DIMENSIONS.filter((d) => d !== val.dimension).sort();
    const actualFixed = Object.keys(val.fixedAxes).sort();
    if (
      actualFixed.length !== expectedFixed.length ||
      actualFixed.some((k, i) => k !== expectedFixed[i])
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["fixedAxes"],
        message: `fixedAxes must hold strictly the other 3 dimensions (${expectedFixed.join(", ")})`,
      });
    }
    const seenLevels = new Set<string>();
    val.samples.forEach((sample, idx) => {
      if (sample.dimension !== val.dimension) {
        ctx.addIssue({
          code: "custom",
          path: ["samples", idx, "dimension"],
          message: `Sample dimension '${sample.dimension}' must match set dimension '${val.dimension}'`,
        });
      }
      if (seenLevels.has(sample.level)) {
        ctx.addIssue({
          code: "custom",
          path: ["samples", idx, "level"],
          message: `Duplicate sample level '${sample.level}' in single-dimension sample set`,
        });
      }
      seenLevels.add(sample.level);
    });
  });
export type PreferenceSampleSet = z.infer<typeof PreferenceSampleSetSchema>;

// ============================================================================
// F-02.08: Quiet Margin Notes
// ============================================================================

export const MARGIN_NOTE_TRIGGERS = ["draft_closed", "folder_new_material", "commitment_due_soon"] as const;
export const MarginNoteTriggerSchema = z.enum(MARGIN_NOTE_TRIGGERS);
export type MarginNoteTrigger = z.infer<typeof MarginNoteTriggerSchema>;

export const MARGIN_NOTE_STATUSES = ["open", "accepted", "dismissed", "archived"] as const;
export const MarginNoteStatusSchema = z.enum(MARGIN_NOTE_STATUSES);
export type MarginNoteStatus = z.infer<typeof MarginNoteStatusSchema>;

export const MarginNoteSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    noteId: IdSchema,
    sectionId: IdSchema.nullable().default(null),
    blockId: IdSchema.nullable().default(null),
    trigger: MarginNoteTriggerSchema,
    collisionFingerprint: ShortHashSchema,
    title: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(2000),
    evidenceQuote: z.string().trim().min(1).max(1000),
    status: MarginNoteStatusSchema,
    ignoreCount: z.number().int().nonnegative(),
    estimatedCostUsd: z.number().finite().nonnegative().default(0),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type MarginNote = z.infer<typeof MarginNoteSchema>;

// ============================================================================
// F-07.01: Bidirectional Commitment Ledger
// ============================================================================

export const CommitmentSurfaceReasonSchema = z.enum(["material_change", "due_soon", "overdue"]);
export type CommitmentSurfaceReason = z.infer<typeof CommitmentSurfaceReasonSchema>;

export const LedgerCommitmentSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    direction: CommitmentDirectionSchema,
    posture: CommitmentPostureSchema,
    status: CommitmentStatusSchema,
    title: z.string().trim().min(1).max(240),
    counterparty: z.string().trim().min(1).max(160).optional(),
    description: z.string().max(2000).optional(),
    dueAtMs: NonNegativeEpochMsSchema.optional(),
    sourceRef: z.string().trim().min(1).max(512).optional(),
    revision: z.number().int().min(1),
    materialChangedAtMs: NonNegativeEpochMsSchema,
    lastSurfacedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    lastSurfacedRevision: z.number().int().nonnegative().default(0),
    lastSurfacedReason: CommitmentSurfaceReasonSchema.nullable().default(null),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type LedgerCommitment = z.infer<typeof LedgerCommitmentSchema>;

// ============================================================================
// F-02.09: Periodic Reflection Digest
// ============================================================================

export const ReflectionWindowKindSchema = z.enum(["weekly", "project", "custom"]);
export type ReflectionWindowKind = z.infer<typeof ReflectionWindowKindSchema>;

export const ReflectionDigestSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema.nullable(),
    windowKind: ReflectionWindowKindSchema,
    windowStartMs: NonNegativeEpochMsSchema,
    windowEndMs: NonNegativeEpochMsSchema,
    generatedAtMs: NonNegativeEpochMsSchema,
    deliberations: z
      .object({
        total: z.number().int().nonnegative(),
        active: z.number().int().nonnegative(),
        flipped: z.number().int().nonnegative(),
        validatedAssumptions: z.number().int().nonnegative(),
        falsifiedAssumptions: z.number().int().nonnegative(),
        validationRatio: z.number().min(0).max(1),
        keyDecisions: z
          .array(
            z
              .object({
                id: IdSchema,
                question: z.string().trim().min(1).max(1000),
                chosenOption: z.string().trim().min(1).max(500),
                status: DeliberationStatusSchema,
                updatedAtMs: NonNegativeEpochMsSchema,
              })
              .strict(),
          )
          .max(50),
      })
      .strict(),
    commitments: z
      .object({
        total: z.number().int().nonnegative(),
        fulfilled: z.number().int().nonnegative(),
        open: z.number().int().nonnegative(),
        overdue: z.number().int().nonnegative(),
        disputed: z.number().int().nonnegative(),
        cancelled: z.number().int().nonnegative(),
        fulfillmentRate: z.number().min(0).max(1),
        overdueRate: z.number().min(0).max(1),
      })
      .strict(),
    recurringTensions: z
      .array(
        z
          .object({
            predicate: TensionPredicateSchema,
            count: z.number().int().min(1),
            canonicalSkeleton: z.string().trim().min(8).max(512),
            spaceCount: z.number().int().min(1),
          })
          .strict(),
      )
      .max(30),
    summaryLines: z.array(z.string().trim().min(1).max(400)).max(20),
  })
  .strict();
export type ReflectionDigest = z.infer<typeof ReflectionDigestSchema>;

// ============================================================================
// F-07.02: Typed Playbook & Built-in Deep-Read Recalc Playbook
// ============================================================================

export const PlaybookStepSchema = z
  .object({
    id: IdSchema,
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().min(1).max(1000),
    kind: z.enum(["ingest", "extract", "verify", "flag", "draft"]),
    requiredInputs: z.array(z.string().trim().min(1).max(64)).max(16).default([]),
    replanHint: z.string().trim().min(1).max(400).optional(),
  })
  .strict();
export type PlaybookStep = z.infer<typeof PlaybookStepSchema>;

export const PlaybookAcceptanceItemSchema = z
  .object({
    id: IdSchema,
    label: z.string().trim().min(1).max(240),
    required: z.boolean().default(true),
  })
  .strict();
export type PlaybookAcceptanceItem = z.infer<typeof PlaybookAcceptanceItemSchema>;

export const PlaybookDefinitionSchema = z
  .object({
    id: IdSchema,
    version: z.string().trim().min(1).max(32),
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().min(1).max(1000),
    inputs: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(64),
            description: z.string().trim().min(1).max(300),
            required: z.boolean().default(true),
          })
          .strict(),
      )
      .max(16),
    steps: z.array(PlaybookStepSchema).min(1).max(32),
    acceptanceChecklist: z.array(PlaybookAcceptanceItemSchema).min(1).max(32),
    replanHints: z.array(z.string().trim().min(1).max(400)).max(16).default([]),
  })
  .strict();
export type PlaybookDefinition = z.infer<typeof PlaybookDefinitionSchema>;

export const NumericClaimSchema = z
  .object({
    id: IdSchema,
    sourceId: IdSchema,
    sourceName: z.string().trim().min(1).max(256),
    metricKey: z.string().trim().min(1).max(160),
    value: z.number().finite(),
    unit: z.string().trim().min(1).max(32).optional(),
    lineNumber: z.number().int().min(1).optional(),
    quote: z.string().trim().min(1).max(1000),
  })
  .strict();
export type NumericClaim = z.infer<typeof NumericClaimSchema>;

export const RecalcDiscrepancySchema = z
  .object({
    id: IdSchema,
    kind: z.enum(["formula_mismatch", "cross_source_conflict"]),
    metricKey: z.string().trim().min(1).max(160),
    expectedValue: z.number().finite(),
    statedValue: z.number().finite(),
    delta: z.number().finite(),
    explanation: z.string().trim().min(1).max(500),
    citations: z
      .array(
        z
          .object({
            sourceId: IdSchema,
            sourceName: z.string().trim().min(1).max(256),
            quote: z.string().trim().min(1).max(1000),
            lineNumber: z.number().int().min(1).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(16),
  })
  .strict();
export type RecalcDiscrepancy = z.infer<typeof RecalcDiscrepancySchema>;

// ============================================================================
// F-03.03: Cross-Entity Global Search
// ============================================================================

export const GLOBAL_SEARCH_ENTITY_KINDS = ["note", "memory", "commitment", "deliberation"] as const;
export const GlobalSearchEntityKindSchema = z.enum(GLOBAL_SEARCH_ENTITY_KINDS);
export type GlobalSearchEntityKind = z.infer<typeof GlobalSearchEntityKindSchema>;

export const GlobalSearchHitSchema = z
  .object({
    entityKind: GlobalSearchEntityKindSchema,
    entityId: IdSchema,
    spaceId: z.string().trim().min(1).max(128).nullable(),
    isGlobalScope: z.boolean().default(false),
    compartmentId: z.string().trim().min(1).max(128),
    title: z.string().trim().min(1).max(300),
    snippet: z.string().max(1000),
    score: z.number().finite().min(0),
    updatedAtMs: NonNegativeEpochMsSchema,
    crossSpace: z.boolean(),
    redacted: z.boolean(),
    metadata: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();
export type GlobalSearchHit = z.infer<typeof GlobalSearchHitSchema>;
