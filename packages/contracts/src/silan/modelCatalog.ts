import type { SilanModelProtocol, SilanReasoningEffort } from "../settings.ts";

export type SilanModelVendor =
  | "openai"
  | "anthropic"
  | "gemini"
  | "deepseek"
  | "qwen"
  | "xai"
  | "mistral"
  | "moonshot"
  | "zhipu"
  | "meta";

export interface SilanModelPricing {
  readonly inputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
  readonly cachedInputUsdPerMillion: number;
}

export interface SilanModelCatalogEntry {
  readonly id: string;
  readonly displayName: string;
  readonly aliases?: ReadonlyArray<string>;
  readonly prefixes?: ReadonlyArray<string>;
  readonly vendor: SilanModelVendor;
  readonly defaultProtocol: SilanModelProtocol;
  readonly contextWindowTokens: number;
  readonly expandedContextWindowTokens?: number;
  readonly maxOutputTokens: number;
  readonly supportsVision: boolean;
  readonly supportsReasoning: boolean;
  readonly supportedEfforts: ReadonlyArray<SilanReasoningEffort>;
  readonly pricing: SilanModelPricing;
}

export interface SilanModelCatalogMatch {
  readonly entry: SilanModelCatalogEntry;
  readonly matchKind: "exact" | "prefix";
  readonly contextWindowTokens: number;
}

export interface SilanModelCatalogUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number | undefined;
}

const STANDARD_EFFORTS: ReadonlyArray<SilanReasoningEffort> = ["none", "low", "medium", "high"];
const FULL_EFFORTS: ReadonlyArray<SilanReasoningEffort> = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
];
const REASONING_ONLY_EFFORTS: ReadonlyArray<SilanReasoningEffort> = ["low", "medium", "high"];
const NO_EFFORTS: ReadonlyArray<SilanReasoningEffort> = [];

