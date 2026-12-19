import net from "node:net";
import os from "node:os";
import type { Api, Model, Models, Provider } from "@earendil-works/pi-ai";
import type { MutableModels } from "@earendil-works/pi-ai/models";
import type { ModelGatewayConfig } from "../../../contracts/src/index.ts";
import { classifyIpAddress, parseIpv6Groups } from "../clipper/ssrf-guard.ts";
import {
  buildOpenAiCompatibleModel,
  createOpenAiCompatibleProvider,
  normalizeOpenAiCompatibleBaseUrl,
  resolveOpenAiCompatibleEnvConfig,
  type OpenAiCompatibleConfig,
  type OpenAiCompatibleProviderHandle,
} from "./openai-compatible.ts";

export class GatewayUrlBlockedError extends Error {
  readonly code: string;
  readonly url: string;
  readonly reason: string;

  constructor(code: string, url: string, reason: string) {
    super(`GatewayUrlBlocked(${code}): ${reason}`);
    this.name = "GatewayUrlBlockedError";
    this.code = code;
    this.url = url;
    this.reason = reason;
  }
}

const BLOCKED_METADATA_HOSTNAMES = new Set([
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

const LOOPBACK_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
]);

/**
 * Private/local IP ranges EXPLICITLY ALLOWED for local/LAN/Tailscale inference gateways
 * (e.g. new-api on 127.0.0.1:3001/v1, Ollama on 127.0.0.1:11434/v1, LAN vLLM, Tailscale CGNAT).
 * Cloud IMDS/link-local (169.254.0.0/16, fe80::/10, ::ffff:169.254.0.0/112), unspecified (0.0.0.0/8, ::),
 * multicast/broadcast (224.0.0.0/4, ff00::/8, 255.255.255.255) remain strictly BLOCKED.
 */
const ALLOWED_PRIVATE_GATEWAY_IP_REASONS = new Set([
  "ipv4_loopback_127_8",
  "ipv6_loopback",
  "ipv4_rfc1918_10_8",
  "ipv4_rfc1918_172_16_12",
  "ipv4_rfc1918_192_168_16",
  "ipv4_cgnat_100_64_10",
  "ipv4_mapped_ipv4_loopback_127_8",
  "ipv4_mapped_ipv4_rfc1918_10_8",
  "ipv4_mapped_ipv4_rfc1918_172_16_12",
  "ipv4_mapped_ipv4_rfc1918_192_168_16",
  "ipv4_mapped_ipv4_cgnat_100_64_10",
  "ipv6_ula_fc00_7",
]);

const LOOPBACK_IP_REASONS = new Set([
  "ipv4_loopback_127_8",
  "ipv6_loopback",
  "ipv4_mapped_ipv4_loopback_127_8",
]);

const BLOCKED_METADATA_IPV4 = new Set([
  "169.254.169.254", // AWS / GCP / Azure / DigitalOcean / Oracle IPv4 IMDS
  "100.100.100.200", // Alibaba Cloud ECS IMDS (within CGNAT 100.64.0.0/10)
]);

function normalizeHostLiteral(rawHost: string): string {
  return rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
}

/**
 * Normalizes IPv4-mapped IPv6 literals (both dotted `::ffff:10.0.0.79` / `0:0:0:0:0:ffff:10.0.0.79`
 * and WHATWG URL hex form `::ffff:a00:4f` / `::ffff:6464:64c8`) into canonical dotted IPv4 (`a.b.c.d`).
 */
export function extractMappedIpv4(rawHost: string): string | null {
  const host = normalizeHostLiteral(rawHost);
  if (!net.isIPv6(host)) return null;
  const g = parseIpv6Groups(host);
  if (g && g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
  }
  return null;
}

function canonicalizeIpForComparison(rawHost: string): string {
  const host = normalizeHostLiteral(rawHost).split("%")[0] ?? "";
  const mappedIpv4 = extractMappedIpv4(host);
  if (mappedIpv4) return mappedIpv4;
  if (net.isIPv6(host)) {
    const g = parseIpv6Groups(host);
    if (g) return g.map((n) => n.toString(16).padStart(4, "0")).join(":");
  }
  return host;
}

function isBlockedMetadataIp(rawHost: string): boolean {
  const effective = extractMappedIpv4(rawHost) ?? normalizeHostLiteral(rawHost);
  if (BLOCKED_METADATA_IPV4.has(effective)) return true;
  if (net.isIPv6(effective)) {
    const g = parseIpv6Groups(effective);
    // AWS EC2 IPv6 IMDS: fd00:ec2::254 (within ULA fc00::/7)
    if (
      g &&
      g[0] === 0xfd00 &&
      g[1] === 0x0ec2 &&
      g[2] === 0 &&
      g[3] === 0 &&
      g[4] === 0 &&
      g[5] === 0 &&
      g[6] === 0 &&
      g[7] === 0x0254
    ) {
      return true;
    }
  }
  return false;
}

