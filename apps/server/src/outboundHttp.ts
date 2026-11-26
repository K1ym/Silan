import * as NodeModule from "node:module";
import * as NodeNet from "node:net";

import { isPrivateNetworkHost } from "@t3tools/shared/hostClassification";
import type * as Undici from "undici";

// undici is external to the CLI bundle; Node single-executables can load it from disk only with require.
const requireUndici = NodeModule.createRequire(import.meta.url);

/** Node 26 bundles h2-capable undici 8; Node 22/24 and Electron stay on HTTP/1.1 with 6/7. */
export const builtinFetchUsesHttp2 = (bundledUndiciVersion: string | undefined) =>
  Number.parseInt(bundledUndiciVersion ?? "", 10) >= 8;

const parseSupportedProxyUrl = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  const parsed = URL.parse(trimmed);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return undefined;
  }
  return trimmed;
};

interface OutboundEnvProxyConfig {
  readonly httpProxy: string | undefined;
  readonly httpsProxy: string | undefined;
  readonly noProxy: string | undefined;
}

export function resolveOutboundEnvProxyConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): OutboundEnvProxyConfig {
  return {
    httpProxy: parseSupportedProxyUrl(env.http_proxy ?? env.HTTP_PROXY),
    httpsProxy: parseSupportedProxyUrl(env.https_proxy ?? env.HTTPS_PROXY),
    noProxy: env.no_proxy ?? env.NO_PROXY,
  };
}

export function shouldBypassProxyForOrigin(origin: string | URL | undefined): boolean {
  const url =
    origin instanceof URL ? origin : typeof origin === "string" ? URL.parse(origin) : null;
  return url !== null && isPrivateNetworkHost(url.hostname);
}

const hasConfiguredProxy = (config: OutboundEnvProxyConfig): boolean =>
  config.httpProxy !== undefined || config.httpsProxy !== undefined;

function createPrivateNetworkBypassDispatcher(
  undici: typeof Undici,
  direct: Undici.Dispatcher,
  proxied: Undici.Dispatcher,
): Undici.Dispatcher {
  // undici.EnvHttpProxyAgent's NO_PROXY parser does not match CIDR blocks (10.0.0.0/8, 100.64.0.0/10),
  // so loopback, LAN, EasyTier, and Tailscale traffic must bypass the proxy here.
  class PrivateNetworkBypassDispatcher extends undici.Dispatcher {
    override dispatch(
      options: Undici.Dispatcher.DispatchOptions,
      handler: Undici.Dispatcher.DispatchHandler,
    ): boolean {
      const origin =
        typeof options.origin === "string" || options.origin instanceof URL
          ? options.origin
          : undefined;
      return shouldBypassProxyForOrigin(origin)
        ? direct.dispatch(options, handler)
        : proxied.dispatch(options, handler);
    }

    override close(): Promise<void>;
    override close(callback: () => void): void;
    override close(callback?: () => void): Promise<void> | void {
      const promise = Promise.all([direct.close(), proxied.close()]).then(() => undefined);
      if (callback) {
        void promise.then(() => callback());
        return;
      }
      return promise;
    }

    override destroy(): Promise<void>;
    override destroy(err: Error | null): Promise<void>;
    override destroy(callback: () => void): void;
    override destroy(err: Error | null, callback: () => void): void;
    override destroy(
      errOrCallback?: Error | null | (() => void),
      callback?: () => void,
    ): Promise<void> | void {
      const err = typeof errOrCallback === "function" ? null : (errOrCallback ?? null);
      const done = typeof errOrCallback === "function" ? errOrCallback : callback;
      const promise = Promise.all([direct.destroy(err), proxied.destroy(err)]).then(
        () => undefined,
      );
      if (done) {
        void promise.then(() => done());
        return;
      }
      return promise;
    }
  }

  return new PrivateNetworkBypassDispatcher();
}

/** Preserves the EnvHttpProxyAgent installed by --use-env-proxy / NODE_USE_ENV_PROXY and adds private-network bypass. */
export function installHttp1FetchDispatcher(
  env: Readonly<Record<string, string | undefined>> = process.env,
): void {
  const undici = requireUndici("undici") as typeof Undici;
  // Node's agent comes from its internal undici copy, so `instanceof` against the npm class is false.
  const currentName = undici.getGlobalDispatcher().constructor.name;
  const hadEnvProxy =
    currentName === "EnvHttpProxyAgent" || currentName === "PrivateNetworkBypassDispatcher";
  const proxyConfig = resolveOutboundEnvProxyConfig(env);
  const directAgent = new undici.Agent({ allowH2: false });

  if (!hasConfiguredProxy(proxyConfig) && !hadEnvProxy) {
    undici.setGlobalDispatcher(directAgent);
    return;
  }

  const proxyAgent = new undici.EnvHttpProxyAgent({
    ...(proxyConfig.httpProxy !== undefined ? { httpProxy: proxyConfig.httpProxy } : {}),
    ...(proxyConfig.httpsProxy !== undefined ? { httpsProxy: proxyConfig.httpsProxy } : {}),
    ...(proxyConfig.noProxy !== undefined ? { noProxy: proxyConfig.noProxy } : {}),
    allowH2: false,
    // ProxyAgent's connector forces h2 and ignores allowH2; replace it for HTTPS proxies.
    clientFactory: (origin) => new undici.Pool(origin, { allowH2: false }),
  });
  undici.setGlobalDispatcher(createPrivateNetworkBypassDispatcher(undici, directAgent, proxyAgent));
}

/**
 * Configures global fetch for HTTP/1.1 on undici 8+ (avoids https://github.com/nodejs/undici/issues/5936)
 * and enables HTTP/HTTPS proxy routing with local/LAN/EasyTier/Tailscale bypass whenever proxy env vars are set.
 */
export function keepOutboundFetchOnHttp1(
  env: Readonly<Record<string, string | undefined>> = process.env,
): void {
  if (
    builtinFetchUsesHttp2(process.versions.undici) ||
    hasConfiguredProxy(resolveOutboundEnvProxyConfig(env))
  ) {
    installHttp1FetchDispatcher(env);
  }
}

// @types/node does not declare setTypeOfService yet.
type TypeOfServiceSocket = {
  setTypeOfService?: (this: NodeNet.Socket, typeOfService: number) => NodeNet.Socket;
};

// Bundled undici calls this from a socket callback without catching. On macOS,
// EINVAL after a peer reset must not exit the server over an optional QoS hint.
export function ignoreMacosTypeOfServiceEinval(
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Runs before ACP dispatch without loading the Effect graph.
  platform = process.platform,
  socketPrototype: TypeOfServiceSocket = NodeNet.Socket.prototype as TypeOfServiceSocket,
): void {
  if (platform !== "darwin") return;
  const setTypeOfService = socketPrototype.setTypeOfService;
  if (typeof setTypeOfService !== "function") return;
  socketPrototype.setTypeOfService = function (...args) {
    try {
      return setTypeOfService.apply(this, args);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EINVAL") return this;
      throw error;
    }
  };
}

/**
 * Node's 250 ms Happy Eyeballs attempt timeout abandons a working-but-slow IPv4
 * connect when IPv6 is advertised but unroutable, which broke the ACP registry
 * fetch. A larger `--network-family-autoselection-attempt-timeout` still wins.
 */
export function extendConnectionAttemptTimeout(): void {
  NodeNet.setDefaultAutoSelectFamilyAttemptTimeout(
    Math.max(NodeNet.getDefaultAutoSelectFamilyAttemptTimeout(), 1_000),
  );
}
