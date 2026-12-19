import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import {
  CLIPPER_MAX_BYTES_CEILING,
  CLIPPER_MAX_REDIRECTS_CEILING,
} from "../../../contracts/src/v03-sovereignty.ts";
import { ClipperFetchError, ClipperSsrfBlockedError } from "./types.ts";
import type {
  ClipperHttpTransport,
  ClipperTransportRequest,
  ClipperTransportResponse,
  DnsLookupFn,
  ResolvedAddress,
  SafeFetchResult,
} from "./types.ts";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const ALLOWED_CONTENT_TYPE_PREFIXES = [
  "text/html",
  "application/xhtml+xml",
  "text/plain",
  "text/markdown",
];

function classifyIpv4Octets(a: number, b: number, c: number, d: number): { blocked: boolean; reason?: string } {
  if (a === 0) return { blocked: true, reason: "ipv4_unspecified_0_8" };
  if (a === 10) return { blocked: true, reason: "ipv4_rfc1918_10_8" };
  if (a === 100 && (b & 0xc0) === 64) return { blocked: true, reason: "ipv4_cgnat_100_64_10" };
  if (a === 127) return { blocked: true, reason: "ipv4_loopback_127_8" };
  if (a === 169 && b === 254) return { blocked: true, reason: "ipv4_link_local_metadata_169_254_16" };
  if (a === 172 && b >= 16 && b <= 31) return { blocked: true, reason: "ipv4_rfc1918_172_16_12" };
  if (a === 192 && b === 0 && c === 0) return { blocked: true, reason: "ipv4_ietf_192_0_0_24" };
  if (a === 192 && b === 0 && c === 2) return { blocked: true, reason: "ipv4_testnet_1" };
  if (a === 192 && b === 88 && c === 99) return { blocked: true, reason: "ipv4_6to4_relay_192_88_99_24" };
  if (a === 192 && b === 168) return { blocked: true, reason: "ipv4_rfc1918_192_168_16" };
  if (a === 198 && (b === 18 || b === 19)) return { blocked: true, reason: "ipv4_benchmarking_198_18_15" };
  if (a === 198 && b === 51 && c === 100) return { blocked: true, reason: "ipv4_testnet_2" };
  if (a === 203 && b === 0 && c === 113) return { blocked: true, reason: "ipv4_testnet_3" };
  if (a >= 224 && a <= 239) return { blocked: true, reason: "ipv4_multicast" };
  if (a >= 240 || (a === 255 && b === 255 && c === 255 && d === 255)) {
    return { blocked: true, reason: "ipv4_reserved_or_broadcast" };
  }
  return { blocked: false };
}

