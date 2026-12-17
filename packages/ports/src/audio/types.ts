import type { SupportedAudioMimeType } from "../../../contracts/src/v03-sovereignty.ts";

export const DEFAULT_MAX_AUDIO_BYTES = 25 * 1024 * 1024; // 25 MB

export class AsrUnconfiguredError extends Error {
  readonly code = "asr_unconfigured" as const;

  constructor(
    message = "No ASR provider is configured. Configure a local or cloud speech-to-text provider before transcribing audio.",
  ) {
    super(message);
    this.name = "AsrUnconfiguredError";
  }
}

export class AudioValidationError extends Error {
  readonly code:
    | "unsupported_mime_type"
    | "audio_empty"
    | "audio_too_large"
    | "invalid_audio_header"
    | "invalid_base64";

  constructor(
    code:
      | "unsupported_mime_type"
      | "audio_empty"
      | "audio_too_large"
      | "invalid_audio_header"
      | "invalid_base64",
    message: string,
  ) {
    super(message);
    this.name = "AudioValidationError";
    this.code = code;
  }
}

export interface AsrTranscriptionRequest {
  readonly audio: Buffer;
  readonly mimeType: SupportedAudioMimeType;
  readonly locale?: string;
  readonly signal?: AbortSignal;
}

export interface AsrTranscriptionResult {
  readonly transcript: string;
  readonly durationMs?: number;
  readonly language?: string;
}

export interface AsrProvider {
  readonly name: string;
  isConfigured(): boolean;
  transcribe(req: AsrTranscriptionRequest): Promise<AsrTranscriptionResult>;
}

export interface AudioMemoInput {
  readonly audio?: Buffer | Uint8Array;
  readonly audioBase64?: string;
  readonly mimeType: string;
  readonly locale?: string;
  readonly maxBytes?: number;
  readonly skipHeaderMagicCheck?: boolean;
  readonly signal?: AbortSignal;
}