function isLoopbackTarget(host: string): boolean {
  if (LOOPBACK_HOSTNAMES.has(host) || host.endsWith(".localhost")) return true;
  const effective = extractMappedIpv4(host) ?? host;
  if (net.isIP(effective) === 0) return false;
  const check = classifyIpAddress(effective);
  return check.blocked && check.reason !== undefined && LOOPBACK_IP_REASONS.has(check.reason);
}

function listLocalInterfaceAddresses(): Set<string> {
  const out = new Set<string>();
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    for (const entry of entries ?? []) {
      out.add(canonicalizeIpForComparison(entry.address));
    }
  }
  return out;
}

function isSelfLoopToDaemon(
  host: string,
  targetPort: number,
  daemonHost?: string,
  daemonPort?: number,
): boolean {
  if (daemonPort === undefined || daemonPort <= 0 || targetPort !== daemonPort) {
    return false;
  }
  const canonicalHost = canonicalizeIpForComparison(host);
  const canonicalDaemonHost = canonicalizeIpForComparison(daemonHost ?? "127.0.0.1");
  if (canonicalDaemonHost === "0.0.0.0" || canonicalDaemonHost === "0000:0000:0000:0000:0000:0000:0000:0000") {
    if (isLoopbackTarget(canonicalHost)) return true;
    return listLocalInterfaceAddresses().has(canonicalHost);
  }
  if (isLoopbackTarget(canonicalDaemonHost)) {
    return isLoopbackTarget(canonicalHost);
  }
  return canonicalHost === canonicalDaemonHost;
}

/**
 * Validates and normalizes a custom OpenAI-compatible gateway baseUrl.
 * Reuses `normalizeOpenAiCompatibleBaseUrl` and `classifyIpAddress` (zero hand-rolled CIDR parsers).
 */
export function validateGatewayBaseUrl(
  rawUrl: string,
  opts?: { daemonHost?: string; daemonPort?: number },
): string {
  let normalized: string;
  try {
    normalized = normalizeOpenAiCompatibleBaseUrl(rawUrl);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid gateway URL";
    const code = msg.includes("credentials")
      ? "credentials_in_url"
      : msg.includes("protocol")
        ? "disallowed_scheme"
        : "invalid_url";
    throw new GatewayUrlBlockedError(code, rawUrl, msg);
  }

  const parsed = new URL(normalized);
  const host = normalizeHostLiteral(parsed.hostname);
  if (!host) {
    throw new GatewayUrlBlockedError("empty_hostname", rawUrl, "Gateway baseUrl has an empty hostname");
  }
  if (host.includes("%")) {
    throw new GatewayUrlBlockedError("ipv6_zone_id_blocked", rawUrl, "IPv6 zone identifiers are blocked");
  }
  if (
    BLOCKED_METADATA_HOSTNAMES.has(host) ||
    host.endsWith(".metadata.google.internal") ||
    host.endsWith(".metadata.goog")
  ) {
    throw new GatewayUrlBlockedError(
      "blocked_metadata_hostname",
      rawUrl,
      `Cloud metadata hostname '${host}' is strictly blocked`,
    );
  }

  const effectiveHost = extractMappedIpv4(host) ?? host;
  if (isBlockedMetadataIp(effectiveHost)) {
    throw new GatewayUrlBlockedError(
      "blocked_metadata_ip",
      rawUrl,
      `Cloud metadata IP '${effectiveHost}' is strictly blocked`,
    );
  }

  const ipFamily = net.isIP(effectiveHost);
  if (ipFamily === 4 || ipFamily === 6) {
    const check = classifyIpAddress(effectiveHost);
    if (check.blocked && (!check.reason || !ALLOWED_PRIVATE_GATEWAY_IP_REASONS.has(check.reason))) {
      throw new GatewayUrlBlockedError(
        check.reason ?? "blocked_ip",
        rawUrl,
        `Gateway target IP '${effectiveHost}' is blocked (${check.reason ?? "disallowed_range"})`,
      );
    }
  }

  const targetPort = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  if (isSelfLoopToDaemon(effectiveHost, targetPort, opts?.daemonHost, opts?.daemonPort)) {
    throw new GatewayUrlBlockedError(
      "daemon_self_loop_blocked",
      rawUrl,
      `Gateway baseUrl cannot target the Silan Daemon's own listener (${opts?.daemonHost ?? "127.0.0.1"}:${opts?.daemonPort})`,
    );
  }

  return normalized;
}

