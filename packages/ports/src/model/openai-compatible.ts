import type { Api, Model, Provider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createProvider, type MutableModels } from "@earendil-works/pi-ai/models";
import type { GatewayModelCost, GatewayModelEntry } from "../../../contracts/src/index.ts";

export const DEFAULT_OPENAI_COMPATIBLE_PROVIDER = "openai-compatible";

export interface OpenAiCompatibleConfig {
  /** Logical provider id registered into pi-ai Models (default: "openai-compatible"). */
  providerId?: string;
  /** Display name for diagnostics/UI. */
  name?: string;
  /** OpenAI-compatible gateway URL (e.g. https://gateway.example.com or https://gateway.example.com/v1). */
  baseUrl: string;
  /** Optional default API key used when caller does not pass apiKey per turn (never logged). */
  apiKey?: string;
  /** Optional static model ids to pre-register; unknown ids can also be resolved dynamically. */
  modelIds?: readonly string[];
  /** Optional rich model definitions (contextWindow, maxTokens, reasoning, cost) to pre-register. */
  models?: readonly GatewayModelEntry[];
  /** Optional default context window (tokens) for dynamically synthesized models. */
  defaultContextWindow?: number;
  /** Optional default max output tokens for dynamically synthesized models. */
  defaultMaxTokens?: number;
  /** Optional extra HTTP headers forwarded to the gateway. */
  headers?: Record<string, string>;
  /** When true, NEVER fall back to ambient process.env OPENAI_API_KEY / SILAN_OPENAI_API_KEY. */
  isolateAuth?: boolean;
  /** When true alongside isolateAuth, permits keyless local servers (e.g. local Ollama with secretName: null). */
  allowKeyless?: boolean;
}

/**
 * Normalizes an OpenAI-compatible base URL: enforces http/https, strips trailing slashes,
 * and appends `/v1` when the caller supplied a bare host root.
 */
export function normalizeOpenAiCompatibleBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`InvalidOpenAiCompatibleBaseUrl: '${trimmed}' is not a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`InvalidOpenAiCompatibleBaseUrl: protocol '${parsed.protocol}' must be http: or https:`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("InvalidOpenAiCompatibleBaseUrl: embedded credentials in URL are forbidden");
  }
  parsed.hash = "";
  parsed.search = "";
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (cleanPath === "" || cleanPath === "/") {
    parsed.pathname = "/v1";
  } else {
    parsed.pathname = cleanPath;
  }
  return parsed.toString().replace(/\/+$/, "");
}

/**
 * Builds a clean pi-ai `openai-completions` Model descriptor for any model exposed by an
 * OpenAI-compatible gateway (NewAPI / OneAPI / OpenRouter / vLLM / LiteLLM, etc.).
 */
export function buildOpenAiCompatibleModel(params: {
  providerId: string;
  modelId: string;
  name?: string;
  baseUrl: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  cost?: Partial<GatewayModelCost>;
  headers?: Record<string, string>;
}): Model<"openai-completions"> {
  const modelId = params.modelId.trim();
  if (!modelId) {
    throw new Error("InvalidModelId: modelId must be non-empty");
  }
  const supportsReasoning = params.reasoning === true;
  const cost = {
    input: params.cost?.input ?? 0,
    output: params.cost?.output ?? 0,
    cacheRead: params.cost?.cacheRead ?? 0,
    cacheWrite: params.cost?.cacheWrite ?? 0,
  };
  return {
    id: modelId,
    name: params.name?.trim() || modelId,
    api: "openai-completions",
    provider: params.providerId,
    baseUrl: normalizeOpenAiCompatibleBaseUrl(params.baseUrl),
    reasoning: supportsReasoning,
    input: ["text", "image"],
    cost,
    contextWindow: Math.max(1_000, Math.floor(params.contextWindow ?? 128_000)),
    maxTokens: Math.max(16, Math.floor(params.maxTokens ?? 16_384)),
    ...(params.headers ? { headers: { ...params.headers } } : {}),
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: supportsReasoning,
      maxTokensField: "max_tokens",
    },
  };
}

export interface OpenAiCompatibleProviderHandle {
  readonly providerId: string;
  readonly baseUrl: string;
  readonly provider: Provider<"openai-completions">;
  ensureModel(modelId: string, opts?: { contextWindow?: number; maxTokens?: number }): Model<"openai-completions">;
}

/**
 * Creates a mutable OpenAI-compatible pi-ai Provider that can dynamically register model IDs
 * served by the user's configured gateway without hardcoding any model catalog.
 */
export function createOpenAiCompatibleProvider(cfg: OpenAiCompatibleConfig): OpenAiCompatibleProviderHandle {
  const providerId = (cfg.providerId ?? DEFAULT_OPENAI_COMPATIBLE_PROVIDER).trim() || DEFAULT_OPENAI_COMPATIBLE_PROVIDER;
  const baseUrl = normalizeOpenAiCompatibleBaseUrl(cfg.baseUrl);
  const catalog = new Map<string, Model<"openai-completions">>();

  const ensureModel = (
    modelId: string,
    opts?: { contextWindow?: number; maxTokens?: number },
  ): Model<"openai-completions"> => {
    const cleanId = modelId.trim();
    const existing = catalog.get(cleanId);
    if (existing) return existing;
    const created = buildOpenAiCompatibleModel({
      providerId,
      modelId: cleanId,
      baseUrl,
      contextWindow: opts?.contextWindow ?? cfg.defaultContextWindow,
      maxTokens: opts?.maxTokens ?? cfg.defaultMaxTokens,
      headers: cfg.headers,
    });
    catalog.set(cleanId, created);
    return created;
  };

  for (const m of cfg.models ?? []) {
    const cleanId = m.id.trim();
    if (!cleanId) continue;
    catalog.set(
      cleanId,
      buildOpenAiCompatibleModel({
        providerId,
        modelId: cleanId,
        name: m.name,
        baseUrl,
        contextWindow: m.contextWindow ?? cfg.defaultContextWindow,
        maxTokens: m.maxTokens ?? cfg.defaultMaxTokens,
        reasoning: m.reasoning,
        cost: m.cost,
        headers: cfg.headers,
      }),
    );
  }
  for (const id of cfg.modelIds ?? []) {
    if (id.trim()) ensureModel(id);
  }

  const baseProvider = createProvider<"openai-completions">({
    id: providerId,
    name: cfg.name ?? `OpenAI Compatible (${new URL(baseUrl).host})`,
    baseUrl,
    headers: cfg.headers,
    auth: {
      apiKey: {
        name: `${providerId} API key`,
        resolve: async ({ credential }) => {
          const overrideKey =
            credential?.type === "api_key" && typeof credential.key === "string" ? credential.key.trim() : "";
          const key = cfg.isolateAuth
            ? (overrideKey || cfg.apiKey?.trim() || (cfg.allowKeyless ? "silan-local-keyless" : ""))
            : (overrideKey ||
                cfg.apiKey?.trim() ||
                process.env.SILAN_OPENAI_API_KEY?.trim() ||
                process.env.OPENAI_API_KEY?.trim());
          return key ? { auth: { apiKey: key, baseUrl }, source: overrideKey ? "override" : "env" } : undefined;
        },
      },
    },
    models: [],
    api: openAICompletionsApi(),
  });

  const dynamicProvider: Provider<"openai-completions"> = {
    ...baseProvider,
    getModels: () => [...catalog.values()],
    getAllModels: () => [...catalog.values()],
  };

  return { providerId, baseUrl, provider: dynamicProvider, ensureModel };
}

/**
 * Registers an OpenAI-compatible provider into a MutableModels collection and returns its handle.
 */
export function registerOpenAiCompatibleProvider(
  models: MutableModels,
  cfg: OpenAiCompatibleConfig,
): OpenAiCompatibleProviderHandle {
  const handle = createOpenAiCompatibleProvider(cfg);
  models.setProvider(handle.provider as Provider<Api>);
  return handle;
}

/**
 * Resolves an ambient OpenAI-compatible base URL configuration from env if explicitly set.
 * Returns null when no custom base URL is configured (zero hardcoded endpoints).
 */
export function resolveOpenAiCompatibleEnvConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): OpenAiCompatibleConfig | null {
  const rawUrl = (env.SILAN_OPENAI_BASE_URL ?? env.OPENAI_BASE_URL ?? "").trim();
  if (!rawUrl) return null;
  const apiKey = (env.SILAN_OPENAI_API_KEY ?? env.OPENAI_API_KEY ?? "").trim() || undefined;
  const providerId = (env.SILAN_OPENAI_PROVIDER_ID ?? DEFAULT_OPENAI_COMPATIBLE_PROVIDER).trim() || DEFAULT_OPENAI_COMPATIBLE_PROVIDER;
  return {
    providerId,
    baseUrl: normalizeOpenAiCompatibleBaseUrl(rawUrl),
    ...(apiKey ? { apiKey } : {}),
  };
}
