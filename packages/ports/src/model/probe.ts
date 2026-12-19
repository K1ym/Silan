import type {
  ModelProbeOverview,
  ProviderCredentialSource,
  ProviderProbeStatus,
} from "../../../contracts/src/v03-sovereignty.ts";
import { ModelProbeOverviewSchema } from "../../../contracts/src/v03-sovereignty.ts";
import type { CredentialVault, OutputRedactor } from "../../../secrets/src/index.ts";
import { mapModelErrorToPlainInfo } from "./error-mapping.ts";
import type { ModelPort } from "./model-port.ts";

export interface ProviderProbeDescriptor {
  readonly provider: string;
  readonly envVars: readonly string[];
  readonly vaultNames: readonly string[];
  readonly allowKeyless?: boolean;
}

export const DEFAULT_PROVIDER_PROBE_DESCRIPTORS: readonly ProviderProbeDescriptor[] = [
  {
    provider: "openai",
    envVars: ["OPENAI_API_KEY"],
    vaultNames: ["openai_api_key", "OPENAI_API_KEY", "openai"],
  },
  {
    provider: "openai-compatible",
    envVars: ["SILAN_OPENAI_API_KEY"],
    vaultNames: ["silan_openai_api_key", "SILAN_OPENAI_API_KEY", "openai-compatible"],
  },
  {
    provider: "anthropic",
    envVars: ["ANTHROPIC_API_KEY"],
    vaultNames: ["anthropic_api_key", "ANTHROPIC_API_KEY", "anthropic"],
  },
  {
    provider: "google",
    envVars: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    vaultNames: ["gemini_api_key", "google_api_key", "GEMINI_API_KEY", "GOOGLE_API_KEY", "google", "gemini"],
  },
  {
    provider: "openrouter",
    envVars: ["OPENROUTER_API_KEY"],
    vaultNames: ["openrouter_api_key", "OPENROUTER_API_KEY", "openrouter"],
  },
  {
    provider: "deepseek",
    envVars: ["DEEPSEEK_API_KEY"],
    vaultNames: ["deepseek_api_key", "DEEPSEEK_API_KEY", "deepseek"],
  },
  {
    provider: "xai",
    envVars: ["XAI_API_KEY"],
    vaultNames: ["xai_api_key", "XAI_API_KEY", "xai"],
  },
  {
    provider: "groq",
    envVars: ["GROQ_API_KEY"],
    vaultNames: ["groq_api_key", "GROQ_API_KEY", "groq"],
  },
  {
    provider: "mistral",
    envVars: ["MISTRAL_API_KEY"],
    vaultNames: ["mistral_api_key", "MISTRAL_API_KEY", "mistral"],
  },
];

export interface ProbeConfiguredProvidersOptions {
  /** Environment dictionary to inspect (defaults to process.env). Values are NEVER returned. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Optional CredentialVault; inspects metadata ONLY unless checkReachability is explicitly requested. */
  vault?: Pick<CredentialVault, "listMetadata" | "resolveSecretValue">;
  /** Space scope for vault metadata lookup (null = global only). */
  spaceId?: string | null;
  includeGlobalVault?: boolean;
  /** Optional custom provider descriptors appended/merged with defaults. */
  descriptors?: readonly ProviderProbeDescriptor[];
  /** Optional live reachability check via injected ModelPort + caller-specified modelIds (zero hardcoded model names). */
  checkReachability?: boolean;
  modelPort?: Pick<ModelPort, "probeModel">;
  /** Map of provider -> user-chosen modelId to test when checkReachability is true. */
  probeModels?: Readonly<Record<string, string>>;
  reachabilityTimeoutMs?: number;
  redactor?: OutputRedactor;
  locale?: "zh" | "en";
  nowMs?: () => number;
}

function classifySource(hasEnv: boolean, hasVault: boolean, allowKeyless = false): ProviderCredentialSource {
  if (hasEnv && hasVault) return "env_and_vault";
  if (hasEnv) return "env";
  if (hasVault) return "vault";
  if (allowKeyless) return "keyless";
  return "none";
}

