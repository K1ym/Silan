import {
  assertStaticPrefixCacheSafe,
  type TurnToolDefinition,
} from "../../../packages/ports/src/model/index.ts";
import { OutputRedactor } from "../../../packages/secrets/src/index.ts";
import type { DaemonRouterDeps } from "./routes.ts";
import type { DaemonAuthContext } from "./types.ts";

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
  },
  {
    name: "undo_file_effect",
    description: "Conflict-safe undo of a confirmed local file write (preserves external human edits).",
    parameters: { type: "object", properties: { effectId: { type: "string" } }, required: ["effectId"] },
    tier: "heavy",
    priority: 60,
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

/** Explicit allowlist of supported provider secret names (never derived dynamically from untrusted input). */
const PROVIDER_SECRET_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {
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

export async function resolveProviderApiKey(
  deps: DaemonRouterDeps,
  provider: string,
  spaceId: string | null,
  auth: DaemonAuthContext,
): Promise<string | undefined> {
  const candidates = PROVIDER_SECRET_ALLOWLIST[provider.toLowerCase()];
  if (!candidates) return undefined;
  const allowGlobal = auth.isHuman === true;
  for (const name of candidates) {
    try {
      const resolved = await deps.vault.resolveSecretValue({
        name,
        callerSpaceId: spaceId,
        allowGlobal,
      });
      if (resolved.value) return resolved.value;
    } catch {
      // Not stored in vault; check env next
    }
    if (allowGlobal) {
      const envVal = process.env[name];
      if (envVal && envVal.trim().length > 0) return envVal.trim();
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
