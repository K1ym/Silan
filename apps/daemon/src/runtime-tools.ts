import type { ModelGatewayConfig } from "../../../packages/contracts/src/index.ts";
import {
  assertStaticPrefixCacheSafe,
  type TurnToolDefinition,
} from "../../../packages/ports/src/model/index.ts";
import {
  getPatternOnlySecretScanner,
  OutputRedactor,
  scrubSecretPatterns,
  type PreSendSecretScanner,
} from "../../../packages/secrets/src/index.ts";
import { isUnrestrictedHuman } from "./route-helpers.ts";
import type { DaemonRouterDeps } from "./routes.ts";
import { collectBuiltinProviderIds } from "./store-settings.ts";
import type { DaemonAuthContext } from "./types.ts";

export { getPatternOnlySecretScanner, scrubSecretPatterns };

/**
 * Selects the caller-scoped pre-send secret scanner:
 * - Unrestricted human callers get `deps.scanner` (patterns + active vault secrets).
 * - Non-human / space-scoped callers get the shared pattern-only scanner (zero vault oracle).
 */
export function getScannerForAuth(
  deps: Pick<DaemonRouterDeps, "scanner">,
  auth: DaemonAuthContext,
): PreSendSecretScanner {
  return isUnrestrictedHuman(auth) ? deps.scanner : getPatternOnlySecretScanner();
}

/** Static Silan OS prompt prefix — strictly free of volatile timestamps to preserve prompt caching. */
export const STATIC_SILAN_SYSTEM_PREFIX = [
  "You are Silan, a local-first personal Agent OS governing context and execution.",
  "Follow verified Living Synthesis constraints, honor human-stated rules and negations verbatim, and cite memory evidence quotes.",
  "Never echo raw credentials or secrets. Surface invalidated assumptions when counter-evidence triggers a deliberation flip.",
].join("\n");

assertStaticPrefixCacheSafe(STATIC_SILAN_SYSTEM_PREFIX);

export const SILAN_TURN_TOOLS: readonly TurnToolDefinition[] = [
  {
    name: "get_situation",
    description: "Read compact zero-LLM SituationFrame for the active Space.",
    parameters: { type: "object", properties: { spaceId: { type: "string" } }, required: ["spaceId"] },
    tier: "core",
    priority: 100,
  },
  {
    name: "memory_search",
    description: "Search L2 white-box memory within the active Space.",
    parameters: {
      type: "object",
      properties: { query: { type: "string" }, limit: { type: "integer" } },
      required: ["query"],
    },
    tier: "core",
    priority: 90,
  },
  {
    name: "open_memory",
    description: "Open a single memory entry and its verbatim evidenceQuote.",
    parameters: { type: "object", properties: { memoryId: { type: "string" } }, required: ["memoryId"] },
    tier: "core",
    priority: 80,
  },
  {
    name: "read_mounted_file",
    description: "Read a whitelisted file inside the Space's mounted plain folders via PathGuard.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    tier: "heavy",
    priority: 70,
  },
  {
    name: "write_mounted_file",
    description: "Write a file via Ring-0 2PC with encrypted pre-image capture and 1-click undo.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" }, requireApproval: { type: "boolean" } },
      required: ["path", "content"],
    },
    tier: "heavy",
    priority: 65,
    requiresFileWrite: true,
  },
  {
    name: "undo_file_effect",
    description: "Conflict-safe undo of a confirmed local file write (preserves external human edits).",
    parameters: { type: "object", properties: { effectId: { type: "string" } }, required: ["effectId"] },
    tier: "heavy",
    priority: 60,
    requiresFileWrite: true,
  },
  {
    name: "revise_living_synthesis",
    description: "Submit line-hash guarded incremental revision to the 6-section Living Synthesis.",
    parameters: {
      type: "object",
      properties: { expectedBaseRevision: { type: "integer" }, operations: { type: "array" } },
      required: ["operations"],
    },
    tier: "heavy",
    priority: 55,
  },
  {
    name: "retrieve_structural_tensions",
    description: "Query de-nouned TensionCards for zero-keyword cross-domain analogies with silence gate.",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    tier: "heavy",
    priority: 50,
  },
];

