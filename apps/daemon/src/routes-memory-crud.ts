import type { Hono } from "hono";
import {
  IdSchema,
  MemoryCallerModeSchema,
  MemoryLayerSchema,
  MemoryScopeSchema,
  UpdateMemoryInputSchema,
  type MemoryLayer,
  type MemoryScope,
} from "../../../packages/contracts/src/index.ts";
import {
  CompartmentShreddedError,
  CrossSpaceMemoryAccessError,
  deactivateMemorySuppressionInDb,
  deleteMemoryLineageInDb,
  getMemoryEntryRawInDb,
  getMemorySuppressionByIdInDb,
  listVisibleMemoriesPaginatedInDb,
  MemoryArchivedError,
  MemorySuppressedError,
  MemoryValidationError,
  updateMemoryEntryRevisionInDb,
  type ProjectedMemoryEntry,
} from "../../../packages/memory/src/index.ts";
import { isUnrestrictedHuman, parseJsonBody, resolveAuthorizedSpaceId } from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import {
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
} from "./runtime-basis.ts";
import { resolveMemoryReadAccess } from "./runtime-bot-turn.ts";
import { getScannerForAuth } from "./runtime-tools.ts";
import type { DaemonAuthContext } from "./types.ts";

function authorizeMemoryOwnership(
  deps: DaemonRouterDeps,
  auth: DaemonAuthContext,
  entry: ProjectedMemoryEntry,
  opts: { rejectArchived?: boolean; rejectNonHead?: boolean },
): { ok: true } | { ok: false; status: 404 | 409 | 410; error: string } {
  if (entry.spaceId) {
    const scopeCheck = resolveAuthorizedSpaceId(auth, entry.spaceId);
    if (!scopeCheck.ok) return { ok: false, status: 404, error: "MemoryNotFound" };
    const space = deps.store.getSpace(entry.spaceId);
    if (space && isSpaceCompartmentShredded(deps, space)) {
      return { ok: false, status: 410, error: `CompartmentShredded: space '${space.id}'` };
    }
    if (opts.rejectArchived && space && space.lifecycleState === "archived") {
      return { ok: false, status: 409, error: `SpaceArchived: wake space '${space.id}' first` };
    }
  } else if (!isUnrestrictedHuman(auth)) {
    return { ok: false, status: 404, error: "MemoryNotFound" };
  }

  if (entry.botId) {
    const bot = deps.store.bots.getBot(entry.botId);
    if (bot && isBotCompartmentShredded(deps, bot)) {
      return { ok: false, status: 410, error: `CompartmentShredded: bot '${bot.id}'` };
    }
    if (opts.rejectArchived && bot && bot.lifecycleState === "archived") {
      return { ok: false, status: 409, error: `BotArchived: wake bot '${bot.id}' first` };
    }
  }

  if (isCompartmentShreddedAnywhere(deps, entry.compartmentId)) {
    return { ok: false, status: 410, error: `CompartmentShredded: compartment '${entry.compartmentId}'` };
  }
  if (opts.rejectArchived && entry.lifecycleState === "archived") {
    return { ok: false, status: 409, error: `MemoryArchived: wake memory '${entry.id}' first` };
  }
  if (opts.rejectNonHead && !entry.isHead) {
    return { ok: false, status: 409, error: `MemoryNotHead: '${entry.id}' was superseded; edit current head revision` };
  }
  return { ok: true };
}

/**
 * Registers essential Web Memory CRUD routes (`GET /api/memory`, `PATCH /api/memory/:id`,
 * `DELETE /api/memory/suppressions/:id`, `DELETE /api/memory/:id`).
 * Registered BEFORE parameterized `/api/memory/:id` read routes in `routes.ts`.
 */