export function parseIpv6Groups(raw: string): number[] | null {
  let addr = raw.trim().toLowerCase();
  if (addr.startsWith("[") && addr.endsWith("]")) {
    addr = addr.slice(1, -1);
  }
  if (!addr || addr.includes("%")) return null;

  // Handle embedded dotted IPv4 suffix (e.g. ::ffff:127.0.0.1)
  const lastColon = addr.lastIndexOf(":");
  if (lastColon !== -1 && addr.includes(".")) {
    const ipv4Part = addr.slice(lastColon + 1);
    if (!net.isIPv4(ipv4Part)) return null;
    const octets = ipv4Part.split(".").map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    addr = `${addr.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonParts = addr.split("::");
  if (doubleColonParts.length > 2) return null;

  const parsePart = (p: string): number[] | null => {
    if (!p) return [];
    const segs = p.split(":");
    const out: number[] = [];
    for (const s of segs) {
      if (!/^[0-9a-f]{1,4}$/.test(s)) return null;
      out.push(Number.parseInt(s, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parsePart(doubleColonParts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parsePart(doubleColonParts[0]);
  const right = parsePart(doubleColonParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

/**
 * Classifies an IPv4 or IPv6 literal and blocks loopback, RFC1918, link-local,
 * cloud metadata, ULA, IPv4-mapped IPv6, NAT64, 6to4, Teredo, multicast, and reserved ranges.
 */
export function classifyIpAddress(rawIp: string): { blocked: boolean; reason?: string } {
  const trimmed = rawIp.trim().replace(/^\[|\]$/g, "");
  if (!trimmed) return { blocked: true, reason: "empty_ip" };
  if (trimmed.includes("%")) return { blocked: true, reason: "ipv6_zone_id_blocked" };

  if (net.isIPv4(trimmed)) {
    const [a, b, c, d] = trimmed.split(".").map(Number);
    return classifyIpv4Octets(a, b, c, d);
  }

  if (net.isIPv6(trimmed)) {
    const g = parseIpv6Groups(trimmed);
    if (!g) return { blocked: true, reason: "ipv6_unparseable" };

    const allZero = g.every((x) => x === 0);
    if (allZero) return { blocked: true, reason: "ipv6_unspecified" };
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1) {
      return { blocked: true, reason: "ipv6_loopback" };
    }

    // IPv4-mapped IPv6 ::ffff:0:0/96 (both dotted ::ffff:127.0.0.1 and hex ::ffff:7f00:1)
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
      const check = classifyIpv4Octets(g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff);
      if (check.blocked) return { blocked: true, reason: `ipv4_mapped_${check.reason}` };
      return { blocked: false };
    }

    // SIIT IPv4-translated IPv6 ::ffff:0:0:0/96
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
      const check = classifyIpv4Octets(g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff);
      if (check.blocked) return { blocked: true, reason: `ipv4_translated_${check.reason}` };
    }

    // Deprecated IPv4-compatible IPv6 ::/96
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      return { blocked: true, reason: "ipv6_ipv4_compatible_deprecated" };
    }

    // NAT64 well-known 64:ff9b::/96 & local 64:ff9b:1::/48
    if (g[0] === 0x0064 && g[1] === 0xff9b) {
      if (g[2] === 0x0001) return { blocked: true, reason: "ipv6_nat64_local" };
      if (g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
        const check = classifyIpv4Octets(g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff);
        if (check.blocked) return { blocked: true, reason: `ipv6_nat64_${check.reason}` };
      }
    }

    // 6to4 2002::/16 (embeds IPv4 in g[1], g[2])
    if (g[0] === 0x2002) {
      const check = classifyIpv4Octets(g[1] >> 8, g[1] & 0xff, g[2] >> 8, g[2] & 0xff);
      if (check.blocked) return { blocked: true, reason: `ipv6_6to4_${check.reason}` };
    }

    // Teredo 2001:0000::/32
    if (g[0] === 0x2001 && g[1] === 0x0000) return { blocked: true, reason: "ipv6_teredo_blocked" };
    // Discard 100::/64
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return { blocked: true, reason: "ipv6_discard" };
    // Documentation 2001:db8::/32
    if (g[0] === 0x2001 && g[1] === 0x0db8) return { blocked: true, reason: "ipv6_documentation" };
    // ULA fc00::/7
    if ((g[0] & 0xfe00) === 0xfc00) return { blocked: true, reason: "ipv6_ula_fc00_7" };
    // Link-Local fe80::/10
    if ((g[0] & 0xffc0) === 0xfe80) return { blocked: true, reason: "ipv6_link_local_fe80_10" };
    // Deprecated Site-Local fec0::/10
    if ((g[0] & 0xffc0) === 0xfec0) return { blocked: true, reason: "ipv6_site_local_fec0_10" };
    // Multicast ff00::/8
    if ((g[0] & 0xff00) === 0xff00) return { blocked: true, reason: "ipv6_multicast_ff00_8" };

    return { blocked: false };
  }

  return { blocked: true, reason: "invalid_ip_literal" };
}

export async function defaultDnsLookup(hostname: string): Promise<readonly ResolvedAddress[]> {
  const results = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({
    address: r.address,
    family: r.family === 6 ? 6 : 4,
  }));
}

/**
 * Validates URL scheme/userinfo/hostname, resolves DNS (if not an IP literal),
 * and rejects if ANY resolved IP belongs to a blocked range.
 * Returns the pinned safe address to prevent DNS rebinding TOCTOU races.
 */
export async function validateAndPinTargetUrl(
  rawUrl: string,
  dnsLookup: DnsLookupFn = defaultDnsLookup,
  timeoutMs?: number,
): Promise<{ url: URL; pinnedAddress: ResolvedAddress }> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ClipperSsrfBlockedError("invalid_url", rawUrl, "Target URL is malformed");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ClipperSsrfBlockedError(
      "disallowed_scheme",
      rawUrl,
      `Only http: and https: URLs are allowed (got '${url.protocol}')`,
    );
  }
  if (url.username !== "" || url.password !== "") {
    throw new ClipperSsrfBlockedError("credentials_in_url", rawUrl, "URLs with embedded credentials are blocked");
  }

  const rawHost = url.hostname.trim().toLowerCase();
  const normalizedHost = rawHost.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!normalizedHost) {
    throw new ClipperSsrfBlockedError("empty_hostname", rawUrl, "Target URL has an empty hostname");
  }

  if (
    BLOCKED_HOSTNAMES.has(normalizedHost) ||
    normalizedHost.endsWith(".localhost") ||
    normalizedHost.endsWith(".local") ||
    normalizedHost.endsWith(".internal")
  ) {
    throw new ClipperSsrfBlockedError(
      "blocked_hostname",
      rawUrl,
      `Blocked local/internal hostname '${normalizedHost}'`,
    );
  }

  const ipFamily = net.isIP(normalizedHost);
  if (ipFamily === 4 || ipFamily === 6) {
    const check = classifyIpAddress(normalizedHost);
    if (check.blocked) {
      throw new ClipperSsrfBlockedError(
        check.reason ?? "blocked_ip",
        rawUrl,
        `Blocked SSRF target IP '${normalizedHost}' (${check.reason})`,
      );
    }
    return { url, pinnedAddress: { address: normalizedHost, family: ipFamily } };
  }

  let resolved: readonly ResolvedAddress[];
  try {
    if (timeoutMs !== undefined && timeoutMs > 0) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new ClipperFetchError("request_timeout", `DNS lookup timed out after ${timeoutMs}ms`)), timeoutMs);
      });
      const lookupPromise = Promise.resolve().then(() => dnsLookup(normalizedHost));
      lookupPromise.catch(() => {});
      try {
        resolved = await Promise.race([lookupPromise, timeoutPromise]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    } else {
      resolved = await dnsLookup(normalizedHost);
    }
  } catch (err) {
    if (err instanceof ClipperFetchError) throw err;
    throw new ClipperFetchError("dns_resolution_failed", `Failed to resolve hostname '${normalizedHost}'`);
  }
  if (!resolved || resolved.length === 0) {
    throw new ClipperFetchError("dns_no_records", `Hostname '${normalizedHost}' resolved to zero IP addresses`);
  }

  // Fail closed: if ANY returned DNS address is private/loopback/metadata, block the entire host.
  for (const rec of resolved) {
    const check = classifyIpAddress(rec.address);
    if (check.blocked) {
      throw new ClipperSsrfBlockedError(
        check.reason ?? "dns_resolved_blocked_ip",
        rawUrl,
        `Hostname '${normalizedHost}' resolved to blocked IP '${rec.address}' (${check.reason})`,
      );
    }
  }

  return { url, pinnedAddress: resolved[0] };
}

/**
 * Default Node.js HTTP/HTTPS transport pinning the exact pre-validated IP address
 * via a custom `lookup` callback (immune to DNS rebinding) while preserving Host & TLS SNI.
 */
export const defaultClipperHttpTransport: ClipperHttpTransport = (
  req: ClipperTransportRequest,
): Promise<ClipperTransportResponse> => {
  return new Promise((resolve, reject) => {
    const isHttps = req.url.protocol === "https:";
    const mod = isHttps ? https : http;
    const pinnedLookup: http.RequestOptions["lookup"] = ((
      _hostname: string,
      optsOrCb: unknown,
      maybeCb?: unknown,
    ) => {
      const cb = (typeof optsOrCb === "function" ? optsOrCb : maybeCb) as (
        err: NodeJS.ErrnoException | null,
        address: string | Array<{ address: string; family: number }>,
        family?: number,
      ) => void;
      const wantsAll =
        typeof optsOrCb === "object" && optsOrCb !== null && (optsOrCb as { all?: boolean }).all === true;
      if (wantsAll) {
        cb(null, [{ address: req.pinnedAddress.address, family: req.pinnedAddress.family }]);
      } else {
        cb(null, req.pinnedAddress.address, req.pinnedAddress.family);
      }
    }) as http.RequestOptions["lookup"];

    let settled = false;
    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.signal?.removeEventListener("abort", onAbort);
      reject(err);
    };
    const finishOk = (res: ClipperTransportResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.signal?.removeEventListener("abort", onAbort);
      resolve(res);
    };

    const clientReq = mod.request(
      {
        protocol: req.url.protocol,
        hostname: req.url.hostname.replace(/^\[|\]$/g, ""),
        port: req.url.port || (isHttps ? 443 : 80),
        path: `${req.url.pathname}${req.url.search}`,
        method: "GET",
        lookup: pinnedLookup,
        ...(isHttps ? { servername: req.url.hostname.replace(/^\[|\]$/g, "") } : {}),
        headers: {
          "User-Agent": "SilanClipper/0.3 (+local-first)",
          Accept: "text/html,application/xhtml+xml,text/plain,text/markdown;q=0.9",
          "Accept-Encoding": "identity",
        },
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        const contentLenHeader = res.headers["content-length"];
        if (typeof contentLenHeader === "string" && /^\d+$/.test(contentLenHeader)) {
          if (Number(contentLenHeader) > req.maxBytes) {
            res.destroy();
            finishErr(
              new ClipperFetchError(
                "response_too_large",
                `Response Content-Length exceeds ${req.maxBytes} byte limit`,
              ),
            );
            return;
          }
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on("data", (chunk: Buffer | string) => {
          const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
          totalBytes += buf.byteLength;
          if (totalBytes > req.maxBytes) {
            res.destroy();
            finishErr(
              new ClipperFetchError("response_too_large", `Response stream exceeded ${req.maxBytes} byte limit`),
            );
            return;
          }
          chunks.push(buf);
        });
        res.on("end", () => {
          finishOk({
            statusCode,
            headers: res.headers as Record<string, string | string[] | undefined>,
            body: Buffer.concat(chunks),
          });
        });
        res.on("error", (err) => {
          finishErr(new ClipperFetchError("network_read_error", err.message));
        });
      },
    );

    const onAbort = () => {
      clientReq.destroy();
      finishErr(new ClipperFetchError("request_aborted", "Clipper request aborted"));
    };
    if (req.signal?.aborted) {
      onAbort();
      return;
    }
    req.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      clientReq.destroy();
      finishErr(new ClipperFetchError("request_timeout", `Clipper request timed out after ${req.timeoutMs}ms`));
    }, req.timeoutMs);

    clientReq.on("error", (err) => {
      finishErr(new ClipperFetchError("network_error", err.message));
    });
    clientReq.end();
  });
};

function getHeaderSingle(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

/**
 * Fetches an external web page with full SSRF defense, hop-by-hop redirect re-validation (<= 3 hops),
 * DNS-rebinding IP pinning, hard <= 2MB byte cap, and overall timeout enforcement.
 */
export async function safeFetchWebPage(params: {
  url: string;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  dnsLookup?: DnsLookupFn;
  transport?: ClipperHttpTransport;
  signal?: AbortSignal;
}): Promise<SafeFetchResult> {
  const maxBytes = Math.min(CLIPPER_MAX_BYTES_CEILING, Math.max(1024, Math.floor(params.maxBytes ?? CLIPPER_MAX_BYTES_CEILING)));
  const maxRedirects = Math.min(
    CLIPPER_MAX_REDIRECTS_CEILING,
    Math.max(0, Math.floor(params.maxRedirects ?? CLIPPER_MAX_REDIRECTS_CEILING)),
  );
  const timeoutMs = Math.min(30_000, Math.max(200, Math.floor(params.timeoutMs ?? 10_000)));
  const dnsLookup = params.dnsLookup ?? defaultDnsLookup;
  const transport = params.transport ?? defaultClipperHttpTransport;

  const deadlineMs = Date.now() + timeoutMs;
  let currentUrlStr = params.url.trim();
  const visited = new Set<string>();

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) {
      throw new ClipperFetchError("request_timeout", `Clipper fetch exceeded ${timeoutMs}ms deadline`);
    }

    const { url, pinnedAddress } = await validateAndPinTargetUrl(currentUrlStr, dnsLookup, remainingMs);
    const canonicalHopKey = url.href;
    if (visited.has(canonicalHopKey)) {
      throw new ClipperFetchError("redirect_loop", "Detected circular HTTP redirect loop");
    }
    visited.add(canonicalHopKey);

    const remainingAfterDns = deadlineMs - Date.now();
    if (remainingAfterDns <= 0) {
      throw new ClipperFetchError("request_timeout", `Clipper fetch exceeded ${timeoutMs}ms deadline`);
    }

    const res = await transport({
      url,
      pinnedAddress,
      timeoutMs: remainingAfterDns,
      maxBytes,
      signal: params.signal,
    });

    if (REDIRECT_STATUSES.has(res.statusCode)) {
      const location = getHeaderSingle(res.headers, "location");
      if (!location) {
        throw new ClipperFetchError("redirect_missing_location", "HTTP redirect missing Location header", res.statusCode);
      }
      if (hop >= maxRedirects) {
        throw new ClipperFetchError(
          "too_many_redirects",
          `Exceeded maximum redirect hops (${maxRedirects})`,
          res.statusCode,
        );
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, url);
      } catch {
        throw new ClipperSsrfBlockedError("invalid_redirect_url", location, "Redirect Location is not a valid URL");
      }
      if (url.protocol === "https:" && nextUrl.protocol === "http:") {
        throw new ClipperSsrfBlockedError(
          "https_downgrade_blocked",
          nextUrl.href,
          "Refusing insecure https -> http redirect downgrade",
        );
      }
      currentUrlStr = nextUrl.href;
      continue;
    }

    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new ClipperFetchError(
        "http_error",
        `Upstream returned HTTP status ${res.statusCode}`,
        res.statusCode,
      );
    }

    if (res.body.byteLength > maxBytes) {
      throw new ClipperFetchError("response_too_large", `Response exceeded ${maxBytes} byte ceiling`);
    }

    const contentEncoding = getHeaderSingle(res.headers, "content-encoding")?.trim().toLowerCase();
    if (contentEncoding && contentEncoding !== "identity") {
      throw new ClipperFetchError(
        "unsupported_content_encoding",
        `Unsupported response Content-Encoding '${contentEncoding}'`,
      );
    }

    const rawContentType = (getHeaderSingle(res.headers, "content-type") ?? "text/html").split(";")[0].trim().toLowerCase();
    const allowedType = ALLOWED_CONTENT_TYPE_PREFIXES.some((prefix) => rawContentType === prefix);
    if (!allowedType) {
      throw new ClipperFetchError(
        "unsupported_content_type",
        `Unsupported clipped content-type '${rawContentType}'`,
      );
    }

    return {
      requestedUrl: params.url.trim(),
      finalUrl: url.href,
      statusCode: res.statusCode,
      contentType: rawContentType,
      body: res.body,
      redirectCount: hop,
    };
  }

  throw new ClipperFetchError("too_many_redirects", `Exceeded maximum redirect hops (${maxRedirects})`);
}
