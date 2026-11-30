/**
 * Pure exception sanitization, Silan stack-frame filtering, fingerprinting, and
 * per-session rate limiting shared by server, desktop main, and web clients.
 */

export type ExceptionSurface = "desktop" | "cli" | "web";

export type ExceptionSource =
  | "server.defect"
  | "desktop.uncaughtException"
  | "desktop.unhandledRejection"
  | "desktop.renderProcessGone"
  | "desktop.childProcessGone"
  | "web.error"
  | "web.unhandledRejection"
  | "web.reactErrorBoundary"
  | "web.routeErrorBoundary";

export interface SanitizedStackFrame {
  readonly function?: string;
  readonly filename: string;
  readonly lineno?: number;
  readonly colno?: number;
  readonly in_app: true;
}

export interface ExceptionReportInput {
  readonly type: string;
  readonly message: string;
  readonly stack?: string;
  readonly source: ExceptionSource;
  readonly handled?: boolean;
  readonly surface?: ExceptionSurface;
  readonly provider?: string;
  readonly appVersion?: string;
}

export interface SanitizeExceptionOptions {
  readonly homeDir?: string;
  readonly projectPaths?: ReadonlyArray<string>;
  readonly webOrigin?: string;
}

export interface SanitizedExceptionReport {
  readonly type: string;
  readonly message: string;
  readonly frames: ReadonlyArray<SanitizedStackFrame>;
  readonly source: ExceptionSource;
  readonly handled: boolean;
  readonly surface?: ExceptionSurface;
  readonly provider?: string;
  readonly appVersion?: string;
  readonly fingerprint: string;
}

const KNOWN_PROVIDER_DRIVERS: ReadonlySet<string> = new Set([
  "codex",
  "claudeAgent",
  "cursor",
  "grok",
  "opencode",
  "antigravity",
  "kiro",
  "pi",
  "muse",
  "fx",
  "acpRegistry",
  "devReplay",
]);

const MAX_TYPE_LENGTH = 120;
const MAX_MESSAGE_LENGTH = 500;
const MAX_FUNCTION_LENGTH = 120;
const MAX_STACK_FRAMES = 25;
const MAX_VERSION_LENGTH = 64;
const DEFAULT_MAX_PER_FINGERPRINT = 5;
const DEFAULT_MAX_FINGERPRINTS = 512;

const SILAN_PATH_MARKERS: ReadonlyArray<RegExp> = [
  /(?:^|\/)(apps\/(?:server|web|desktop)\/.+)$/u,
  /(?:^|\/)(packages\/(?:client-runtime|contracts|effect-acp|effect-codex-app-server|issue-tracker-[a-z0-9-]+|notes|provider-[a-z0-9-]+|secret-provider-[a-z0-9-]+|shared|source-control-[a-z0-9-]+|ssh|tailscale)\/.+)$/u,
  /(?:^|\/)node_modules\/(@t3tools\/[^/]+\/.+)$/u,
  /(?:^|\/)((?:app|server)\.asar(?:\.unpacked)?\/.+)$/u,
  /(?:^|\/)(dist-electron\/.+)$/u,
  /(?:^|\/)(dist-exe\/.+)$/u,
  /(?:^|\/)(binMain\.mjs|bin\.mjs|claude-history-worker\.mjs)$/u,
];

const NON_SILAN_FRAME_PREFIXES = [
  "node:",
  "internal/",
  "electron/",
  "chrome-extension://",
  "moz-extension://",
  "safari-extension://",
  "safari-web-extension://",
  "chrome://",
  "devtools://",
] as const;

