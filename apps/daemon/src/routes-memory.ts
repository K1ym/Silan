import type { Hono } from "hono";
import { z } from "zod";
import {
  CompartmentIdSchema,
  IdSchema,
  MemoryCallerModeSchema,
  MemoryLayerSchema,
  MemoryProvenanceLinkInputSchema,
  MemoryScopeSchema,
  NonNegativeEpochMsSchema,
  ProvenanceTierSchema,
  SpaceIdSchema,
  WorldScopeSchema,
} from "../../../packages/contracts/src/index.ts";
import {
  CompartmentShreddedError,
  computeMemoryBudgets,
  CrossSpaceCheckpointError,
  CrossSpaceMemoryAccessError,
  MemoryArchivedError,
  MemorySuppressedError,
  MemoryValidationError,
} from "../../../packages/memory/src/index.ts";
import {
  deriveActorId,
  isReservedCompartmentId,
  isUnrestrictedHuman,
  parseJsonBody,
  resolveAuthorizedSpaceId,
} from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { isBotCompartmentShredded, isSpaceCompartmentShredded } from "./runtime-basis.ts";
import { collectLiveMemoryExclusions, resolveMemoryReadAccess } from "./runtime-bot-turn.ts";
import { getScannerForAuth } from "./runtime-tools.ts";
import { searchMemoryWithLineageExpansion, upsertMemoryWithProvenance } from "./routes-lineage.ts";

const UpsertMemoryBodySchema = z
  .object({
    id: IdSchema.optional(),
    lineageId: IdSchema.optional(),
    compartmentId: CompartmentIdSchema.optional(),
    scope: MemoryScopeSchema.default("space"),
    spaceId: SpaceIdSchema.nullable().optional(),
    conversationId: IdSchema.nullable().optional(),
    botId: IdSchema.nullable().optional(),
    layer: MemoryLayerSchema.default("L1"),
    title: z.string().trim().min(1).max(200),
    content: z.string().trim().min(1).max(16_000),
    validFromMs: NonNegativeEpochMsSchema.optional(),
    validToMs: NonNegativeEpochMsSchema.nullable().optional(),
    expiresAtMs: NonNegativeEpochMsSchema.nullable().optional(),
    provenance: ProvenanceTierSchema.optional(),
    worldScope: WorldScopeSchema.default("real"),
    evidenceQuote: z.string().trim().min(1).max(1500),
    sourceRef: z.string().trim().min(1).max(512).optional(),
    confidence: z.number().min(0).max(1).optional(),
    pinned: z.boolean().default(false),
    decayScore: z.number().min(0).max(1).default(1),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
    truthRecordId: IdSchema.optional(),
    bindTruthRecord: z.boolean().optional(),
    links: z.array(MemoryProvenanceLinkInputSchema).max(16).optional(),
  })
  .strict();

const AssembleWindowBodySchema = z
  .object({
    contextWindowTokens: z.number().int().min(1000).max(10_000_000).default(128_000),
    spaceId: SpaceIdSchema.nullable().optional(),
    conversationId: IdSchema.nullable().optional(),
    botId: IdSchema.nullable().optional(),
    callerMode: MemoryCallerModeSchema.optional(),
    allowCrossSpace: z.boolean().default(false),
    includeArchived: z.boolean().default(false),
    targetSpaceIds: z.array(SpaceIdSchema).max(32).optional(),
    disclosedMemoryIds: z.array(IdSchema).max(32).optional(),
    disclosedCompartmentIds: z.array(CompartmentIdSchema).max(16).optional(),
    validAtMs: NonNegativeEpochMsSchema.optional(),
    asOfRecordedMs: NonNegativeEpochMsSchema.optional(),
  })
  .strict();

