import { z } from "zod";
import {
  CompartmentIdSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  Sha256HexSchema,
  SpaceIdSchema,
} from "./common.ts";
import {
  CommitmentDirectionSchema,
  type CommitmentDirection,
} from "./domain.ts";
import {
  ImePairUrlSchema,
  ImeScopeSchema,
  IME_SCOPES,
  type ImeScope,
} from "./ime.ts";
import { CustomGatewayProbeSummarySchema } from "./v04-web-live.ts";

export { IME_SCOPES, ImeScopeSchema };
export type { ImeScope, CommitmentDirection };

// ============================================================================
// 1. silan-ime M5 Pairing, RFC 9449 DPoP & Tier-B Inbox Contracts (F-04.02..04)
// ============================================================================

export const IME_PAIRING_GRANT_TYPE = "urn:silan:params:oauth:grant-type:pairing-token" as const;
export const IME_REFRESH_GRANT_TYPE = "refresh_token" as const;

export const ImePairingGrantRequestSchema = z
  .object({
    origin: z
      .string()
      .url()
      .refine((raw) => {
        try {
          const u = new URL(raw);
          return (
            (u.protocol === "http:" || u.protocol === "https:") &&
            u.username === "" &&
            u.password === "" &&
            (u.pathname === "/" || u.pathname === "") &&
            u.search === "" &&
            u.hash === ""
          );
        } catch {
          return false;
        }
      }, "Origin must be a clean http(s) origin without path, query, fragment, or credentials"),
    scopes: z.array(ImeScopeSchema).min(1).max(3).default([...IME_SCOPES]),
    allowedSpaceIds: z.array(SpaceIdSchema).max(32).default([]),
    deviceLabel: z.string().trim().min(1).max(128).optional(),
    ttlMs: z.number().int().min(10_000).max(15 * 60 * 1000).optional(),
  })
  .strict();
export type ImePairingGrantRequest = z.infer<typeof ImePairingGrantRequestSchema>;

export const ImePairingGrantResponseSchema = z
  .object({
    grantId: IdSchema,
    pairUrl: ImePairUrlSchema,
    scopes: z.array(ImeScopeSchema).min(1).max(3),
    allowedSpaceIds: z.array(SpaceIdSchema).max(32).default([]),
    deviceLabel: z.string().trim().min(1).max(128).optional(),
    expiresAtMs: NonNegativeEpochMsSchema,
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type ImePairingGrantResponse = z.infer<typeof ImePairingGrantResponseSchema>;

export const ImeDpopPayloadSchema = z
  .object({
    jti: IdSchema,
    htm: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]),
    htu: z.string().min(8).max(2048),
    iat: z.number().int().nonnegative(),
    ath: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/, "ath must be a 43-char base64url SHA-256 digest")
      .optional(),
  })
  .strict();
export type ImeDpopPayload = z.infer<typeof ImeDpopPayloadSchema>;

export const ImeDpopTokenResponseSchema = z
  .object({
    tokenType: z.literal("DPoP"),
    accessToken: z.string().min(32).max(256),
    refreshToken: z.string().min(32).max(256),
    expiresInSec: z.number().int().positive(),
    accessExpiresAtMs: NonNegativeEpochMsSchema,
    renewalExpiresAtMs: NonNegativeEpochMsSchema,
    scope: z.string().min(1).max(256),
    scopes: z.array(ImeScopeSchema).min(1).max(3),
    allowedSpaceIds: z.array(SpaceIdSchema).max(32).default([]),
    deviceId: IdSchema,
    compartmentId: CompartmentIdSchema,
    authorityEpoch: z.number().int().min(1),
    jkt: z.string().regex(/^[A-Za-z0-9_-]{43}$/, "jkt must be a 43-char base64url SHA-256 JWK thumbprint"),
  })
  .strict();
export type ImeDpopTokenResponse = z.infer<typeof ImeDpopTokenResponseSchema>;

