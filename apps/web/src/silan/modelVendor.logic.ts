import { lookupSilanModelCatalog } from "@t3tools/contracts";

export type ModelVendorId =
  | "openai"
  | "anthropic"
  | "gemini"
  | "deepseek"
  | "qwen"
  | "mistral"
  | "xai"
  | "moonshot"
  | "zhipu"
  | "meta";

const MODEL_FAMILY_PATTERNS: ReadonlyArray<readonly [ModelVendorId, RegExp]> = [
  [
    "openai",
    /^(gpt(?:[-._0-9]|$)|chatgpt(?:[-._]|$)|o[134](?:[-._]|$)|codex(?:[-._]|$)|dall-e|whisper(?:[-._]|$)|tts(?:[-._]|$)|text-embedding)/,
  ],
  ["anthropic", /^claude(?:[-._0-9]|$)/],
  ["gemini", /^(gemini|gemma|imagen|veo)(?:[-._0-9]|$)/],
  ["deepseek", /^deepseek(?:[-._0-9]|$)/],
  ["qwen", /^(qwen|qwq|qvq)(?:[-._0-9]|$)/],
  ["mistral", /^(mistral|mixtral|codestral|pixtral|devstral|ministral|magistral)(?:[-._0-9]|$)/],
  ["xai", /^grok(?:[-._0-9]|$)/],
  ["moonshot", /^(kimi|moonshot)(?:[-._0-9]|$)/],
  ["zhipu", /^(glm|chatglm|codegeex)(?:[-._0-9]|$)/],
  ["meta", /^(llama|meta-llama|codellama)(?:[-._0-9]|$)/],
];

const VENDOR_NAMESPACE_MAP: Readonly<Record<string, ModelVendorId>> = {
  openai: "openai",
  anthropic: "anthropic",
  google: "gemini",
  gemini: "gemini",
  deepseek: "deepseek",
  qwen: "qwen",
  alibaba: "qwen",
  mistralai: "mistral",
  mistral: "mistral",
  xai: "xai",
  "x-ai": "xai",
  moonshot: "moonshot",
  moonshotai: "moonshot",
  kimi: "moonshot",
  zhipu: "zhipu",
  zhipuai: "zhipu",
  "z-ai": "zhipu",
  meta: "meta",
  "meta-llama": "meta",
};

function matchModelFamily(segment: string): ModelVendorId | null {
  for (const [vendor, pattern] of MODEL_FAMILY_PATTERNS) {
    if (pattern.test(segment)) return vendor;
  }
  return null;
}

/**
 * Matches a model identifier (including `vendor/model` and relay aliases such as
 * `gemini-4-hydrogen` or `devin/claude-sonnet-4-6`) to its official AI vendor brand.
 * Returns `null` when the vendor cannot be inferred so UI renders a neutral fallback icon.
 */
export function resolveModelVendor(modelId: string): ModelVendorId | null {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) return null;

  const catalogMatch = lookupSilanModelCatalog(normalized);
  if (catalogMatch !== undefined) return catalogMatch.entry.vendor;

  const segments = normalized.split("/").filter((part) => part.length > 0);
  if (segments.length === 0) return null;

  // Prefer the concrete model name segment so relay prefixes like `devin/claude-*` or
  // `openrouter/google/gemini-*` map to the underlying model's brand.
  const leaf = segments[segments.length - 1]!;
  const leafWithoutTag = leaf.split(":")[0] ?? leaf;
  const leafMatch = matchModelFamily(leafWithoutTag);
  if (leafMatch) return leafMatch;

  // Fall back to explicit vendor namespace segments (e.g. `openai/custom-ft`).
  for (let i = segments.length - 2; i >= 0; i -= 1) {
    const mapped = VENDOR_NAMESPACE_MAP[segments[i]!];
    if (mapped) return mapped;
  }

  return null;
}
