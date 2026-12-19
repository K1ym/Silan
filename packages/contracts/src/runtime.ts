import { z } from "zod";
import { IdSchema, NonNegativeEpochMsSchema, SafeNameSchema, SpaceIdSchema, TurnWeightSchema } from "./common.ts";

export const SpendRecordSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema.nullable().default(null),
    taskId: IdSchema.optional(),
    provider: z.string().trim().min(1).max(64),
    model: z.string().trim().min(1).max(128),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    cacheReadTokens: z.number().int().nonnegative().default(0),
    cacheWriteTokens: z.number().int().nonnegative().default(0),
    costUsd: z.number().finite().nonnegative(),
    cachedRatio: z.number().finite().min(0).max(1).default(0),
    turnWeight: TurnWeightSchema.default("heavyweight"),
    recordedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type SpendRecord = z.infer<typeof SpendRecordSchema>;

export const SpendBudgetConfigSchema = z
  .object({
    dailyLimitUsd: z.number().finite().positive(),
    perTaskLimitUsd: z.number().finite().positive(),
  })
  .strict();
export type SpendBudgetConfig = z.infer<typeof SpendBudgetConfigSchema>;

export const SecretKindSchema = z.enum([
  "api_key",
  "token",
  "password",
  "private_key",
  "external_ref",
  "generic",
]);
export type SecretKind = z.infer<typeof SecretKindSchema>;

/** Strictly zero-plaintext credential metadata contract. */
export const SecretMetadataSchema = z
  .object({
    id: IdSchema,
    name: SafeNameSchema,
    spaceId: SpaceIdSchema.nullable(),
    kind: SecretKindSchema,
    externalRef: z.string().trim().min(1).max(512).nullable().default(null),
    version: z.number().int().min(1),
    revoked: z.boolean(),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
    rotatedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
  })
  .strict();
export type SecretMetadata = z.infer<typeof SecretMetadataSchema>;

export const StoreSecretInputSchema = z
  .object({
    name: SafeNameSchema,
    spaceId: SpaceIdSchema.nullable().default(null),
    kind: SecretKindSchema.default("generic"),
    value: z.string().min(1).max(65_536).optional(),
    externalRef: z.string().trim().min(1).max(512).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.value && !val.externalRef) {
      ctx.addIssue({
        code: "custom",
        message: "Either 'value' or 'externalRef' must be provided",
      });
    }
  });
export type StoreSecretInput = z.infer<typeof StoreSecretInputSchema>;

export const RotateSecretInputSchema = z
  .object({
    callerSpaceId: SpaceIdSchema.nullable().default(null),
    value: z.string().min(1).max(65_536).optional(),
    externalRef: z.string().trim().min(1).max(512).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.value && !val.externalRef) {
      ctx.addIssue({
        code: "custom",
        message: "Either 'value' or 'externalRef' must be provided for rotation",
      });
    }
  });
export type RotateSecretInput = z.infer<typeof RotateSecretInputSchema>;

export const DAEMON_EVENT_TYPES = [
  "daemon.started",
  "space.created",
  "space.updated",
  "space.deleted",
  "mandate.created",
  "mandate.flipped",
  "deliberation.created",
  "deliberation.flipped",
  "commitment.created",
  "commitment.updated",
  "memory.upserted",
  "memory.suppressed",
  "synthesis.created",
  "synthesis.revised",
  "tension.extracted",
  "runtime.turn",
  "runtime.reflected",
  "secret.stored",
  "secret.rotated",
  "secret.revoked",
  "secret.scan_blocked",
  "spend.recorded",
  "effect.prepared",
  "effect.authorized",
  "effect.dispatched",
  "effect.cancelled",
  "effect.reconciled",
  "compartment.shredded",
  "hold.placed",
  "hold.released",
  "note.created",
  "note.updated",
  "memory.consolidated",
  "memory.consolidation_undone",
  "margin_note.created",
  "margin_note.updated",
  "preference.recorded",
  "playbook.executed",
  "ime.paired",
  "ime.device_revoked",
  "ime.event_ingested",
  "clip.created",
  "backup.exported",
  "backup.restored",
  "backup.open_exported",
  "bot.created",
  "bot.updated",
  "bot.archived",
  "bot.woken",
  "space.archived",
  "space.woken",
  "space_bot.attached",
  "space_bot.updated",
  "space_bot.detached",
  "workstream.bound",
  "workstream.archived",
  "workstream.acked",
  "contract.changed",
  "memory.archived",
  "memory.woken",
  "provenance.linked",
  "isolated_run.created",
  "isolated_run.executed",
  "isolated_run.revealed",
  "isolated_run.shredded",
  "settings.model_updated",
  "memory.deleted",
  "memory.suppression_deleted",
  "note.deleted",
  "conversation.deleted",
] as const;

export const DaemonEventTypeSchema = z.enum(DAEMON_EVENT_TYPES);
export type DaemonEventType = z.infer<typeof DaemonEventTypeSchema>;

export const DaemonEventSchema = z
  .object({
    cursor: z.number().int().min(1),
    type: DaemonEventTypeSchema,
    spaceId: SpaceIdSchema.nullable().default(null),
    entityId: IdSchema.optional(),
    authorityEpoch: z.number().int().min(1),
    timestampMs: NonNegativeEpochMsSchema,
    payload: z.record(z.string(), z.unknown()),
  })
  .strict();
export type DaemonEvent = z.infer<typeof DaemonEventSchema>;

export const DaemonEventBatchSchema = z
  .object({
    cursor: z.number().int().nonnegative(),
    events: z.array(DaemonEventSchema),
    hasMore: z.boolean(),
  })
  .strict();
export type DaemonEventBatch = z.infer<typeof DaemonEventBatchSchema>;
