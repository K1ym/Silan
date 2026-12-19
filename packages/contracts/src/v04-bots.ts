import { z } from "zod";
import { CompartmentIdSchema, IdSchema, NonNegativeEpochMsSchema, SpaceIdSchema } from "./common.ts";
import { SafeGlobPatternSchema } from "./v04-waveB.ts";

const HANDLE_FORBIDDEN_RX = /[\s@\u0000-\u001f\u007f]/;

/** Formalized forgetting lifecycle state: dormant/de-weighted when archived, wakeable on demand. */
export const LifecycleStateSchema = z.enum(["active", "archived"]);
export type LifecycleState = z.infer<typeof LifecycleStateSchema>;

/** Bot mention handle supporting both ASCII slugs and CJK names (no whitespace, '@', or control chars). */
export const BotHandleSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((v) => !HANDLE_FORBIDDEN_RX.test(v), "Bot handle must not contain whitespace, '@', or control characters");
export type BotHandle = z.infer<typeof BotHandleSchema>;

export const BotIdSchema = IdSchema;

const HARNESS_SLUG_RX = /^[a-z0-9][a-z0-9._:-]{0,63}$/;

/** Non-closed reference list of well-known harness identifiers (open slug schema accepts future harnesses). */
export const WELL_KNOWN_BOT_HARNESSES = ["model", "codex", "claude", "pi", "antigravity", "browser"] as const;

export const BotHarnessSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(HARNESS_SLUG_RX, "Harness identifier must match ^[a-z0-9][a-z0-9._:-]{0,63}$");
export type BotHarness = z.infer<typeof BotHarnessSchema>;

export const BotAllowedRightSchema = z.enum(["ReadPlain", "ReadTelemetry", "Propose", "Commit", "Export"]);
export type BotAllowedRight = z.infer<typeof BotAllowedRightSchema>;

/** Ring-0 capability preset ceiling for a Bot (strictly attenuated when mounted into a Space). */
export const BotCapPresetSchema = z
  .object({
    allowedRights: z.array(BotAllowedRightSchema).min(1).max(5).default(["ReadPlain", "Propose"]),
    allowFileWrite: z.boolean().default(false),
    allowBrowser: z.boolean().default(false),
    allowExternalEgress: z.boolean().default(false),
    maxSpendUsdPerTurn: z.number().finite().positive().max(100).default(1),
  })
  .strict();
export type BotCapPreset = z.infer<typeof BotCapPresetSchema>;

/** Disclosure-governed memory rules under the All-Knowing Silan Brain. */
export const BotDisclosurePolicySchema = z
  .object({
    /** All-Knowing Silan Brain can inspect this Bot's compartment for routing/synthesis/search. */
    shareWithBrain: z.boolean().default(true),
    /** Bot brings its own private compartment knowledge/craft when summoned into a Space. */
    shareOwnPrivateInSpaces: z.boolean().default(true),
    /** Whether facts from one Space may be recalled via this Bot in another Space without explicit grant. */
    allowCrossSpaceRecall: z.boolean().default(false),
    /** Per-turn Ring-0 disclosure budget ceiling in bits. */
    maxDisclosureBits: z.number().int().positive().max(1_048_576).default(4096),
  })
  .strict();
export type BotDisclosurePolicy = z.infer<typeof BotDisclosurePolicySchema>;

export const PartialBotDisclosurePolicySchema = BotDisclosurePolicySchema.partial().strict();
export type PartialBotDisclosurePolicy = z.infer<typeof PartialBotDisclosurePolicySchema>;

export const DEFAULT_BOT_CAP_PRESET: BotCapPreset = BotCapPresetSchema.parse({});
export const DEFAULT_BOT_DISCLOSURE_POLICY: BotDisclosurePolicy = BotDisclosurePolicySchema.parse({});

export const BotSchema = z
  .object({
    id: BotIdSchema,
    name: z.string().trim().min(1).max(120),
    handle: BotHandleSchema,
    description: z.string().max(1000).optional(),
    discipline: z.string().trim().min(1).max(160).optional(),
    personaPrompt: z.string().trim().min(1).max(16_000),
    lifecycleState: LifecycleStateSchema.default("active"),
    archivedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    compartmentId: CompartmentIdSchema,
    defaultProvider: z.string().trim().min(1).max(64).optional(),
    defaultModel: z.string().trim().min(1).max(128).optional(),
    defaultHarness: BotHarnessSchema.default("model"),
    toolWhitelist: z.array(z.string().trim().min(1).max(64)).max(64).default([]),
    capPreset: BotCapPresetSchema.default(DEFAULT_BOT_CAP_PRESET),
    disclosurePolicy: BotDisclosurePolicySchema.default(DEFAULT_BOT_DISCLOSURE_POLICY),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.updatedAtMs < val.createdAtMs) {
      ctx.addIssue({ code: "custom", path: ["updatedAtMs"], message: "updatedAtMs must be >= createdAtMs" });
    }
    if (val.lifecycleState === "archived" && val.archivedAtMs === null) {
      ctx.addIssue({ code: "custom", path: ["archivedAtMs"], message: "archived bot must set archivedAtMs" });
    }
  });
