import { z } from "zod";
import { CompartmentIdSchema, IdSchema, NonNegativeEpochMsSchema, SpaceIdSchema } from "./common.ts";
import { LifecycleStateSchema } from "./v04-bots.ts";

export const SpaceStatusSchema = z.enum(["active", "paused", "completed", "dropped"]);
export type SpaceStatus = z.infer<typeof SpaceStatusSchema>;

export const MountedFolderPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine((p) => !p.includes("\u0000"), "Path must not contain NUL bytes")
  .refine((p) => p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p), "Mounted folder must be an absolute path")
  .refine((p) => !/(?:^|[\\/])\.\.(?:$|[\\/])/.test(p), "Mounted folder must not contain '..' traversal segments");

export const SpaceSchema = z
  .object({
    id: SpaceIdSchema,
    name: z.string().trim().min(1).max(160),
    description: z.string().max(2000).optional(),
    status: SpaceStatusSchema,
    compartmentId: CompartmentIdSchema,
    mountedFolders: z.array(MountedFolderPathSchema).max(32).default([]),
    isCodeSpace: z.boolean().default(false),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
    lifecycleState: LifecycleStateSchema.default("active"),
    archivedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.updatedAtMs < val.createdAtMs) {
      ctx.addIssue({
        code: "custom",
        path: ["updatedAtMs"],
        message: "updatedAtMs must be >= createdAtMs",
      });
    }
  });
export type Space = z.infer<typeof SpaceSchema>;

export const CreateSpaceInputSchema = z
  .object({
    id: SpaceIdSchema.optional(),
    name: z.string().trim().min(1).max(160),
    description: z.string().max(2000).optional(),
    status: SpaceStatusSchema.default("active"),
    compartmentId: CompartmentIdSchema.optional(),
    mountedFolders: z.array(MountedFolderPathSchema).max(32).default([]),
    isCodeSpace: z.boolean().default(false),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
  })
  .strict();
export type CreateSpaceInput = z.infer<typeof CreateSpaceInputSchema>;

export const UpdateSpaceInputSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    description: z.string().max(2000).nullable().optional(),
    status: SpaceStatusSchema.optional(),
    mountedFolders: z.array(MountedFolderPathSchema).max(32).optional(),
    isCodeSpace: z.boolean().optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  })
  .strict();
export type UpdateSpaceInput = z.infer<typeof UpdateSpaceInputSchema>;

export const MandateStatusSchema = z.enum(["active", "flipped", "superseded", "revoked"]);
export type MandateStatus = z.infer<typeof MandateStatusSchema>;

export const MandateSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    title: z.string().trim().min(1).max(200),
    statement: z.string().trim().min(1).max(4000),
    constraints: z.array(z.string().trim().min(1).max(500)).max(64).default([]),
    status: MandateStatusSchema,
    authorityEpoch: z.number().int().min(1),
    deliberationId: IdSchema.optional(),
    flippedReason: z.string().trim().min(1).max(1000).optional(),
    flippedAtMs: NonNegativeEpochMsSchema.optional(),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.updatedAtMs < val.createdAtMs) {
      ctx.addIssue({ code: "custom", path: ["updatedAtMs"], message: "updatedAtMs must be >= createdAtMs" });
    }
    if (val.status === "flipped" && !val.flippedReason) {
      ctx.addIssue({
        code: "custom",
        path: ["flippedReason"],
        message: "flipped mandate must record flippedReason",
      });
    }
  });
export type Mandate = z.infer<typeof MandateSchema>;

export const CreateMandateInputSchema = z
  .object({
    id: IdSchema.optional(),
    spaceId: SpaceIdSchema,
    title: z.string().trim().min(1).max(200),
    statement: z.string().trim().min(1).max(4000),
    constraints: z.array(z.string().trim().min(1).max(500)).max(64).default([]),
    deliberationId: IdSchema.optional(),
  })
  .strict();
export type CreateMandateInput = z.infer<typeof CreateMandateInputSchema>;

export const FlipMandateInputSchema = z
  .object({
    reason: z.string().trim().min(1).max(1000),
    replacementStatement: z.string().trim().min(1).max(4000).optional(),
  })
  .strict();
export type FlipMandateInput = z.infer<typeof FlipMandateInputSchema>;

