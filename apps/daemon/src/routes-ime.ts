import crypto from "node:crypto";
import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  IME_PAIRING_GRANT_TYPE,
  IME_REFRESH_GRANT_TYPE,
  IME_SCOPES,
  ImeAssistRequestSchema,
  ImeDisconnectRequestSchema,
  ImeEventCreateRequestSchema,
  ImeEventDeleteRequestSchema,
  ImeVoiceTranscribeRequestSchema,
  SpaceIdSchema,
  type ImeScope,
} from "../../../packages/contracts/src/index.ts";
import { AsrUnconfiguredError, AudioValidationError } from "../../../packages/ports/src/audio/index.ts";
import {
  buildImeHealthResponse,
  createMemoryStoreImeLookup,
  formatImeSseEvent,
  ImeAuthError,
  ImeDpopError,
  ImePairingError,
  ImeScopeCeilingError,
  streamImeAssist,
  type ImeModelRouteConfig,
} from "../../../packages/ports/src/ime/index.ts";
import {
  isBusyPurgeError,
  isUnrestrictedHuman,
  parseJsonBody,
  PrincipalRateLimiter,
  readRawJsonBody,
} from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { isSpaceCompartmentShredded } from "./runtime-basis.ts";
import { collectLiveMemoryExclusions } from "./runtime-bot-turn.ts";
import { canCallProviderModel, resolveProviderApiKey } from "./runtime-tools.ts";

const PairingTokenRequestBodySchema = z
  .object({
    origin: z.string().url().optional(),
    scopes: z.array(z.string().trim().min(1).max(64)).min(1).max(8).optional(),
    allowedSpaceIds: z.array(SpaceIdSchema).max(32).optional(),
    deviceLabel: z.string().trim().min(1).max(128).optional(),
    ttlMs: z.number().int().min(10_000).max(15 * 60 * 1000).optional(),
  })
  .strict();

function deriveOAuthRateLimitKey(dpopProof: string): string {
  const parts = dpopProof.split(".");
  if (parts.length !== 3 || !parts[0]) return "oauth:anon";
  try {
    const hdr = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as {
      jwk?: { kty?: unknown; crv?: unknown; x?: unknown; y?: unknown };
    };
    const jwk = hdr?.jwk;
    if (
      jwk &&
      typeof jwk.kty === "string" &&
      typeof jwk.crv === "string" &&
      typeof jwk.x === "string" &&
      typeof jwk.y === "string"
    ) {
      const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
      const digest = crypto.createHash("sha256").update(canonical, "utf8").digest("base64url").slice(0, 32);
      return `oauth:jkt:${digest}`;
    }
  } catch {
    // Malformed header falls back to anon bucket
  }
  return "oauth:anon";
}

export function isImeApiPath(pathname: string): boolean {
  return pathname === "/api/ime" || pathname.startsWith("/api/ime/");
}

function resolveRequiredImeScope(method: string, pathname: string): ImeScope | undefined {
  const m = method.toUpperCase();
  if (m === "GET" && pathname === "/api/ime/health") return "ime:assist";
  if (m === "POST" && pathname === "/api/ime/assist") return "ime:assist";
  if ((m === "POST" || m === "DELETE") && pathname === "/api/ime/events") return "ime:memory:write";
  if (m === "POST" && pathname === "/api/ime/voice/transcribe") return "ime:voice:transcribe";
  if (m === "POST" && pathname === "/api/ime/disconnect") return "ime:assist";
  return undefined;
}

function mapImeError(c: Context<{ Variables: DaemonVariables }>, err: unknown) {
  if (err instanceof ImeScopeCeilingError) {
    return c.json({ error: err.code, message: err.message, rejectedScopes: err.rejectedScopes }, 403);
  }
  if (err instanceof ImeDpopError || err instanceof ImeAuthError || err instanceof ImePairingError) {
    const status = (err.httpStatus === 400 || err.httpStatus === 401 || err.httpStatus === 403 || err.httpStatus === 404 || err.httpStatus === 503
      ? err.httpStatus
      : 401) as 400 | 401 | 403 | 404 | 503;
    return c.json({ error: err.code, message: err.message }, status);
  }
  if (isBusyPurgeError(err)) {
    return c.json({ error: "incomplete_purge", message: err instanceof Error ? err.message : "IncompletePurgeError" }, 503);
  }
  return c.json({ error: "ime_request_failed", message: err instanceof Error ? err.message : "IME request failed" }, 400);
}