/** Builds pi-ai `Model<"openai-completions">` descriptors for every model in a custom gateway config. */
export function buildGatewayModels(gateway: ModelGatewayConfig): Model<"openai-completions">[] {
  const baseUrl = normalizeOpenAiCompatibleBaseUrl(gateway.baseUrl);
  return gateway.models.map((entry) =>
    buildOpenAiCompatibleModel({
      providerId: gateway.providerId,
      modelId: entry.id,
      name: entry.name,
      baseUrl,
      contextWindow: entry.contextWindow,
      maxTokens: entry.maxTokens,
      reasoning: entry.reasoning,
      cost: entry.cost,
    }),
  );
}

/** Creates an auth-isolated pi-ai OpenAI-compatible provider handle for a saved custom gateway. */
export function createCustomGatewayHandle(gateway: ModelGatewayConfig): OpenAiCompatibleProviderHandle {
  return createOpenAiCompatibleProvider({
    providerId: gateway.providerId,
    name: gateway.label,
    baseUrl: gateway.baseUrl,
    models: gateway.models,
    isolateAuth: true,
    allowKeyless: gateway.secretName === null,
  });
}

function isMutableModels(models: Models): models is MutableModels {
  return (
    typeof (models as Partial<MutableModels>).setProvider === "function" &&
    typeof (models as Partial<MutableModels>).deleteProvider === "function"
  );
}

/**
 * Manages the optional env/constructor OpenAI-compatible provider alongside hot-swappable
 * named custom gateways on a `ModelPort`'s `Models` collection.
 */
export class OpenAiCompatibleGatewayRegistry {
  private readonly explicitConfig?: OpenAiCompatibleConfig;
  private baseHandle: OpenAiCompatibleProviderHandle | null = null;
  private baseAttached = false;
  private customHandles = new Map<string, OpenAiCompatibleProviderHandle>();
  private savedBuiltinProviders = new Map<string, Provider<Api>>();

  constructor(explicitConfig?: OpenAiCompatibleConfig) {
    this.explicitConfig = explicitConfig;
  }

  attachToModels(models: Models, allowEnvFallback: boolean): void {
    if (!this.baseAttached) {
      const cfg = this.explicitConfig ?? (allowEnvFallback ? resolveOpenAiCompatibleEnvConfig() : null);
      if (cfg && isMutableModels(models)) {
        this.baseHandle = createOpenAiCompatibleProvider(cfg);
        if (!this.customHandles.has(this.baseHandle.providerId)) {
          models.setProvider(this.baseHandle.provider as Provider<Api>);
        }
      }
      this.baseAttached = true;
    }
    if (isMutableModels(models)) {
      for (const handle of this.customHandles.values()) {
        models.setProvider(handle.provider as Provider<Api>);
      }
    }
  }

  syncCustomGateways(models: Models, configs: readonly ModelGatewayConfig[]): void {
    const prevIds = new Set(this.customHandles.keys());
    const nextHandles = new Map<string, OpenAiCompatibleProviderHandle>();

    for (const gw of configs) {
      if (!gw.enabled) continue;
      nextHandles.set(gw.providerId, createCustomGatewayHandle(gw));
    }

    if (isMutableModels(models)) {
      for (const oldId of prevIds) {
        if (nextHandles.has(oldId)) continue;
        if (this.baseHandle && this.baseHandle.providerId === oldId) {
          models.setProvider(this.baseHandle.provider as Provider<Api>);
        } else {
          const priorBuiltin = this.savedBuiltinProviders.get(oldId);
          if (priorBuiltin) {
            models.setProvider(priorBuiltin);
            this.savedBuiltinProviders.delete(oldId);
          } else {
            models.deleteProvider(oldId);
          }
        }
      }

      for (const [providerId, handle] of nextHandles.entries()) {
        if (!prevIds.has(providerId) && this.baseHandle?.providerId !== providerId) {
          const existing = models.getProvider(providerId);
          if (existing) {
            this.savedBuiltinProviders.set(providerId, existing);
          }
        }
        models.setProvider(handle.provider as Provider<Api>);
      }
    }

    this.customHandles = nextHandles;
  }

  listBuiltinProviders(models: Models): string[] {
    const customLower = new Set([...this.customHandles.keys()].map((id) => id.toLowerCase()));
    const builtins = new Set<string>();
    for (const p of models.getProviders()) {
      const lower = p.id.toLowerCase();
      if (!customLower.has(lower)) builtins.add(lower);
    }
    for (const id of this.savedBuiltinProviders.keys()) builtins.add(id.toLowerCase());
    if (this.baseHandle) builtins.add(this.baseHandle.providerId.toLowerCase());
    return [...builtins];
  }

  ensureModel(provider: string, modelId: string): Model<Api> | undefined {
    const custom = this.customHandles.get(provider);
    if (custom) return custom.ensureModel(modelId);
    if (this.baseHandle && this.baseHandle.providerId === provider) {
      return this.baseHandle.ensureModel(modelId);
    }
    return undefined;
  }
}
