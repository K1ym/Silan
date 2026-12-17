import { Hono } from "hono";
import {
  CreateDeliberationInputSchema,
  CreateMandateInputSchema,
  CreateSpaceInputSchema,
  FlipDeliberationInputSchema,
  FlipMandateInputSchema,
  SpendBudgetConfigSchema,
  SpendRecordSchema,
  UpdateSpaceInputSchema,
} from "../../../packages/contracts/src/index.ts";
import type { Microkernel } from "../../../packages/kernel/src/index.ts";
import type {
  CredentialVault,
  KekManager,
  OutputRedactor,
  PreSendSecretScanner,
} from "../../../packages/secrets/src/index.ts";
import { isUnrestrictedHuman, parseJsonBody, resolveAuthorizedSpaceId } from "./route-helpers.ts";
import { registerSecurityRoutes } from "./routes-security.ts";
import type { DaemonStore } from "./store.ts";
import type { DaemonAuthContext, DaemonAuthenticator, DaemonStartupReport } from "./types.ts";

export interface DaemonVariables {
  auth: DaemonAuthContext;
}

export interface DaemonRouterDeps {
  kernel: Microkernel;
  kekManager: KekManager;
  vault: CredentialVault;
  getRedactorForAuth: (auth: DaemonAuthContext) => OutputRedactor;
  scanner: PreSendSecretScanner;
  store: DaemonStore;
  authenticator: DaemonAuthenticator;
  startupReport: DaemonStartupReport;
  syncRedactor: () => void;
  nowMs: () => number;
}