async function parseOAuthTokenBody(req: Request): Promise<Record<string, unknown> | null> {
  const ct = (req.headers.get("content-type") ?? "").toLowerCase();
  if (ct.includes("application/x-www-form-urlencoded")) {
    const text = await req.text();
    const params = new URLSearchParams(text);
    const out: Record<string, unknown> = {};
    for (const [k, v] of params.entries()) out[k] = v;
    return out;
  }
  const raw = await readRawJsonBody(req);
  if (!raw.ok || !raw.raw || typeof raw.raw !== "object" || Array.isArray(raw.raw)) return null;
  return raw.raw as Record<string, unknown>;
}

/**
 * Mounts public RFC 9449 DPoP OAuth token exchange (`POST /oauth/token`) OUTSIDE `/api/*` admin middleware,
 * so Android `silan-ime` devices exchange one-time pairing codes and perform 30-day rolling renewals
 * strictly via ES256 P-256 DPoP proofs without ever needing admin bearer tokens.
 */
export function registerImeOAuthRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  const tokenLimiter = new PrincipalRateLimiter({ maxPerWindow: 60, windowMs: 60_000, nowMs: deps.nowMs });

  app.post("/oauth/token", async (c) => {
    const dpopProof = c.req.header("dpop") ?? "";
    const rateKey = deriveOAuthRateLimitKey(dpopProof);
    if (!tokenLimiter.allow(rateKey)) {
      return c.json({ error: "rate_limit_exceeded", message: "Too many OAuth token requests" }, 429);
    }

    const body = await parseOAuthTokenBody(c.req.raw);
    if (!body) {
      return c.json({ error: "invalid_request", message: "Expected JSON or form-urlencoded OAuth token body" }, 400);
    }

    const grantType = typeof body.grant_type === "string"
      ? body.grant_type
      : typeof body.grantType === "string"
        ? body.grantType
        : "";

    c.header("Cache-Control", "no-store");
    c.header("Pragma", "no-cache");

    try {
      if (grantType === IME_PAIRING_GRANT_TYPE) {
        const pairingToken =
          typeof body.pairing_token === "string"
            ? body.pairing_token
            : typeof body.pairingToken === "string"
              ? body.pairingToken
              : typeof body.token === "string"
                ? body.token
                : "";
        const deviceLabel =
          typeof body.device_label === "string"
            ? body.device_label
            : typeof body.deviceLabel === "string"
              ? body.deviceLabel
              : undefined;
        let requestedScopes: string[] | undefined;
        if (Array.isArray(body.scopes)) {
          requestedScopes = body.scopes.map((s) => String(s));
        } else if (typeof body.scope === "string" && body.scope.trim().length > 0) {
          requestedScopes = body.scope.trim().split(/\s+/);
        }

        const tokenRes = deps.imePairing.exchangePairingToken({
          pairingToken,
          dpopProof,
          method: c.req.method,
          url: c.req.url,
          deviceLabel,
          requestedScopes,
        });
        return c.json(tokenRes, 200);
      }

      if (grantType === IME_REFRESH_GRANT_TYPE) {
        const refreshToken =
          typeof body.refresh_token === "string"
            ? body.refresh_token
            : typeof body.refreshToken === "string"
              ? body.refreshToken
              : "";
        const tokenRes = deps.imePairing.renewDpopSession({
          refreshToken,
          dpopProof,
          method: c.req.method,
          url: c.req.url,
        });
        return c.json(tokenRes, 200);
      }

      return c.json(
        {
          error: "unsupported_grant_type",
          message: `Supported grant_type values: '${IME_PAIRING_GRANT_TYPE}', '${IME_REFRESH_GRANT_TYPE}'`,
        },
        400,
      );
    } catch (err) {
      return mapImeError(c, err);
    }
  });
}

