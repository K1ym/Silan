import type { Hono } from "hono";
import type { z } from "zod";
import {
  ArchiveActionInputSchema,
  AttachSpaceBotInputSchema,
  CreateBotInputSchema,
  CreateWorkstreamBindingInputSchema,
  UpdateBotInputSchema,
  UpdateSpaceBotInputSchema,
  WakeActionInputSchema,
} from "../../../packages/contracts/src/index.ts";
import {
  archiveBotInSpaceMemoriesInDb,
  CompartmentShreddedError,
  getMemoryLifecycleTargetMetaInDb,
  wakeBotInSpaceMemoriesInDb,
} from "../../../packages/memory/src/index.ts";
import {
  isReservedCompartmentId,
  isUnrestrictedHuman,
  parseJsonBody,
  resolveAuthorizedSpaceId,
} from "./route-helpers.ts";
import { registerBotDirectTurnRoutes } from "./routes-bot-turn.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import {
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
} from "./runtime-basis.ts";

function parseOptionalJson<T extends z.ZodType>(
  req: Request,
  schema: T,
): Promise<{ ok: true; data: z.infer<T> } | { ok: false; error: string }> {
  return req.text().then((raw) => {
    if (!raw.trim()) {
      const parsed = schema.safeParse({});
      return parsed.success ? { ok: true as const, data: parsed.data } : { ok: false as const, error: "InvalidBody" };
    }
    try {
      const json = JSON.parse(raw) as unknown;
      const parsed = schema.safeParse(json);
      if (!parsed.success) return { ok: false as const, error: parsed.error.issues[0]?.message ?? "InvalidBody" };
      return { ok: true as const, data: parsed.data };
    } catch {
      return { ok: false as const, error: "InvalidJsonBody" };
    }
  });
}

