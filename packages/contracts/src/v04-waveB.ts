import { z } from "zod";
import {
  CompartmentIdSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  Sha256HexSchema,
  SpaceIdSchema,
} from "./common.ts";

const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;
const MOUNT_PREFIX_RX = /^mnt_[a-f0-9]{12}:/;
const UNSAFE_GLOB_META_RX = /[\[\]{}()!]/;

export const MAX_GLOB_PATTERN_LENGTH = 256;
export const MAX_GLOB_WILDCARDS = 8;
export const MAX_GLOB_STARS_PER_SEGMENT = 2;

/**
 * Pure syntax & safety validator for deterministic contract/watch globs.
 * Returns null if valid, or a descriptive error reason string if invalid.
 * Rejects NUL/control chars, backslashes, leading '/', '..' traversal segments,
 * brace/extglob/charclass metacharacters, length > 256, > 8 wildcards, or > 2 '*' per segment.
 */
export function validateGlobPatternSyntax(raw: string): string | null {
  const pattern = raw.trim();
  if (pattern.length === 0) return "Glob pattern must not be empty";
  if (pattern.length > MAX_GLOB_PATTERN_LENGTH) {
    return `Glob pattern exceeds max length (${MAX_GLOB_PATTERN_LENGTH})`;
  }
  if (CONTROL_CHAR_RX.test(pattern)) {
    return "Glob pattern must not contain NUL or ASCII control characters";
  }
  if (pattern.includes("\\")) {
    return "Glob pattern must use POSIX '/' separators (backslashes rejected)";
  }

  const body = MOUNT_PREFIX_RX.test(pattern) ? pattern.slice(17) : pattern;
  if (body.length === 0) return "Glob pattern after mount prefix must not be empty";
  if (body.startsWith("/")) return "Glob pattern must be relative (leading '/' rejected)";
  if (UNSAFE_GLOB_META_RX.test(body)) {
    return "Glob pattern must not contain brace, character-class, or extglob metacharacters ([]{}()!)";
  }

  const segments = body.split("/");
  let wildcardCount = 0;
  for (const seg of segments) {
    if (seg === "..") return "Glob pattern must not contain '..' traversal segments";
    if (seg === "") return "Glob pattern must not contain empty path segments";
    if (seg === "**") {
      wildcardCount += 1;
      continue;
    }
    if (seg.includes("**")) return "'**' is only allowed as a standalone path segment";
    let segStars = 0;
    for (let i = 0; i < seg.length; i++) {
      const ch = seg[i];
      if (ch === "*") {
        segStars += 1;
        wildcardCount += 1;
      } else if (ch === "?") {
        wildcardCount += 1;
      }
    }
    if (segStars > MAX_GLOB_STARS_PER_SEGMENT) {
      return `Glob segment exceeds max '*' wildcards (${MAX_GLOB_STARS_PER_SEGMENT})`;
    }
  }
  if (wildcardCount > MAX_GLOB_WILDCARDS) {
    return `Glob pattern exceeds max wildcard count (${MAX_GLOB_WILDCARDS})`;
  }
  return null;
}

export const SafeGlobPatternSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_GLOB_PATTERN_LENGTH)
  .superRefine((val, ctx) => {
    const err = validateGlobPatternSyntax(val);
    if (err) {
      ctx.addIssue({ code: "custom", message: err });
    }
  });
export type SafeGlobPattern = z.infer<typeof SafeGlobPatternSchema>;

/**
 * Domain-agnostic, strictly non-executed advisory verification hint (e.g.
 * "Re-verify budget summary sheet", "pytest tests/test_schema.py", "cargo test").
 * Configured explicitly by caller/workstream — NEVER interpolated from filenames or executed.
 */
export const VerifyHintSchema = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .refine((v) => !CONTROL_CHAR_RX.test(v), "Verify hint must not contain control characters");
export type VerifyHint = z.infer<typeof VerifyHintSchema>;

export const MountIdSchema = z
  .string()
  .regex(/^mnt_[a-f0-9]{12}$/, "Expected mountId in format 'mnt_<12 lowercase hex chars>'");
export type MountId = z.infer<typeof MountIdSchema>;

export const ContractRelPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .refine(
    (v) =>
      !CONTROL_CHAR_RX.test(v) &&
      !v.startsWith("/") &&
      !v.includes("\\") &&
      !v.split("/").some((seg) => seg === "" || seg === "." || seg === ".."),
    "Expected normalized POSIX relative path without leading '/', '\\', '.', or '..'",
  );

