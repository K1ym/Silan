import type {
  ImeVoiceTranscribeRequest,
  ImeVoiceTranscribeResponse,
} from "../../../contracts/src/index.ts";
import {
  ImeVoiceTranscribeRequestSchema,
  ImeVoiceTranscribeResponseSchema,
} from "../../../contracts/src/index.ts";
import type {
  AudioMemoResult,
  SupportedAudioMimeType,
} from "../../../contracts/src/v03-sovereignty.ts";
import {
  AudioMemoResultSchema,
  SupportedAudioMimeTypeSchema,
} from "../../../contracts/src/v03-sovereignty.ts";
import { cleanSpokenTranscript, extractMeetingHighlights } from "./memo-processor.ts";
import {
  AsrUnconfiguredError,
  AudioValidationError,
  DEFAULT_MAX_AUDIO_BYTES,
} from "./types.ts";
import type { AsrProvider, AudioMemoInput } from "./types.ts";

const BASE64_STRICT_RX = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function hasValidAudioHeader(buf: Buffer, mimeType: SupportedAudioMimeType): boolean {
  switch (mimeType) {
    case "audio/pcm":
      return buf.byteLength >= 2;
    case "audio/wav":
      return (
        buf.byteLength >= 12 &&
        buf.subarray(0, 4).toString("ascii") === "RIFF" &&
        buf.subarray(8, 12).toString("ascii") === "WAVE"
      );
    case "audio/ogg":
      return buf.byteLength >= 4 && buf.subarray(0, 4).toString("ascii") === "OggS";
    case "audio/webm":
      return buf.byteLength >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
    case "audio/mpeg":
      return (
        (buf.byteLength >= 3 && buf.subarray(0, 3).toString("ascii") === "ID3") ||
        (buf.byteLength >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
      );
    case "audio/mp4":
      return buf.byteLength >= 8 && buf.subarray(4, 8).toString("ascii") === "ftyp";
  }
}

export function validateAudioPayload(params: {
  audio?: Buffer | Uint8Array;
  audioBase64?: string;
  mimeType: string;
  maxBytes?: number;
  skipHeaderMagicCheck?: boolean;
}): { audio: Buffer; mimeType: SupportedAudioMimeType } {
  const mimeParsed = SupportedAudioMimeTypeSchema.safeParse(params.mimeType);
  if (!mimeParsed.success) {
    throw new AudioValidationError(
      "unsupported_mime_type",
      `Unsupported audio MIME type '${String(params.mimeType)}'`,
    );
  }
  const mimeType = mimeParsed.data;
  const maxBytes = Math.min(DEFAULT_MAX_AUDIO_BYTES, Math.max(1024, Math.floor(params.maxBytes ?? DEFAULT_MAX_AUDIO_BYTES)));

  let buf: Buffer;
  if (params.audio !== undefined) {
    buf = Buffer.from(params.audio);
  } else if (params.audioBase64 !== undefined) {
    const compact = params.audioBase64.replace(/\s+/g, "");
    if (!compact || !BASE64_STRICT_RX.test(compact)) {
      throw new AudioValidationError("invalid_base64", "Audio payload is not valid base64");
    }
    // Check decoded byte ceiling BEFORE allocating large buffer
    const estBytes = Math.floor((compact.length * 3) / 4);
    if (estBytes > maxBytes) {
      throw new AudioValidationError("audio_too_large", `Audio payload exceeds ${maxBytes} byte limit`);
    }
    buf = Buffer.from(compact, "base64");
  } else {
    throw new AudioValidationError("audio_empty", "Either audio bytes or audioBase64 must be provided");
  }

  if (buf.byteLength === 0) {
    throw new AudioValidationError("audio_empty", "Audio payload must not be empty");
  }
  if (buf.byteLength > maxBytes) {
    throw new AudioValidationError("audio_too_large", `Audio payload (${buf.byteLength} bytes) exceeds ${maxBytes} byte limit`);
  }
  if (!params.skipHeaderMagicCheck && !hasValidAudioHeader(buf, mimeType)) {
    throw new AudioValidationError(
      "invalid_audio_header",
      `Audio bytes do not match declared MIME header '${mimeType}'`,
    );
  }

  return { audio: buf, mimeType };
}

export interface AudioMemoPortOptions {
  /** Optional pluggable ASR provider. When absent or unconfigured, honestly throws AsrUnconfiguredError. */
  provider?: AsrProvider | null;
  maxAudioBytes?: number;
  nowMs?: () => number;
}

/**
 * Pluggable Voice / Meeting Memo Port (F-03.02):
 * - Enforces audio MIME, size, and magic-header validation
 * - Honestly returns `asr_unconfigured` when no ASR provider is configured (zero fabricated transcripts)
 * - Runs deterministic spoken-filler cleanup + decision & commitment candidate distillation
 */
export class AudioMemoPort {
  private provider: AsrProvider | null;
  private readonly maxAudioBytes: number;
  private readonly nowMs: () => number;

  constructor(opts: AudioMemoPortOptions = {}) {
    this.provider = opts.provider ?? null;
    this.maxAudioBytes = opts.maxAudioBytes ?? DEFAULT_MAX_AUDIO_BYTES;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  setProvider(provider: AsrProvider | null): void {
    this.provider = provider;
  }

  isConfigured(): boolean {
    return Boolean(this.provider && this.provider.isConfigured());
  }

  private requireConfiguredProvider(): AsrProvider {
    if (!this.provider || !this.provider.isConfigured()) {
      throw new AsrUnconfiguredError();
    }
    return this.provider;
  }

  async transcribeAndDistill(input: AudioMemoInput): Promise<AudioMemoResult> {
    const { audio, mimeType } = validateAudioPayload({
      audio: input.audio,
      audioBase64: input.audioBase64,
      mimeType: input.mimeType,
      maxBytes: input.maxBytes ?? this.maxAudioBytes,
      skipHeaderMagicCheck: input.skipHeaderMagicCheck,
    });

    const provider = this.requireConfiguredProvider();
    const asrRes = await provider.transcribe({
      audio,
      mimeType,
      locale: input.locale,
      signal: input.signal,
    });

    const rawTranscript = asrRes.transcript;
    const cleanedTranscript = cleanSpokenTranscript(rawTranscript);
    const highlights = extractMeetingHighlights(cleanedTranscript);

    return AudioMemoResultSchema.parse({
      providerName: provider.name,
      rawTranscript,
      cleanedTranscript,
      ...(asrRes.durationMs !== undefined ? { durationMs: Math.max(0, Math.round(asrRes.durationMs)) } : {}),
      ...(asrRes.language ? { language: asrRes.language } : {}),
      summaryBullets: highlights.summaryBullets,
      decisions: highlights.decisions,
      commitments: highlights.commitments,
      processedAtMs: this.nowMs(),
    });
  }

  /**
   * Direct adapter for silan-ime M5 `POST /api/ime/voice/transcribe` (requires `ime:voice:transcribe` scope).
   */
  async transcribeImeVoice(
    rawReq: unknown,
    opts?: { signal?: AbortSignal; skipHeaderMagicCheck?: boolean },
  ): Promise<ImeVoiceTranscribeResponse> {
    const req = ImeVoiceTranscribeRequestSchema.parse(rawReq) as ImeVoiceTranscribeRequest;
    const { audio, mimeType } = validateAudioPayload({
      audioBase64: req.audioBase64,
      mimeType: req.mimeType,
      maxBytes: this.maxAudioBytes,
      skipHeaderMagicCheck: opts?.skipHeaderMagicCheck,
    });
    const provider = this.requireConfiguredProvider();
    const asrRes = await provider.transcribe({
      audio,
      mimeType,
      locale: req.locale,
      signal: opts?.signal,
    });
    return ImeVoiceTranscribeResponseSchema.parse({
      transcript: asrRes.transcript,
      ...(req.polish ? { polishedText: cleanSpokenTranscript(asrRes.transcript) } : {}),
      ...(asrRes.durationMs !== undefined ? { durationMs: Math.max(0, Math.round(asrRes.durationMs)) } : {}),
    });
  }
}