const PROVIDER_FRAME_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/packages\/provider-muse\//u, "muse"],
  [/packages\/provider-cursor\//u, "cursor"],
  [/packages\/provider-kiro\//u, "kiro"],
  [/packages\/provider-opencode\//u, "opencode"],
  [/packages\/provider-grok\//u, "grok"],
  [/packages\/provider-pi\//u, "pi"],
  [/packages\/provider-fx\//u, "fx"],
  [/packages\/effect-acp\//u, "acpRegistry"],
  [/AcpRegistry/u, "acpRegistry"],
  [/Codex(?:Adapter|ChatGpt|Installation|Managed|AppServer)/u, "codex"],
  [/Drivers\/Codex/u, "codex"],
  [/Claude(?:Adapter|Code|History)/u, "claudeAgent"],
  [/Drivers\/Claude/u, "claudeAgent"],
  [/Antigravity/u, "antigravity"],
  [/OpenCode/u, "opencode"],
  [/DevReplay/u, "devReplay"],
];

const PEM_PRIVATE_KEY_PATTERN =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gu;

const URL_PATTERN = /\b((?:https?|wss?|silan|silan-dev|t3|t3-dev|file):\/\/)([^\s"'<>)\]]+)/giu;

const RELATIVE_QUERY_PATTERN =
  /(^|[\s"'([=:])(\/[^\s"'<>?#)\]]+)\?[^\s"'<>#)\]]*(?:#[^\s"'<>)\]]*)?/gu;

const POSIX_HOME_PATH_PATTERN =
  /(^|[\s"'([=:,])\/(?:Users|home)\/[^/\s"'<>)\]:,;]+(?:\/[^\s"'<>)\]:,;]*)?/gu;

const WINDOWS_HOME_PATH_PATTERN =
  /(^|[\s"'([=:,])[A-Za-z]:[\\/]Users[\\/][^\\/\s"'<>)\]:,;]+(?:[\\/][^\s"'<>)\]:,;]*)?/gu;

const WINDOWS_ABSOLUTE_PATH_PATTERN =
  /(^|[\s"'([=:,])(?:[A-Za-z]:[\\/][^\s"'<>)\]:,;]+|\\\\[^\s"'<>)\]:,;\\]+[\\/][^\s"'<>)\]:,;]+)/gu;

const POSIX_ROOT_PATH_PATTERN =
  /(^|[\s"'([=:,])\/(?:var|tmp|opt|srv|mnt|media|Volumes|private|etc|usr|root|Applications|System|Library|workspace|workspaces|projects|repos|code|data|cygdrive|proc|run|nix)\/[^\s"'<>)\]:,;]+/gu;

const POSIX_MULTI_SEGMENT_PATH_PATTERN =
  /(^|[\s"'([=:,])\/(?!\/)[^/\s"'<>)\]:,;]+\/[^/\s"'<>)\]:,;]+\/[^\s"'<>)\]:,;]+/gu;

const AUTH_SCHEME_TOKEN_PATTERN = /\b(Bearer|Basic|DPoP)\s+[^\s"',;}\])]+/giu;

const KEY_VALUE_SECRET_PATTERN =
  /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|session[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|secret|password|passwd|pwd|token|authorization|cookie|set-cookie|wsTicket|dpop)\s*([:=])\s*(?:"[^"]*"|'[^']*'|[^\s,;}\])]+)/giu;

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu;

const VENDOR_TOKEN_PATTERN =
  /\b(?:sk-(?:ant|proj|live|test|[A-Za-z0-9])?[A-Za-z0-9_-]{12,}|ph[cx]_[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[0-9A-Za-z-]{10,}|(?:pk|sk)_(?:live|test)_[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{16}|npm_[A-Za-z0-9]{20,})\b/gu;

const LONG_HEX_SECRET_PATTERN = /\b[0-9a-fA-F]{32,}\b/gu;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function truncate(value: string, maxLength: number): string {
  const normalized = value.replace(/\r\n/gu, "\n").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 3))}...`;
}

function extractSilanMarkerPath(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/gu, "/");
  if (normalized.includes("/node_modules/") && !normalized.includes("/node_modules/@t3tools/")) {
    return null;
  }
  for (const pattern of SILAN_PATH_MARKERS) {
    const match = pattern.exec(normalized);
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}

function splitTrailingLocation(raw: string): readonly [string, string] {
  const match = /^(.*?)(:\d+(?::\d+)?)$/u.exec(raw);
  return match ? [match[1] ?? raw, match[2] ?? ""] : [raw, ""];
}

function sanitizeHomeMatchedPath(matchedPath: string): string {
  const [withoutLoc, loc] = splitTrailingLocation(matchedPath);
  const normalized = withoutLoc.replace(/\\/gu, "/").replace(/\/+$/u, "");
  // Match bare home dir (/Users/alice, /home/alice, C:/Users/alice) vs subpath under home dir.
  if (/^(?:\/(?:Users|home)|[A-Za-z]:\/Users)\/[^/]+$/u.test(normalized)) {
    return `~${loc}`;
  }
  return `~/<path>${loc}`;
}

function sanitizeAbsolutePath(matchedPath: string): string {
  const [, loc] = splitTrailingLocation(matchedPath);
  return `<path>${loc}`;
}

function sanitizeExplicitHomePath(text: string, homeDir: string): string {
  const trimmed = homeDir.trim().replace(/[\\/]+$/u, "");
  if (trimmed.length === 0) return text;
  const variants = new Set([trimmed, trimmed.replace(/\\/gu, "/"), trimmed.replace(/\//gu, "\\")]);
  let result = text;
  for (const variant of variants) {
    const pattern = new RegExp(
      `(?:file:///?)?${escapeRegex(variant)}(?:[\\\\/][^\\s"'<>):,;]*)?`,
      "giu",
    );
    result = result.replace(pattern, (matched) => {
      const stripped = matched.replace(/^file:\/\/\/?/iu, "");
      const [withoutLoc, loc] = splitTrailingLocation(stripped);
      const rest = withoutLoc.slice(variant.length);
      return rest.length > 1 ? `~/<path>${loc}` : `~${loc}`;
    });
  }
  return result;
}

function sanitizeExplicitProjectPaths(text: string, projectPaths: ReadonlyArray<string>): string {
  const sorted = [...projectPaths]
    .map((entry) => entry.trim().replace(/[\\/]+$/u, ""))
    .filter((entry) => entry.length > 1)
    .toSorted((a, b) => b.length - a.length);
  let result = text;
  for (const root of sorted) {
    const variants = new Set([root, root.replace(/\\/gu, "/"), root.replace(/\//gu, "\\")]);
    for (const variant of variants) {
      const pattern = new RegExp(
        `(?:file:///?)?${escapeRegex(variant)}(?:[\\\\/][^\\s"'<>):,;]*)?`,
        "giu",
      );
      result = result.replace(pattern, (matched) => {
        const stripped = matched.replace(/^file:\/\/\/?/iu, "");
        const [, loc] = splitTrailingLocation(stripped);
        return `<project>${loc}`;
      });
    }
  }
  return result;
}

function sanitizeUrlToken(
  scheme: string,
  rest: string,
  options?: SanitizeExceptionOptions,
): string {
  const lowerScheme = scheme.toLowerCase();
  // Strip query string and fragment first.
  const withoutQuery = rest.split(/[?#]/u, 1)[0] ?? "";
  if (lowerScheme === "file://") {
    let filePath = withoutQuery;
    if (/^\/[A-Za-z]:/u.test(filePath)) {
      filePath = filePath.slice(1);
    }
    try {
      filePath = decodeURIComponent(filePath);
    } catch {
      // Keep undecoded path if percent-encoding is malformed.
    }
    if (options?.projectPaths && options.projectPaths.length > 0) {
      const replaced = sanitizeExplicitProjectPaths(filePath, options.projectPaths);
      if (replaced !== filePath) return replaced;
    }
    if (options?.homeDir) {
      const replaced = sanitizeExplicitHomePath(filePath, options.homeDir);
      if (replaced !== filePath) return replaced;
    }
    if (/^(?:\/(?:Users|home)\/|[A-Za-z]:[\\/]Users[\\/])/iu.test(filePath)) {
      return sanitizeHomeMatchedPath(filePath);
    }
    return sanitizeAbsolutePath(filePath);
  }
  // Strip userinfo (user:pass@host) while keeping host and pathname.
  const slashIndex = withoutQuery.indexOf("/");
  const authority = slashIndex === -1 ? withoutQuery : withoutQuery.slice(0, slashIndex);
  const pathPart = slashIndex === -1 ? "" : withoutQuery.slice(slashIndex);
  const atIndex = authority.lastIndexOf("@");
  const cleanAuthority = atIndex === -1 ? authority : authority.slice(atIndex + 1);
  return `${scheme}${cleanAuthority}${pathPart}`;
}

export function sanitizeTelemetryText(
  text: string,
  options?: SanitizeExceptionOptions,
  maxLength = MAX_MESSAGE_LENGTH,
): string {
  let result = text;
  result = result.replace(PEM_PRIVATE_KEY_PATTERN, "<redacted-key>");

  // 1. Handle URLs first so URL pathnames aren't confused with POSIX filesystem paths.
  result = result.replace(URL_PATTERN, (_full, scheme: string, rest: string) =>
    sanitizeUrlToken(scheme, rest, options),
  );
  result = result.replace(RELATIVE_QUERY_PATTERN, "$1$2");

  // 2. Explicit project paths and home directory (when known).
  if (options?.projectPaths && options.projectPaths.length > 0) {
    result = sanitizeExplicitProjectPaths(result, options.projectPaths);
  }
  if (options?.homeDir) {
    result = sanitizeExplicitHomePath(result, options.homeDir);
  }

  // 3. Generic OS home paths and remaining absolute filesystem paths.
  result = result.replace(
    POSIX_HOME_PATH_PATTERN,
    (_full, prefix: string) => `${prefix}${sanitizeHomeMatchedPath(_full.slice(prefix.length))}`,
  );
  result = result.replace(
    WINDOWS_HOME_PATH_PATTERN,
    (_full, prefix: string) => `${prefix}${sanitizeHomeMatchedPath(_full.slice(prefix.length))}`,
  );
  result = result.replace(
    WINDOWS_ABSOLUTE_PATH_PATTERN,
    (_full, prefix: string) => `${prefix}${sanitizeAbsolutePath(_full.slice(prefix.length))}`,
  );
  result = result.replace(
    POSIX_ROOT_PATH_PATTERN,
    (_full, prefix: string) => `${prefix}${sanitizeAbsolutePath(_full.slice(prefix.length))}`,
  );
  result = result.replace(
    POSIX_MULTI_SEGMENT_PATH_PATTERN,
    (_full, prefix: string) => `${prefix}${sanitizeAbsolutePath(_full.slice(prefix.length))}`,
  );

  // 4. Redact credentials, tokens, API keys, and long opaque hex secrets.
  result = result.replace(AUTH_SCHEME_TOKEN_PATTERN, "$1 <redacted>");
  result = result.replace(KEY_VALUE_SECRET_PATTERN, "$1$2<redacted>");
  result = result.replace(JWT_PATTERN, "<redacted>");
  result = result.replace(VENDOR_TOKEN_PATTERN, "<redacted>");
  result = result.replace(LONG_HEX_SECRET_PATTERN, "<redacted>");

  return truncate(result, maxLength);
}

function normalizeSilanFrameFilename(
  rawFilename: string,
  options?: SanitizeExceptionOptions,
): string | null {
  let candidate = rawFilename.trim();
  if (candidate.length === 0 || candidate === "<anonymous>" || candidate === "[native code]") {
    return null;
  }

  // Strip query strings and fragments before inspecting path/origin.
  candidate = candidate.split(/[?#]/u, 1)[0] ?? "";
  if (candidate.length === 0) return null;

  const lower = candidate.toLowerCase();
  for (const prefix of NON_SILAN_FRAME_PREFIXES) {
    if (lower.startsWith(prefix)) return null;
  }

  if (lower.startsWith("file://")) {
    candidate = candidate.slice("file://".length);
    if (/^\/[A-Za-z]:/u.test(candidate)) {
      candidate = candidate.slice(1);
    }
    try {
      candidate = decodeURIComponent(candidate);
    } catch {
      // Keep raw string if malformed.
    }
  }

  // Handle web/desktop URLs (http(s)://, silan://, t3://). Strip host/IP/port so
  // LAN IPs, Tailscale hostnames, and custom domains never leak.
  if (/^(?:https?|silan|silan-dev|t3|t3-dev):\/\//iu.test(candidate)) {
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      return null;
    }
    const scheme = parsed.protocol.toLowerCase();
    const isAppScheme =
      scheme === "silan:" || scheme === "silan-dev:" || scheme === "t3:" || scheme === "t3-dev:";
    const matchesWebOrigin =
      options?.webOrigin !== undefined && parsed.origin === options.webOrigin;
    const isKnownAppHost =
      parsed.hostname === "app.silan.io" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "[::1]";
    const pathname = parsed.pathname;

    if (pathname.includes("/node_modules/") && !pathname.includes("/node_modules/@t3tools/")) {
      return null;
    }
    if (pathname.startsWith("/@fs/")) {
      return extractSilanMarkerPath(pathname.slice("/@fs".length));
    }
    const monorepoMatch = extractSilanMarkerPath(pathname);
    if (monorepoMatch !== null) {
      return monorepoMatch;
    }
    if (isAppScheme || matchesWebOrigin || isKnownAppHost) {
      if (pathname.startsWith("/assets/") || pathname.startsWith("/src/")) {
        return `web${pathname}`;
      }
      if (isAppScheme && pathname.length > 1) {
        return `web${pathname}`;
      }
    }
    return null;
  }

  return extractSilanMarkerPath(candidate);
}

function sanitizeFrameFunction(
  rawFn: string | undefined,
  options?: SanitizeExceptionOptions,
): string | undefined {
  if (rawFn === undefined) return undefined;
  const trimmed = rawFn.trim();
  if (trimmed.length === 0) return undefined;
  return sanitizeTelemetryText(trimmed, options, MAX_FUNCTION_LENGTH);
}

interface ParsedRawFrame {
  readonly fn?: string;
  readonly filename: string;
  readonly lineno?: number;
  readonly colno?: number;
}

function parseFrameLocation(rawLocation: string): {
  readonly filename: string;
  readonly lineno?: number;
  readonly colno?: number;
} | null {
  const trimmed = rawLocation.trim();
  if (trimmed.length === 0) return null;
  const match = /^(.*):(\d+):(\d+)$/u.exec(trimmed);
  if (match && match[1]) {
    const lineno = Number.parseInt(match[2] ?? "", 10);
    const colno = Number.parseInt(match[3] ?? "", 10);
    return {
      filename: match[1],
      ...(Number.isFinite(lineno) ? { lineno } : {}),
      ...(Number.isFinite(colno) ? { colno } : {}),
    };
  }
  const lineOnly = /^(.*):(\d+)$/u.exec(trimmed);
  if (lineOnly && lineOnly[1]) {
    const lineno = Number.parseInt(lineOnly[2] ?? "", 10);
    return {
      filename: lineOnly[1],
      ...(Number.isFinite(lineno) ? { lineno } : {}),
    };
  }
  return { filename: trimmed };
}

function parseStackLine(line: string): ParsedRawFrame | null {
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;

  // V8 format: "at fn (location)" or "at async fn (location)" or "at location"
  if (trimmed.startsWith("at ")) {
    const body = trimmed.slice(3).trim();
    const withParens = /^(?:async\s+)?(.+?)\s+\((.+)\)$/u.exec(body);
    if (withParens && withParens[2]) {
      const location = parseFrameLocation(withParens[2]);
      if (!location) return null;
      return {
        ...(withParens[1] ? { fn: withParens[1] } : {}),
        ...location,
      };
    }
    const bare = body.startsWith("async ") ? body.slice(6).trim() : body;
    const location = parseFrameLocation(bare);
    return location ? { ...location } : null;
  }

  // Firefox / Safari format: "fn@location" or "@location"
  const atIndex = trimmed.indexOf("@");
  if (atIndex !== -1) {
    const fn = trimmed.slice(0, atIndex).trim();
    const loc = parseFrameLocation(trimmed.slice(atIndex + 1));
    if (!loc) return null;
    return {
      ...(fn.length > 0 ? { fn } : {}),
      ...loc,
    };
  }

  return null;
}

export function parseAndFilterSilanStackFrames(
  stack: string | undefined,
  options?: SanitizeExceptionOptions,
): ReadonlyArray<SanitizedStackFrame> {
  if (!stack || stack.trim().length === 0) return [];
  const frames: Array<SanitizedStackFrame> = [];
  for (const line of stack.split(/\r?\n/u)) {
    if (frames.length >= MAX_STACK_FRAMES) break;
    const parsed = parseStackLine(line);
    if (parsed === null) continue;
    const filename = normalizeSilanFrameFilename(parsed.filename, options);
    if (filename === null) continue;
    const fn = sanitizeFrameFunction(parsed.fn, options);
    frames.push({
      ...(fn === undefined ? {} : { function: fn }),
      filename,
      ...(parsed.lineno === undefined ? {} : { lineno: parsed.lineno }),
      ...(parsed.colno === undefined ? {} : { colno: parsed.colno }),
      in_app: true,
    });
  }
  return frames;
}

function normalizeProviderDriver(driver: unknown): string | undefined {
  if (typeof driver !== "string") return undefined;
  const trimmed = driver.trim();
  return KNOWN_PROVIDER_DRIVERS.has(trimmed) ? trimmed : undefined;
}

function detectProviderDriverFromFrames(
  frames: ReadonlyArray<SanitizedStackFrame>,
): string | undefined {
  for (const frame of frames) {
    for (const [pattern, driver] of PROVIDER_FRAME_PATTERNS) {
      if (pattern.test(frame.filename)) return driver;
    }
  }
  return undefined;
}

export function extractErrorDetails(error: unknown): {
  readonly type: string;
  readonly message: string;
  readonly stack?: string;
  readonly provider?: string;
} {
  if (error instanceof Error) {
    const record = error as unknown as Record<string, unknown>;
    const tag =
      typeof record._tag === "string" && record._tag.trim().length > 0 ? record._tag : null;
    const type = tag ?? (error.name.trim().length > 0 ? error.name : "Error");
    const provider =
      normalizeProviderDriver(record.driver) ?? normalizeProviderDriver(record.provider);
    return {
      type,
      message: error.message || type,
      ...(typeof error.stack === "string" ? { stack: error.stack } : {}),
      ...(provider === undefined ? {} : { provider }),
    };
  }
  if (typeof error === "object" && error !== null) {
    const record = error as Record<string, unknown>;
    const tag = typeof record._tag === "string" ? record._tag.trim() : "";
    const name = typeof record.name === "string" ? record.name.trim() : "";
    const type = tag || name || "UnknownError";
    const message =
      typeof record.message === "string" && record.message.trim().length > 0
        ? record.message
        : type;
    const stack = typeof record.stack === "string" ? record.stack : undefined;
    const provider =
      normalizeProviderDriver(record.driver) ?? normalizeProviderDriver(record.provider);
    return {
      type,
      message,
      ...(stack === undefined ? {} : { stack }),
      ...(provider === undefined ? {} : { provider }),
    };
  }
  if (typeof error === "string") {
    return {
      type: "Error",
      message: error.trim().length > 0 ? error : "Unknown error",
    };
  }
  return {
    type: "UnknownError",
    message:
      typeof error === "number" || typeof error === "boolean" ? String(error) : "Unknown error",
  };
}

function fnv1aHex(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function normalizeMessageForFingerprint(message: string): string {
  return message
    .replace(/\b\d+\b/gu, "#")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 160);
}

function computeExceptionFingerprint(input: {
  readonly source: ExceptionSource;
  readonly type: string;
  readonly message: string;
  readonly frames: ReadonlyArray<SanitizedStackFrame>;
}): string {
  const frameKey = input.frames
    .slice(0, 3)
    .map((frame) => `${frame.filename}:${frame.lineno ?? 0}:${frame.function ?? ""}`)
    .join("|");
  const basis =
    frameKey.length > 0
      ? `${input.source}|${input.type}|${frameKey}`
      : `${input.source}|${input.type}|${normalizeMessageForFingerprint(input.message)}`;
  return `${input.source}:${input.type}:${fnv1aHex(basis)}`;
}

export function sanitizeExceptionReport(
  input: ExceptionReportInput,
  options?: SanitizeExceptionOptions,
): SanitizedExceptionReport {
  const type = sanitizeTelemetryText(input.type || "Error", options, MAX_TYPE_LENGTH) || "Error";
  const message = sanitizeTelemetryText(input.message || type, options, MAX_MESSAGE_LENGTH) || type;
  const frames = parseAndFilterSilanStackFrames(input.stack, options);
  const provider =
    normalizeProviderDriver(input.provider) ?? detectProviderDriverFromFrames(frames);
  const appVersion =
    typeof input.appVersion === "string" && input.appVersion.trim().length > 0
      ? truncate(input.appVersion, MAX_VERSION_LENGTH)
      : undefined;
  const fingerprint = computeExceptionFingerprint({
    source: input.source,
    type,
    message,
    frames,
  });

  return {
    type,
    message,
    frames,
    source: input.source,
    handled: input.handled ?? false,
    ...(input.surface === undefined ? {} : { surface: input.surface }),
    ...(provider === undefined ? {} : { provider }),
    ...(appVersion === undefined ? {} : { appVersion }),
    fingerprint,
  };
}

export interface ExceptionRateLimiter {
  readonly shouldAllow: (fingerprint: string) => boolean;
  readonly count: (fingerprint: string) => number;
  readonly reset: () => void;
}

export function createExceptionRateLimiter(options?: {
  readonly maxPerFingerprint?: number;
  readonly maxFingerprints?: number;
}): ExceptionRateLimiter {
  const maxPerFingerprint = options?.maxPerFingerprint ?? DEFAULT_MAX_PER_FINGERPRINT;
  const maxFingerprints = options?.maxFingerprints ?? DEFAULT_MAX_FINGERPRINTS;
  const counts = new Map<string, number>();

  return {
    shouldAllow: (fingerprint) => {
      if (maxPerFingerprint <= 0) return false;
      const current = counts.get(fingerprint) ?? 0;
      if (current >= maxPerFingerprint) return false;
      if (current === 0 && counts.size >= maxFingerprints) {
        const oldest = counts.keys().next().value;
        if (oldest !== undefined) counts.delete(oldest);
      }
      counts.set(fingerprint, current + 1);
      return true;
    },
    count: (fingerprint) => counts.get(fingerprint) ?? 0,
    reset: () => {
      counts.clear();
    },
  };
}