export type Bot = z.infer<typeof BotSchema>;

export const CreateBotInputSchema = z
  .object({
    id: BotIdSchema.optional(),
    name: z.string().trim().min(1).max(120),
    handle: BotHandleSchema.optional(),
    description: z.string().max(1000).optional(),
    discipline: z.string().trim().min(1).max(160).optional(),
    personaPrompt: z.string().trim().min(1).max(16_000),
    compartmentId: CompartmentIdSchema.optional(),
    defaultProvider: z.string().trim().min(1).max(64).optional(),
    defaultModel: z.string().trim().min(1).max(128).optional(),
    defaultHarness: BotHarnessSchema.default("model"),
    toolWhitelist: z.array(z.string().trim().min(1).max(64)).max(64).default([]),
    capPreset: BotCapPresetSchema.optional(),
    disclosurePolicy: BotDisclosurePolicySchema.optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
  })
  .strict();
export type CreateBotInput = z.infer<typeof CreateBotInputSchema>;

export const UpdateBotInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    handle: BotHandleSchema.optional(),
    description: z.string().max(1000).nullable().optional(),
    discipline: z.string().trim().min(1).max(160).nullable().optional(),
    personaPrompt: z.string().trim().min(1).max(16_000).optional(),
    defaultProvider: z.string().trim().min(1).max(64).nullable().optional(),
    defaultModel: z.string().trim().min(1).max(128).nullable().optional(),
    defaultHarness: BotHarnessSchema.optional(),
    toolWhitelist: z.array(z.string().trim().min(1).max(64)).max(64).optional(),
    capPreset: BotCapPresetSchema.optional(),
    disclosurePolicy: PartialBotDisclosurePolicySchema.optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  })
  .strict();
export type UpdateBotInput = z.infer<typeof UpdateBotInputSchema>;

export const SpaceBotStatusSchema = z.enum(["active", "muted"]);
export type SpaceBotStatus = z.infer<typeof SpaceBotStatusSchema>;

