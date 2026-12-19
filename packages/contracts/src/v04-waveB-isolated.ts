import { z } from "zod";
import {
  CompartmentIdSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  Sha256HexSchema,
  SpaceIdSchema,
} from "./common.ts";

export const ISOLATED_RUN_STATUSES = [
  "created",
  "running",
  "executed",
  "revealed",
  "shred_pending",
  "shredded",
] as const;

export const IsolatedRunStatusSchema = z.enum(ISOLATED_RUN_STATUSES);
export type IsolatedRunStatus = z.infer<typeof IsolatedRunStatusSchema>;

/**
 * Purely organizational open lowercase slug (NEVER passed into the clean-room model prompt).
 */
export const IsolatedRecipeTagSchema = z
  .string()
  .trim()
  .regex(
    /^[a-z0-9][a-z0-9._:-]{0,63}$/,
    "Expected lowercase slug (1..64 chars matching ^[a-z0-9][a-z0-9._:-]{0,63}$)",
  );
export type IsolatedRecipeTag = z.infer<typeof IsolatedRecipeTagSchema>;

export const IsolationMaskConfigSchema = z
  .object({
    maskPaths: z.boolean().default(true),
    maskIdentityHeaders: z.boolean().default(true),
    stripPatterns: z.array(z.string().trim().min(1).max(128)).max(32).default([]),
    sealBeforeReveal: z.boolean().default(true),
  })
  .strict();
export type IsolationMaskConfig = z.infer<typeof IsolationMaskConfigSchema>;

export const IsolatedArtifactInputSchema = z
  .object({
    label: z.string().trim().min(1).max(160).optional(),
    path: z.string().trim().min(1).max(1024).optional(),
    content: z.string().min(1).max(500_000).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const hasPath = val.path !== undefined;
    const hasContent = val.content !== undefined;
    if (hasPath === hasContent) {
      ctx.addIssue({
        code: "custom",
        message: "Exactly one of 'path' or 'content' must be provided per artifact",
      });
    }
  });
export type IsolatedArtifactInput = z.infer<typeof IsolatedArtifactInputSchema>;

export const CreateIsolatedRunInputSchema = z
  .object({
    spaceId: SpaceIdSchema.nullable().optional(),
    recipeTag: IsolatedRecipeTagSchema.optional(),
    subjectLabel: z.string().trim().min(1).max(160).optional(),
    instruction: z.string().trim().min(1).max(8000),
    artifacts: z.array(IsolatedArtifactInputSchema).min(1).max(16),
    mask: IsolationMaskConfigSchema.optional(),
    retainInputOnReveal: z.boolean().default(false),
    retainUntilMs: NonNegativeEpochMsSchema.nullable().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.artifacts.some((a) => a.path !== undefined) && !val.spaceId) {
      ctx.addIssue({
        code: "custom",
        path: ["spaceId"],
        message: "Artifact 'path' requires a non-null 'spaceId'",
      });
    }
    if (val.retainInputOnReveal === true && (val.retainUntilMs === undefined || val.retainUntilMs === null)) {
      ctx.addIssue({
        code: "custom",
        path: ["retainUntilMs"],
        message: "'retainUntilMs' is mandatory when 'retainInputOnReveal' is true",
      });
    }
  });
export type CreateIsolatedRunInput = z.infer<typeof CreateIsolatedRunInputSchema>;

export const ExecuteIsolatedRunInputSchema = z
  .object({
    provider: z.string().trim().min(1).max(64).optional(),
    modelId: z.string().trim().min(1).max(128).optional(),
    maxTokens: z.number().int().min(16).max(32_000).optional(),
  })
  .strict();
export type ExecuteIsolatedRunInput = z.infer<typeof ExecuteIsolatedRunInputSchema>;

export const ISOLATED_OUTPUT_SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export const IsolatedOutputSeveritySchema = z.enum(ISOLATED_OUTPUT_SEVERITIES);
export type IsolatedOutputSeverity = z.infer<typeof IsolatedOutputSeveritySchema>;

export const IsolatedOutputItemSchema = z
  .object({
    label: z.string().trim().min(1).max(240),
    severity: IsolatedOutputSeveritySchema.optional(),
    artifactSlot: z.string().trim().min(1).max(64).optional(),
    detail: z.string().trim().min(1).max(8000),
  })
  .strict();
export type IsolatedOutputItem = z.infer<typeof IsolatedOutputItemSchema>;

/** Domain-agnostic normalized output contract for clean-room isolated runs. */
export const IsolatedRunOutputSchema = z
  .object({
    summary: z.string().trim().min(1).max(4000),
    content: z.string().max(100_000),
    verdict: z.string().trim().min(1).max(200).nullable(),
    items: z.array(IsolatedOutputItemSchema).max(64),
  })
  .strict();
export type IsolatedRunOutput = z.infer<typeof IsolatedRunOutputSchema>;

export const IsolatedManifestArtifactSchema = z
  .object({
    slot: z.string().trim().min(1).max(64),
    originalLabel: z.string().max(160).nullable(),
    originalPath: z.string().max(1024).nullable(),
  })
  .strict();
export type IsolatedManifestArtifact = z.infer<typeof IsolatedManifestArtifactSchema>;

export const IsolatedRunManifestSchema = z
  .object({
    subjectLabel: z.string().max(160).nullable(),
    artifacts: z.array(IsolatedManifestArtifactSchema).max(16),
  })
  .strict();
export type IsolatedRunManifest = z.infer<typeof IsolatedRunManifestSchema>;

/** Strictly zero-plaintext isolated run metadata stored in `daemon.sqlite` (`sealed_runs`). */
export const IsolatedRunMetaSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema.nullable(),
    sourceCompartmentId: CompartmentIdSchema.nullable(),
    isolatedCompartmentId: CompartmentIdSchema,
    recipeTag: IsolatedRecipeTagSchema.nullable(),
    status: IsolatedRunStatusSchema,
    sealBeforeReveal: z.boolean(),
    retainInputOnReveal: z.boolean(),
    retainUntilMs: NonNegativeEpochMsSchema.nullable(),
    inputRecordId: IdSchema,
    manifestRecordId: IdSchema,
    outputRecordId: IdSchema.nullable(),
    outputSha256: Sha256HexSchema.nullable(),
    inputShredded: z.boolean(),
    manifestShredded: z.boolean(),
    authorityEpoch: z.number().int().min(1),
    createdAtMs: NonNegativeEpochMsSchema,
    executedAtMs: NonNegativeEpochMsSchema.nullable(),
    revealedAtMs: NonNegativeEpochMsSchema.nullable(),
    shreddedAtMs: NonNegativeEpochMsSchema.nullable(),
  })
  .strict();
export type IsolatedRunMeta = z.infer<typeof IsolatedRunMetaSchema>;
