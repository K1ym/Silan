import type http from "node:http";
import net from "node:net";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);
function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase());
}

export interface FetchApp {
  fetch(request: Request): Response | Promise<Response>;
}

export interface CanonicalOriginOptions {
  bindHost: string;
  localPort?: number;
  trustedProxies?: boolean | readonly string[];
  publicOrigin?: string;
  allowedOrigins?: readonly string[];
}

export interface NormalizedOriginConfig {
  trustedProxies?: boolean | readonly string[];
  publicOrigin?: string;
  allowedOrigins?: readonly string[];
}

const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const HOST_HEADER_RX = /^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$/;
const STRICT_ORIGIN_RX = /^https?:\/\/[^/\s?#]+$/i;
const NON_CANONICAL_PATH_RX = /(?:\/\/|\\|%2e|%2f|%5c|%00|\/\.\.?(?:\/|$))/i;
const REQUEST_REMOTE_ADDR = new WeakMap<Request, string>();

export function getRequestRemoteAddress(req: Request): string | undefined {
  return REQUEST_REMOTE_ADDR.get(req);
}

/**
 * Normalizes IPv4-mapped IPv6 addresses (e.g. `::ffff:127.0.0.1` or `::ffff:7f00:1`) to plain IPv4.
 */
export function stripIpv6MappedPrefix(addr: string | undefined): string {
  if (!addr) return "";
  const clean = addr.trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (!clean) return "";
  if (clean === "0:0:0:0:0:0:0:1") return "::1";
  if (clean.startsWith("::ffff:")) {
    const rest = clean.slice(7);
    if (net.isIPv4(rest)) return rest;
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1], 16);
      const lo = Number.parseInt(hexMatch[2], 16);
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }
  }
  return clean;
}

export function parseStrictOrigin(raw: string | undefined): string | null {
  if (!raw || raw !== raw.trim()) return null;
  if (raw.toLowerCase() === "null") return null;
  if (!STRICT_ORIGIN_RX.test(raw)) return null;
  try {
    const u = new URL(raw);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username !== "" || u.password !== "") {
      return null;
    }
    return u.origin;
  } catch {
    return null;
  }
}

export function extractOriginFromReferer(referer: string | undefined): string | undefined {
  if (!referer) return undefined;
  try {
    const u = new URL(referer);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username !== "" || u.password !== "") {
      return undefined;
    }
    return u.origin;
  } catch {
    return undefined;
  }
}

function normalizeConfiguredOrigin(raw: string, label: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  const parsed = parseStrictOrigin(trimmed);
  if (!parsed) {
    throw new Error(`InvalidOriginConfig: ${label} must be a valid http(s) origin without path/query/credentials`);
  }
  return parsed;
}

export function normalizeOriginConfig(opts: NormalizedOriginConfig): NormalizedOriginConfig {
  const publicOrigin = opts.publicOrigin ? normalizeConfiguredOrigin(opts.publicOrigin, "publicOrigin") : undefined;
  const allowedOrigins =
    opts.allowedOrigins && opts.allowedOrigins.length > 0
      ? Array.from(new Set(opts.allowedOrigins.map((o) => normalizeConfiguredOrigin(o, "allowedOrigins"))))
      : undefined;
  const trustedProxies = Array.isArray(opts.trustedProxies)
    ? opts.trustedProxies.map((p) => stripIpv6MappedPrefix(p)).filter((p) => p.length > 0)
    : opts.trustedProxies;
  return {
    ...(trustedProxies !== undefined ? { trustedProxies } : {}),
    ...(publicOrigin ? { publicOrigin } : {}),
    ...(allowedOrigins ? { allowedOrigins } : {}),
  };
}