const CATALOG_ENTRIES: ReadonlyArray<SilanModelCatalogEntry> = [
  // Anthropic Claude 5 & 4 & 3.7 (ordered most-specific first)
  {
    id: "claude-opus-5-5",
    displayName: "Claude Opus 5.5",
    aliases: ["opus", "opus-5.5", "claude-opus-5.5"],
    prefixes: ["claude-opus-5"],
    vendor: "anthropic",
    defaultProtocol: "anthropicMessages",
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 64_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: FULL_EFFORTS,
    pricing: {
      inputUsdPerMillion: 15,
      outputUsdPerMillion: 75,
      cachedInputUsdPerMillion: 1.5,
    },
  },
  {
    id: "claude-sonnet-5-5",
    displayName: "Claude Sonnet 5.5",
    aliases: ["sonnet", "sonnet-5.5", "claude-sonnet-5.5"],
    prefixes: ["claude-sonnet-5"],
    vendor: "anthropic",
    defaultProtocol: "anthropicMessages",
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 64_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: FULL_EFFORTS,
    pricing: {
      inputUsdPerMillion: 3,
      outputUsdPerMillion: 15,
      cachedInputUsdPerMillion: 0.3,
    },
  },
  {
    id: "claude-haiku-5-5",
    displayName: "Claude Haiku 5.5",
    aliases: ["haiku", "haiku-5.5", "claude-haiku-5.5"],
    prefixes: ["claude-haiku-5"],
    vendor: "anthropic",
    defaultProtocol: "anthropicMessages",
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 64_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: FULL_EFFORTS,
    pricing: {
      inputUsdPerMillion: 1,
      outputUsdPerMillion: 5,
      cachedInputUsdPerMillion: 0.1,
    },
  },
  {
    id: "claude-opus-4-6",
    displayName: "Claude Opus 4.6",
    aliases: [
      "opus-4.6",
      "claude-opus-4.6",
      "claude-opus-4-6-20251117",
      "claude-opus-4-7",
      "opus-4.7",
      "claude-opus-4.7",
      "claude-opus-4-8",
      "opus-4.8",
      "claude-opus-4.8",
    ],
    prefixes: [
      "claude-opus-4-8",
      "claude-opus-4.8",
      "claude-opus-4-7",
      "claude-opus-4.7",
      "claude-opus-4-6",
      "claude-opus-4.6",
    ],
    vendor: "anthropic",
    defaultProtocol: "anthropicMessages",
    contextWindowTokens: 1_000_000,
    expandedContextWindowTokens: 1_000_000,
    maxOutputTokens: 64_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: FULL_EFFORTS,
    pricing: {
      inputUsdPerMillion: 5,
      outputUsdPerMillion: 25,
      cachedInputUsdPerMillion: 0.5,
    },
  },
  {
    id: "claude-opus-4-5",
    displayName: "Claude Opus 4.5",
    aliases: ["claude-opus-4.5", "opus-4.5"],
    prefixes: ["claude-opus-4-5", "claude-opus-4.5"],
    vendor: "anthropic",
    defaultProtocol: "anthropicMessages",
    contextWindowTokens: 200_000,
    expandedContextWindowTokens: 1_000_000,
    maxOutputTokens: 64_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: FULL_EFFORTS,
    pricing: {
      inputUsdPerMillion: 5,
      outputUsdPerMillion: 25,
      cachedInputUsdPerMillion: 0.5,
    },
  },
  {
    id: "claude-opus-4-1",
    displayName: "Claude Opus 4.1",
    aliases: ["claude-opus-4.1", "claude-opus-4-0", "claude-opus-4"],
    prefixes: ["claude-opus-4"],
    vendor: "anthropic",
    defaultProtocol: "anthropicMessages",
    contextWindowTokens: 200_000,
    maxOutputTokens: 32_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: FULL_EFFORTS,
    pricing: {
      inputUsdPerMillion: 15,
      outputUsdPerMillion: 75,
      cachedInputUsdPerMillion: 1.5,
    },
  },
  {
    id: "claude-sonnet-4-6",
    displayName: "Claude Sonnet 4.6",
    aliases: ["sonnet-4.6", "claude-sonnet-4.6", "claude-sonnet-4-6-20251117"],
    prefixes: ["claude-sonnet-4-6", "claude-sonnet-4.6"],
    vendor: "anthropic",
    defaultProtocol: "anthropicMessages",
    contextWindowTokens: 200_000,
    expandedContextWindowTokens: 1_000_000,
    maxOutputTokens: 64_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: FULL_EFFORTS,
    pricing: {
      inputUsdPerMillion: 3,
      outputUsdPerMillion: 15,
      cachedInputUsdPerMillion: 0.3,
    },
  },
  {
    id: "claude-sonnet-4-5",
    displayName: "Claude Sonnet 4.5",
    aliases: ["sonnet-4.5", "claude-sonnet-4.5", "claude-sonnet-4-5-20250929"],
    prefixes: ["claude-sonnet-4-5", "claude-sonnet-4.5", "claude-sonnet-4"],
    vendor: "anthropic",
    defaultProtocol: "anthropicMessages",
    contextWindowTokens: 200_000,
    expandedContextWindowTokens: 1_000_000,
    maxOutputTokens: 64_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: FULL_EFFORTS,
    pricing: {
      inputUsdPerMillion: 3,
      outputUsdPerMillion: 15,
      cachedInputUsdPerMillion: 0.3,
    },
  },
  {
    id: "claude-haiku-4-5",
    displayName: "Claude Haiku 4.5",
    aliases: ["haiku-4.5", "claude-haiku-4.5", "claude-haiku-4-5-20251001"],
    prefixes: ["claude-haiku-4"],
    vendor: "anthropic",
    defaultProtocol: "anthropicMessages",
    contextWindowTokens: 200_000,
    maxOutputTokens: 64_000,
    supportsVision: true,
    supportsReasoning: false,
    supportedEfforts: NO_EFFORTS,
    pricing: {
      inputUsdPerMillion: 1,
      outputUsdPerMillion: 5,
      cachedInputUsdPerMillion: 0.1,
    },
  },
  {
    id: "claude-3-7-sonnet-latest",
    displayName: "Claude 3.7 Sonnet",
    aliases: ["claude-3-7-sonnet", "claude-3.7-sonnet", "claude-3-7-sonnet-20250219"],
    prefixes: ["claude-3-7-sonnet", "claude-3.7-sonnet"],
    vendor: "anthropic",
    defaultProtocol: "anthropicMessages",
    contextWindowTokens: 200_000,
    maxOutputTokens: 64_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: FULL_EFFORTS,
    pricing: {
      inputUsdPerMillion: 3,
      outputUsdPerMillion: 15,
      cachedInputUsdPerMillion: 0.3,
    },
  },

  // OpenAI GPT-6 / GPT-5 / o3 / o4-mini / GPT-4.1 / GPT-4o
  {
    id: "gpt-6.2-sol",
    displayName: "GPT-6.2 Sol",
    prefixes: ["gpt-6"],
    vendor: "openai",
    defaultProtocol: "responses",
    contextWindowTokens: 400_000,
    maxOutputTokens: 128_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: FULL_EFFORTS,
    pricing: {
      inputUsdPerMillion: 2.5,
      outputUsdPerMillion: 15,
      cachedInputUsdPerMillion: 0.25,
    },
  },
  {
    id: "gpt-5-nano",
    displayName: "GPT-5 Nano",
    prefixes: ["gpt-5-nano", "gpt-5.4-nano"],
    vendor: "openai",
    defaultProtocol: "responses",
    contextWindowTokens: 400_000,
    maxOutputTokens: 128_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: FULL_EFFORTS,
    pricing: {
      inputUsdPerMillion: 0.05,
      outputUsdPerMillion: 0.4,
      cachedInputUsdPerMillion: 0.005,
    },
  },
  {
    id: "gpt-5-mini",
    displayName: "GPT-5 Mini",
    prefixes: ["gpt-5-mini", "gpt-5.4-mini"],
    vendor: "openai",
    defaultProtocol: "responses",
    contextWindowTokens: 400_000,
    maxOutputTokens: 128_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: FULL_EFFORTS,
    pricing: {
      inputUsdPerMillion: 0.25,
      outputUsdPerMillion: 2,
      cachedInputUsdPerMillion: 0.025,
    },
  },
  {
    id: "gpt-5.4",
    displayName: "GPT-5.4",
    aliases: ["gpt-5"],
    prefixes: ["gpt-5"],
    vendor: "openai",
    defaultProtocol: "responses",
    contextWindowTokens: 400_000,
    maxOutputTokens: 128_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: FULL_EFFORTS,
    pricing: {
      inputUsdPerMillion: 1.25,
      outputUsdPerMillion: 10,
      cachedInputUsdPerMillion: 0.125,
    },
  },
  {
    id: "o4-mini",
    displayName: "o4-mini",
    prefixes: ["o4-mini", "o4"],
    vendor: "openai",
    defaultProtocol: "responses",
    contextWindowTokens: 200_000,
    maxOutputTokens: 100_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: REASONING_ONLY_EFFORTS,
    pricing: {
      inputUsdPerMillion: 1.1,
      outputUsdPerMillion: 4.4,
      cachedInputUsdPerMillion: 0.275,
    },
  },
  {
    id: "o3-mini",
    displayName: "o3-mini",
    prefixes: ["o3-mini"],
    vendor: "openai",
    defaultProtocol: "responses",
    contextWindowTokens: 200_000,
    maxOutputTokens: 100_000,
    supportsVision: false,
    supportsReasoning: true,
    supportedEfforts: REASONING_ONLY_EFFORTS,
    pricing: {
      inputUsdPerMillion: 1.1,
      outputUsdPerMillion: 4.4,
      cachedInputUsdPerMillion: 0.55,
    },
  },
  {
    id: "o3",
    displayName: "o3",
    prefixes: ["o3"],
    vendor: "openai",
    defaultProtocol: "responses",
    contextWindowTokens: 200_000,
    maxOutputTokens: 100_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: REASONING_ONLY_EFFORTS,
    pricing: {
      inputUsdPerMillion: 2,
      outputUsdPerMillion: 8,
      cachedInputUsdPerMillion: 0.5,
    },
  },
  {
    id: "gpt-4.1-nano",
    displayName: "GPT-4.1 Nano",
    prefixes: ["gpt-4.1-nano", "gpt-4-1-nano"],
    vendor: "openai",
    defaultProtocol: "responses",
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 32_768,
    supportsVision: true,
    supportsReasoning: false,
    supportedEfforts: NO_EFFORTS,
    pricing: {
      inputUsdPerMillion: 0.1,
      outputUsdPerMillion: 0.4,
      cachedInputUsdPerMillion: 0.025,
    },
  },
  {
    id: "gpt-4.1-mini",
    displayName: "GPT-4.1 Mini",
    prefixes: ["gpt-4.1-mini", "gpt-4-1-mini"],
    vendor: "openai",
    defaultProtocol: "responses",
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 32_768,
    supportsVision: true,
    supportsReasoning: false,
    supportedEfforts: NO_EFFORTS,
    pricing: {
      inputUsdPerMillion: 0.4,
      outputUsdPerMillion: 1.6,
      cachedInputUsdPerMillion: 0.1,
    },
  },
  {
    id: "gpt-4.1",
    displayName: "GPT-4.1",
    prefixes: ["gpt-4.1", "gpt-4-1"],
    vendor: "openai",
    defaultProtocol: "responses",
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 32_768,
    supportsVision: true,
    supportsReasoning: false,
    supportedEfforts: NO_EFFORTS,
    pricing: {
      inputUsdPerMillion: 2,
      outputUsdPerMillion: 8,
      cachedInputUsdPerMillion: 0.5,
    },
  },
  {
    id: "gpt-4o-mini",
    displayName: "GPT-4o Mini",
    prefixes: ["gpt-4o-mini"],
    vendor: "openai",
    defaultProtocol: "chatCompletions",
    contextWindowTokens: 128_000,
    maxOutputTokens: 16_384,
    supportsVision: true,
    supportsReasoning: false,
    supportedEfforts: NO_EFFORTS,
    pricing: {
      inputUsdPerMillion: 0.15,
      outputUsdPerMillion: 0.6,
      cachedInputUsdPerMillion: 0.075,
    },
  },
  {
    id: "gpt-4o",
    displayName: "GPT-4o",
    prefixes: ["gpt-4o", "chatgpt-4o"],
    vendor: "openai",
    defaultProtocol: "chatCompletions",
    contextWindowTokens: 128_000,
    maxOutputTokens: 16_384,
    supportsVision: true,
    supportsReasoning: false,
    supportedEfforts: NO_EFFORTS,
    pricing: {
      inputUsdPerMillion: 2.5,
      outputUsdPerMillion: 10,
      cachedInputUsdPerMillion: 1.25,
    },
  },

  // Google Gemini 4 / 3 / 2.5
  {
    id: "gemini-4-neon",
    displayName: "Gemini 4 Neon",
    prefixes: ["gemini-4"],
    vendor: "gemini",
    defaultProtocol: "chatCompletions",
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 65_536,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: STANDARD_EFFORTS,
    pricing: {
      inputUsdPerMillion: 1.25,
      outputUsdPerMillion: 10,
      cachedInputUsdPerMillion: 0.125,
    },
  },
  {
    id: "gemini-3-pro",
    displayName: "Gemini 3 Pro",
    prefixes: ["gemini-3"],
    vendor: "gemini",
    defaultProtocol: "chatCompletions",
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 65_536,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: STANDARD_EFFORTS,
    pricing: {
      inputUsdPerMillion: 1.25,
      outputUsdPerMillion: 10,
      cachedInputUsdPerMillion: 0.125,
    },
  },
  {
    id: "gemini-2.5-flash-lite",
    displayName: "Gemini 2.5 Flash Lite",
    prefixes: ["gemini-2.5-flash-lite"],
    vendor: "gemini",
    defaultProtocol: "chatCompletions",
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 65_536,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: STANDARD_EFFORTS,
    pricing: {
      inputUsdPerMillion: 0.1,
      outputUsdPerMillion: 0.4,
      cachedInputUsdPerMillion: 0.025,
    },
  },
  {
    id: "gemini-2.5-flash",
    displayName: "Gemini 2.5 Flash",
    prefixes: ["gemini-2.5-flash"],
    vendor: "gemini",
    defaultProtocol: "chatCompletions",
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 65_536,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: STANDARD_EFFORTS,
    pricing: {
      inputUsdPerMillion: 0.3,
      outputUsdPerMillion: 2.5,
      cachedInputUsdPerMillion: 0.075,
    },
  },
  {
    id: "gemini-2.5-pro",
    displayName: "Gemini 2.5 Pro",
    prefixes: ["gemini-2.5"],
    vendor: "gemini",
    defaultProtocol: "chatCompletions",
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 65_536,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: STANDARD_EFFORTS,
    pricing: {
      inputUsdPerMillion: 1.25,
      outputUsdPerMillion: 10,
      cachedInputUsdPerMillion: 0.3125,
    },
  },

  // DeepSeek
  {
    id: "deepseek-reasoner",
    displayName: "DeepSeek Reasoner",
    aliases: ["deepseek-r1"],
    prefixes: ["deepseek-reasoner", "deepseek-r1"],
    vendor: "deepseek",
    defaultProtocol: "chatCompletions",
    contextWindowTokens: 128_000,
    maxOutputTokens: 64_000,
    supportsVision: false,
    supportsReasoning: true,
    supportedEfforts: REASONING_ONLY_EFFORTS,
    pricing: {
      inputUsdPerMillion: 0.55,
      outputUsdPerMillion: 2.19,
      cachedInputUsdPerMillion: 0.14,
    },
  },
  {
    id: "deepseek-chat",
    displayName: "DeepSeek Chat",
    prefixes: ["deepseek-chat", "deepseek-v3"],
    vendor: "deepseek",
    defaultProtocol: "chatCompletions",
    contextWindowTokens: 128_000,
    maxOutputTokens: 8_192,
    supportsVision: false,
    supportsReasoning: false,
    supportedEfforts: NO_EFFORTS,
    pricing: {
      inputUsdPerMillion: 0.27,
      outputUsdPerMillion: 1.1,
      cachedInputUsdPerMillion: 0.07,
    },
  },

  // Qwen 3
  {
    id: "qwen3-vl",
    displayName: "Qwen3 VL",
    prefixes: ["qwen3-vl", "qwen-3-vl"],
    vendor: "qwen",
    defaultProtocol: "chatCompletions",
    contextWindowTokens: 128_000,
    maxOutputTokens: 32_768,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: STANDARD_EFFORTS,
    pricing: {
      inputUsdPerMillion: 0.4,
      outputUsdPerMillion: 1.6,
      cachedInputUsdPerMillion: 0.1,
    },
  },
  {
    id: "qwen3",
    displayName: "Qwen3",
    prefixes: ["qwen3", "qwen-3"],
    vendor: "qwen",
    defaultProtocol: "chatCompletions",
    contextWindowTokens: 128_000,
    maxOutputTokens: 32_768,
    supportsVision: false,
    supportsReasoning: true,
    supportedEfforts: STANDARD_EFFORTS,
    pricing: {
      inputUsdPerMillion: 0.4,
      outputUsdPerMillion: 1.6,
      cachedInputUsdPerMillion: 0.1,
    },
  },

  // xAI Grok 4 / 3
  {
    id: "grok-4",
    displayName: "Grok 4",
    prefixes: ["grok-4"],
    vendor: "xai",
    defaultProtocol: "chatCompletions",
    contextWindowTokens: 256_000,
    maxOutputTokens: 64_000,
    supportsVision: true,
    supportsReasoning: true,
    supportedEfforts: STANDARD_EFFORTS,
    pricing: {
      inputUsdPerMillion: 3,
      outputUsdPerMillion: 15,
      cachedInputUsdPerMillion: 0.75,
    },
  },
  {
    id: "grok-3-mini",
    displayName: "Grok 3 Mini",
    prefixes: ["grok-3-mini"],
    vendor: "xai",
    defaultProtocol: "chatCompletions",
    contextWindowTokens: 128_000,
    maxOutputTokens: 32_768,
    supportsVision: false,
    supportsReasoning: true,
    supportedEfforts: REASONING_ONLY_EFFORTS,
    pricing: {
      inputUsdPerMillion: 0.3,
      outputUsdPerMillion: 0.5,
      cachedInputUsdPerMillion: 0.075,
    },
  },
  {
    id: "grok-3",
    displayName: "Grok 3",
    prefixes: ["grok-3"],
    vendor: "xai",
    defaultProtocol: "chatCompletions",
    contextWindowTokens: 128_000,
    maxOutputTokens: 32_768,
    supportsVision: false,
    supportsReasoning: false,
    supportedEfforts: NO_EFFORTS,
    pricing: {
      inputUsdPerMillion: 3,
      outputUsdPerMillion: 15,
      cachedInputUsdPerMillion: 0.75,
    },
  },
];