export const FlipConditionSchema = z
  .object({
    id: IdSchema,
    condition: z.string().trim().min(1).max(500),
    evidencePattern: z.string().trim().min(1).max(500).optional(),
    triggered: z.boolean().default(false),
    triggeredAtMs: NonNegativeEpochMsSchema.optional(),
    triggerEvidence: z.string().trim().min(1).max(1000).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.triggered && val.triggeredAtMs === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["triggeredAtMs"],
        message: "Triggered flipCondition must include triggeredAtMs",
      });
    }
  });
export type FlipCondition = z.infer<typeof FlipConditionSchema>;

export const RejectedOptionSchema = z
  .object({
    option: z.string().trim().min(1).max(300),
    reason: z.string().trim().min(1).max(1000),
    revisitIf: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export type RejectedOption = z.infer<typeof RejectedOptionSchema>;

export const DeliberationStatusSchema = z.enum(["active", "flipped", "superseded", "archived"]);
export type DeliberationStatus = z.infer<typeof DeliberationStatusSchema>;

export const DeliberationSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    mandateId: IdSchema.optional(),
    question: z.string().trim().min(1).max(1000),
    chosenOption: z.string().trim().min(1).max(500),
    rationale: z.string().trim().min(1).max(4000),
    rejectedOptions: z.array(RejectedOptionSchema).max(32),
    assumptions: z.array(z.string().trim().min(1).max(500)).max(32),
    flipConditions: z.array(FlipConditionSchema).min(1).max(32),
    evidenceQuotes: z.array(z.string().trim().min(1).max(1000)).max(32).default([]),
    status: DeliberationStatusSchema,
    authorityEpoch: z.number().int().min(1),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.updatedAtMs < val.createdAtMs) {
      ctx.addIssue({ code: "custom", path: ["updatedAtMs"], message: "updatedAtMs must be >= createdAtMs" });
    }
  });
export type Deliberation = z.infer<typeof DeliberationSchema>;

export const CreateDeliberationInputSchema = z
  .object({
    id: IdSchema.optional(),
    spaceId: SpaceIdSchema,
    mandateId: IdSchema.optional(),
    question: z.string().trim().min(1).max(1000),
    chosenOption: z.string().trim().min(1).max(500),
    rationale: z.string().trim().min(1).max(4000),
    rejectedOptions: z.array(RejectedOptionSchema).max(32).default([]),
    assumptions: z.array(z.string().trim().min(1).max(500)).max(32).default([]),
    flipConditions: z.array(FlipConditionSchema).min(1).max(32),
    evidenceQuotes: z.array(z.string().trim().min(1).max(1000)).max(32).default([]),
  })
  .strict();
export type CreateDeliberationInput = z.infer<typeof CreateDeliberationInputSchema>;

export const FlipDeliberationInputSchema = z
  .object({
    flipConditionId: IdSchema,
    triggerEvidence: z.string().trim().min(1).max(1000),
    flipLinkedMandate: z.boolean().default(true),
  })
  .strict();
export type FlipDeliberationInput = z.infer<typeof FlipDeliberationInputSchema>;

export const CommitmentDirectionSchema = z.enum(["owed_by_me", "owed_to_me"]);
export type CommitmentDirection = z.infer<typeof CommitmentDirectionSchema>;

export const CommitmentPostureSchema = z.enum(["drive", "watch", "prep_to_last_inch", "witness_only"]);
export type CommitmentPosture = z.infer<typeof CommitmentPostureSchema>;

export const CommitmentStatusSchema = z.enum([
  "proposed",
  "acknowledged",
  "accepted",
  "in_progress",
  "fulfilled",
  "released",
  "disputed",
  "cancelled",
]);
export type CommitmentStatus = z.infer<typeof CommitmentStatusSchema>;

export const CommitmentSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    direction: CommitmentDirectionSchema,
    posture: CommitmentPostureSchema,
    status: CommitmentStatusSchema,
    title: z.string().trim().min(1).max(240),
    counterparty: z.string().trim().min(1).max(160).optional(),
    description: z.string().max(2000).optional(),
    dueAtMs: NonNegativeEpochMsSchema.optional(),
    sourceRef: z.string().trim().min(1).max(512).optional(),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.updatedAtMs < val.createdAtMs) {
      ctx.addIssue({ code: "custom", path: ["updatedAtMs"], message: "updatedAtMs must be >= createdAtMs" });
    }
  });
export type Commitment = z.infer<typeof CommitmentSchema>;