export function isOriginAllowed(
  origin: string | undefined,
  canonicalOrigin: string,
  allowedOrigins?: readonly string[],
): boolean {
  const parsedOrigin = parseStrictOrigin(origin);
  if (!parsedOrigin) return false;
  const parsedCanonical = parseStrictOrigin(canonicalOrigin);
  if (parsedCanonical && parsedOrigin === parsedCanonical) return true;
  if (allowedOrigins) {
    for (const candidate of allowedOrigins) {
      const parsedAllowed = parseStrictOrigin(candidate.trim().replace(/\/+$/, ""));
      if (parsedAllowed && parsedOrigin === parsedAllowed) return true;
    }
  }
  return false;
}

function isPrivateOrLanIp(bareHost: string): boolean {
  const stripped = stripIpv6MappedPrefix(bareHost);
  if (net.isIPv4(stripped)) {
    const [a, b] = stripped.split(".").map(Number);
    return (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && (b & 0xc0) === 64) ||
      a === 127
    );
  }
  if (net.isIPv6(stripped)) {
    if (stripped.includes("%")) return false;
    return stripped === "::1" || /^f[cd][0-9a-f]{2}:/i.test(stripped);
  }
  return false;
}

function isLocalOrTailscaleHost(bareHost: string): boolean {
  if (!bareHost || bareHost.startsWith(".") || bareHost.endsWith(".") || bareHost.includes("..")) return false;
  return (bareHost.endsWith(".ts.net") && bareHost.length > 7) || (bareHost.endsWith(".local") && bareHost.length > 6);
}

function readSingleHeader(
  raw: string | string[] | undefined,
): { present: false } | { present: true; valid: false } | { present: true; valid: true; value: string } {
  if (raw === undefined) return { present: false };
  if (Array.isArray(raw) || typeof raw !== "string") return { present: true, valid: false };
  if (raw.includes(",") || /[\x00-\x1f\x7f]/.test(raw)) return { present: true, valid: false };
  const value = raw.trim();
  if (!value) return { present: true, valid: false };
  return { present: true, valid: true, value };
}

function collectConfiguredOrigins(publicOrigin?: string, allowedOrigins?: readonly string[]): Set<string> {
  const out = new Set<string>();
  if (publicOrigin) {
    const p = parseStrictOrigin(publicOrigin.trim().replace(/\/+$/, ""));
    if (p) out.add(p);
  }
  if (allowedOrigins) {
    for (const o of allowedOrigins) {
      const p = parseStrictOrigin(o.trim().replace(/\/+$/, ""));
      if (p) out.add(p);
    }
  }
  return out;
}