export function registerBotRoutes(app: Hono<{ Variables: DaemonVariables }>, deps: DaemonRouterDeps): void {
  // --- First-Class Bot CRUD ---
  app.post("/api/bots", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: bot creation requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, CreateBotInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const targetCmp = parsed.data.compartmentId ?? (parsed.data.id ? `cmp_bot_${parsed.data.id}` : null);
    if (targetCmp) {
      if (isReservedCompartmentId(targetCmp) || targetCmp === "cmp_global") {
        return c.json({ error: "ReservedCompartmentId" }, 403);
      }
      if (deps.store.getSpaceByCompartment(targetCmp)) {
        return c.json({ error: "CompartmentInUseBySpace" }, 409);
      }
      if (
        deps.memoryStore.isCompartmentShredded(targetCmp) ||
        deps.store.isCompartmentShredded(targetCmp) ||
        deps.store.getPendingShredCompartment(targetCmp) !== null
      ) {
        return c.json({ error: `CompartmentAlreadyShredded: '${targetCmp}' cannot be reused` }, 409);
      }
      const cogDb = deps.memoryStore.getDatabase();
      const existingGlobal =
        cogDb.prepare(`SELECT 1 FROM memory_entries WHERE compartment_id = ? AND space_id IS NULL LIMIT 1`).get(targetCmp) ??
        cogDb.prepare(`SELECT 1 FROM memory_suppressions WHERE compartment_id = ? AND space_id IS NULL LIMIT 1`).get(targetCmp);
      if (existingGlobal !== undefined) {
        return c.json(
          { error: "CompartmentInUseByGlobalMemory: cannot bind a Bot to a compartment holding unscoped global memory" },
          409,
        );
      }
    }
    try {
      const bot = deps.store.bots.createBot(parsed.data, deps.kernel.getAuthorityEpoch());
      deps.kekManager.ensureCompartmentKek(deps.kernel, bot.compartmentId);
      return c.json({ bot }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("ReservedCompartmentId")) return c.json({ error: "ReservedCompartmentId" }, 403);
      if (msg.includes("UNIQUE")) return c.json({ error: "BotAlreadyExists: id, handle, or compartmentId already in use" }, 409);
      return c.json({ error: msg || "CreateBotFailed" }, 400);
    }
  });

  app.get("/api/bots", (c) => {
    const auth = c.get("auth");
    const includeArchived = c.req.query("includeArchived") === "true";
    const visibleBots = deps.store.bots
      .listBots({ includeArchived })
      .filter((b) => !isBotCompartmentShredded(deps, b));
    if (isUnrestrictedHuman(auth)) {
      return c.json({ bots: visibleBots });
    }
    if (!auth.spaceId) {
      return c.json({ error: "SovereignGateDenied: principal lacks bound spaceId" }, 403);
    }
    const mountedIds = new Set(deps.store.bots.listSpaceBots(auth.spaceId).map((sb) => sb.botId));
    return c.json({ bots: visibleBots.filter((b) => mountedIds.has(b.id)) });
  });

  app.get("/api/bots/:id", (c) => {
    const auth = c.get("auth");
    const bot = deps.store.bots.getBot(c.req.param("id"));
    if (!bot || isBotCompartmentShredded(deps, bot)) return c.json({ error: "BotNotFound" }, 404);
    const unrestricted = isUnrestrictedHuman(auth);
    if (!unrestricted) {
      const mounted = auth.spaceId
        ? deps.store.bots.listSpaceBots(auth.spaceId).filter((sb) => sb.botId === bot.id)
        : [];
      if (mounted.length === 0) return c.json({ error: "BotNotFound" }, 404);
      return c.json({ bot, spaces: mounted });
    }
    const spaces = deps.store.bots.listBotSpaces(bot.id);
    const archivedMemoryCount = deps.memoryStore.listArchivedMemories({ compartmentId: bot.compartmentId, limit: 200 }).length;
    return c.json({ bot, spaces, archivedMemoryCount });
  });

  app.patch("/api/bots/:id", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: bot mutation requires unrestricted human authority" }, 403);
    }
    const existing = deps.store.bots.getBot(c.req.param("id"));
    if (!existing) return c.json({ error: "BotNotFound" }, 404);
    if (isBotCompartmentShredded(deps, existing)) {
      return c.json({ error: `CompartmentShredded: bot '${existing.id}' was crypto-shredded` }, 410);
    }
    const parsed = await parseJsonBody(c.req.raw, UpdateBotInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const bot = deps.store.bots.updateBot(existing.id, parsed.data, deps.kernel.getAuthorityEpoch());
      if (!bot) return c.json({ error: "BotNotFound" }, 404);
      return c.json({ bot });
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) return c.json({ error: "BotHandleConflict" }, 409);
      return c.json({ error: msg || "UpdateBotFailed" }, 400);
    }
  });

  // --- Formalized Forgetting: Bot Archive & Wake (shred pre-checked BEFORE any mutation) ---
  app.post("/api/bots/:id/archive", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: bot archive requires unrestricted human authority" }, 403);
    }
    const parsed = await parseOptionalJson(c.req.raw, ArchiveActionInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const existing = deps.store.bots.getBot(c.req.param("id"));
    if (!existing) return c.json({ error: "BotNotFound" }, 404);
    if (isBotCompartmentShredded(deps, existing)) {
      return c.json({ error: `CompartmentShredded: bot '${existing.id}' was crypto-shredded` }, 410);
    }
    try {
      const archivedMemories = deps.memoryStore.archiveCompartmentMemories(existing.compartmentId, {
        archiveWeight: parsed.data.archiveWeight,
      });
      const archivedBotInSpaceCount = archiveBotInSpaceMemoriesInDb(
        deps.memoryStore.getDatabase(),
        existing.id,
        deps.nowMs(),
        parsed.data.archiveWeight,
      );
      const bot = deps.store.bots.archiveBot(existing.id, deps.kernel.getAuthorityEpoch(), parsed.data.reason);
      return c.json({ bot, archivedMemories, archivedBotInSpaceCount });
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      return c.json({ error: err instanceof Error ? err.message : "ArchiveBotFailed" }, 400);
    }
  });

  app.post("/api/bots/:id/wake", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: bot wake requires unrestricted human authority" }, 403);
    }
    const parsed = await parseOptionalJson(c.req.raw, WakeActionInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const existing = deps.store.bots.getBot(c.req.param("id"));
    if (!existing) return c.json({ error: "BotNotFound" }, 404);
    if (isBotCompartmentShredded(deps, existing)) {
      return c.json({ error: `CompartmentShredded: bot '${existing.id}' was crypto-shredded` }, 410);
    }
    try {
      const wokenMemories = deps.memoryStore.wakeCompartmentMemories(existing.compartmentId, {
        restoreWeight: parsed.data.restoreWeight,
      });
      const activeSpaceIds = deps.store
        .listSpaces()
        .filter((s) => !isSpaceCompartmentShredded(deps, s))
        .map((s) => s.id);
      const wokenBotInSpaceCount = wakeBotInSpaceMemoriesInDb(
        deps.memoryStore.getDatabase(),
        existing.id,
        activeSpaceIds,
        parsed.data.restoreWeight,
      );
      const bot = deps.store.bots.wakeBot(existing.id, deps.kernel.getAuthorityEpoch(), parsed.data.reason);
      return c.json({ bot, wokenMemories, wokenBotInSpaceCount });
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      return c.json({ error: err instanceof Error ? err.message : "WakeBotFailed" }, 400);
    }
  });

  // --- Formalized Forgetting: Space Archive & Wake (shred pre-checked BEFORE any mutation) ---
  app.post("/api/spaces/:id/archive", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: space archive requires human authority" }, 403);
    const spaceId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(auth, spaceId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    const parsed = await parseOptionalJson(c.req.raw, ArchiveActionInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const existing = deps.store.getSpace(spaceId);
    if (!existing) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, existing)) {
      return c.json({ error: `CompartmentShredded: space '${existing.id}' was crypto-shredded` }, 410);
    }
    try {
      const archivedMemories = deps.memoryStore.archiveCompartmentMemories(existing.compartmentId, {
        archiveWeight: parsed.data.archiveWeight,
      });
      const space = deps.store.bots.archiveSpace(spaceId, deps.kernel.getAuthorityEpoch(), parsed.data.reason);
      return c.json({ space, archivedMemories });
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      return c.json({ error: err instanceof Error ? err.message : "ArchiveSpaceFailed" }, 400);
    }
  });

  app.post("/api/spaces/:id/wake", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: space wake requires human authority" }, 403);
    const spaceId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(auth, spaceId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    const parsed = await parseOptionalJson(c.req.raw, WakeActionInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const existing = deps.store.getSpace(spaceId);
    if (!existing) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, existing)) {
      return c.json({ error: `CompartmentShredded: space '${existing.id}' was crypto-shredded` }, 410);
    }
    try {
      const archivedBotIds = deps.store.bots
        .listBots({ includeArchived: true })
        .filter((b) => b.lifecycleState === "archived" || isBotCompartmentShredded(deps, b))
        .map((b) => b.id);
      const wokenMemories = deps.memoryStore.wakeCompartmentMemories(existing.compartmentId, {
        restoreWeight: parsed.data.restoreWeight,
        excludeArchivedBotIds: archivedBotIds,
      });
      const space = deps.store.bots.wakeSpace(spaceId, deps.kernel.getAuthorityEpoch(), parsed.data.reason);
      return c.json({ space, wokenMemories });
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      return c.json({ error: err instanceof Error ? err.message : "WakeSpaceFailed" }, 400);
    }
  });

  // --- Formalized Forgetting: Individual Memory Archive & Wake (zero cross-space 500 oracle) ---
  const resolveMemoryLifecycleTarget = (auth: DaemonVariables["auth"], memoryId: string) => {
    const meta = getMemoryLifecycleTargetMetaInDb(deps.memoryStore.getDatabase(), memoryId);
    if (!meta) return { ok: false as const, status: 404 as const, error: "MemoryNotFound" };
    if (meta.spaceId) {
      const check = resolveAuthorizedSpaceId(auth, meta.spaceId);
      if (!check.ok) return { ok: false as const, status: 404 as const, error: "MemoryNotFound" };
      const space = deps.store.getSpace(meta.spaceId);
      if (space && isSpaceCompartmentShredded(deps, space)) {
        return { ok: false as const, status: 410 as const, error: `CompartmentShredded: space '${space.id}'` };
      }
    } else if (!isUnrestrictedHuman(auth)) {
      return { ok: false as const, status: 404 as const, error: "MemoryNotFound" };
    }
    if (meta.botId) {
      const bot = deps.store.bots.getBot(meta.botId);
      if (bot && isBotCompartmentShredded(deps, bot)) {
        return { ok: false as const, status: 410 as const, error: `CompartmentShredded: bot '${bot.id}'` };
      }
    }
    if (isCompartmentShreddedAnywhere(deps, meta.compartmentId)) {
      return { ok: false as const, status: 410 as const, error: `CompartmentShredded: compartment '${meta.compartmentId}'` };
    }
    return { ok: true as const, meta };
  };

  app.post("/api/memory/:id/archive", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: memory archive requires human authority" }, 403);
    const parsed = await parseOptionalJson(c.req.raw, ArchiveActionInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const target = resolveMemoryLifecycleTarget(auth, c.req.param("id"));
    if (!target.ok) return c.json({ error: target.error }, target.status);
    try {
      const result = deps.memoryStore.archiveMemory(target.meta.id, { archiveWeight: parsed.data.archiveWeight });
      if (!result) return c.json({ error: "MemoryNotFound" }, 404);
      deps.store.emitEvent({
        type: "memory.archived",
        spaceId: result.entry.spaceId ?? null,
        entityId: result.entry.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { compartmentId: result.entry.compartmentId, decayScore: result.entry.decayScore, ...(result.entry.botId ? { botId: result.entry.botId } : {}), ...(parsed.data.reason ? { reason: parsed.data.reason } : {}) },
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      return c.json({ error: err instanceof Error ? err.message : "ArchiveMemoryFailed" }, 400);
    }
  });

  app.post("/api/memory/:id/wake", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: memory wake requires human authority" }, 403);
    const parsed = await parseOptionalJson(c.req.raw, WakeActionInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const target = resolveMemoryLifecycleTarget(auth, c.req.param("id"));
    if (!target.ok) return c.json({ error: target.error }, target.status);
    try {
      const result = deps.memoryStore.wakeMemory(target.meta.id, { restoreWeight: parsed.data.restoreWeight });
      if (!result) return c.json({ error: "MemoryNotFound" }, 404);
      deps.store.emitEvent({
        type: "memory.woken",
        spaceId: result.entry.spaceId ?? null,
        entityId: result.entry.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { compartmentId: result.entry.compartmentId, decayScore: result.entry.decayScore, ...(result.entry.botId ? { botId: result.entry.botId } : {}), ...(parsed.data.reason ? { reason: parsed.data.reason } : {}) },
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      return c.json({ error: err instanceof Error ? err.message : "WakeMemoryFailed" }, 400);
    }
  });

  // --- Space <-> Bot Mounting ---
  app.get("/api/spaces/:id/bots", (c) => {
    const spaceId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    if (!deps.store.getSpace(spaceId)) return c.json({ error: "SpaceNotFound" }, 404);
    const spaceBots = deps.store.bots.listSpaceBots(spaceId).map((sb) => {
      const rawBot = deps.store.bots.getBot(sb.botId);
      return {
        ...sb,
        bot: rawBot && !isBotCompartmentShredded(deps, rawBot) ? rawBot : null,
      };
    });
    return c.json({ spaceBots });
  });

  app.post("/api/spaces/:id/bots", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: attaching global bot to space requires unrestricted human authority" }, 403);
    }
    const spaceId = c.req.param("id");
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    if (space.lifecycleState === "archived") {
      return c.json({ error: `SpaceArchived: wake space '${space.id}' before attaching bots` }, 409);
    }
    const parsed = await parseJsonBody(c.req.raw, AttachSpaceBotInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const spaceBot = deps.store.bots.attachBotToSpace(spaceId, parsed.data, deps.kernel.getAuthorityEpoch());
      return c.json({ spaceBot }, 201);
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("BotNotFound")) return c.json({ error: msg }, 404);
      if (msg.includes("BotArchived")) return c.json({ error: msg }, 409);
      return c.json({ error: msg || "AttachSpaceBotFailed" }, 400);
    }
  });

  app.patch("/api/spaces/:id/bots/:botId", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: updating space bot requires human authority" }, 403);
    const spaceId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(auth, spaceId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
    const parsed = await parseJsonBody(c.req.raw, UpdateSpaceBotInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const updated = deps.store.bots.updateSpaceBot(
        spaceId,
        c.req.param("botId"),
        parsed.data,
        deps.kernel.getAuthorityEpoch(),
        { tightenOnly: !isUnrestrictedHuman(auth) },
      );
      if (!updated) return c.json({ error: "SpaceBotNotFound" }, 404);
      return c.json({ spaceBot: updated });
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      const msg = err instanceof Error ? err.message : "UpdateSpaceBotFailed";
      if (msg.includes("SovereignGateDenied")) return c.json({ error: msg }, 403);
      return c.json({ error: msg }, 400);
    }
  });

  app.delete("/api/spaces/:id/bots/:botId", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: detaching space bot requires human authority" }, 403);
    const spaceId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(auth, spaceId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    const detached = deps.store.bots.detachBotFromSpace(spaceId, c.req.param("botId"), deps.kernel.getAuthorityEpoch());
    if (!detached) return c.json({ error: "SpaceBotNotFound" }, 404);
    return c.json({ detached: true });
  });

  // --- Engine-Layer Workstream Bindings ---
  app.get("/api/spaces/:id/workstreams", (c) => {
    const spaceId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    if (!deps.store.getSpace(spaceId)) return c.json({ error: "SpaceNotFound" }, 404);
    const includeArchived = c.req.query("includeArchived") === "true";
    return c.json({ workstreams: deps.store.bots.listWorkstreamBindings(spaceId, { includeArchived }) });
  });

  app.post("/api/spaces/:id/workstreams", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(auth, spaceId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    if (space.lifecycleState === "archived") {
      return c.json({ error: `SpaceArchived: wake space '${space.id}' before binding workstreams` }, 409);
    }
    const parsed = await parseJsonBody(c.req.raw, CreateWorkstreamBindingInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (parsed.data.botId) {
      if (!isUnrestrictedHuman(auth)) {
        const mounted = deps.store.bots
          .listSpaceBots(space.id)
          .some((sb) => sb.botId === parsed.data.botId && sb.status === "active");
        if (!mounted) {
          return c.json({ error: "BotNotMountedInSpace: workstream botId must be actively mounted in this space" }, 403);
        }
      }
      const bot = deps.store.bots.getBot(parsed.data.botId);
      if (!bot) return c.json({ error: "BotNotFound" }, 404);
      if (isBotCompartmentShredded(deps, bot)) return c.json({ error: "CompartmentShredded" }, 410);
      if (bot.lifecycleState === "archived") return c.json({ error: "BotArchived" }, 409);
    }
    try {
      const workstream = deps.store.bots.createWorkstreamBinding(
        space.id,
        space.compartmentId,
        parsed.data,
        deps.kernel.getAuthorityEpoch(),
      );
      return c.json({ workstream }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) return c.json({ error: "WorkstreamAlreadyExists" }, 409);
      return c.json({ error: msg || "CreateWorkstreamFailed" }, 400);
    }
  });

  app.delete("/api/spaces/:id/workstreams/:bindingId", (c) => {
    const spaceId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    const archived = deps.store.bots.archiveWorkstreamBinding(
      spaceId,
      c.req.param("bindingId"),
      deps.kernel.getAuthorityEpoch(),
    );
    if (!archived) return c.json({ error: "WorkstreamNotFound" }, 404);
    return c.json({ workstream: archived });
  });

  registerBotDirectTurnRoutes(app, deps);
}
