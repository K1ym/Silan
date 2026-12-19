import type { Context, Hono } from "hono";
import { IdSchema } from "../../../packages/contracts/src/index.ts";
import { isUnrestrictedHuman, resolveAuthorizedSpaceId } from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { isBotCompartmentShredded, isSpaceCompartmentShredded } from "./runtime-basis.ts";
import {
  deleteBotConversationInDb,
  deleteSpaceConversationInDb,
  listBotConversationsInDb,
  listBotTurnsPaginatedInDb,
  listSpaceConversationsInDb,
  listSpaceTurnsPaginatedInDb,
} from "./store-settings.ts";

function parseTurnsQuery(
  c: Context<{ Variables: DaemonVariables }>,
):
  | { ok: true; conversationId?: string; limit: number; beforeMs?: number }
  | { ok: false; error: string } {
  const rawConv = c.req.query("conversationId");
  let conversationId: string | undefined;
  if (rawConv !== undefined && rawConv.length > 0) {
    const parsedConv = IdSchema.safeParse(rawConv);
    if (!parsedConv.success) return { ok: false, error: "InvalidConversationId" };
    conversationId = parsedConv.data;
  }

  const rawLimit = c.req.query("limit");
  let limit = 50;
  if (rawLimit !== undefined && rawLimit.length > 0) {
    if (!/^\d+$/.test(rawLimit)) {
      return { ok: false, error: "InvalidLimit: limit must be an integer between 1 and 200" };
    }
    const n = Number(rawLimit);
    if (!Number.isSafeInteger(n) || n < 1 || n > 200) {
      return { ok: false, error: "InvalidLimit: limit must be an integer between 1 and 200" };
    }
    limit = n;
  }

  const rawBefore = c.req.query("beforeMs");
  let beforeMs: number | undefined;
  if (rawBefore !== undefined && rawBefore.length > 0) {
    if (!/^\d+$/.test(rawBefore)) {
      return { ok: false, error: "InvalidBeforeMs: beforeMs must be a non-negative integer" };
    }
    const n = Number(rawBefore);
    if (!Number.isSafeInteger(n) || n < 0) {
      return { ok: false, error: "InvalidBeforeMs: beforeMs out of safe integer range" };
    }
    beforeMs = n;
  }

  return { ok: true, conversationId, limit, beforeMs };
}

function collectSpaceHistoryExclusions(deps: DaemonRouterDeps): {
  excludedBotIds: Set<string>;
  excludedCompartmentIds: Set<string>;
} {
  const excludedBotIds = new Set<string>();
  const excludedCompartmentIds = new Set<string>();
  for (const bot of deps.store.bots.listBots({ includeArchived: true })) {
    if (isBotCompartmentShredded(deps, bot)) {
      excludedBotIds.add(bot.id);
      excludedCompartmentIds.add(bot.compartmentId);
    }
  }
  for (const sp of deps.store.listSpaces({ includeArchived: true })) {
    if (isSpaceCompartmentShredded(deps, sp)) {
      excludedCompartmentIds.add(sp.compartmentId);
    }
  }
  for (const p of deps.store.listPendingShredCompartments()) {
    excludedCompartmentIds.add(p.compartmentId);
  }
  return { excludedBotIds, excludedCompartmentIds };
}

/**
 * Registers persisted chat history & conversation management routes for both Spaces and Bot 1v1 chats.
 */
export function registerConversationRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  // --- Space Conversations & Turns ---
  app.get("/api/spaces/:id/conversations", (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    const exclusions = collectSpaceHistoryExclusions(deps);
    const conversations = listSpaceConversationsInDb(deps.store.getDatabase(), space.id, exclusions);
    return c.json({ spaceId: space.id, conversations });
  });

  app.get("/api/spaces/:id/turns", (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    const q = parseTurnsQuery(c);
    if (!q.ok) return c.json({ error: q.error }, 400);
    const exclusions = collectSpaceHistoryExclusions(deps);
    const turns = listSpaceTurnsPaginatedInDb(deps.store.getDatabase(), space.id, {
      conversationId: q.conversationId,
      limit: q.limit,
      beforeMs: q.beforeMs,
      ...exclusions,
    });
    return c.json({
      spaceId: space.id,
      conversationId: q.conversationId ?? null,
      turns,
    });
  });

  app.delete("/api/spaces/:id/conversations/:convId", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: deleting conversations requires human authority" }, 403);
    }
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    const convId = c.req.param("convId");
    if (!IdSchema.safeParse(convId).success) return c.json({ error: "InvalidConversationId" }, 400);

    const deletedTurns = deleteSpaceConversationInDb(deps.store.getDatabase(), space.id, convId);
    deps.store.emitEvent({
      type: "conversation.deleted",
      spaceId: space.id,
      entityId: convId,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { scope: "space", deletedTurns },
    });
    return c.json({ deleted: true, spaceId: space.id, conversationId: convId, deletedTurns });
  });

  // --- Bot 1v1 Direct Conversations & Turns ---
  app.get("/api/bots/:id/conversations", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: listing bot 1v1 conversations requires unrestricted human authority" },
        403,
      );
    }
    const bot = deps.store.bots.getBot(c.req.param("id"));
    if (!bot) return c.json({ error: "BotNotFound" }, 404);
    if (isBotCompartmentShredded(deps, bot)) {
      return c.json({ error: `CompartmentShredded: bot '${bot.id}' was crypto-shredded` }, 410);
    }
    const conversations = listBotConversationsInDb(deps.store.getDatabase(), bot.id);
    return c.json({ botId: bot.id, conversations });
  });

  app.get("/api/bots/:id/turns", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: listing bot 1v1 turns requires unrestricted human authority" },
        403,
      );
    }
    const bot = deps.store.bots.getBot(c.req.param("id"));
    if (!bot) return c.json({ error: "BotNotFound" }, 404);
    if (isBotCompartmentShredded(deps, bot)) {
      return c.json({ error: `CompartmentShredded: bot '${bot.id}' was crypto-shredded` }, 410);
    }
    const q = parseTurnsQuery(c);
    if (!q.ok) return c.json({ error: q.error }, 400);
    const exclusions = collectSpaceHistoryExclusions(deps);
    const turns = listBotTurnsPaginatedInDb(deps.store.getDatabase(), bot.id, {
      conversationId: q.conversationId,
      limit: q.limit,
      beforeMs: q.beforeMs,
      ...exclusions,
    });
    return c.json({
      botId: bot.id,
      conversationId: q.conversationId ?? null,
      turns,
    });
  });

  app.delete("/api/bots/:id/conversations/:convId", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: deleting bot 1v1 conversations requires unrestricted human authority" },
        403,
      );
    }
    const bot = deps.store.bots.getBot(c.req.param("id"));
    if (!bot) return c.json({ error: "BotNotFound" }, 404);
    if (isBotCompartmentShredded(deps, bot)) {
      return c.json({ error: `CompartmentShredded: bot '${bot.id}' was crypto-shredded` }, 410);
    }
    const convId = c.req.param("convId");
    if (!IdSchema.safeParse(convId).success) return c.json({ error: "InvalidConversationId" }, 400);

    const deletedTurns = deleteBotConversationInDb(deps.store.getDatabase(), bot.id, convId);
    deps.store.emitEvent({
      type: "conversation.deleted",
      spaceId: null,
      entityId: convId,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { scope: "bot", botId: bot.id, deletedTurns },
    });
    return c.json({ deleted: true, botId: bot.id, conversationId: convId, deletedTurns });
  });
}