export const SpaceBotSchema = z
  .object({
    spaceId: SpaceIdSchema,
    botId: BotIdSchema,
    roleLabel: z.string().trim().min(1).max(120).optional(),
    status: SpaceBotStatusSchema.default("active"),
    providerOverride: z.string().trim().min(1).max(64).optional(),
    modelOverride: z.string().trim().min(1).max(128).optional(),
    harnessOverride: BotHarnessSchema.optional(),
    capCeiling: BotCapPresetSchema,
    disclosureOverride: PartialBotDisclosurePolicySchema.optional(),
    autoAttached: z.boolean().default(false),
    mountedAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type SpaceBot = z.infer<typeof SpaceBotSchema>;

export const AttachSpaceBotInputSchema = z
  .object({
    botId: BotIdSchema,
    roleLabel: z.string().trim().min(1).max(120).optional(),
    status: SpaceBotStatusSchema.default("active"),
    providerOverride: z.string().trim().min(1).max(64).optional(),
    modelOverride: z.string().trim().min(1).max(128).optional(),
    harnessOverride: BotHarnessSchema.optional(),
    capCeiling: BotCapPresetSchema.optional(),
    disclosureOverride: PartialBotDisclosurePolicySchema.optional(),
    autoAttached: z.boolean().default(false),
  })
  .strict();
export type AttachSpaceBotInput = z.infer<typeof AttachSpaceBotInputSchema>;

export const UpdateSpaceBotInputSchema = z
  .object({
    roleLabel: z.string().trim().min(1).max(120).nullable().optional(),
    status: SpaceBotStatusSchema.optional(),
    providerOverride: z.string().trim().min(1).max(64).nullable().optional(),
    modelOverride: z.string().trim().min(1).max(128).nullable().optional(),
    harnessOverride: BotHarnessSchema.nullable().optional(),
    capCeiling: BotCapPresetSchema.optional(),
    disclosureOverride: PartialBotDisclosurePolicySchema.nullable().optional(),
  })
  .strict();
export type UpdateSpaceBotInput = z.infer<typeof UpdateSpaceBotInputSchema>;

// Glob validation uses SafeGlobPatternSchema from v04-waveB.ts (bounded wildcards, POSIX relative, zero traversal).

export const WorkstreamBindingSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    conversationId: IdSchema,
    botId: BotIdSchema.nullable().default(null),
    label: z.string().trim().min(1).max(160),
    executorHint: z.string().trim().min(1).max(120).optional(),
    watchGlobs: z.array(SafeGlobPatternSchema).max(64).default([]),
    contractGlobs: z.array(SafeGlobPatternSchema).max(64).default([]),
    generation: z.number().int().min(1).default(1),
    ackCursor: z.number().int().nonnegative().default(0),
    lifecycleState: LifecycleStateSchema.default("active"),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type WorkstreamBinding = z.infer<typeof WorkstreamBindingSchema>;

export const CreateWorkstreamBindingInputSchema = z
  .object({
    id: IdSchema.optional(),
    spaceId: SpaceIdSchema.optional(),
    conversationId: IdSchema.optional(),
    botId: BotIdSchema.nullable().optional(),
    label: z.string().trim().min(1).max(160),
    executorHint: z.string().trim().min(1).max(120).optional(),
    watchGlobs: z.array(SafeGlobPatternSchema).max(64).default([]),
    contractGlobs: z.array(SafeGlobPatternSchema).max(64).default([]),
  })
  .strict();
export type CreateWorkstreamBindingInput = z.infer<typeof CreateWorkstreamBindingInputSchema>;

export const SpeakerAttributionSchema = z
  .object({
    kind: z.enum(["silan", "bot"]),
    botId: BotIdSchema.optional(),
    botName: z.string().trim().min(1).max(120).optional(),
    botHandle: BotHandleSchema.optional(),
    provider: z.string().trim().min(1).max(64).optional(),
    model: z.string().trim().min(1).max(128).optional(),
    harness: BotHarnessSchema.default("model"),
  })
  .strict();
export type SpeakerAttribution = z.infer<typeof SpeakerAttributionSchema>;

export const MemoryCallerModeSchema = z.enum(["silan_brain", "bot"]);
export type MemoryCallerMode = z.infer<typeof MemoryCallerModeSchema>;

export const ArchiveActionInputSchema = z
  .object({
    reason: z.string().trim().min(1).max(500).optional(),
    archiveWeight: z.number().finite().min(0.01).max(0.5).default(0.05),
  })
  .strict();
export type ArchiveActionInput = z.infer<typeof ArchiveActionInputSchema>;

export const WakeActionInputSchema = z
  .object({
    reason: z.string().trim().min(1).max(500).optional(),
    restoreWeight: z.number().finite().min(0.1).max(1).optional(),
  })
  .strict();
export type WakeActionInput = z.infer<typeof WakeActionInputSchema>;

/** Attenuate a requested SpaceBot disclosure override against the Bot's base policy (monotonic, never escalates). */
export function attenuateBotDisclosurePolicy(
  base: BotDisclosurePolicy,
  override?: PartialBotDisclosurePolicy | null,
): BotDisclosurePolicy {
  if (!override) return BotDisclosurePolicySchema.parse(base);
  return BotDisclosurePolicySchema.parse({
    shareWithBrain: base.shareWithBrain && (override.shareWithBrain ?? base.shareWithBrain),
    shareOwnPrivateInSpaces:
      base.shareOwnPrivateInSpaces && (override.shareOwnPrivateInSpaces ?? base.shareOwnPrivateInSpaces),
    allowCrossSpaceRecall: base.allowCrossSpaceRecall && (override.allowCrossSpaceRecall ?? base.allowCrossSpaceRecall),
    maxDisclosureBits: Math.min(base.maxDisclosureBits, override.maxDisclosureBits ?? base.maxDisclosureBits),
  });
}

/** Attenuate a requested SpaceBot capability ceiling against the Bot's own capPreset (monotonic, never escalates). */
export function attenuateBotCapPreset(base: BotCapPreset, requested?: BotCapPreset): BotCapPreset {
  if (!requested) return { ...base, allowedRights: [...base.allowedRights] };
  const baseRights = new Set(base.allowedRights);
  const intersected = requested.allowedRights.filter((r) => baseRights.has(r));
  return BotCapPresetSchema.parse({
    allowedRights: intersected.length > 0 ? intersected : [base.allowedRights[0]],
    allowFileWrite: base.allowFileWrite && requested.allowFileWrite,
    allowBrowser: base.allowBrowser && requested.allowBrowser,
    allowExternalEgress: base.allowExternalEgress && requested.allowExternalEgress,
    maxSpendUsdPerTurn: Math.min(base.maxSpendUsdPerTurn, requested.maxSpendUsdPerTurn),
  });
}
