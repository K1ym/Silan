import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  atomicWriteSecretFile,
  readSecretFileChecked,
  zeroBuffer,
} from "../../../packages/secrets/src/index.ts";
import type { DaemonAuthContext, DaemonAuthenticator, DaemonAuthRequest } from "./types.ts";
import { extractSessionCookie, type BrowserSessionManager } from "./session-auth.ts";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);
const MIN_TOKEN_LENGTH = 16;

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase());
}

export function timingSafeTokenEquals(provided: string, expected: string): boolean {
  const a = crypto.createHash("sha256").update(provided, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * Loads or generates a persistent 0600 local daemon session token inside secretsDir.
 */
export function loadOrCreateLocalToken(secretsDir: string, explicitToken?: string): string {
  if (explicitToken !== undefined) {
    if (explicitToken.trim().length < MIN_TOKEN_LENGTH) {
      throw new Error(`InvalidAuthToken: authToken must be at least ${MIN_TOKEN_LENGTH} characters`);
    }
    return explicitToken;
  }

  const tokenPath = path.join(secretsDir, "daemon.token");
  if (fs.existsSync(tokenPath)) {
    const raw = readSecretFileChecked(tokenPath);
    try {
      const token = raw.toString("utf8").trim();
      if (token.length < MIN_TOKEN_LENGTH) {
        throw new Error("CorruptDaemonToken: persisted daemon.token is too short");
      }
      return token;
    } finally {
      zeroBuffer(raw);
    }
  }

  const generated = crypto.randomBytes(32).toString("hex");
  const buf = Buffer.from(generated, "utf8");
  try {
    atomicWriteSecretFile(tokenPath, buf);
  } finally {
    zeroBuffer(buf);
  }
  return generated;
}

export function extractBearerToken(authorization?: string, tokenHeader?: string): string | null {
  if (authorization) {
    const m = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
    if (m) return m[1];
  }
  if (tokenHeader && tokenHeader.trim().length > 0) {
    return tokenHeader.trim();
  }
  return null;
}

export function createAuthVerifier(params: {
  expectedToken: string | null;
  customAuthenticator?: DaemonAuthenticator;
}): DaemonAuthenticator {
  if (params.customAuthenticator) {
    return params.customAuthenticator;
  }
  if (!params.expectedToken) {
    throw new Error("DaemonAuthMisconfigured: expectedToken or customAuthenticator is required");
  }
  const expected = params.expectedToken;
  return (req): DaemonAuthContext => {
    const provided = extractBearerToken(req.authorization, req.tokenHeader);
    if (!provided) return { ok: false };
    if (!timingSafeTokenEquals(provided, expected)) return { ok: false };
    return { ok: true, principal: "local-session", isHuman: true, authMethod: "header" };
  };
}

export function hasExplicitAuthHeader(req: Pick<DaemonAuthRequest, "authorization" | "tokenHeader">): boolean {
  return Boolean(
    (req.authorization && req.authorization.trim().length > 0) ||
      (req.tokenHeader && req.tokenHeader.trim().length > 0),
  );
}

/**
 * Wraps the daemon's base authenticator (expectedToken or customAuthenticator) with RAM-only browser session cookies.
 * Explicit `Authorization` / `X-Silan-Token` headers ALWAYS take strict precedence over `silan_session` cookies.
 */
export function createSessionAwareAuthenticator(
  baseAuthenticator: DaemonAuthenticator,
  sessionManager: BrowserSessionManager,
): DaemonAuthenticator {
  return async (req: DaemonAuthRequest): Promise<DaemonAuthContext> => {
    if (hasExplicitAuthHeader(req)) {
      const res = await baseAuthenticator(req);
      return res.ok ? { ...res, authMethod: res.authMethod ?? "header" } : { ok: false };
    }
    const sid = extractSessionCookie(req.cookieHeader);
    if (sid) {
      const sessionAuth = sessionManager.verifySession(sid);
      if (sessionAuth) return sessionAuth;
    }
    const fallback = await baseAuthenticator(req);
    return fallback.ok ? { ...fallback, authMethod: fallback.authMethod ?? "header" } : { ok: false };
  };
}