export function createDaemonRouter(deps: DaemonRouterDeps): Hono<{ Variables: DaemonVariables }> {
  const app = new Hono<{ Variables: DaemonVariables }>();

  app.get("/health", (c) => {
    return c.json({
      ok: true,
      status: "ready",
      version: "0.2.0-wave1",
      chainValid: deps.startupReport.chainValid,
      startupPhases: deps.startupReport.phases,
      reconciledCount: deps.startupReport.reconciledEffects.length,
    });
  });

  app.use("/api/*", async (c, next) => {
    const auth = await deps.authenticator({
      authorization: c.req.header("authorization"),
      tokenHeader: c.req.header("x-silan-token"),
      url: new URL(c.req.url),
      method: c.req.method,
    });
    if (!auth.ok) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    c.set("auth", auth);
    await next();

    // Scope-isolated response redaction: never run another space's or global vault secrets
    // as a redaction oracle against non-human or space-bound callers' echoed inputs.
    const scopedRedactor = deps.getRedactorForAuth(auth);
    if (scopedRedactor.size() > 0 && c.res && c.res.body) {
      const contentType = c.res.headers.get("content-type") ?? "";
      if (contentType.includes("json") || contentType.startsWith("text/")) {
        const rawText = await c.res.text();
        const safeText = scopedRedactor.redactText(rawText);
        const headers = new Headers(c.res.headers);
        headers.delete("content-length");
        c.res = new Response(safeText, { status: c.res.status, headers });
      }
    }
  });

  // --- Events catch-up ---
  app.get("/api/events", (c) => {
    const auth = c.get("auth");
    const rawAfter = c.req.query("afterCursor") ?? "0";
    const rawLimit = c.req.query("limit") ?? "100";
    if (!/^\d+$/.test(rawAfter) || !/^\d+$/.test(rawLimit)) {
      return c.json({ error: "InvalidQuery: afterCursor and limit must be non-negative integers" }, 400);
    }
    const afterNum = Number(rawAfter);
    const limitNum = Number(rawLimit);
    if (!Number.isSafeInteger(afterNum) || !Number.isSafeInteger(limitNum)) {
      return c.json({ error: "InvalidQuery: cursor/limit out of safe integer range" }, 400);
    }
    if (!auth.isHuman && auth.spaceId === undefined) {
      return c.json({ error: "SovereignGateDenied: non-human principal lacks bound spaceId" }, 403);
    }
    const batch = deps.store.getEventsAfter(afterNum, limitNum);
    if (isUnrestrictedHuman(auth)) {
      return c.json(batch);
    }
    const allowedSpace = auth.spaceId ?? null;
    return c.json({
      ...batch,
      events: batch.events.filter((e) => e.spaceId === allowedSpace),
    });
  });

  // --- Spaces CRUD ---
  app.post("/api/spaces", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: space creation requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, CreateSpaceInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const space = deps.store.createSpace(parsed.data, deps.kernel.getAuthorityEpoch());
      deps.kekManager.ensureCompartmentKek(deps.kernel, space.compartmentId);
      return c.json({ space }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("ReservedCompartmentId")) return c.json({ error: "ReservedCompartmentId" }, 403);
      if (msg.includes("UNIQUE")) return c.json({ error: "SpaceAlreadyExists" }, 409);
      return c.json({ error: "CreateSpaceFailed" }, 400);
    }
  });

  app.get("/api/spaces", (c) => {
    const auth = c.get("auth");
    if (isUnrestrictedHuman(auth)) {
      return c.json({ spaces: deps.store.listSpaces() });
    }
    if (!auth.spaceId) {
      return c.json({ error: "SovereignGateDenied: principal lacks bound spaceId" }, 403);
    }
    const owned = deps.store.getSpace(auth.spaceId);
    return c.json({ spaces: owned ? [owned] : [] });
  });

  app.get("/api/spaces/:id", (c) => {
    const auth = c.get("auth");
    const targetId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(auth, targetId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    const space = deps.store.getSpace(targetId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    return c.json({ space });
  });

  app.patch("/api/spaces/:id", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: space mutation requires human authority" }, 403);
    }
    const targetId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(auth, targetId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    const parsed = await parseJsonBody(c.req.raw, UpdateSpaceInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const updated = deps.store.updateSpace(targetId, parsed.data, deps.kernel.getAuthorityEpoch());
    if (!updated) return c.json({ error: "SpaceNotFound" }, 404);
    return c.json({ space: updated });
  });

  app.delete("/api/spaces/:id", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: space deletion requires human authority" }, 403);
    }
    const targetId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(auth, targetId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    const deleted = deps.store.deleteSpace(targetId, deps.kernel.getAuthorityEpoch());
    if (!deleted) return c.json({ error: "SpaceNotFound" }, 404);
    return c.json({ deleted: true, space: deleted });
  });

  // --- Mandates ---
  app.post("/api/mandates", async (c) => {
    const parsed = await parseJsonBody(c.req.raw, CreateMandateInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scope = resolveAuthorizedSpaceId(c.get("auth"), parsed.data.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!deps.store.getSpace(parsed.data.spaceId)) {
      return c.json({ error: "SpaceNotFound" }, 404);
    }
    try {
      const mandate = deps.store.createMandate(parsed.data, deps.kernel.getAuthorityEpoch());
      return c.json({ mandate }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("CrossSpaceLinkDenied")) return c.json({ error: "CrossSpaceLinkDenied" }, 403);
      if (msg.includes("UNIQUE")) return c.json({ error: "MandateAlreadyExists" }, 409);
      return c.json({ error: "CreateMandateFailed" }, 400);
    }
  });

  app.get("/api/mandates", (c) => {
    const auth = c.get("auth");
    const rawSpaceId = c.req.query("spaceId");
    if (isUnrestrictedHuman(auth)) {
      return c.json({ mandates: deps.store.listMandates(rawSpaceId || undefined) });
    }
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId || undefined);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!scope.spaceId) return c.json({ mandates: [] });
    return c.json({ mandates: deps.store.listMandates(scope.spaceId) });
  });

  app.get("/api/mandates/:id", (c) => {
    const mandate = deps.store.getMandate(c.req.param("id"));
    if (!mandate) return c.json({ error: "MandateNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(c.get("auth"), mandate.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    return c.json({ mandate });
  });

  app.post("/api/mandates/:id/flip", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: mandate flip requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, FlipMandateInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const existing = deps.store.getMandate(c.req.param("id"));
    if (!existing) return c.json({ error: "MandateNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, existing.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    const previousEpoch = deps.kernel.getAuthorityEpoch();
    const authorityEpoch = deps.kernel.bumpAuthorityEpoch(true);
    const flipped = deps.store.flipMandate(existing.id, parsed.data, authorityEpoch);
    return c.json({ mandate: flipped, previousEpoch, authorityEpoch });
  });

  // --- Deliberations ---
  app.post("/api/deliberations", async (c) => {
    const parsed = await parseJsonBody(c.req.raw, CreateDeliberationInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scope = resolveAuthorizedSpaceId(c.get("auth"), parsed.data.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!deps.store.getSpace(parsed.data.spaceId)) {
      return c.json({ error: "SpaceNotFound" }, 404);
    }
    try {
      const deliberation = deps.store.createDeliberation(parsed.data, deps.kernel.getAuthorityEpoch());
      return c.json({ deliberation }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("CrossSpaceLinkDenied")) return c.json({ error: "CrossSpaceLinkDenied" }, 403);
      if (msg.includes("UNIQUE")) return c.json({ error: "DeliberationAlreadyExists" }, 409);
      return c.json({ error: "CreateDeliberationFailed" }, 400);
    }
  });

  app.get("/api/deliberations", (c) => {
    const auth = c.get("auth");
    const rawSpaceId = c.req.query("spaceId");
    if (isUnrestrictedHuman(auth)) {
      return c.json({ deliberations: deps.store.listDeliberations(rawSpaceId || undefined) });
    }
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId || undefined);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!scope.spaceId) return c.json({ deliberations: [] });
    return c.json({ deliberations: deps.store.listDeliberations(scope.spaceId) });
  });

  app.get("/api/deliberations/:id", (c) => {
    const dlb = deps.store.getDeliberation(c.req.param("id"));
    if (!dlb) return c.json({ error: "DeliberationNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(c.get("auth"), dlb.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    return c.json({ deliberation: dlb });
  });

  app.post("/api/deliberations/:id/flip", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: deliberation flip requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, FlipDeliberationInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const existing = deps.store.getDeliberation(c.req.param("id"));
    if (!existing) return c.json({ error: "DeliberationNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, existing.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!existing.flipConditions.some((fc) => fc.id === parsed.data.flipConditionId)) {
      return c.json({ error: "FlipConditionNotFound" }, 404);
    }

    const previousEpoch = deps.kernel.getAuthorityEpoch();
    const authorityEpoch = deps.kernel.bumpAuthorityEpoch(true);
    const flipped = deps.store.flipDeliberation(existing.id, parsed.data, authorityEpoch);
    return c.json({ ...flipped, previousEpoch, authorityEpoch });
  });

  // --- Spend ledger & budget ---
  app.get("/api/spend", (c) => {
    const auth = c.get("auth");
    const rawSpaceId = c.req.query("spaceId");
    const utcDay = c.req.query("day");
    if (utcDay && !/^\d{4}-\d{2}-\d{2}$/.test(utcDay)) {
      return c.json({ error: "InvalidDay: expected YYYY-MM-DD" }, 400);
    }
    if (isUnrestrictedHuman(auth)) {
      return c.json(deps.store.getSpendSummary({ spaceId: rawSpaceId || undefined, utcDay: utcDay || undefined }));
    }
    const requested = rawSpaceId === undefined ? undefined : rawSpaceId.length > 0 ? rawSpaceId : null;
    const scope = resolveAuthorizedSpaceId(auth, requested);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    return c.json(deps.store.getSpendSummary({ spaceId: scope.spaceId, utcDay: utcDay || undefined }));
  });

  app.post("/api/spend", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: spend ledger recording requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, SpendRecordSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const record = deps.store.recordSpend(parsed.data, deps.kernel.getAuthorityEpoch(), { enforceBudget: true });
      return c.json({ record }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("DailySpendCapExceeded")) return c.json({ error: "DailySpendCapExceeded" }, 402);
      if (msg.includes("TaskSpendCapExceeded")) return c.json({ error: "TaskSpendCapExceeded" }, 402);
      if (msg.includes("UNIQUE")) return c.json({ error: "SpendRecordAlreadyExists" }, 409);
      return c.json({ error: "SpendRecordFailed" }, 400);
    }
  });

  app.put("/api/spend/budget", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: budget cap mutation requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, SpendBudgetConfigSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const budget = deps.store.setSpendBudget(parsed.data);
    return c.json({ budget });
  });

  registerSecurityRoutes(app, deps);
  return app;
}
