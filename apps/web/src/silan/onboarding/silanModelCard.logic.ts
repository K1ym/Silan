import {
  ProviderDriverKind,
  SILAN_FIRST_OUTPUT_TIMEOUT_DEFAULT_SECONDS,
  SILAN_FIRST_OUTPUT_TIMEOUT_MAX_SECONDS,
  SILAN_FIRST_OUTPUT_TIMEOUT_MIN_SECONDS,
  SilanModelSettingsWrite,
  silanRunWallClockBudgetMs,
  type ServerSettings,
  type SilanModelProtocol,
  type SilanReasoningEffort,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

export type SilanModelPresetId = "openai" | "anthropic" | "openrouter" | "ollama" | "custom";

export interface SilanModelPreset {
  readonly id: SilanModelPresetId;
  readonly label: string;
  readonly translatedLabel?: boolean;
  readonly baseUrl: string;
  readonly suggestedModel: string;
  readonly driverKind: ProviderDriverKind | null;
}

export const SILAN_MODEL_PRESETS: ReadonlyArray<SilanModelPreset> = [
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    suggestedModel: "gpt-5.4",
    driverKind: ProviderDriverKind.make("openai"),
  },
  {
    id: "anthropic",
    label: "Anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    suggestedModel: "claude-sonnet-4-6",
    driverKind: ProviderDriverKind.make("anthropic"),
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    suggestedModel: "openai/gpt-5.4",
    driverKind: ProviderDriverKind.make("openrouter"),
  },
  {
    id: "ollama",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- upstream product name
    label: "Ollama",
    baseUrl: "http://localhost:11434/v1",
    suggestedModel: "qwen3:8b",
    driverKind: ProviderDriverKind.make("ollama"),
  },
  {
    id: "custom",
    label: msg("Custom"),
    translatedLabel: true,
    baseUrl: "",
    suggestedModel: "",
    driverKind: null,
  },
];

export interface SilanModelDraft {
  readonly preset: SilanModelPresetId;
  readonly protocol: SilanModelProtocol;
  readonly baseUrl: string;
  readonly model: string;
  readonly keyDraft: string;
  readonly clearKey: boolean;
  readonly contextWindow: string;
  readonly maxOutput: string;
  readonly effort: SilanReasoningEffort | "default";
  readonly firstOutputTimeoutSeconds: number;
}

export type SilanModelValidationError =
  | "invalidBaseUrl"
  | "missingModel"
  | "missingApiKey"
  | "invalidTokenLimits"
  | "invalidTimeout";

export type SilanModelDraftResolution =
  | { readonly kind: "empty" }
  | { readonly kind: "invalid"; readonly error: SilanModelValidationError }
  | { readonly kind: "valid"; readonly value: SilanModelSettingsWrite };

const decodeModelWrite = Schema.decodeUnknownOption(SilanModelSettingsWrite);

function normalizeBaseUrlForMatch(url: string): string {
  return url.trim().replace(/\/+$/, "").toLowerCase();
}

export function detectSilanModelPreset(baseUrl: string): SilanModelPresetId {
  const normalized = normalizeBaseUrlForMatch(baseUrl);
  for (const preset of SILAN_MODEL_PRESETS) {
    if (preset.id === "custom") continue;
    if (normalizeBaseUrlForMatch(preset.baseUrl) === normalized) {
      return preset.id;
    }
  }
  return "custom";
}

export function requiresSilanApiKey(baseUrl: string): boolean {
  const matched = detectSilanModelPreset(baseUrl);
  return matched === "openai" || matched === "anthropic" || matched === "openrouter";
}

export function createInitialSilanModelDraft(saved: ServerSettings["silanModel"]): SilanModelDraft {
  const defaultPreset = SILAN_MODEL_PRESETS[0]!;
  const baseUrl = saved?.baseUrl ?? defaultPreset.baseUrl;
  return {
    preset: saved === null ? "openai" : detectSilanModelPreset(baseUrl),
    protocol: saved?.protocol ?? "chatCompletions",
    baseUrl,
    model: saved?.model ?? "",
    keyDraft: "",
    clearKey: false,
    contextWindow: saved?.contextWindowTokens?.toString() ?? "",
    maxOutput: saved?.maxOutputTokens?.toString() ?? "",
    effort: saved?.reasoningEffort ?? "default",
    firstOutputTimeoutSeconds:
      saved?.firstOutputTimeoutSeconds ?? SILAN_FIRST_OUTPUT_TIMEOUT_DEFAULT_SECONDS,
  };
}

export function applySilanModelPreset(
  draft: SilanModelDraft,
  presetId: SilanModelPresetId,
): SilanModelDraft {
  const preset = SILAN_MODEL_PRESETS.find((candidate) => candidate.id === presetId);
  if (!preset) return draft;
  const previousPreset = SILAN_MODEL_PRESETS.find((candidate) => candidate.id === draft.preset);
  const modelWasSuggested =
    draft.model.trim() === "" ||
    (previousPreset !== undefined &&
      previousPreset.suggestedModel !== "" &&
      draft.model.trim() === previousPreset.suggestedModel);
  return {
    ...draft,
    preset: presetId,
    baseUrl: presetId === "custom" ? draft.baseUrl : preset.baseUrl,
    protocol: presetId === "openai" || presetId === "custom" ? draft.protocol : "chatCompletions",
    ...(modelWasSuggested ? { model: preset.suggestedModel } : {}),
  };
}

function isValidHttpBaseUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function parseOptionalPositiveInt(raw: string, min: number): number | "empty" | "invalid" {
  const trimmed = raw.trim();
  if (trimmed === "") return "empty";
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < min) return "invalid";
  return parsed;
}

/**
 * Validates the model draft. In onboarding, leaving a blank unconfigured form untouched
 * resolves to `{ kind: "empty" }` so "Done" can still act as an exit door without trapping
 * users who do not have an API key yet.
 */
export function resolveSilanModelDraft(
  draft: SilanModelDraft,
  options: {
    readonly savedModel: ServerSettings["silanModel"];
    readonly allowEmptyExit: boolean;
  },
): SilanModelDraftResolution {
  const baseUrl = draft.baseUrl.trim();
  const model = draft.model.trim();
  const key = draft.keyDraft.trim();
  const matchedPresetId = detectSilanModelPreset(baseUrl);
  const matchedPreset = SILAN_MODEL_PRESETS.find((candidate) => candidate.id === matchedPresetId);

  if (options.allowEmptyExit && options.savedModel === null && key === "") {
    if (baseUrl === "" && model === "") {
      return { kind: "empty" };
    }
    if (
      matchedPreset !== undefined &&
      requiresSilanApiKey(baseUrl) &&
      (model === "" || model === matchedPreset.suggestedModel)
    ) {
      return { kind: "empty" };
    }
  }

  if (!isValidHttpBaseUrl(baseUrl)) {
    return { kind: "invalid", error: "invalidBaseUrl" };
  }
  if (model === "") {
    return { kind: "invalid", error: "missingModel" };
  }

  const hasStoredKey =
    options.savedModel !== null && options.savedModel.apiKey !== "" && !draft.clearKey;
  if (requiresSilanApiKey(baseUrl) && key === "" && !hasStoredKey) {
    return { kind: "invalid", error: "missingApiKey" };
  }

  const contextWindow = parseOptionalPositiveInt(draft.contextWindow, 4);
  const maxOutput = parseOptionalPositiveInt(draft.maxOutput, 1);
  if (contextWindow === "invalid" || maxOutput === "invalid") {
    return { kind: "invalid", error: "invalidTokenLimits" };
  }

  const timeout = draft.firstOutputTimeoutSeconds;
  if (
    !Number.isInteger(timeout) ||
    timeout < SILAN_FIRST_OUTPUT_TIMEOUT_MIN_SECONDS ||
    timeout > SILAN_FIRST_OUTPUT_TIMEOUT_MAX_SECONDS
  ) {
    return { kind: "invalid", error: "invalidTimeout" };
  }

  const decoded = decodeModelWrite({
    protocol: draft.protocol,
    baseUrl,
    model,
    ...(contextWindow === "empty" ? {} : { contextWindowTokens: contextWindow }),
    ...(maxOutput === "empty" ? {} : { maxOutputTokens: maxOutput }),
    ...(draft.protocol === "responses" && draft.effort !== "default"
      ? { reasoningEffort: draft.effort }
      : {}),
    ...(timeout === SILAN_FIRST_OUTPUT_TIMEOUT_DEFAULT_SECONDS
      ? {}
      : { firstOutputTimeoutSeconds: timeout }),
    ...(draft.clearKey ? { apiKey: null } : key ? { apiKey: key } : {}),
  });

  if (Option.isNone(decoded)) {
    return { kind: "invalid", error: "invalidBaseUrl" };
  }

  return { kind: "valid", value: decoded.value };
}

export interface SilanModelSummaryDisplay {
  readonly driverKind: ProviderDriverKind | null;
  readonly providerLabel: string;
  readonly model: string;
}

export function formatSilanModelSummary(
  draft: Pick<SilanModelDraft, "preset" | "baseUrl" | "model">,
  resolve: MessageResolver,
): SilanModelSummaryDisplay | null {
  const model = draft.model.trim();
  if (!model) return null;
  const matchedId =
    draft.preset === "custom" ? detectSilanModelPreset(draft.baseUrl) : draft.preset;
  const preset = SILAN_MODEL_PRESETS.find((candidate) => candidate.id === matchedId);
  if (preset && preset.id !== "custom") {
    return {
      driverKind: preset.driverKind,
      providerLabel: preset.label,
      model,
    };
  }
  let hostLabel = resolve(msg("Custom"));
  try {
    const host = new URL(draft.baseUrl.trim()).host;
    if (host) hostLabel = host;
  } catch {
    // Keep "Custom" when custom URL is incomplete.
  }
  return {
    driverKind: null,
    providerLabel: hostLabel,
    model,
  };
}

export function formatModelTestSeconds(durationMs: number): string {
  const seconds = Math.max(0.1, durationMs / 1_000);
  return seconds >= 10 ? String(Math.round(seconds)) : seconds.toFixed(1);
}

/** Strips any echoed secret key from error text before rendering in UI. */
export function sanitizeModelTestError(rawError: string, apiKey: string): string {
  const trimmedKey = apiKey.trim();
  const redacted = trimmedKey.length >= 4 ? rawError.replaceAll(trimmedKey, "••••") : rawError;
  return redacted.trim();
}

export function silanRunBudgetMinutes(firstOutputTimeoutSeconds: number): number {
  return Math.round(silanRunWallClockBudgetMs(firstOutputTimeoutSeconds) / 60_000);
}