export function resolveCanonicalOrigin(
  req: { headers: http.IncomingHttpHeaders; socket?: { remoteAddress?: string; localPort?: number } | null },
  opts: CanonicalOriginOptions,
): string {
  const effectivePort = opts.localPort ?? req.socket?.localPort;
  const safeBindHost = opts.bindHost.includes(":") && !opts.bindHost.startsWith("[") ? `[${opts.bindHost}]` : opts.bindHost;
  const fallback =
    effectivePort && effectivePort !== 80 ? `http://${safeBindHost}:${effectivePort}` : `http://${safeBindHost}`;

  const remoteAddr = stripIpv6MappedPrefix(req.socket?.remoteAddress);
  let isTrustedProxy = false;
  if (opts.trustedProxies === true) {
    isTrustedProxy = remoteAddr === "127.0.0.1" || remoteAddr === "::1";
  } else if (Array.isArray(opts.trustedProxies)) {
    isTrustedProxy =
      remoteAddr.length > 0 && opts.trustedProxies.some((p) => stripIpv6MappedPrefix(p) === remoteAddr);
  }

  let scheme: "http" | "https" = "http";
  let hasForwardedProto = false;
  let viaForwardedHost = false;
  let candidateHostRaw: string | undefined;

  if (isTrustedProxy) {
    const xfp = readSingleHeader(req.headers["x-forwarded-proto"]);
    if (xfp.present) {
      if (!xfp.valid) return fallback;
      const lower = xfp.value.toLowerCase();
      if (lower !== "http" && lower !== "https") return fallback;
      scheme = lower;
      hasForwardedProto = true;
    }
    const xfh = readSingleHeader(req.headers["x-forwarded-host"]);
    if (xfh.present) {
      if (!xfh.valid) return fallback;
      candidateHostRaw = xfh.value;
      viaForwardedHost = true;
    }
  }

  if (candidateHostRaw === undefined) {
    const hostHdr = readSingleHeader(req.headers.host);
    if (!hostHdr.present || !hostHdr.valid) return fallback;
    candidateHostRaw = hostHdr.value;
  }

  if (/\s/.test(candidateHostRaw)) return fallback;
  const match = HOST_HEADER_RX.exec(candidateHostRaw);
  if (!match) return fallback;

  const headerHost = match[1];
  const headerPort = match[2] ? Number(match[2]) : scheme === "https" ? 443 : 80;
  if (!Number.isInteger(headerPort) || headerPort < 1 || headerPort > 65535) return fallback;
  if (!isTrustedProxy && effectivePort && headerPort !== effectivePort) return fallback;

  let candidateOrigin: string;
  try {
    candidateOrigin = new URL(`${scheme}://${candidateHostRaw}`).origin;
  } catch {
    return fallback;
  }

  const bareHeaderHost = headerHost.replace(/^\[|\]$/g, "").toLowerCase();
  const bareBindHost = stripIpv6MappedPrefix(opts.bindHost).toLowerCase();
  const configuredOrigins = collectConfiguredOrigins(opts.publicOrigin, opts.allowedOrigins);

  if (isLoopbackHost(bareHeaderHost)) {
    if (isTrustedProxy && !viaForwardedHost && !hasForwardedProto && effectivePort && headerPort !== effectivePort) {
      return fallback;
    }
    if (isTrustedProxy || isLoopbackHost(bareBindHost) || bareBindHost === "0.0.0.0" || bareBindHost === "::") {
      return candidateOrigin;
    }
    return fallback;
  }

  if (!isTrustedProxy && isLoopbackHost(bareBindHost)) {
    // Prevent Host-header DNS rebinding & DPoP htu spoofing on direct loopback servers.
    return fallback;
  }

  if (!isTrustedProxy && bareBindHost !== "0.0.0.0" && bareBindHost !== "::") {
    return bareHeaderHost === bareBindHost || configuredOrigins.has(candidateOrigin) ? candidateOrigin : fallback;
  }

  // Wildcard bind (0.0.0.0 / ::) or behind trusted proxy: enforce strict anti-DNS-rebinding Host allowlist.
  if (
    configuredOrigins.has(candidateOrigin) ||
    isPrivateOrLanIp(bareHeaderHost) ||
    (bareBindHost !== "0.0.0.0" && bareBindHost !== "::" && bareHeaderHost === bareBindHost) ||
    isLocalOrTailscaleHost(bareHeaderHost)
  ) {
    return candidateOrigin;
  }

  return fallback;
}

class PayloadTooLargeError extends Error {
  constructor(limit: number) {
    super(`PayloadTooLarge: request body exceeds ${limit} bytes`);
    this.name = "PayloadTooLargeError";
  }
}

function readRequestBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > maxBytes) {
        req.pause();
        fail(new PayloadTooLargeError(maxBytes));
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
    req.on("error", (err) => fail(err));
    req.on("aborted", () => fail(new Error("RequestAborted")));
  });
}

function copyHeadersToWeb(rawHeaders: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, val] of Object.entries(rawHeaders)) {
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      for (const item of val) headers.append(key, item);
    } else {
      headers.set(key, val);
    }
  }
  return headers;
}

/**
 * Bridges Node http.IncomingMessage/ServerResponse to Hono's Web Standard app.fetch()
 * with strict body size enforcement, multi-Set-Cookie preservation, and trusted-proxy origin resolution.
 */