export const SILAN_MODEL_CATALOG = {
  version: "1.0.0",
  updatedAt: "2026-12-07",
  entries: CATALOG_ENTRIES,
} as const;

const CONTEXT_SUFFIX_PATTERN = /(?:\[(1m|200k)\]|:(1m|200k))$/i;

function parseCatalogCandidates(model: string): {
  readonly candidates: ReadonlyArray<string>;
  readonly contextOption: "1m" | "200k" | undefined;
} {
  const lowered = model.trim().toLowerCase();
  if (!lowered) return { candidates: [], contextOption: undefined };
  const suffixMatch = CONTEXT_SUFFIX_PATTERN.exec(lowered);
  const rawOption = (suffixMatch?.[1] ?? suffixMatch?.[2])?.toLowerCase();
  const contextOption = rawOption === "1m" || rawOption === "200k" ? rawOption : undefined;
  const base = suffixMatch ? lowered.slice(0, suffixMatch.index) : lowered;
  const candidates: string[] = [];
  const push = (value: string) => {
    if (value.length > 0 && !candidates.includes(value)) candidates.push(value);
  };
  push(base);
  const slashIndex = base.lastIndexOf("/");
  if (slashIndex >= 0 && slashIndex < base.length - 1) {
    push(base.slice(slashIndex + 1));
  }
  const latest = candidates[candidates.length - 1];
  if (latest) {
    const colonIndex = latest.indexOf(":");
    if (colonIndex > 0) push(latest.slice(0, colonIndex));
  }
  return { candidates, contextOption };
}