const SearchMemoryBodySchema = z
  .object({
    query: z.string().trim().min(1).max(500),
    spaceId: SpaceIdSchema.nullable().optional(),
    conversationId: IdSchema.nullable().optional(),
    botId: IdSchema.nullable().optional(),
    callerMode: MemoryCallerModeSchema.optional(),
    allowCrossSpace: z.boolean().default(false),
    includeArchived: z.boolean().default(false),
    targetSpaceIds: z.array(SpaceIdSchema).max(32).optional(),
    disclosedMemoryIds: z.array(IdSchema).max(32).optional(),
    disclosedCompartmentIds: z.array(CompartmentIdSchema).max(16).optional(),
    limit: z.number().int().min(1).max(100).default(20),
    layers: z.array(MemoryLayerSchema).max(3).optional(),
    scopes: z.array(MemoryScopeSchema).max(5).optional(),
    includeHistory: z.boolean().default(false),
    validAtMs: NonNegativeEpochMsSchema.optional(),
    asOfRecordedMs: NonNegativeEpochMsSchema.optional(),
    expandLineage: z.boolean().default(false),
  })
  .strict();

const SuppressMemoryBodySchema = z
  .object({
    id: IdSchema.optional(),
    compartmentId: CompartmentIdSchema.optional(),
    scope: MemoryScopeSchema.default("space"),
    spaceId: SpaceIdSchema.nullable().optional(),
    conversationId: IdSchema.nullable().optional(),
    botId: IdSchema.nullable().optional(),
    topicPattern: z.string().trim().min(1).max(300),
    reason: z.string().trim().min(1).max(500),
    blockAllProvenance: z.boolean().default(false),
  })
  .strict();

