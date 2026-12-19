import { z } from "zod";
import { MemoryLayerSchema } from "./cognition.ts";
import { IdSchema, NonNegativeEpochMsSchema, SafeNameSchema } from "./common.ts";

// ============================================================================
// v0.4 Web-Live Contracts (Batch W2: Model Gateways, Runtime Settings, Memory Update)
// ============================================================================

export const GatewayModelCostSchema = z
  .object({
    input: z.number().finite().nonnegative().default(0),
    output: z.number().finite().nonnegative().default(0),
    cacheRead: z.number().finite().nonnegative().default(0),
    cacheWrite: z.number().finite().nonnegative().default(0),
  })
  .strict();
export type GatewayModelCost = z.infer<typeof GatewayModelCostSchema>;

export const GatewayModelEntrySchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    name: z.string().trim().min(1).max(160).optional(),
    contextWindow: z.number().int().min(1_000).max(10_000_000).default(128_000),
    maxTokens: z.number().int().min(16).max(200_000).default(16_384),
    reasoning: z.boolean().default(false),
    cost: GatewayModelCostSchema.default({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
  })
  .strict();
export type GatewayModelEntry = z.infer<typeof GatewayModelEntrySchema>;

export const ModelGatewayConfigSchema = z
  .object({
    id: IdSchema,
    providerId: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "providerId must match ^[a-z0-9][a-z0-9._-]{0,63}$"),
    label: z.string().trim().min(1).max(120),
    baseUrl: z.string().trim().min(1).max(2048),
    secretName: SafeNameSchema.nullable().default(null),
    models: z.array(GatewayModelEntrySchema).min(1).max(64),
    enabled: z.boolean().default(true),
  })
  .strict();
export type ModelGatewayConfig = z.infer<typeof ModelGatewayConfigSchema>;

export const RuntimeModelSettingsSchema = z
  .object({
    defaultProvider: z.string().trim().min(1).max(64).nullable().default(null),
    defaultModelId: z.string().trim().min(1).max(128).nullable().default(null),
    customGateways: z.array(ModelGatewayConfigSchema).max(16).default([]),
  })
  .strict();
export type RuntimeModelSettings = z.infer<typeof RuntimeModelSettingsSchema>;

/** Zero-plaintext metadata summary of configured custom gateways for /api/onboarding/probe. */
export const CustomGatewayProbeSummarySchema = z
  .object({
    id: IdSchema,
    providerId: z.string().trim().min(1).max(64),
    label: z.string().trim().min(1).max(120),
    baseUrl: z.string().trim().min(1).max(2048),
    secretName: SafeNameSchema.nullable(),
    configured: z.boolean(),
    enabled: z.boolean(),
    modelIds: z.array(z.string().trim().min(1).max(128)).max(64),
  })
  .strict();
export type CustomGatewayProbeSummary = z.infer<typeof CustomGatewayProbeSummarySchema>;

export const UpdateMemoryInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    content: z.string().trim().min(1).max(16_000).optional(),
    layer: MemoryLayerSchema.optional(),
    evidenceQuote: z.string().trim().min(1).max(1500).optional(),
    sourceRef: z.string().trim().min(1).max(512).nullable().optional(),
    confidence: z.number().min(0).max(1).optional(),
    pinned: z.boolean().optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
    validFromMs: NonNegativeEpochMsSchema.optional(),
    validToMs: NonNegativeEpochMsSchema.nullable().optional(),
    expiresAtMs: NonNegativeEpochMsSchema.nullable().optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.title !== undefined ||
      v.content !== undefined ||
      v.layer !== undefined ||
      v.evidenceQuote !== undefined ||
      v.sourceRef !== undefined ||
      v.confidence !== undefined ||
      v.pinned !== undefined ||
      v.tags !== undefined ||
      v.validFromMs !== undefined ||
      v.validToMs !== undefined ||
      v.expiresAtMs !== undefined,
    "At least one field must be provided for memory update",
  );
export type UpdateMemoryInput = z.infer<typeof UpdateMemoryInputSchema>;
