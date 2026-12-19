import type { GlobalCliOptions, ParsedArgv } from "./types.ts";

const DEFAULT_DAEMON_URL = "http://127.0.0.1:4731";

/**
 * Flags strictly forbidden in CLI argv because command-line arguments are exposed
 * via process listings (`ps`), shell history, and telemetry logs.
 */
const FORBIDDEN_SECRET_FLAGS = new Set([
  "token",
  "auth-token",
  "bearer",
  "value",
  "secret",
  "secret-value",
  "password",
  "passphrase",
  "api-key",
  "apikey",
  "key",
]);

const BOOLEAN_FLAGS = new Set([
  "json",
  "help",
  "h",
  "stdin",
  "code",
  "include-global",
  "include-revoked",
  "allow-non-loopback",
  "allow-insecure-http",
  "require-approval",
  "confirm",
  "watch",
  "ws",
  "no-create-parents",
  "offline",
  "pinned",
  "cross-space",
  "block-all",
  "history",
  "override",
  "disclose-anchors",
  "stream",
  "no-reflect",
  "include-tensions",
  "ime",
  "open-only",
  "save",
  "include-secrets",
  "confirm-include-secrets",
  "shred",
  "disclose-cross-space",
  "include-closed",
  "no-anchors",
  "no-mark",
  "save-cursor",
  "new-conversation",
  "archived",
  "include-archived",
  "private-from-brain",
  "scan",
  "seed-baseline",
  "expand-lineage",
  "bind-truth",
  "retain-input",
  "no-mask-paths",
  "no-mask-identity",
  "no-seal-before-reveal",
]);

export class CliUsageError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 2) {
    super(message);
    this.name = "CliUsageError";
    this.exitCode = exitCode;
  }
}

function assertNotForbiddenSecretFlag(flagName: string): void {
  const normalized = flagName.toLowerCase().replace(/_/g, "-");
  if (FORBIDDEN_SECRET_FLAGS.has(normalized)) {
    throw new CliUsageError(
      `PlaintextArgvRejected: refusing '--${flagName}' in CLI argv to prevent process-list/history exposure; use stdin, hidden prompt, --token-file, --data-dir, or env`,
      2,
    );
  }
}

export function parseArgv(argv: readonly string[]): ParsedArgv {
  const positionals: string[] = [];
  const flags = new Map<string, string[]>();
  const booleans = new Set<string>();

  const pushFlag = (name: string, val: string) => {
    const arr = flags.get(name);
    if (arr) arr.push(val);
    else flags.set(name, [val]);
  };

  let endOfFlags = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (endOfFlags) {
      positionals.push(arg);
      continue;
    }
    if (arg === "--") {
      endOfFlags = true;
      continue;
    }
    if (arg === "-h") {
      booleans.add("help");
      continue;
    }
    if (arg.startsWith("--") && arg.length > 2) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx !== -1) {
        const name = arg.slice(2, eqIdx);
        assertNotForbiddenSecretFlag(name);
        const val = arg.slice(eqIdx + 1);
        if (BOOLEAN_FLAGS.has(name)) {
          if (val === "true" || val === "1") booleans.add(name);
          else if (val === "false" || val === "0") booleans.delete(name);
          else throw new CliUsageError(`InvalidBooleanFlag: --${name} expects true or false`);
        } else {
          pushFlag(name, val);
        }
        continue;
      }

      const name = arg.slice(2);
      assertNotForbiddenSecretFlag(name);
      if (BOOLEAN_FLAGS.has(name)) {
        booleans.add(name);
        continue;
      }
      if (i + 1 >= argv.length) {
        throw new CliUsageError(`MissingFlagValue: --${name} requires a value`);
      }
      const nextVal = argv[i + 1];
      if (/^--[a-z][a-z0-9-]*(?:=.*)?$/.test(nextVal)) {
        throw new CliUsageError(`MissingFlagValue: --${name} requires a value`);
      }
      i += 1;
      pushFlag(name, nextVal);
      continue;
    }

    if (arg.startsWith("-") && arg.length > 1) {
      throw new CliUsageError(`UnknownShortFlag: unsupported flag '${arg}' (use --long-flag)`);
    }
    positionals.push(arg);
  }

  return { positionals, flags, booleans };
}

export function getStringFlag(parsed: ParsedArgv, name: string): string | undefined {
  const vals = parsed.flags.get(name);
  if (!vals || vals.length === 0) return undefined;
  return vals[vals.length - 1];
}

export function getMultiFlag(parsed: ParsedArgv, name: string): string[] {
  return [...(parsed.flags.get(name) ?? [])];
}

export function hasBoolFlag(parsed: ParsedArgv, name: string): boolean {
  return parsed.booleans.has(name);
}

export function parseIntFlag(parsed: ParsedArgv, name: string, fallback?: number): number | undefined {
  const raw = getStringFlag(parsed, name);
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new CliUsageError(`InvalidIntegerFlag: --${name} must be a non-negative integer`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) {
    throw new CliUsageError(`InvalidIntegerFlag: --${name} is out of safe integer range`);
  }
  return n;
}

export function validateHttpUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new CliUsageError("InvalidUrl: daemon URL is malformed (expected http:// or https://)");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new CliUsageError("InvalidUrlProtocol: only http:// and https:// daemon URLs are allowed");
  }
  if (parsed.username || parsed.password) {
    throw new CliUsageError("PlaintextArgvRejected: refusing credentials embedded in daemon URL");
  }
  return parsed.toString().replace(/\/+$/, "");
}

export function extractGlobalOptions(
  parsed: ParsedArgv,
  env: Readonly<Record<string, string | undefined>>,
  defaults?: { baseUrl?: string; dataDir?: string },
): GlobalCliOptions {
  const explicitUrl = getStringFlag(parsed, "url") ?? defaults?.baseUrl ?? env.SILAN_DAEMON_URL;
  const rawUrl = explicitUrl ?? DEFAULT_DAEMON_URL;
  const url = validateHttpUrl(rawUrl);
  const dataDir = getStringFlag(parsed, "data-dir") ?? defaults?.dataDir ?? env.SILAN_DATA_DIR;
  const tokenFile = getStringFlag(parsed, "token-file");
  return {
    json: hasBoolFlag(parsed, "json"),
    help: hasBoolFlag(parsed, "help"),
    url,
    hasExplicitUrl: Boolean(explicitUrl),
    dataDir,
    tokenFile,
    allowInsecureHttp: hasBoolFlag(parsed, "allow-insecure-http"),
  };
}