/** Built-in provider secret lookup aliases aligned 100% with packages/ports/src/model/probe.ts. */
const PROVIDER_VAULT_ALIASES: Readonly<Record<string, readonly string[]>> = {
  openai: ["OPENAI_API_KEY", "OPENAI"],
  "openai-compatible": ["SILAN_OPENAI_API_KEY", "OPENAI_API_KEY", "OPENAI-COMPATIBLE"],
  anthropic: ["ANTHROPIC_API_KEY", "ANTHROPIC"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GEMINI", "GOOGLE"],
  openrouter: ["OPENROUTER_API_KEY", "OPENROUTER"],
  deepseek: ["DEEPSEEK_API_KEY", "DEEPSEEK"],
  xai: ["XAI_API_KEY", "XAI"],
  groq: ["GROQ_API_KEY", "GROQ"],
  mistral: ["MISTRAL_API_KEY", "MISTRAL"],
};

const PROVIDER_ENV_VARS: Readonly<Record<string, readonly string[]>> = {
  openai: ["OPENAI_API_KEY"],
  "openai-compatible": ["SILAN_OPENAI_API_KEY", "OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  xai: ["XAI_API_KEY"],
  groq: ["GROQ_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
};

const SAFE_PROVIDER_SLUG_RX = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export function findConfiguredCustomGateway(
  deps: DaemonRouterDeps,
  provider: string | undefined,
): ModelGatewayConfig | undefined {
  const clean = provider?.trim().toLowerCase();
  if (!clean || collectBuiltinProviderIds(deps.modelPort).has(clean)) return undefined;
  return deps
    .getRuntimeModelSettings()
    .customGateways.find((g) => g.providerId.toLowerCase() === clean);
}

export function canCallProviderModel(
  deps: DaemonRouterDeps,
  provider: string | undefined,
  modelId: string | undefined,
  apiKey: string | undefined,
): boolean {
  if (!provider || !modelId) return false;
  const customGw = findConfiguredCustomGateway(deps, provider);
  if (customGw) {
    if (!customGw.enabled) return false;
    return customGw.secretName === null || Boolean(apiKey);
  }
  return Boolean(deps.hasInjectedModels || apiKey);
}

function readEnvValue(varName: string): string | undefined {
  const direct = process.env[varName];
  if (direct && direct.trim().length > 0) return direct.trim();
  const upper = varName.toUpperCase();
  if (upper !== varName) {
    const upperVal = process.env[upper];
    if (upperVal && upperVal.trim().length > 0) return upperVal.trim();
  }
  return undefined;
}

export async function resolveProviderApiKey(
  deps: DaemonRouterDeps,
  provider: string,
  spaceId: string | null,
  auth: DaemonAuthContext,
): Promise<string | undefined> {
  const cleanProvider = provider.trim();
  if (!cleanProvider) return undefined;
  const allowGlobal = auth.isHuman === true;
  const unrestricted = isUnrestrictedHuman(auth);

  // 1. Custom gateway isolation: ONLY look up that gateway's configured secretName (NEVER leak OPENAI_API_KEY!).
  const customGw = findConfiguredCustomGateway(deps, cleanProvider);
  if (customGw) {
    if (!customGw.enabled || !customGw.secretName) return undefined;
    try {
      const resolved = await deps.vault.resolveSecretValue({
        name: customGw.secretName,
        callerSpaceId: spaceId,
        allowGlobal,
        caseInsensitive: true,
      });
      if (resolved.value) return resolved.value;
    } catch {
      // Not stored in vault; fall back to env only for unrestricted human
    }
    return unrestricted ? readEnvValue(customGw.secretName) : undefined;
  }

  // 2. Built-in provider aliases OR <UPPER_PROVIDER>_API_KEY ONLY when registered in deps.modelPort.
  const lower = cleanProvider.toLowerCase();
  let vaultCandidates = PROVIDER_VAULT_ALIASES[lower];
  let envCandidates = PROVIDER_ENV_VARS[lower];
  if (!vaultCandidates) {
    if (!SAFE_PROVIDER_SLUG_RX.test(cleanProvider) || !deps.modelPort.hasRegisteredProvider(cleanProvider)) {
      return undefined;
    }
    const derivedKeyName = `${cleanProvider.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`;
    vaultCandidates = [derivedKeyName];
    envCandidates = [derivedKeyName];
  }

  // Pass 1: Caller space secrets (exact before case-insensitive) always win over global secrets across aliases.
  if (spaceId !== null) {
    for (const name of vaultCandidates) {
      try {
        const resolved = await deps.vault.resolveSecretValue({
          name,
          callerSpaceId: spaceId,
          allowGlobal: false,
          caseInsensitive: true,
        });
        if (resolved.value) return resolved.value;
      } catch {
        // Try next alias in caller space
      }
    }
  }

  // Pass 2: Global vault secrets (human callers only).
  if (allowGlobal) {
    for (const name of vaultCandidates) {
      try {
        const resolved = await deps.vault.resolveSecretValue({
          name,
          callerSpaceId: null,
          allowGlobal: true,
          caseInsensitive: true,
        });
        if (resolved.value) return resolved.value;
      } catch {
        // Try next global alias
      }
    }
  }

  // Pass 3: Environment fallback strictly for unrestricted human callers.
  if (unrestricted && envCandidates) {
    for (const envName of envCandidates) {
      const envVal = readEnvValue(envName);
      if (envVal) return envVal;
    }
  }
  return undefined;
}

/**
 * Builds a scope-isolated per-turn OutputRedactor that covers the caller's authorized redaction
 * scope PLUS any active provider API key resolved for this turn, without exposing other spaces' secrets.
 */
export function buildTurnRedactor(
  baseRedactor: OutputRedactor,
  apiKey?: string,
): { pushText: (delta: string) => string; flushText: () => string; pushThinking: (delta: string) => string; flushThinking: () => string; redactText: (s: string) => string; redactUnknown: <T>(v: T) => T; clear: () => void } {
  const keyRedactor = apiKey && apiKey.length >= 4 ? new OutputRedactor() : null;
  if (keyRedactor && apiKey) keyRedactor.register("provider_api_key", apiKey);

  const redactBoth = (s: string): string => {
    let out = baseRedactor.size() > 0 ? baseRedactor.redactText(s) : s;
    if (keyRedactor) out = keyRedactor.redactText(out);
    return out;
  };

  const makeStream = () => {
    let bufBase = "";
    let bufKey = "";
    return {
      push(chunk: string): string {
        if (!chunk) return "";
        let mid = chunk;
        if (baseRedactor.size() > 0) {
          bufBase += chunk;
          const r1 = baseRedactor.redactSafeStreamingPrefix(bufBase);
          bufBase = r1.remainder;
          mid = r1.emitted;
        }
        if (!mid) return "";
        if (keyRedactor) {
          bufKey += mid;
          const r2 = keyRedactor.redactSafeStreamingPrefix(bufKey);
          bufKey = r2.remainder;
          return r2.emitted;
        }
        return mid;
      },
      flush(): string {
        let mid = "";
        if (bufBase) {
          mid = baseRedactor.size() > 0 ? baseRedactor.redactText(bufBase) : bufBase;
          bufBase = "";
        }
        if (keyRedactor) {
          const all = bufKey + mid;
          bufKey = "";
          return all ? keyRedactor.redactText(all) : "";
        }
        return mid;
      },
    };
  };

  const textStream = makeStream();
  const thinkingStream = makeStream();
  return {
    pushText: textStream.push,
    flushText: textStream.flush,
    pushThinking: thinkingStream.push,
    flushThinking: thinkingStream.flush,
    redactText: redactBoth,
    redactUnknown<T>(v: T): T {
      let out = baseRedactor.size() > 0 ? baseRedactor.redactUnknown(v) : v;
      if (keyRedactor) out = keyRedactor.redactUnknown(out);
      return out;
    },
    clear() {
      keyRedactor?.clear();
    },
  };
}

export function formatSseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