export function createNodeHonoHandler(params: {
  app: FetchApp;
  bindHost: string;
  maxBodyBytes?: number;
  trustedProxies?: boolean | readonly string[];
  publicOrigin?: string;
  allowedOrigins?: readonly string[];
}): (req: http.IncomingMessage, res: http.ServerResponse) => void {
  const maxBodyBytes = params.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  return (req, res) => {
    void (async () => {
      const rawUrl = req.url ?? "/";
      const rawPathOnly = rawUrl.split("?", 1)[0] ?? rawUrl;
      if (!rawUrl.startsWith("/") || NON_CANONICAL_PATH_RX.test(rawPathOnly)) {
        res.statusCode = 400;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "BadRequest: invalid or non-canonical request path" }));
        return;
      }

      const method = (req.method ?? "GET").toUpperCase();
      const hasBody = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
      const contentLengthHeader = req.headers["content-length"];
      if (hasBody && contentLengthHeader !== undefined) {
        const declared = Number(contentLengthHeader);
        if (Number.isFinite(declared) && declared > maxBodyBytes) {
          res.statusCode = 413;
          res.setHeader("connection", "close");
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: `PayloadTooLarge: limit is ${maxBodyBytes} bytes` }));
          return;
        }
      }

      const ac = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) ac.abort();
      };
      res.once("close", onClose);

      try {
        const bodyBuf = hasBody ? await readRequestBody(req, maxBodyBytes) : undefined;
        const origin = resolveCanonicalOrigin(req, {
          bindHost: params.bindHost,
          localPort: req.socket?.localPort,
          trustedProxies: params.trustedProxies,
          publicOrigin: params.publicOrigin,
          allowedOrigins: params.allowedOrigins,
        });
        const url = new URL(rawUrl, origin);
        const webReq = new Request(url, {
          method,
          headers: copyHeadersToWeb(req.headers),
          body: bodyBuf && bodyBuf.byteLength > 0 ? new Uint8Array(bodyBuf) : undefined,
          signal: ac.signal,
        });
        const remoteAddr = stripIpv6MappedPrefix(req.socket?.remoteAddress);
        if (remoteAddr) REQUEST_REMOTE_ADDR.set(webReq, remoteAddr);

        const webRes = await params.app.fetch(webReq);
        res.statusCode = webRes.status;
        webRes.headers.forEach((value, key) => {
          if (key.toLowerCase() === "set-cookie") return;
          res.setHeader(key, value);
        });
        const setCookies = webRes.headers.getSetCookie();
        if (setCookies.length > 0) {
          res.setHeader("set-cookie", setCookies);
        }

        if (method === "HEAD" || !webRes.body) {
          res.end();
          return;
        }

        const contentType = webRes.headers.get("content-type") ?? "";
        if (contentType.includes("text/event-stream")) {
          res.removeHeader("content-length");
          res.flushHeaders?.();
          const reader = webRes.body.getReader();
          const onAbortSse = () => {
            void reader.cancel().catch(() => {});
          };
          ac.signal.addEventListener("abort", onAbortSse, { once: true });
          try {
            while (true) {
              if (res.writableEnded || res.destroyed || ac.signal.aborted) break;
              const { done, value } = await reader.read();
              if (done || res.writableEnded || res.destroyed || ac.signal.aborted) break;
              if (value && value.byteLength > 0) {
                res.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
              }
            }
          } finally {
            ac.signal.removeEventListener("abort", onAbortSse);
            await reader.cancel().catch(() => {});
            if (!res.writableEnded && !res.destroyed) res.end();
          }
          return;
        }

        const outBuf = Buffer.from(await webRes.arrayBuffer());
        res.setHeader("content-length", outBuf.byteLength);
        res.end(outBuf);
      } catch (err) {
        if (res.writableEnded) return;
        if (err instanceof PayloadTooLargeError) {
          res.statusCode = 413;
          res.setHeader("connection", "close");
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: err.message }));
          return;
        }
        res.statusCode = 500;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "InternalServerError" }));
      } finally {
        res.off("close", onClose);
      }
    })();
  };
}

export const createNodeHttpBridge = createNodeHonoHandler;
