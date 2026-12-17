import { z } from "zod";

const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;

/** Non-empty trimmed identifier without ASCII control characters or NUL bytes. */
export const IdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((v) => !CONTROL_CHAR_RX.test(v), "Identifier must not contain control characters");

/** Safe credential / resource name (alphanumeric, dot, underscore, hyphen). */
export const SafeNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, "Must start with alphanumeric and contain only [A-Za-z0-9._-]");

export const NonNegativeEpochMsSchema = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER);

export const Sha256HexSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/i, "Expected 64-character SHA-256 hex digest");

export const ShortHashSchema = z
  .string()
  .regex(/^[a-f0-9]{8,64}$/i, "Expected hex hash digest (8..64 chars)");

export const SpaceIdSchema = IdSchema;
export const CompartmentIdSchema = IdSchema;

export const WorldScopeSchema = z.enum(["real", "hypothetical", "fictional", "venting"]);
export type WorldScopeContract = z.infer<typeof WorldScopeSchema>;

export const ProvenanceTierSchema = z.enum(["stated", "verified", "claimed", "inferred", "peer"]);
export type ProvenanceTierContract = z.infer<typeof ProvenanceTierSchema>;

export const EffectClassSchema = z.enum(["pure_read", "reversible", "compensatable", "irreversible"]);
export type EffectClassContract = z.infer<typeof EffectClassSchema>;

export const EffectStateSchema = z.enum([
  "Proposed",
  "Prepared",
  "Authorized",
  "Dispatched",
  "Confirmed",
  "OutcomeUnknown",
  "Reconciled",
]);
export type EffectStateContract = z.infer<typeof EffectStateSchema>;

export const ThinkingEffortSchema = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export type ThinkingEffort = z.infer<typeof ThinkingEffortSchema>;

export const TurnWeightSchema = z.enum(["lightweight", "heavyweight"]);
export type TurnWeight = z.infer<typeof TurnWeightSchema>;

/** Pure JSON Schema export helper over Zod v4 (zero runtime side effects). */
export function toContractJsonSchema(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema) as Record<string, unknown>;
}
