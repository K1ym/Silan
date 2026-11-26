import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

const PROXY_PROBE_URLS = [
  "https://github.com",
  "https://api.openai.com",
  "https://relay.silan.io",
] as const;

const PROXY_RESOLVE_TIMEOUT = "2 seconds";

const DEFAULT_NO_PROXY_ENTRIES = [
  "localhost",
  "127.0.0.1",
  "::1",
  ".localhost",
  ".local",
  ".ts.net",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "100.64.0.0/10",
  "169.254.0.0/16",
] as const;

class SystemProxyResolutionError extends Schema.TaggedError<SystemProxyResolutionError>()(
  "SystemProxyResolutionError",
  {
    probeUrl: Schema.String,
    cause: Schema.Defect(),
  },
) {}

interface ParsedSystemProxy {
  readonly url: string | null;
  readonly unsupportedDirective?: string;
}

const normalizeProxyCandidate = (scheme: "http" | "https", authority: string): string | null => {
  const trimmed = authority.trim();
  if (trimmed.length === 0) return null;
  const candidate = `${scheme}://${trimmed}`;
  const parsed = URL.parse(candidate);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return null;
  }
  return parsed.origin;
};

/**
 * Parses a Chromium / PAC `session.resolveProxy()` string such as
 * `"PROXY 127.0.0.1:7890; DIRECT"` or `"SOCKS5 127.0.0.1:7891; PROXY 127.0.0.1:7890"`.
 * Undici's `EnvHttpProxyAgent` only supports HTTP/HTTPS proxies, so SOCKS directives are skipped.
 */
export function parseElectronProxyResolution(raw: string): ParsedSystemProxy {
  let unsupportedDirective: string | undefined;
  for (const segment of raw.split(";")) {
    const trimmed = segment.trim();
    if (trimmed.length === 0) continue;
    const match = /^([A-Za-z0-9]+)(?:\s+(.+))?$/.exec(trimmed);
    if (!match) continue;
    const directive = match[1]!.toUpperCase();
    const target = match[2]?.trim() ?? "";
    if (directive === "DIRECT") {
      return unsupportedDirective ? { url: null, unsupportedDirective } : { url: null };
    }
    if (directive === "PROXY" || directive === "HTTP") {
      const normalized = normalizeProxyCandidate("http", target);
      if (normalized) return { url: normalized };
      continue;
    }
    if (directive === "HTTPS") {
      const normalized = normalizeProxyCandidate("https", target);
      if (normalized) return { url: normalized };
      continue;
    }
    if (
      (directive === "SOCKS" || directive === "SOCKS4" || directive === "SOCKS5") &&
      unsupportedDirective === undefined
    ) {
      unsupportedDirective = trimmed;
    }
  }
  return unsupportedDirective ? { url: null, unsupportedDirective } : { url: null };
}

function mergeNoProxy(existing: string | undefined): string {
  const seen = new Set<string>();
  const entries: Array<string> = [];
  const push = (entry: string) => {
    const trimmed = entry.trim();
    if (trimmed.length === 0) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    entries.push(trimmed);
  };
  if (existing) {
    for (const part of existing.split(/[,\s]+/)) {
      push(part);
    }
  }
  for (const entry of DEFAULT_NO_PROXY_ENTRIES) {
    push(entry);
  }
  return entries.join(",");
}

const firstNonEmptyEnv = (
  env: Readonly<Record<string, string | undefined>>,
  names: ReadonlyArray<string>,
): string | undefined => {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value && value.length > 0) return value;
  }
  return undefined;
};

function hasExplicitProxyEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  return (
    firstNonEmptyEnv(env, ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) !== undefined
  );
}

export function isLoopbackProxyUrl(proxyUrl: string): boolean {
  const parsed = URL.parse(proxyUrl);
  return parsed !== null && isLocalLoopbackHost(parsed.hostname);
}

export function buildProxyEnvPatch(input: {
  readonly existingEnv: Readonly<Record<string, string | undefined>>;
  readonly resolvedProxyUrl: string | null;
}): Record<string, string> {
  const existingNoProxy = firstNonEmptyEnv(input.existingEnv, ["NO_PROXY", "no_proxy"]);
  const mergedNoProxy = mergeNoProxy(existingNoProxy);
  const nodeUseEnvProxy = input.existingEnv.NODE_USE_ENV_PROXY?.trim();

  if (hasExplicitProxyEnv(input.existingEnv)) {
    return {
      NO_PROXY: mergedNoProxy,
      no_proxy: mergedNoProxy,
      ...(nodeUseEnvProxy ? {} : { NODE_USE_ENV_PROXY: "1" }),
    };
  }
  if (input.resolvedProxyUrl === null) {
    return {};
  }
  return {
    HTTP_PROXY: input.resolvedProxyUrl,
    HTTPS_PROXY: input.resolvedProxyUrl,
    http_proxy: input.resolvedProxyUrl,
    https_proxy: input.resolvedProxyUrl,
    NO_PROXY: mergedNoProxy,
    no_proxy: mergedNoProxy,
    ...(nodeUseEnvProxy ? {} : { NODE_USE_ENV_PROXY: "1" }),
  };
}

export class DesktopSystemProxy extends Context.Service<
  DesktopSystemProxy,
  {
    readonly resolveEnvPatch: (
      existingEnv: Readonly<Record<string, string | undefined>>,
    ) => Effect.Effect<Readonly<Record<string, string>>>;
  }
>()("@t3tools/desktop/backend/DesktopSystemProxy") {}

const make = (resolveProxy: (url: string) => Promise<string>) =>
  DesktopSystemProxy.of({
    resolveEnvPatch: Effect.fn("desktop.systemProxy.resolveEnvPatch")(function* (existingEnv) {
      if (hasExplicitProxyEnv(existingEnv)) {
        return buildProxyEnvPatch({ existingEnv, resolvedProxyUrl: null });
      }
      let firstUnsupported: string | undefined;
      for (const probeUrl of PROXY_PROBE_URLS) {
        const raw = yield* Effect.tryPromise({
          try: () => resolveProxy(probeUrl),
          catch: (cause) => new SystemProxyResolutionError({ probeUrl, cause }),
        }).pipe(
          Effect.timeout(PROXY_RESOLVE_TIMEOUT),
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to resolve system proxy from Electron session.", {
              probeUrl,
              cause,
            }).pipe(Effect.as("")),
          ),
        );
        if (!raw) continue;
        const parsed = parseElectronProxyResolution(raw);
        if (parsed.url !== null) {
          yield* Effect.logInfo("Inherited system HTTP proxy for desktop backend.", {
            proxyOrigin: parsed.url,
            probeUrl,
          });
          return buildProxyEnvPatch({ existingEnv, resolvedProxyUrl: parsed.url });
        }
        if (parsed.unsupportedDirective && firstUnsupported === undefined) {
          firstUnsupported = parsed.unsupportedDirective;
        }
      }
      if (firstUnsupported !== undefined) {
        yield* Effect.logWarning(
          "System proxy resolved only to an unsupported SOCKS directive; backend will connect directly unless HTTP_PROXY/HTTPS_PROXY is set.",
          { directive: firstUnsupported },
        );
      }
      return {};
    }),
  });

export const layer = (resolveProxy: (url: string) => Promise<string>) =>
  Layer.succeed(DesktopSystemProxy, make(resolveProxy));

export const layerTest = (resolveProxy: (url: string) => Promise<string> = async () => "DIRECT") =>
  layer(resolveProxy);