function isNonEmptyEnvValue(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Probes configured model providers from environment variables and CredentialVault metadata.
 * Strict zero-plaintext invariant: ONLY returns boolean presence + redacted source names,
 * NEVER echoes raw API keys or credential values.
 */
export async function probeConfiguredProviders(
  opts: ProbeConfiguredProvidersOptions = {},
): Promise<ModelProbeOverview> {
  const env = opts.env ?? process.env;
  const descriptors = opts.descriptors ?? DEFAULT_PROVIDER_PROBE_DESCRIPTORS;
  const nowMs = opts.nowMs ?? (() => Date.now());
  const spaceId = opts.spaceId ?? null;
  const includeGlobal = opts.includeGlobalVault ?? true;

  // Read strictly zero-plaintext metadata from CredentialVault (never secret values unless live reachability check).
  const vaultEntries = opts.vault
    ? opts.vault.listMetadata({ spaceId, includeGlobal, includeRevoked: false })
    : [];
  const vaultNamesLowerToCanonical = new Map<string, string>();
  for (const entry of vaultEntries) {
    if (!entry.revoked) {
      vaultNamesLowerToCanonical.set(entry.name.toLowerCase(), entry.name);
    }
  }

  const providers: ProviderProbeStatus[] = [];

  for (const desc of descriptors) {
    const envVarsPresent: string[] = [];
    for (const varName of desc.envVars) {
      if (isNonEmptyEnvValue(env[varName])) {
        envVarsPresent.push(varName);
      }
    }

    const vaultSecretNames: string[] = [];
    for (const candidateName of desc.vaultNames) {
      const matched = vaultNamesLowerToCanonical.get(candidateName.toLowerCase());
      if (matched && !vaultSecretNames.includes(matched)) {
        vaultSecretNames.push(matched);
      }
    }

    const hasEnv = envVarsPresent.length > 0;
    const hasVault = vaultSecretNames.length > 0;
    const allowKeyless = desc.allowKeyless === true;
    const configured = hasEnv || hasVault || allowKeyless;
    const source = classifySource(hasEnv, hasVault, allowKeyless);

    const status: ProviderProbeStatus = {
      provider: desc.provider,
      configured,
      source,
      envVarsPresent,
      vaultSecretNames,
    };

    const probeModelId = (opts.probeModels?.[desc.provider] ?? opts.probeModels?.[desc.provider.toLowerCase()])?.trim();
    if (opts.checkReachability && configured && opts.modelPort && probeModelId) {
      // Resolve key strictly inside ephemeral local variable for the probe call; never store or return it.
      let ephemeralKey: string | undefined;
      if (hasVault && opts.vault) {
        try {
          const resolved = await opts.vault.resolveSecretValue({
            name: vaultSecretNames[0],
            callerSpaceId: spaceId,
            allowGlobal: includeGlobal,
          });
          ephemeralKey = resolved.value;
        } catch {
          // Fall back to env var if vault resolution is unavailable
        }
      }
      if (!ephemeralKey && hasEnv) {
        ephemeralKey = env[envVarsPresent[0]]?.trim();
      }

      const probe = await opts.modelPort.probeModel({
        provider: desc.provider,
        modelId: probeModelId,
        apiKey: ephemeralKey,
        timeoutMs: opts.reachabilityTimeoutMs ?? 5_000,
      });
      // Immediately clear local reference
      ephemeralKey = undefined;

      status.reachable = probe.ok;
      status.latencyMs = Math.max(0, Math.round(probe.latencyMs));
      if (!probe.ok) {
        const mapped = mapModelErrorToPlainInfo(new Error(probe.error ?? "probe failed"), {
          provider: desc.provider,
          redactor: opts.redactor,
          locale: opts.locale,
        });
        status.errorCategory = mapped.category;
        status.plainMessage = mapped.plainMessage;
      }
    }

    providers.push(status);
  }

  const configuredProviders = providers.filter((p) => p.configured).map((p) => p.provider);
  return ModelProbeOverviewSchema.parse({
    probedAtMs: nowMs(),
    anyConfigured: configuredProviders.length > 0,
    configuredProviders,
    providers,
  });
}