export const ContractDiffstatKindSchema = z.enum(["exact", "net_delta_only", "created", "deleted"]);
export type ContractDiffstatKind = z.infer<typeof ContractDiffstatKindSchema>;

export const ContractDiffstatSchema = z
  .object({
    kind: ContractDiffstatKindSchema,
    addedLines: z.number().int().nonnegative().nullable(),
    removedLines: z.number().int().nonnegative().nullable(),
    netLineDelta: z.number().int().nullable(),
    diffstatUnavailable: z.boolean(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.kind === "net_delta_only") {
      if (!val.diffstatUnavailable || val.addedLines !== null || val.removedLines !== null) {
        ctx.addIssue({
          code: "custom",
          message: "net_delta_only diffstat must set diffstatUnavailable=true and addedLines=removedLines=null",
        });
      }
    } else if (val.kind === "exact") {
      if (val.diffstatUnavailable || val.addedLines === null || val.removedLines === null || val.netLineDelta === null) {
        ctx.addIssue({
          code: "custom",
          message: "exact diffstat must provide non-null addedLines, removedLines, netLineDelta and diffstatUnavailable=false",
        });
      }
    } else if (val.kind === "created") {
      if (val.diffstatUnavailable || val.addedLines === null || val.removedLines !== 0) {
        ctx.addIssue({
          code: "custom",
          message: "created diffstat must have addedLines>=0, removedLines=0, diffstatUnavailable=false",
        });
      }
    } else if (val.kind === "deleted") {
      if (val.diffstatUnavailable || val.addedLines !== 0 || val.removedLines === null) {
        ctx.addIssue({
          code: "custom",
          message: "deleted diffstat must have addedLines=0, removedLines>=0, diffstatUnavailable=false",
        });
      }
    }
  });
export type ContractDiffstat = z.infer<typeof ContractDiffstatSchema>;

export const ContractDigestSchema = z
  .object({
    spaceId: SpaceIdSchema,
    mountId: MountIdSchema,
    relPath: ContractRelPathSchema,
    compartmentId: CompartmentIdSchema,
    sha256: Sha256HexSchema,
    lineCount: z.number().int().nonnegative(),
    sizeBytes: z.number().int().nonnegative(),
    lastEventCursor: z.number().int().nonnegative(),
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type ContractDigest = z.infer<typeof ContractDigestSchema>;

export const ContractDriftAlertSchema = z
  .object({
    spaceId: SpaceIdSchema,
    mountId: MountIdSchema,
    relPath: ContractRelPathSchema,
    prevSha256: Sha256HexSchema.nullable(),
    nextSha256: Sha256HexSchema.nullable(),
    diffstat: ContractDiffstatSchema,
    sourceWorkstreamId: IdSchema.nullable(),
    affectedWorkstreamIds: z.array(IdSchema),
    affectedBotIds: z.array(IdSchema),
    eventCursor: z.number().int().min(1),
    generation: z.number().int().min(1),
    verifyHint: VerifyHintSchema.nullable().default(null),
    detectedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type ContractDriftAlert = z.infer<typeof ContractDriftAlertSchema>;

export const ScanContractsInputSchema = z
  .object({
    maxDepth: z.number().int().min(0).max(16).default(8),
    maxEntries: z.number().int().min(1).max(2000).default(1000),
    maxTotalBytes: z.number().int().min(1024).max(32 * 1024 * 1024).default(16 * 1024 * 1024),
    maxDurationMs: z.number().int().min(50).max(5000).default(3000),
    seedBaseline: z.boolean().default(false),
    verifyHint: VerifyHintSchema.nullable().optional(),
    sourceWorkstreamId: IdSchema.optional(),
  })
  .strict();
export type ScanContractsInput = z.infer<typeof ScanContractsInputSchema>;

export const ScanContractsResultSchema = z
  .object({
    spaceId: SpaceIdSchema,
    scannedFiles: z.number().int().nonnegative(),
    matchedContracts: z.number().int().nonnegative(),
    seededCount: z.number().int().nonnegative(),
    driftEvents: z.array(ContractDriftAlertSchema),
    partialScan: z.boolean(),
    partialReason: z.string().nullable(),
    skippedCount: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative(),
  })
  .strict();
export type ScanContractsResult = z.infer<typeof ScanContractsResultSchema>;

export const AckWorkstreamInputSchema = z
  .object({
    generation: z.number().int().min(1),
    cursor: z.number().int().min(0),
  })
  .strict();
export type AckWorkstreamInput = z.infer<typeof AckWorkstreamInputSchema>;