const SaveCheckpointBodySchema = z
  .object({
    conversationId: IdSchema,
    spaceId: SpaceIdSchema.nullable().optional(),
    summaryText: z.string().trim().min(1).max(32_000),
    snapshot: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export function registerMemoryRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  app.post("/api/memory", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, UpsertMemoryBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;
    if (body.compartmentId && isReservedCompartmentId(body.compartmentId)) {
      return c.json({ error: "ReservedCompartmentId" }, 403);
    }

    // Server-derived provenance enforcement: non-human principals cannot forge human 'stated' or 'verified' provenance.
    if (!auth.isHuman && (body.provenance === "stated" || body.provenance === "verified")) {
      return c.json(
        { error: "SovereignGateDenied: non-human principal cannot assert 'stated' or 'verified' provenance" },
        403,
      );
    }
    const provenance = body.provenance ?? (auth.isHuman ? "stated" : "inferred");
    const confidence = body.confidence ?? (auth.isHuman ? 1.0 : 0.75);

    const scopeCheck = resolveAuthorizedSpaceId(auth, body.spaceId);
    if (!scopeCheck.ok) return c.json({ error: scopeCheck.error }, scopeCheck.status);
    const effectiveSpaceId =
      (body.scope === "global" || body.scope === "bot") && body.spaceId === undefined ? null : scopeCheck.spaceId;

    if (effectiveSpaceId === null && !isUnrestrictedHuman(auth) && (body.scope === "global" || body.scope === "bot")) {
      return c.json({ error: `SovereignGateDenied: scope '${body.scope}' requires unrestricted human authority` }, 403);
    }

    let compartmentId: string;
    if (body.scope === "bot") {
      if (!body.botId) return c.json({ error: "BotIdRequired: scope 'bot' requires a registered botId" }, 400);
      if (effectiveSpaceId !== null) {
        return c.json({ error: "ScopeMismatch: scope 'bot' must not bind spaceId; use 'botInSpace'" }, 400);
      }
      const bot = deps.store.bots.getBot(body.botId);
      if (!bot) return c.json({ error: `BotNotFound: '${body.botId}'` }, 404);
      if (isBotCompartmentShredded(deps, bot)) {
        return c.json({ error: `CompartmentShredded: bot '${bot.id}' was crypto-shredded` }, 410);
      }
      if (bot.lifecycleState === "archived") return c.json({ error: `BotArchived: wake bot '${bot.id}' first` }, 409);
      if (body.compartmentId && body.compartmentId !== bot.compartmentId) {
        return c.json({ error: "CompartmentMismatch: compartmentId does not match bot" }, 403);
      }
      compartmentId = bot.compartmentId;
    } else if (body.scope === "botInSpace") {
      if (!body.botId) return c.json({ error: "BotIdRequired: scope 'botInSpace' requires a registered botId" }, 400);
      if (effectiveSpaceId === null) return c.json({ error: "SpaceIdRequired: scope 'botInSpace' requires spaceId" }, 400);
      const space = deps.store.getSpace(effectiveSpaceId);
      if (!space) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, space)) {
        return c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410);
      }
      if (space.lifecycleState === "archived") return c.json({ error: `SpaceArchived: wake space '${space.id}' first` }, 409);
      if (!isUnrestrictedHuman(auth)) {
        const mounted = deps.store.bots
          .listSpaceBots(effectiveSpaceId)
          .some((sb) => sb.botId === body.botId && sb.status === "active");
        if (!mounted) {
          return c.json({ error: "BotNotMountedInSpace: bot must be actively mounted in this space" }, 403);
        }
      }
      const bot = deps.store.bots.getBot(body.botId);
      if (!bot) return c.json({ error: `BotNotFound: '${body.botId}'` }, 404);
      if (isBotCompartmentShredded(deps, bot)) {
        return c.json({ error: `CompartmentShredded: bot '${bot.id}' was crypto-shredded` }, 410);
      }
      if (bot.lifecycleState === "archived") return c.json({ error: `BotArchived: wake bot '${bot.id}' first` }, 409);
      if (body.compartmentId && body.compartmentId !== space.compartmentId) {
        return c.json({ error: "CompartmentMismatch: compartmentId does not match space" }, 403);
      }
      compartmentId = space.compartmentId;
    } else if (effectiveSpaceId !== null) {
      const space = deps.store.getSpace(effectiveSpaceId);
      if (!space) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, space)) {
        return c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410);
      }
      if (space.lifecycleState === "archived") return c.json({ error: `SpaceArchived: wake space '${space.id}' first` }, 409);
      if (body.compartmentId && body.compartmentId !== space.compartmentId) {
        return c.json({ error: "CompartmentMismatch: compartmentId does not match space" }, 403);
      }
      compartmentId = space.compartmentId;
    } else {
      compartmentId = body.compartmentId ?? "cmp_global";
      if (isReservedCompartmentId(compartmentId)) {
        return c.json({ error: "ReservedCompartmentId" }, 403);
      }
      if (deps.store.getSpaceByCompartment(compartmentId) || deps.store.bots.getBotByCompartment(compartmentId)) {
        return c.json(
          { error: "CompartmentMismatch: unscoped global memory cannot target a Space- or Bot-owned compartment" },
          403,
        );
      }
    }

    if (
      deps.memoryStore.isCompartmentShredded(compartmentId) ||
      deps.store.isCompartmentShredded(compartmentId) ||
      deps.store.getPendingShredCompartment(compartmentId) !== null
    ) {
      return c.json({ error: `CompartmentShredded: compartment '${compartmentId}' was crypto-shredded` }, 410);
    }

    const scannerToUse = getScannerForAuth(deps, auth);
    const scanRes = scannerToUse.scan(`${body.title}\n${body.content}\n${body.evidenceQuote}`);
    if (!scanRes.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: effectiveSpaceId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { source: "memory.upsert", findingCount: scanRes.findings.length, kinds: scanRes.findings.map((f) => f.kind) },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    if (body.bindTruthRecord || (body.links && body.links.length > 0)) {
      const bound = upsertMemoryWithProvenance(deps, auth, body, { compartmentId, effectiveSpaceId, provenance, confidence });
      if (!bound.ok) return c.json({ error: bound.error }, bound.status);
      return c.json({ entry: bound.entry, ...(bound.edges.length > 0 ? { edges: bound.edges } : {}) }, 201);
    }
    try {
      const entry = deps.memoryStore.upsertEntry({
        id: body.id, lineageId: body.lineageId, compartmentId, scope: body.scope, spaceId: effectiveSpaceId,
        conversationId: body.conversationId ?? null, botId: body.botId ?? null, layer: body.layer,
        title: body.title, content: body.content, validFromMs: body.validFromMs, validToMs: body.validToMs,
        expiresAtMs: body.expiresAtMs, provenance, worldScope: body.worldScope, evidenceQuote: body.evidenceQuote,
        sourceRef: body.sourceRef, confidence, pinned: body.pinned, decayScore: body.decayScore,
        tags: body.tags, truthRecordId: body.truthRecordId, truthVerified: false,
      });
      deps.store.emitEvent({
        type: "memory.upserted", spaceId: entry.spaceId ?? null, entityId: entry.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { compartmentId: entry.compartmentId, scope: entry.scope, layer: entry.layer, revision: entry.revision, ...(entry.botId ? { botId: entry.botId } : {}) },
      });
      return c.json({ entry }, 201);
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      if (err instanceof MemoryArchivedError) return c.json({ error: err.message }, 409);
      if (err instanceof MemorySuppressedError) return c.json({ error: "MemorySuppressed" }, 409);
      if (err instanceof MemoryValidationError) return c.json({ error: err.message }, 400);
      return c.json({ error: err instanceof Error ? err.message : "MemoryUpsertFailed" }, 400);
    }
  });

  const handleAssembleWindow = (
    auth: DaemonVariables["auth"],
    params: z.infer<typeof AssembleWindowBodySchema>,
  ) => {
    const resolved = resolveMemoryReadAccess(deps, auth, params);
    if (!resolved.ok) return resolved;
    try {
      const budgets = computeMemoryBudgets(params.contextWindowTokens);
      const l0 = deps.memoryStore.assembleL0(params.contextWindowTokens, resolved.ctx);
      const l1 = deps.memoryStore.assembleL1(params.contextWindowTokens, resolved.ctx);
      return { ok: true as const, data: { budgets, l0, l1 } };
    } catch (err) {
      if (err instanceof CrossSpaceMemoryAccessError) return { ok: false as const, status: 403 as const, error: err.message };
      if (err instanceof MemoryValidationError) return { ok: false as const, status: 400 as const, error: err.message };
      return { ok: false as const, status: 400 as const, error: err instanceof Error ? err.message : "AssembleWindowFailed" };
    }
  };

  app.get("/api/memory/window", (c) => {
    const rawW = c.req.query("contextWindowTokens");
    const parsedW = rawW ? Number(rawW) : 128_000;
    const rawValidAt = c.req.query("validAtMs");
    const rawAsOf = c.req.query("asOfRecordedMs");
    const parsed = AssembleWindowBodySchema.safeParse({
      contextWindowTokens: Number.isFinite(parsedW) ? Math.floor(parsedW) : 128_000,
      spaceId: c.req.query("spaceId") || undefined,
      conversationId: c.req.query("conversationId") || undefined,
      botId: c.req.query("botId") || undefined,
      callerMode: c.req.query("callerMode") || undefined,
      allowCrossSpace: c.req.query("allowCrossSpace") === "true",
      includeArchived: c.req.query("includeArchived") === "true",
      ...(rawValidAt ? { validAtMs: Number(rawValidAt) } : {}),
      ...(rawAsOf ? { asOfRecordedMs: Number(rawAsOf) } : {}),
    });
    if (!parsed.success) return c.json({ error: "InvalidWindowQuery" }, 400);
    const res = handleAssembleWindow(c.get("auth"), parsed.data);
    if (!res.ok) return c.json({ error: res.error }, res.status);
    return c.json(res.data);
  });

  app.post("/api/memory/window", async (c) => {
    const parsed = await parseJsonBody(c.req.raw, AssembleWindowBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const res = handleAssembleWindow(c.get("auth"), parsed.data);
    if (!res.ok) return c.json({ error: res.error }, res.status);
    return c.json(res.data);
  });

  app.post("/api/memory/search", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, SearchMemoryBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;
    const resolved = resolveMemoryReadAccess(deps, auth, body);
    if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);

    try {
      if (body.expandLineage) {
        const exp = searchMemoryWithLineageExpansion(deps, resolved, body);
        if (!exp.ok) return c.json({ error: exp.error }, exp.status);
        return c.json({ hits: exp.hits });
      }
      const hits = deps.memoryStore.searchMemory(
        {
          query: body.query, limit: body.limit, layers: body.layers, scopes: body.scopes,
          includeHistory: body.includeHistory, includeArchived: body.includeArchived,
          validAtMs: body.validAtMs, asOfRecordedMs: body.asOfRecordedMs,
        },
        resolved.ctx,
      );
      return c.json({ hits });
    } catch (err) {
      if (err instanceof CrossSpaceMemoryAccessError) return c.json({ error: err.message }, 403);
      return c.json({ error: err instanceof Error ? err.message : "MemorySearchFailed" }, 400);
    }
  });

  app.post("/api/memory/suppress", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: memory suppression requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, SuppressMemoryBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;
    if (body.compartmentId && isReservedCompartmentId(body.compartmentId)) {
      return c.json({ error: "ReservedCompartmentId" }, 403);
    }

    const scopeCheck = resolveAuthorizedSpaceId(auth, body.spaceId);
    if (!scopeCheck.ok) return c.json({ error: scopeCheck.error }, scopeCheck.status);
    const effectiveSpaceId =
      (body.scope === "global" || body.scope === "bot") && body.spaceId === undefined ? null : scopeCheck.spaceId;

    let compartmentId: string;
    if (body.scope === "bot") {
      if (!isUnrestrictedHuman(auth)) {
        return c.json({ error: "SovereignGateDenied: bot suppression requires unrestricted human authority" }, 403);
      }
      if (!body.botId) return c.json({ error: "BotIdRequired: scope 'bot' requires a registered botId" }, 400);
      if (effectiveSpaceId !== null) return c.json({ error: "ScopeMismatch: scope 'bot' must not bind spaceId" }, 400);
      const bot = deps.store.bots.getBot(body.botId);
      if (!bot) return c.json({ error: `BotNotFound: '${body.botId}'` }, 404);
      if (isBotCompartmentShredded(deps, bot)) return c.json({ error: `CompartmentShredded: bot '${bot.id}'` }, 410);
      if (body.compartmentId && body.compartmentId !== bot.compartmentId) {
        return c.json({ error: "CompartmentMismatch: compartmentId does not match bot" }, 403);
      }
      compartmentId = bot.compartmentId;
    } else if (body.scope === "botInSpace") {
      if (!body.botId) return c.json({ error: "BotIdRequired: scope 'botInSpace' requires a registered botId" }, 400);
      if (effectiveSpaceId === null) return c.json({ error: "SpaceIdRequired: scope 'botInSpace' requires spaceId" }, 400);
      const space = deps.store.getSpace(effectiveSpaceId);
      if (!space) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
      if (!isUnrestrictedHuman(auth)) {
        const mounted = deps.store.bots.listSpaceBots(effectiveSpaceId).some((sb) => sb.botId === body.botId);
        if (!mounted) return c.json({ error: "BotNotMountedInSpace" }, 403);
      }
      const bot = deps.store.bots.getBot(body.botId);
      if (!bot) return c.json({ error: `BotNotFound: '${body.botId}'` }, 404);
      if (isBotCompartmentShredded(deps, bot)) return c.json({ error: "CompartmentShredded" }, 410);
      if (body.compartmentId && body.compartmentId !== space.compartmentId) {
        return c.json({ error: "CompartmentMismatch: compartmentId does not match space" }, 403);
      }
      compartmentId = space.compartmentId;
    } else if (effectiveSpaceId !== null) {
      const space = deps.store.getSpace(effectiveSpaceId);
      if (!space) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
      if (body.compartmentId && body.compartmentId !== space.compartmentId) {
        return c.json({ error: "CompartmentMismatch: compartmentId does not match space" }, 403);
      }
      compartmentId = space.compartmentId;
    } else {
      if (!isUnrestrictedHuman(auth)) {
        return c.json({ error: "SovereignGateDenied: global suppression requires unrestricted human authority" }, 403);
      }
      compartmentId = body.compartmentId ?? "cmp_global";
      if (isReservedCompartmentId(compartmentId)) return c.json({ error: "ReservedCompartmentId" }, 403);
      if (deps.store.getSpaceByCompartment(compartmentId) || deps.store.bots.getBotByCompartment(compartmentId)) {
        return c.json(
          { error: "CompartmentMismatch: global suppression cannot target a Space- or Bot-owned compartment" },
          403,
        );
      }
    }

    if (
      deps.memoryStore.isCompartmentShredded(compartmentId) ||
      deps.store.isCompartmentShredded(compartmentId) ||
      deps.store.getPendingShredCompartment(compartmentId) !== null
    ) {
      return c.json({ error: `CompartmentShredded: compartment '${compartmentId}' was crypto-shredded` }, 410);
    }

    try {
      const suppression = deps.memoryStore.addSuppression({
        id: body.id,
        compartmentId,
        scope: body.scope,
        spaceId: effectiveSpaceId,
        conversationId: body.conversationId ?? null,
        botId: body.botId ?? null,
        topicPattern: body.topicPattern,
        reason: body.reason,
        createdBy: deriveActorId(auth),
        blockAllProvenance: body.blockAllProvenance,
      });
      deps.store.emitEvent({
        type: "memory.suppressed",
        spaceId: effectiveSpaceId,
        entityId: suppression.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          compartmentId: suppression.compartmentId,
          scope: suppression.scope,
          blockAllProvenance: suppression.blockAllProvenance,
          ...(suppression.botId ? { botId: suppression.botId } : {}),
        },
      });
      return c.json({ suppression }, 201);
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      return c.json({ error: err instanceof Error ? err.message : "SuppressMemoryFailed" }, 400);
    }
  });

  app.get("/api/memory/suppressions", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: reading suppression rules requires human authority" }, 403);
    }
    const excl = collectLiveMemoryExclusions(deps);
    const exclCmps = new Set(excl.excludedCompartmentIds ?? []);
    const exclBots = new Set(excl.excludedBotIds ?? []);
    const all = deps.memoryStore
      .listSuppressions({ includeInactive: c.req.query("includeInactive") === "true" })
      .filter((s) => !exclCmps.has(s.compartmentId) && !(s.botId && exclBots.has(s.botId)));
    if (isUnrestrictedHuman(auth)) return c.json({ suppressions: all });
    if (!auth.spaceId) return c.json({ suppressions: [] });
    return c.json({ suppressions: all.filter((s) => s.spaceId === auth.spaceId) });
  });

  app.get("/api/memory/access-log", (c) => {
    const auth = c.get("auth");
    const crossSpaceOnly = c.req.query("crossSpaceOnly") === "true";
    const rawLimit = Number(c.req.query("limit") ?? "100");
    const limit = Number.isFinite(rawLimit) ? Math.min(1000, Math.max(1, Math.floor(rawLimit))) : 100;
    const entries = deps.memoryStore.queryAccessLog({ crossSpaceOnly, limit });
    if (isUnrestrictedHuman(auth)) return c.json({ entries });
    if (!auth.spaceId) return c.json({ entries: [] });
    return c.json({
      entries: entries.filter((e) => e.callerSpaceId === auth.spaceId || e.targetSpaceId === auth.spaceId),
    });
  });

  app.post("/api/memory/checkpoints", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, SaveCheckpointBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scopeCheck = resolveAuthorizedSpaceId(auth, parsed.data.spaceId);
    if (!scopeCheck.ok) return c.json({ error: scopeCheck.error }, scopeCheck.status);
    const touched: string[] = [];
    if (scopeCheck.spaceId) {
      const space = deps.store.getSpace(scopeCheck.spaceId);
      if (!space) return c.json({ error: "SpaceNotFound" }, 404);
      if (
        deps.memoryStore.isCompartmentShredded(space.compartmentId) ||
        deps.store.isCompartmentShredded(space.compartmentId) ||
        deps.store.getPendingShredCompartment(space.compartmentId) !== null
      ) {
        return c.json(
          { error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` },
          410,
        );
      }
      touched.push(space.compartmentId);
    }
    try {
      const checkpoint = deps.memoryStore.saveCheckpoint({
        conversationId: parsed.data.conversationId,
        spaceId: scopeCheck.spaceId,
        summaryText: parsed.data.summaryText,
        snapshot: parsed.data.snapshot,
        touchedCompartments: touched,
      });
      return c.json({ checkpoint }, 201);
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      if (err instanceof CrossSpaceCheckpointError) return c.json({ error: err.message }, 403);
      return c.json({ error: err instanceof Error ? err.message : "SaveCheckpointFailed" }, 400);
    }
  });

  app.get("/api/memory/checkpoints/:conversationId", (c) => {
    const auth = c.get("auth");
    const cp = deps.memoryStore.getCheckpoint(c.req.param("conversationId"));
    if (!cp || (!isUnrestrictedHuman(auth) && cp.spaceId !== auth.spaceId)) {
      return c.json({ error: "CheckpointNotFound" }, 404);
    }
    return c.json({ checkpoint: cp });
  });

  app.get("/api/memory/:id", (c) => {
    const callerModeParam = c.req.query("callerMode") || undefined;
    const callerMode = callerModeParam ? MemoryCallerModeSchema.safeParse(callerModeParam) : null;
    if (callerMode && !callerMode.success) return c.json({ error: "InvalidCallerMode" }, 400);
    const includeArchived = c.req.query("includeArchived") === "true";
    const resolved = resolveMemoryReadAccess(deps, c.get("auth"), {
      spaceId: c.req.query("spaceId") || undefined,
      conversationId: c.req.query("conversationId") || null,
      botId: c.req.query("botId") || null,
      callerMode: callerMode?.data,
      allowCrossSpace: c.req.query("allowCrossSpace") === "true",
      includeArchived,
    });
    if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);

    try {
      const entry = deps.memoryStore.openMemory(c.req.param("id"), resolved.ctx, {
        includeExpired: c.req.query("includeExpired") === "true",
        includeHistory: c.req.query("includeHistory") === "true",
        includeArchived,
      });
      if (!entry) return c.json({ error: "MemoryNotFound" }, 404);
      return c.json({ entry });
    } catch (err) {
      if (err instanceof CrossSpaceMemoryAccessError) return c.json({ error: err.message }, 403);
      return c.json({ error: err instanceof Error ? err.message : "OpenMemoryFailed" }, 400);
    }
  });

  app.get("/api/memory/:id/evidence", (c) => {
    const callerModeParam = c.req.query("callerMode") || undefined;
    const callerMode = callerModeParam ? MemoryCallerModeSchema.safeParse(callerModeParam) : null;
    if (callerMode && !callerMode.success) return c.json({ error: "InvalidCallerMode" }, 400);
    const includeArchived = c.req.query("includeArchived") === "true";
    const resolved = resolveMemoryReadAccess(deps, c.get("auth"), {
      spaceId: c.req.query("spaceId") || undefined,
      conversationId: c.req.query("conversationId") || null,
      botId: c.req.query("botId") || null,
      callerMode: callerMode?.data,
      allowCrossSpace: c.req.query("allowCrossSpace") === "true",
      includeArchived,
    });
    if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);

    try {
      const evidence = deps.memoryStore.readMemoryEvidence(c.req.param("id"), resolved.ctx, {
        includeExpired: c.req.query("includeExpired") === "true",
        includeHistory: c.req.query("includeHistory") === "true",
        includeArchived,
      });
      if (!evidence) return c.json({ error: "MemoryNotFound" }, 404);
      return c.json({ evidence });
    } catch (err) {
      if (err instanceof CrossSpaceMemoryAccessError) return c.json({ error: err.message }, 403);
      return c.json({ error: err instanceof Error ? err.message : "ReadEvidenceFailed" }, 400);
    }
  });
}