/**
 * Registers admin-gated `POST /api/auth/pairing-token` (unrestricted human ONLY) AND
 * the strongly isolated `/api/ime/*` DPoP middleware + M5 endpoints.
 */
export function registerImeRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  // --- Unrestricted Human Pairing Grant Minting (Zone 1: Admin `/api/*`) ---
  app.post("/api/auth/pairing-token", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json(
        { error: "SovereignGateDenied: issuing IME pairing tokens requires unrestricted human authority" },
        403,
      );
    }

    let body: z.infer<typeof PairingTokenRequestBodySchema> = {};
    const rawText = await c.req.text();
    if (rawText.trim().length > 0) {
      let raw: unknown;
      try {
        raw = JSON.parse(rawText);
      } catch {
        return c.json({ error: "InvalidJsonBody" }, 400);
      }
      const parsed = PairingTokenRequestBodySchema.safeParse(raw);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
      }
      body = parsed.data;
    }

    if (body.allowedSpaceIds) {
      for (const sid of body.allowedSpaceIds) {
        if (!deps.store.getSpace(sid)) {
          return c.json({ error: "SpaceNotFound", message: `Unknown spaceId '${sid}' in allowedSpaceIds` }, 404);
        }
      }
    }

    const defaultOrigin = new URL(c.req.url).origin;
    try {
      const grant = deps.imePairing.createPairingGrant({
        origin: body.origin ?? defaultOrigin,
        scopes: body.scopes ?? [...IME_SCOPES],
        allowedSpaceIds: body.allowedSpaceIds ?? [],
        deviceLabel: body.deviceLabel,
        ttlMs: body.ttlMs,
      });
      // Security invariant: NEVER persist oneTimeToken or pairUrl in daemon_events!
      deps.store.emitEvent({
        type: "ime.paired",
        spaceId: null,
        entityId: grant.grantId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { scopes: grant.scopes, allowedSpaceIds: grant.allowedSpaceIds, expiresAtMs: grant.expiresAtMs },
      });
      c.header("Cache-Control", "no-store");
      c.header("Pragma", "no-cache");
      return c.json(
        {
          grantId: grant.grantId,
          pairUrl: grant.pairUrl,
          scopes: grant.scopes,
          allowedSpaceIds: grant.allowedSpaceIds,
          ...(grant.deviceLabel ? { deviceLabel: grant.deviceLabel } : {}),
          expiresAtMs: grant.expiresAtMs,
          createdAtMs: grant.createdAtMs,
        },
        201,
      );
    } catch (err) {
      return mapImeError(c, err);
    }
  });

  // --- Zone 2: Strictly Isolated `/api/ime/*` ES256 P-256 DPoP Middleware ---
  app.use("/api/ime/*", async (c, next) => {
    const authHeader = c.req.header("authorization") ?? "";
    const dpopHeader = c.req.header("dpop") ?? "";
    const requiredScope = resolveRequiredImeScope(c.req.method, c.req.path);
    try {
      const imeAuth = deps.imePairing.verifyDpopAccess({
        authorizationHeader: authHeader,
        dpopProof: dpopHeader,
        method: c.req.method,
        url: c.req.url,
        requiredScope,
      });
      c.set("imeAuth", imeAuth);
      await next();
    } catch (err) {
      return mapImeError(c, err);
    }
  });

  app.get("/api/ime/health", (c) => {
    const imeAuth = c.get("imeAuth")!;
    return c.json(buildImeHealthResponse(imeAuth, deps.nowMs));
  });

  app.post("/api/ime/assist", async (c) => {
    const imeAuth = c.get("imeAuth")!;
    const parsed = await parseJsonBody(c.req.raw, ImeAssistRequestSchema);
    if (!parsed.ok) return c.json({ error: "invalid_request", message: parsed.error }, 400);
    if (parsed.data.spaceId && !imeAuth.allowedSpaceIds.includes(parsed.data.spaceId)) {
      return c.json(
        { error: "space_not_authorized", message: "IME device is not authorized to access the requested space" },
        403,
      );
    }
    if (parsed.data.spaceId) {
      const targetSpace = deps.store.getSpace(parsed.data.spaceId);
      if (targetSpace && isSpaceCompartmentShredded(deps, targetSpace)) {
        return c.json(
          { error: "CompartmentShredded", message: `Compartment '${targetSpace.compartmentId}' was crypto-shredded` },
          410,
        );
      }
    }

    let modelRoute: ImeModelRouteConfig | null = null;
    if (deps.defaultModel?.provider && deps.defaultModel?.modelId) {
      // Strictly resolve global provider keys ONLY (never space-scoped secrets) for IME assist.
      const apiKey = await resolveProviderApiKey(
        deps,
        deps.defaultModel.provider,
        null,
        { ok: true, isHuman: true, principal: `ime:${imeAuth.deviceId}` },
      );
      if (canCallProviderModel(deps, deps.defaultModel.provider, deps.defaultModel.modelId, apiKey)) {
        modelRoute = {
          provider: deps.defaultModel.provider,
          modelId: deps.defaultModel.modelId,
          ...(apiKey ? { apiKey } : {}),
        };
      }
    }

    const streamAbort = new AbortController();
    const onReqAbort = () => streamAbort.abort(c.req.raw.signal.reason ?? new Error("ClientDisconnected"));
    if (c.req.raw.signal.aborted) {
      streamAbort.abort(c.req.raw.signal.reason ?? new Error("ClientDisconnected"));
    } else {
      c.req.raw.signal.addEventListener("abort", onReqAbort, { once: true });
    }

    const memoryLookup = createMemoryStoreImeLookup(deps.memoryStore, {
      scanner: deps.scanner,
      allowedSpaceIds: imeAuth.allowedSpaceIds,
      getExclusions: () => collectLiveMemoryExclusions(deps),
    });
    const enc = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const ev of streamImeAssist({
            auth: imeAuth,
            request: parsed.data,
            modelPort: deps.modelPort,
            modelRoute,
            memoryLookup,
            redactor: deps.redactor,
            scanner: deps.scanner,
            signal: streamAbort.signal,
          })) {
            if (streamAbort.signal.aborted) break;
            controller.enqueue(enc.encode(formatImeSseEvent(ev)));
          }
        } catch (err) {
          if (!streamAbort.signal.aborted) {
            const msg = err instanceof Error ? err.message : "IME assist stream failed";
            controller.enqueue(
              enc.encode(
                formatImeSseEvent({
                  event: "error",
                  code: "stream_error",
                  message: deps.redactor.redactText(msg).slice(0, 500),
                }),
              ),
            );
          }
        } finally {
          c.req.raw.signal.removeEventListener("abort", onReqAbort);
          try {
            controller.close();
          } catch {
            // Stream already closed/cancelled
          }
        }
      },
      cancel() {
        c.req.raw.signal.removeEventListener("abort", onReqAbort);
        streamAbort.abort(new Error("SseClientDisconnected"));
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-store",
        connection: "keep-alive",
      },
    });
  });

  app.post("/api/ime/events", async (c) => {
    const imeAuth = c.get("imeAuth")!;
    const parsed = await parseJsonBody(c.req.raw, ImeEventCreateRequestSchema);
    if (!parsed.ok) return c.json({ error: "invalid_request", message: parsed.error }, 400);
    if (parsed.data.spaceId) {
      // Enforce grant-level space allowlist BEFORE space lookup to prevent cross-space writes and 404/201 enumeration (B-2).
      if (!imeAuth.allowedSpaceIds.includes(parsed.data.spaceId)) {
        return c.json(
          { error: "space_not_authorized", message: "IME device is not authorized for the requested space" },
          403,
        );
      }
      const targetSpace = deps.store.getSpace(parsed.data.spaceId);
      if (!targetSpace) {
        return c.json({ error: "space_not_found", message: "Target space does not exist" }, 404);
      }
      if (isSpaceCompartmentShredded(deps, targetSpace)) {
        return c.json(
          { error: "CompartmentShredded", message: `Compartment '${targetSpace.compartmentId}' was crypto-shredded` },
          410,
        );
      }
    }

    try {
      const outcome = deps.imeInbox.ingestImeEvent(imeAuth, parsed.data);
      const wire = deps.imeInbox.toCreateResponse(outcome);
      if (outcome.accepted && !outcome.deduplicated) {
        deps.store.emitEvent({
          type: "ime.event_ingested",
          spaceId: parsed.data.spaceId ?? null,
          entityId: outcome.eventId,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: {
            deviceId: imeAuth.deviceId,
            type: parsed.data.type,
            hasCommitmentCandidate: outcome.commitmentCandidate !== null,
          },
        });
      }
      return c.json(
        {
          ...wire,
          blocked: outcome.blocked,
          ...(outcome.blockReason ? { blockReason: outcome.blockReason } : {}),
          commitmentCandidate: outcome.commitmentCandidate,
        },
        outcome.accepted && !outcome.deduplicated ? 201 : 200,
      );
    } catch (err) {
      return mapImeError(c, err);
    }
  });

  app.delete("/api/ime/events", async (c) => {
    const imeAuth = c.get("imeAuth")!;
    const rawRange = c.req.query("range");
    if (rawRange !== undefined) {
      if (rawRange !== "24h" && rawRange !== "all") {
        return c.json({ error: "invalid_request", message: "range must be '24h' or 'all'" }, 400);
      }
      try {
        return c.json(deps.imeInbox.deleteDeviceEventsByRange(imeAuth, rawRange));
      } catch (err) {
        return mapImeError(c, err);
      }
    }
    const queryEventId = c.req.query("eventId");
    let reqPayload: unknown;
    if (queryEventId) {
      reqPayload = { eventId: queryEventId };
    } else {
      const raw = await readRawJsonBody(c.req.raw);
      if (!raw.ok) return c.json({ error: "invalid_request", message: raw.error }, 400);
      reqPayload = raw.raw;
    }
    const parsed = ImeEventDeleteRequestSchema.safeParse(reqPayload);
    if (!parsed.success) {
      return c.json({ error: "invalid_request", message: "Valid eventId is required" }, 400);
    }
    try {
      const res = deps.imeInbox.deleteDeviceEvent(imeAuth, parsed.data);
      return c.json(res);
    } catch (err) {
      return mapImeError(c, err);
    }
  });

  app.post("/api/ime/voice/transcribe", async (c) => {
    const parsed = await parseJsonBody(c.req.raw, ImeVoiceTranscribeRequestSchema);
    if (!parsed.ok) return c.json({ error: "invalid_request", message: parsed.error }, 400);
    try {
      const res = await deps.audioPort.transcribeImeVoice(parsed.data, { signal: c.req.raw.signal });
      return c.json(res);
    } catch (err) {
      if (err instanceof AsrUnconfiguredError) {
        return c.json({ error: err.code, code: err.code, message: err.message }, 503);
      }
      if (err instanceof AudioValidationError) {
        return c.json({ error: err.code, code: err.code, message: err.message }, 400);
      }
      return c.json({ error: "voice_transcribe_failed", message: "Voice transcription failed" }, 502);
    }
  });

  app.post("/api/ime/disconnect", async (c) => {
    const imeAuth = c.get("imeAuth")!;
    const parsed = await parseJsonBody(c.req.raw, ImeDisconnectRequestSchema);
    if (!parsed.ok) return c.json({ error: "invalid_request", message: parsed.error }, 400);
    try {
      // NB-R4-1: Persist durable shred intent BEFORE revoking device session so an external DB lock 503
      // never loses the shred request when the device can no longer authenticate to retry.
      if (parsed.data.shredCompartment && parsed.data.deviceId === imeAuth.deviceId) {
        deps.store.markPendingShredCompartment(imeAuth.compartmentId, null, []);
      }
      const res = await deps.imeInbox.disconnectDevice(imeAuth, parsed.data);
      deps.store.emitEvent({
        type: "ime.device_revoked",
        spaceId: null,
        entityId: imeAuth.deviceId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { revokedEpoch: res.revokedEpoch, shredded: res.shredded, selfDisconnect: true },
      });
      return c.json(res);
    } catch (err) {
      return mapImeError(c, err);
    }
  });
}
