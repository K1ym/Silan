import type { Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import {
  extractOriginFromReferer,
  getRequestRemoteAddress,
  isOriginAllowed,
  parseStrictOrigin,
} from "./http-bridge.ts";
import { parseJsonBody } from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { SESSION_COOKIE_NAME, SESSION_TTL_SECONDS } from "./session-auth.ts";
import type { DaemonAuthContext } from "./types.ts";

const LoginSessionBodySchema = z
  .object({
    token: z.string().min(1).max(512),
  })
  .strict();

export function isPublicSessionAuthPath(pathname: string): boolean {
  return pathname === "/api/auth/session";
}

function isJsonContentType(raw: string | undefined): boolean {
  if (!raw) return false;
  const lower = raw.trim().toLowerCase();
  return lower === "application/json" || /^application\/json\s*;/.test(lower);
}

export function isCookieCsrfBlocked(params: {
  method: string;
  auth: DaemonAuthContext;
  canonicalOrigin: string;
  originHeader?: string;
  refererHeader?: string;
  allowedOrigins?: readonly string[];
}): boolean {
  if (params.auth.authMethod !== "cookie") return false;
  const method = params.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  // Never fall back to Referer when Origin is present (including Origin: "null"); never trust Sec-Fetch-Site alone.
  const candidateOrigin =
    params.originHeader !== undefined
      ? params.originHeader
      : extractOriginFromReferer(params.refererHeader);
  return !isOriginAllowed(candidateOrigin, params.canonicalOrigin, params.allowedOrigins);
}

export async function authenticateAdminApiRequest(
  c: Context<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): Promise<{ ok: true; auth: DaemonAuthContext } | { ok: false; status: 401 | 403; error: string }> {
  // Defense-in-depth: an IME DPoP Authorization header can NEVER access any non-IME `/api/*` endpoint.
  const rawAuthHeader = (c.req.header("authorization") ?? "").trim();
  if (/^dpop\s+/i.test(rawAuthHeader)) {
    return { ok: false, status: 401, error: "ImeTokenNotPermittedOnAdminApi" };
  }

  const reqUrl = new URL(c.req.url);
  const auth = await deps.authenticator({
    authorization: c.req.header("authorization"),
    tokenHeader: c.req.header("x-silan-token"),
    cookieHeader: c.req.header("cookie"),
    origin: c.req.header("origin"),
    remoteAddress: getRequestRemoteAddress(c.req.raw),
    url: reqUrl,
    method: c.req.method,
  });
  if (!auth.ok) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  if (
    isCookieCsrfBlocked({
      method: c.req.method,
      auth,
      canonicalOrigin: reqUrl.origin,
      originHeader: c.req.header("origin"),
      refererHeader: c.req.header("referer"),
      allowedOrigins: deps.allowedOrigins,
    })
  ) {
    return { ok: false, status: 403, error: "CsrfOriginMismatch" };
  }

  return { ok: true, auth };
}

/**
 * Mounts public browser session endpoints (`GET/POST/DELETE /api/auth/session`) OUTSIDE `/api/*` admin middleware.
 */
export function registerPublicAuthRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  app.get("/api/auth/session", async (c) => {
    c.header("Cache-Control", "no-store");
    const rawAuthHeader = (c.req.header("authorization") ?? "").trim();
    if (/^dpop\s+/i.test(rawAuthHeader)) {
      return c.json({ authenticated: false }, 200);
    }
    const auth = await deps.authenticator({
      authorization: c.req.header("authorization"),
      tokenHeader: c.req.header("x-silan-token"),
      cookieHeader: c.req.header("cookie"),
      origin: c.req.header("origin"),
      remoteAddress: getRequestRemoteAddress(c.req.raw),
      url: new URL(c.req.url),
      method: c.req.method,
    });
    if (!auth.ok) {
      return c.json({ authenticated: false }, 200);
    }
    return c.json(
      {
        authenticated: true,
        principal: auth.principal ?? "unknown",
        isHuman: auth.isHuman === true,
        spaceId: auth.spaceId ?? null,
      },
      200,
    );
  });

  app.post("/api/auth/session", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!isJsonContentType(c.req.header("content-type"))) {
      return c.json({ error: "UnsupportedMediaType: Content-Type must be application/json" }, 415);
    }

    const reqUrl = new URL(c.req.url);
    const originHeader = c.req.header("origin");
    if (originHeader !== undefined && !isOriginAllowed(originHeader, reqUrl.origin, deps.allowedOrigins)) {
      return c.json({ error: "CrossOriginDenied" }, 403);
    }

    const remoteAddress = getRequestRemoteAddress(c.req.raw);
    if (deps.sessionManager.isLoginRateLimited(remoteAddress)) {
      return c.json({ error: "TooManyRequests: login rate limit exceeded" }, 429);
    }

    const parsed = await parseJsonBody(c.req.raw, LoginSessionBodySchema);
    if (!parsed.ok) {
      return c.json({ error: parsed.error }, 400);
    }

    const token = parsed.data.token;
    const auth: DaemonAuthContext = /[\r\n]/.test(token)
      ? { ok: false }
      : await deps.baseAuthenticator({
          authorization: `Bearer ${token}`,
          url: reqUrl,
          method: "POST",
          remoteAddress,
          origin: originHeader,
        });
    if (!auth.ok) {
      deps.sessionManager.recordLoginFailure(remoteAddress);
      return c.json({ error: "Unauthorized" }, 401);
    }

    // Revoke any prior session cookie to defeat Session Fixation.
    const existingSid = getCookie(c, SESSION_COOKIE_NAME);
    const { sessionId } = deps.sessionManager.createSession(auth, existingSid);
    setCookie(c, SESSION_COOKIE_NAME, sessionId, {
      httpOnly: true,
      sameSite: "Strict",
      path: "/",
      maxAge: SESSION_TTL_SECONDS,
      secure: reqUrl.protocol === "https:",
    });

    return c.json(
      {
        authenticated: true,
        principal: auth.principal ?? "unknown",
        isHuman: auth.isHuman === true,
        spaceId: auth.spaceId ?? null,
      },
      200,
    );
  });

  app.delete("/api/auth/session", (c) => {
    c.header("Cache-Control", "no-store");
    const reqUrl = new URL(c.req.url);
    const originHeader = c.req.header("origin");
    const existingSid = getCookie(c, SESSION_COOKIE_NAME);
    const hasCookieHeader = Boolean(c.req.header("cookie"));

    if (originHeader !== undefined || existingSid !== undefined || hasCookieHeader) {
      if (!isOriginAllowed(originHeader, reqUrl.origin, deps.allowedOrigins)) {
        return c.json({ error: "CrossOriginDenied" }, 403);
      }
    }

    if (existingSid) {
      deps.sessionManager.revokeSession(existingSid);
    }
    deleteCookie(c, SESSION_COOKIE_NAME, {
      path: "/",
      httpOnly: true,
      sameSite: "Strict",
      secure: reqUrl.protocol === "https:",
    });
    return c.json({ authenticated: false }, 200);
  });
}

/**
 * Mounts authenticated `POST /api/ws/ticket` INSIDE `/api/*` admin middleware.
 */
export function registerWsTicketRoute(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  app.post("/api/ws/ticket", (c) => {
    c.header("Cache-Control", "no-store");
    const auth = c.get("auth");
    if (!auth.isHuman && auth.spaceId === undefined) {
      return c.json({ error: "SovereignGateDenied: non-human principal lacks bound spaceId" }, 403);
    }
    const reqUrl = new URL(c.req.url);
    const originHeader = c.req.header("origin");
    if (originHeader !== undefined && !isOriginAllowed(originHeader, reqUrl.origin, deps.allowedOrigins)) {
      return c.json({ error: "CrossOriginDenied" }, 403);
    }
    const boundOrigin =
      (originHeader !== undefined ? parseStrictOrigin(originHeader) : null) ?? reqUrl.origin;
    const { ticket, expiresAtMs } = deps.sessionManager.issueWsTicket(auth, boundOrigin);
    return c.json({ ticket, expiresAtMs }, 201);
  });
}