function matchesCatalogPrefix(candidate: string, prefix: string): boolean {
  if (candidate === prefix) return true;
  if (!candidate.startsWith(prefix)) return false;
  const boundary = candidate[prefix.length];
  return (
    boundary === "-" || boundary === "." || boundary === "_" || boundary === ":" || boundary === "["
  );
}

function resolveCatalogContextWindow(
  entry: SilanModelCatalogEntry,
  contextOption: "1m" | "200k" | undefined,
): number {
  if (contextOption === "1m" && entry.expandedContextWindowTokens !== undefined) {
    return entry.expandedContextWindowTokens;
  }
  if (contextOption === "200k" && entry.expandedContextWindowTokens !== undefined) {
    return 200_000;
  }
  return entry.contextWindowTokens;
}

const EXACT_INDEX = new Map<string, SilanModelCatalogEntry>();
for (const entry of CATALOG_ENTRIES) {
  EXACT_INDEX.set(entry.id.toLowerCase(), entry);
  for (const alias of entry.aliases ?? []) {
    const key = alias.toLowerCase();
    if (!EXACT_INDEX.has(key)) EXACT_INDEX.set(key, entry);
  }
}

export function lookupSilanModelCatalog(model: string): SilanModelCatalogMatch | undefined {
  const { candidates, contextOption } = parseCatalogCandidates(model);
  if (candidates.length === 0) return undefined;

  for (const candidate of candidates) {
    const exact = EXACT_INDEX.get(candidate);
    if (exact !== undefined) {
      return {
        entry: exact,
        matchKind: "exact",
        contextWindowTokens: resolveCatalogContextWindow(exact, contextOption),
      };
    }
  }

  for (const candidate of candidates) {
    for (const entry of CATALOG_ENTRIES) {
      for (const prefix of entry.prefixes ?? []) {
        if (matchesCatalogPrefix(candidate, prefix)) {
          return {
            entry,
            matchKind: "prefix",
            contextWindowTokens: resolveCatalogContextWindow(entry, contextOption),
          };
        }
      }
    }
  }

  return undefined;
}

export function estimateSilanModelCostUsd(
  model: string,
  usage: SilanModelCatalogUsage,
): number | undefined {
  const matched = lookupSilanModelCatalog(model);
  if (matched === undefined) return undefined;
  const { pricing } = matched.entry;
  const inputTokens = Math.max(0, usage.inputTokens);
  const outputTokens = Math.max(0, usage.outputTokens);
  const cachedInputTokens = Math.min(inputTokens, Math.max(0, usage.cachedInputTokens ?? 0));
  const uncachedInputTokens = Math.max(0, inputTokens - cachedInputTokens);
  const rawCost =
    (uncachedInputTokens * pricing.inputUsdPerMillion +
      cachedInputTokens * pricing.cachedInputUsdPerMillion +
      outputTokens * pricing.outputUsdPerMillion) /
    1_000_000;
  return Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : undefined;
}

export function listSilanCatalogModelsByVendor(
  vendor: SilanModelVendor,
): ReadonlyArray<{ readonly id: string; readonly name: string }> {
  return SILAN_MODEL_CATALOG.entries
    .filter((entry) => entry.vendor === vendor)
    .map((entry) => ({ id: entry.id, name: entry.displayName }));
}