export const ImeDeviceSessionSchema = z
  .object({
    deviceId: IdSchema,
    deviceLabel: z.string().trim().min(1).max(128),
    jkt: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    scopes: z.array(ImeScopeSchema).min(1).max(3),
    allowedSpaceIds: z.array(SpaceIdSchema).max(32).default([]),
    compartmentId: CompartmentIdSchema,
    authorityEpoch: z.number().int().min(1),
    createdAtMs: NonNegativeEpochMsSchema,
    lastSeenAtMs: NonNegativeEpochMsSchema,
    accessExpiresAtMs: NonNegativeEpochMsSchema,
    renewalExpiresAtMs: NonNegativeEpochMsSchema,
    revoked: z.boolean(),
    revokedAtMs: NonNegativeEpochMsSchema.nullable(),
  })
  .strict();
export type ImeDeviceSession = z.infer<typeof ImeDeviceSessionSchema>;

export const ImeCommitmentCandidateSchema = z
  .object({
    id: IdSchema,
    eventId: IdSchema,
    deviceId: IdSchema,
    compartmentId: CompartmentIdSchema,
    spaceId: SpaceIdSchema.nullable(),
    rawText: z.string().trim().min(1).max(8000),
    summary: z.string().trim().min(1).max(240),
    direction: CommitmentDirectionSchema,
    dueHint: z.string().trim().min(1).max(120).nullable(),
    confidence: z.number().min(0).max(1),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type ImeCommitmentCandidate = z.infer<typeof ImeCommitmentCandidateSchema>;

export const ImeStoredEventSchema = z
  .object({
    eventId: IdSchema,
    clientEventId: IdSchema,
    deviceId: IdSchema,
    compartmentId: CompartmentIdSchema,
    spaceId: SpaceIdSchema.nullable(),
    type: z.enum(["typing_capture", "commitment_candidate", "voice_memo"]),
    text: z.string().trim().min(1).max(8000),
    appPackage: z.string().trim().min(1).max(256),
    capturedAtMs: NonNegativeEpochMsSchema,
    createdAtMs: NonNegativeEpochMsSchema,
    commitmentCandidate: ImeCommitmentCandidateSchema.nullable(),
  })
  .strict();
export type ImeStoredEvent = z.infer<typeof ImeStoredEventSchema>;

// ============================================================================
// 2. Encrypted Backup, Restore & Open Export Contracts (F-08.07)
// ============================================================================

export const BackupEntryKindSchema = z.enum(["sqlite", "file", "secret"]);
export type BackupEntryKind = z.infer<typeof BackupEntryKindSchema>;

export const BackupManifestEntrySchema = z
  .object({
    relativePath: z
      .string()
      .min(1)
      .max(512)
      .refine((p) => !p.startsWith("/") && !p.includes("\\") && !p.includes("\u0000"), "Relative POSIX path required")
      .refine((p) => !p.split("/").some((seg) => seg === "" || seg === "." || seg === ".."), "Path traversal blocked"),
    kind: BackupEntryKindSchema,
    sizeBytes: z.number().int().nonnegative(),
    sha256: Sha256HexSchema,
  })
  .strict();
export type BackupManifestEntry = z.infer<typeof BackupManifestEntrySchema>;

export const BackupKdfParamsSchema = z
  .object({
    algorithm: z.literal("scrypt"),
    N: z.number().int().min(16_384).max(1_048_576),
    r: z.number().int().min(1).max(64),
    p: z.number().int().min(1).max(16),
    keyLen: z.literal(32),
  })
  .strict();
export type BackupKdfParams = z.infer<typeof BackupKdfParamsSchema>;

export const BackupManifestSchema = z
  .object({
    formatVersion: z.literal(1),
    createdAtMs: NonNegativeEpochMsSchema,
    includesSecrets: z.boolean(),
    secretWarning: z.string().trim().min(1).max(500).optional(),
    kdf: BackupKdfParamsSchema,
    entries: z.array(BackupManifestEntrySchema),
    summary: z
      .object({
        sqliteCount: z.number().int().nonnegative(),
        fileCount: z.number().int().nonnegative(),
        secretCount: z.number().int().nonnegative(),
        totalBytes: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();
export type BackupManifest = z.infer<typeof BackupManifestSchema>;

export const BackupCreateResultSchema = z
  .object({
    archivePath: z.string().min(1),
    archiveSha256: Sha256HexSchema,
    archiveBytes: z.number().int().positive(),
    formatVersion: z.literal(1),
    includesSecrets: z.boolean(),
    entriesCount: z.number().int().nonnegative(),
    manifest: BackupManifestSchema,
  })
  .strict();
export type BackupCreateResult = z.infer<typeof BackupCreateResultSchema>;

export const BackupRestoreResultSchema = z
  .object({
    targetDir: z.string().min(1),
    formatVersion: z.literal(1),
    restoredEntries: z.number().int().nonnegative(),
    verifiedChecksums: z.number().int().nonnegative(),
    sqliteIntegrityChecked: z.number().int().nonnegative(),
    kernelChainValid: z.boolean().nullable(),
    kernelChainCount: z.number().int().nonnegative().nullable(),
    includesSecrets: z.boolean(),
    secretWarning: z.string().optional(),
  })
  .strict();
export type BackupRestoreResult = z.infer<typeof BackupRestoreResultSchema>;

export const OpenExportSummarySchema = z
  .object({
    formatVersion: z.literal(1),
    exportedAtMs: NonNegativeEpochMsSchema,
    outputDir: z.string().min(1),
    excludedSecrets: z.literal(true),
    counts: z
      .object({
        spaces: z.number().int().nonnegative(),
        notes: z.number().int().nonnegative(),
        memories: z.number().int().nonnegative(),
        syntheses: z.number().int().nonnegative(),
        deliberations: z.number().int().nonnegative(),
        commitments: z.number().int().nonnegative(),
        tensions: z.number().int().nonnegative(),
        bots: z.number().int().nonnegative().optional(),
        spaceBots: z.number().int().nonnegative().optional(),
        mandates: z.number().int().nonnegative().optional(),
        chatTurns: z.number().int().nonnegative().optional(),
        botChatTurns: z.number().int().nonnegative().optional(),
        marginNotes: z.number().int().nonnegative().optional(),
        clippedSources: z.number().int().nonnegative().optional(),
        workstreams: z.number().int().nonnegative().optional(),
      })
      .strict(),
    files: z.array(z.string().min(1)),
  })
  .strict();
export type OpenExportSummary = z.infer<typeof OpenExportSummarySchema>;

// ============================================================================
// 3. SSRF-Safe Web / Article Clipper Contracts (F-03.05)
// ============================================================================

export const CLIPPER_MAX_BYTES_CEILING = 2 * 1024 * 1024;
export const CLIPPER_MAX_REDIRECTS_CEILING = 3;

export const ClipWebRequestSchema = z
  .object({
    url: z.string().trim().min(8).max(4096),
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema.optional(),
    maxBytes: z.number().int().min(1024).max(CLIPPER_MAX_BYTES_CEILING).optional(),
    timeoutMs: z.number().int().min(200).max(30_000).optional(),
    maxRedirects: z.number().int().min(0).max(CLIPPER_MAX_REDIRECTS_CEILING).optional(),
  })
  .strict();
export type ClipWebRequest = z.infer<typeof ClipWebRequestSchema>;

export const ClippedSourceRecordSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema.nullable(),
    requestedUrl: z.string().url(),
    finalUrl: z.string().url(),
    canonicalUrl: z.string().url(),
    title: z.string().trim().min(1).max(300),
    excerpt: z.string().max(600),
    markdown: z.string(),
    textContent: z.string(),
    contentSha256: Sha256HexSchema,
    contentType: z.string().trim().min(1).max(128),
    byteLength: z.number().int().nonnegative(),
    clippedAtMs: NonNegativeEpochMsSchema,
    deduplicated: z.boolean(),
    readOnly: z.literal(true),
  })
  .strict();
export type ClippedSourceRecord = z.infer<typeof ClippedSourceRecordSchema>;

// ============================================================================
// 4. Pluggable Audio / Meeting Memo Contracts (F-03.02)
// ============================================================================

export const SUPPORTED_AUDIO_MIME_TYPES = [
  "audio/wav",
  "audio/ogg",
  "audio/mpeg",
  "audio/mp4",
  "audio/webm",
  "audio/pcm",
] as const;
export const SupportedAudioMimeTypeSchema = z.enum(SUPPORTED_AUDIO_MIME_TYPES);
export type SupportedAudioMimeType = z.infer<typeof SupportedAudioMimeTypeSchema>;

export const AudioMemoDecisionSchema = z
  .object({
    summary: z.string().trim().min(1).max(300),
    evidenceQuote: z.string().trim().min(1).max(500),
  })
  .strict();
export type AudioMemoDecision = z.infer<typeof AudioMemoDecisionSchema>;

export const AudioMemoCommitmentSchema = z
  .object({
    summary: z.string().trim().min(1).max(240),
    direction: CommitmentDirectionSchema,
    ownerHint: z.string().trim().min(1).max(80).nullable(),
    dueHint: z.string().trim().min(1).max(120).nullable(),
    evidenceQuote: z.string().trim().min(1).max(500),
  })
  .strict();
export type AudioMemoCommitment = z.infer<typeof AudioMemoCommitmentSchema>;

export const AudioMemoResultSchema = z
  .object({
    providerName: z.string().trim().min(1).max(128),
    rawTranscript: z.string(),
    cleanedTranscript: z.string(),
    durationMs: NonNegativeEpochMsSchema.optional(),
    language: z.string().trim().min(2).max(32).optional(),
    summaryBullets: z.array(z.string().trim().min(1).max(300)).max(16),
    decisions: z.array(AudioMemoDecisionSchema).max(32),
    commitments: z.array(AudioMemoCommitmentSchema).max(32),
    processedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type AudioMemoResult = z.infer<typeof AudioMemoResultSchema>;

// ============================================================================
// 5. Onboarding Model Probe & Graceful Degradation Contracts (F-01.01, F-08.06)
// ============================================================================

export const ProviderCredentialSourceSchema = z.enum(["env", "vault", "env_and_vault", "keyless", "none"]);
export type ProviderCredentialSource = z.infer<typeof ProviderCredentialSourceSchema>;

export const ModelErrorCategorySchema = z.enum([
  "auth_invalid",
  "permission_denied",
  "rate_limited",
  "provider_outage",
  "network_offline",
  "timeout",
  "budget_exceeded",
  "context_too_long",
  "model_not_found",
  "aborted",
  "unknown",
]);
export type ModelErrorCategory = z.infer<typeof ModelErrorCategorySchema>;

export const MappedModelErrorSchema = z
  .object({
    category: ModelErrorCategorySchema,
    code: z.string().trim().min(1).max(64),
    httpStatus: z.number().int().min(100).max(599).optional(),
    retryable: z.boolean(),
    retryAfterMs: z.number().int().nonnegative().optional(),
    suggestFallbackProvider: z.boolean(),
    recommendedFallbackProviders: z.array(z.string().trim().min(1).max(64)).max(8),
    localWorkAvailable: z.boolean(),
    plainTitle: z.string().trim().min(1).max(120),
    plainMessage: z.string().trim().min(1).max(600),
    suggestedActions: z.array(z.string().trim().min(1).max(200)).min(1).max(6),
  })
  .strict();
export type MappedModelError = z.infer<typeof MappedModelErrorSchema>;

export const ProviderProbeStatusSchema = z
  .object({
    provider: z.string().trim().min(1).max(64),
    configured: z.boolean(),
    source: ProviderCredentialSourceSchema,
    envVarsPresent: z.array(z.string().trim().min(1).max(128)),
    vaultSecretNames: z.array(z.string().trim().min(1).max(128)),
    reachable: z.boolean().optional(),
    latencyMs: z.number().int().nonnegative().optional(),
    errorCategory: ModelErrorCategorySchema.optional(),
    plainMessage: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export type ProviderProbeStatus = z.infer<typeof ProviderProbeStatusSchema>;

export const ModelProbeOverviewSchema = z
  .object({
    probedAtMs: NonNegativeEpochMsSchema,
    anyConfigured: z.boolean(),
    configuredProviders: z.array(z.string().trim().min(1).max(64)),
    providers: z.array(ProviderProbeStatusSchema),
    activeDefaultModel: z
      .object({
        provider: z.string().trim().min(1).max(64),
        modelId: z.string().trim().min(1).max(128),
      })
      .strict()
      .nullable()
      .optional(),
    customGateways: z.array(CustomGatewayProbeSummarySchema).max(16).optional(),
  })
  .strict();
export type ModelProbeOverview = z.infer<typeof ModelProbeOverviewSchema>;
