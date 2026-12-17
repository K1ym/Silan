import { z } from "zod";
import { IdSchema, NonNegativeEpochMsSchema, SpaceIdSchema } from "./common.ts";
import { MemoryScopeSchema } from "./cognition.ts";

/** Three narrow capabilities preserved for silan-ime M5 pairing (never filesystem/shell/full-memory). */
export const IME_SCOPES = ["ime:assist", "ime:memory:write", "ime:voice:transcribe"] as const;
export const ImeScopeSchema = z.enum(IME_SCOPES);
export type ImeScope = z.infer<typeof ImeScopeSchema>;

export const IME_ASSIST_TASKS = ["rewrite", "complete", "ask_silan", "voice_polish"] as const;
export const ImeAssistTaskSchema = z.enum(IME_ASSIST_TASKS);
export type ImeAssistTask = z.infer<typeof ImeAssistTaskSchema>;

export const ImeAssistRequestSchema = z
  .object({
    task: ImeAssistTaskSchema,
    inputText: z.string().min(1).max(16_000),
    selectedText: z.string().max(16_000).optional(),
    appPackage: z.string().trim().min(1).max(256).optional(),
    locale: z.string().trim().min(2).max(32).optional(),
    spaceId: SpaceIdSchema.optional(),
    maxOutputTokens: z.number().int().min(16).max(4096).optional(),
  })
  .strict();
export type ImeAssistRequest = z.infer<typeof ImeAssistRequestSchema>;

export const ImeCitationSchema = z
  .object({
    memoryId: IdSchema,
    scope: MemoryScopeSchema,
    excerpt: z.string().trim().min(1).max(500),
  })
  .strict();
export type ImeCitation = z.infer<typeof ImeCitationSchema>;

export const ImeAssistSseEventSchema = z.discriminatedUnion("event", [
  z
    .object({
      event: z.literal("delta"),
      text: z.string(),
    })
    .strict(),
  z
    .object({
      event: z.literal("done"),
      fullText: z.string(),
      citations: z.array(ImeCitationSchema).max(32),
    })
    .strict(),
  z
    .object({
      event: z.literal("error"),
      code: z.string().trim().min(1).max(64),
      message: z.string().trim().min(1).max(500),
    })
    .strict(),
]);
export type ImeAssistSseEvent = z.infer<typeof ImeAssistSseEventSchema>;

export const ImeHealthResponseSchema = z
  .object({
    ok: z.boolean(),
    protocolVersion: z.literal("ime-m5"),
    scopes: z.array(ImeScopeSchema).min(1).max(3),
    authorityEpoch: z.number().int().min(1),
    serverTimeMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type ImeHealthResponse = z.infer<typeof ImeHealthResponseSchema>;

export const ImeEventTypeSchema = z.enum(["typing_capture", "commitment_candidate", "voice_memo"]);
export type ImeEventType = z.infer<typeof ImeEventTypeSchema>;

/** POST /api/ime/events request (Tier-B opt-in capture; sensitive/password fields strictly rejected). */
export const ImeEventCreateRequestSchema = z
  .object({
    clientEventId: IdSchema,
    type: ImeEventTypeSchema,
    text: z.string().trim().min(1).max(8000),
    appPackage: z.string().trim().min(1).max(256),
    capturedAtMs: NonNegativeEpochMsSchema,
    spaceId: SpaceIdSchema.optional(),
    isSensitiveField: z.literal(false),
  })
  .strict();
export type ImeEventCreateRequest = z.infer<typeof ImeEventCreateRequestSchema>;

export const ImeEventCreateResponseSchema = z
  .object({
    eventId: IdSchema,
    accepted: z.boolean(),
    deduplicated: z.boolean(),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type ImeEventCreateResponse = z.infer<typeof ImeEventCreateResponseSchema>;

/** DELETE /api/ime/events request. */
export const ImeEventDeleteRequestSchema = z
  .object({
    eventId: IdSchema,
  })
  .strict();
export type ImeEventDeleteRequest = z.infer<typeof ImeEventDeleteRequestSchema>;

export const ImeEventDeleteResponseSchema = z
  .object({
    eventId: IdSchema,
    deleted: z.boolean(),
  })
  .strict();
export type ImeEventDeleteResponse = z.infer<typeof ImeEventDeleteResponseSchema>;

/** POST /api/ime/voice/transcribe request & response (ime:voice:transcribe scope). */
export const ImeVoiceTranscribeRequestSchema = z
  .object({
    audioBase64: z.string().min(4).max(16_000_000),
    mimeType: z.enum(["audio/wav", "audio/ogg", "audio/mpeg", "audio/mp4", "audio/webm", "audio/pcm"]),
    locale: z.string().trim().min(2).max(32).optional(),
    appPackage: z.string().trim().min(1).max(256).optional(),
    polish: z.boolean().default(false),
  })
  .strict();
export type ImeVoiceTranscribeRequest = z.infer<typeof ImeVoiceTranscribeRequestSchema>;

export const ImeVoiceTranscribeResponseSchema = z
  .object({
    transcript: z.string(),
    polishedText: z.string().optional(),
    durationMs: NonNegativeEpochMsSchema.optional(),
  })
  .strict();
export type ImeVoiceTranscribeResponse = z.infer<typeof ImeVoiceTranscribeResponseSchema>;

/** POST /api/ime/disconnect request & response. */
export const ImeDisconnectRequestSchema = z
  .object({
    deviceId: IdSchema,
    shredCompartment: z.boolean().default(false),
  })
  .strict();
export type ImeDisconnectRequest = z.infer<typeof ImeDisconnectRequestSchema>;

export const ImeDisconnectResponseSchema = z
  .object({
    disconnected: z.boolean(),
    revokedEpoch: z.number().int().min(1),
    shredded: z.boolean(),
  })
  .strict();
export type ImeDisconnectResponse = z.infer<typeof ImeDisconnectResponseSchema>;

/** Hardware-bound AndroidKeyStore ES256 P-256 DPoP JWT header contract. */
export const ImeDpopHeaderSchema = z
  .object({
    alg: z.literal("ES256"),
    typ: z.literal("dpop+jwt"),
    jwk: z
      .object({
        kty: z.literal("EC"),
        crv: z.literal("P-256"),
        x: z.string().min(1).max(128),
        y: z.string().min(1).max(128),
      })
      .strict(),
  })
  .strict();
export type ImeDpopHeader = z.infer<typeof ImeDpopHeaderSchema>;

/** QR pairing URL contract: <origin>/pair#token=<oneTimeToken> */
export const ImePairUrlSchema = z
  .string()
  .url()
  .refine((raw) => {
    try {
      const u = new URL(raw);
      if (u.protocol !== "http:" && u.protocol !== "https:") return false;
      if (u.pathname !== "/pair") return false;
      const m = /^#token=([A-Za-z0-9._-]{16,256})$/.exec(u.hash);
      return m !== null;
    } catch {
      return false;
    }
  }, "Expected <origin>/pair#token=<oneTimeToken> with 16..256 token chars");
export type ImePairUrl = z.infer<typeof ImePairUrlSchema>;