export function registerMemoryCrudRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  app.get("/api/memory", (c) => {
    const auth = c.get("auth");
    const rawCallerMode = c.req.query("callerMode") || undefined;
    const callerMode = rawCallerMode ? MemoryCallerModeSchema.safeParse(rawCallerMode) : null;
    if (callerMode && !callerMode.success) return c.json({ error: "InvalidCallerMode" }, 400);

    let layers: MemoryLayer[] | undefined;
    const rawLayer = c.req.query("layer");
    if (rawLayer && rawLayer.trim().length > 0) {
      layers = [];
      for (const token of rawLayer.split(",").map((s) => s.trim()).filter(Boolean)) {
        const p = MemoryLayerSchema.safeParse(token);
        if (!p.success) return c.json({ error: "InvalidLayer: expected L0, L1, or L2" }, 400);
        layers.push(p.data);
      }
    }

    let scopes: MemoryScope[] | undefined;
    const rawScope = c.req.query("scope");
    if (rawScope && rawScope.trim().length > 0) {
      scopes = [];
      for (const token of rawScope.split(",").map((s) => s.trim()).filter(Boolean)) {
        const p = MemoryScopeSchema.safeParse(token);
        if (!p.success) return c.json({ error: "InvalidScope" }, 400);
        scopes.push(p.data);
      }
    }

    const rawLimit = c.req.query("limit");
    let limit = 50;
    if (rawLimit !== undefined && rawLimit.length > 0) {
      if (!/^\d+$/.test(rawLimit)) return c.json({ error: "InvalidLimit: expected integer 1..200" }, 400);
      const n = Number(rawLimit);
      if (!Number.isSafeInteger(n) || n < 1 || n > 200) {
        return c.json({ error: "InvalidLimit: expected integer 1..200" }, 400);
      }
      limit = n;
    }

    const rawOffset = c.req.query("offset");
    let offset = 0;
    if (rawOffset !== undefined && rawOffset.length > 0) {
      if (!/^\d+$/.test(rawOffset)) return c.json({ error: "InvalidOffset: expected non-negative integer" }, 400);
      const n = Number(rawOffset);
      if (!Number.isSafeInteger(n) || n < 0) {
        return c.json({ error: "InvalidOffset: offset out of safe integer range" }, 400);
      }
      offset = n;
    }

    const includeArchived = c.req.query("includeArchived") === "true";
    const resolved = resolveMemoryReadAccess(deps, auth, {
      spaceId: c.req.query("spaceId") || undefined,
      conversationId: c.req.query("conversationId") || null,
      botId: c.req.query("botId") || null,
      callerMode: callerMode?.data,
      allowCrossSpace: c.req.query("allowCrossSpace") === "true",
      includeArchived,
    });
    if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);

    try {
      const page = listVisibleMemoriesPaginatedInDb(deps.memoryStore.getDatabase(), resolved.ctx, deps.nowMs(), {
        layers,
        scopes,
        includeArchived,
        limit,
        offset,
      });
      return c.json(page);
    } catch (err) {
      if (err instanceof CrossSpaceMemoryAccessError) return c.json({ error: err.message }, 403);
      if (err instanceof MemoryValidationError) return c.json({ error: err.message }, 400);
      return c.json({ error: err instanceof Error ? err.message : "ListMemoriesFailed" }, 400);
    }
  });

  // Registered BEFORE `DELETE /api/memory/:id` so static `suppressions` path never collides.
  app.delete("/api/memory/suppressions/:id", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: deleting suppression rules requires human authority" }, 403);
    }
    const id = c.req.param("id");
    if (!IdSchema.safeParse(id).success) return c.json({ error: "InvalidSuppressionId" }, 400);

    const cogDb = deps.memoryStore.getDatabase();
    const existing = getMemorySuppressionByIdInDb(cogDb, id);
    if (!existing) return c.json({ error: "SuppressionNotFound" }, 404);

    if (existing.spaceId !== null) {
      const scopeCheck = resolveAuthorizedSpaceId(auth, existing.spaceId);
      if (!scopeCheck.ok) return c.json({ error: scopeCheck.error }, scopeCheck.status);
      const space = deps.store.getSpace(existing.spaceId);
      if (space && isSpaceCompartmentShredded(deps, space)) {
        return c.json({ error: `CompartmentShredded: space '${space.id}'` }, 410);
      }
    } else if (!isUnrestrictedHuman(auth)) {
      return c.json(
        { error: "SovereignGateDenied: deleting global or bot suppression requires unrestricted human authority" },
        403,
      );
    }

    if (existing.botId) {
      const bot = deps.store.bots.getBot(existing.botId);
      if (bot && isBotCompartmentShredded(deps, bot)) {
        return c.json({ error: `CompartmentShredded: bot '${bot.id}'` }, 410);
      }
    }
    if (isCompartmentShreddedAnywhere(deps, existing.compartmentId)) {
      return c.json({ error: `CompartmentShredded: compartment '${existing.compartmentId}'` }, 410);
    }

    try {
      const deactivated = deactivateMemorySuppressionInDb(cogDb, id);
      if (!deactivated) return c.json({ error: "SuppressionNotFound" }, 404);
      deps.store.emitEvent({
        type: "memory.suppression_deleted",
        spaceId: deactivated.spaceId,
        entityId: deactivated.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          compartmentId: deactivated.compartmentId,
          scope: deactivated.scope,
          ...(deactivated.botId ? { botId: deactivated.botId } : {}),
        },
      });
      return c.json({ deleted: true, suppression: deactivated });
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      return c.json({ error: err instanceof Error ? err.message : "DeleteSuppressionFailed" }, 400);
    }
  });

  app.patch("/api/memory/:id", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: editing memory entries requires human authority" }, 403);
    }
    const id = c.req.param("id");
    if (!IdSchema.safeParse(id).success) return c.json({ error: "InvalidMemoryId" }, 400);

    const parsed = await parseJsonBody(c.req.raw, UpdateMemoryInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const cogDb = deps.memoryStore.getDatabase();
    const existing = getMemoryEntryRawInDb(cogDb, id);
    if (!existing) return c.json({ error: "MemoryNotFound" }, 404);

    const ownerCheck = authorizeMemoryOwnership(deps, auth, existing, {
      rejectArchived: true,
      rejectNonHead: true,
    });
    if (!ownerCheck.ok) return c.json({ error: ownerCheck.error }, ownerCheck.status);

    const scannerToUse = getScannerForAuth(deps, auth);
    const scanSample = [body.title ?? "", body.content ?? "", body.evidenceQuote ?? ""].join("\n");
    const scanRes = scannerToUse.scan(scanSample);
    if (!scanRes.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: existing.spaceId ?? null,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { source: "memory.update", findingCount: scanRes.findings.length, kinds: scanRes.findings.map((f) => f.kind) },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    try {
      const { entry, previousMemoryId } = updateMemoryEntryRevisionInDb(cogDb, existing.id, body, deps.nowMs());
      deps.store.emitEvent({
        type: "memory.upserted",
        spaceId: entry.spaceId ?? null,
        entityId: entry.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          compartmentId: entry.compartmentId,
          scope: entry.scope,
          layer: entry.layer,
          revision: entry.revision,
          previousMemoryId,
          ...(entry.botId ? { botId: entry.botId } : {}),
        },
      });
      return c.json({ entry, previousMemoryId });
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      if (err instanceof MemoryArchivedError) return c.json({ error: err.message }, 409);
      if (err instanceof MemorySuppressedError) return c.json({ error: "MemorySuppressed" }, 409);
      if (err instanceof MemoryValidationError) {
        if (err.message.includes("MemoryNotHead")) return c.json({ error: err.message }, 409);
        if (err.message.includes("MemoryNotFound")) return c.json({ error: "MemoryNotFound" }, 404);
        return c.json({ error: err.message }, 400);
      }
      return c.json({ error: err instanceof Error ? err.message : "UpdateMemoryFailed" }, 400);
    }
  });

  app.delete("/api/memory/:id", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: deleting memory entries requires human authority" }, 403);
    }
    const id = c.req.param("id");
    if (!IdSchema.safeParse(id).success) return c.json({ error: "InvalidMemoryId" }, 400);

    const cogDb = deps.memoryStore.getDatabase();
    const existing = getMemoryEntryRawInDb(cogDb, id);
    if (!existing) return c.json({ error: "MemoryNotFound" }, 404);

    const ownerCheck = authorizeMemoryOwnership(deps, auth, existing, {
      rejectArchived: false,
      rejectNonHead: false,
    });
    if (!ownerCheck.ok) return c.json({ error: ownerCheck.error }, ownerCheck.status);

    try {
      const deleted = deleteMemoryLineageInDb(cogDb, existing.id, deps.nowMs());
      if (!deleted) return c.json({ error: "MemoryNotFound" }, 404);
      deps.store.emitEvent({
        type: "memory.deleted",
        spaceId: deleted.spaceId,
        entityId: deleted.lineageId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          memoryId: existing.id,
          lineageId: deleted.lineageId,
          compartmentId: deleted.compartmentId,
          deletedRevisions: deleted.deletedRevisions,
          ...(existing.botId ? { botId: existing.botId } : {}),
        },
      });
      return c.json({
        deleted: true,
        lineageId: deleted.lineageId,
        deletedRevisions: deleted.deletedRevisions,
      });
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      return c.json({ error: err instanceof Error ? err.message : "DeleteMemoryFailed" }, 400);
    }
  });
}
