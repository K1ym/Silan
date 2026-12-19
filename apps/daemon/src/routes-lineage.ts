import crypto from "node:crypto";
import type { Context, Hono } from "hono";
import {
  CreateMemoryLineageInputSchema,
  IdSchema,
  MemoryCallerModeSchema,
  type MemoryProvenanceEdge,
  type MemoryProvenanceLinkInput,
} from "../../../packages/contracts/src/index.ts";
import type { DepKind } from "../../../packages/kernel/src/index.ts";
import {
  CompartmentShreddedError,
  findMatchingSuppression,
  getAuthorizedMemoryEntryInDb,
  getMemoryEntryRawInDb,
  getOutgoingEdgesForMemory,
  insertProvenanceEdgesInTx,
  listProvenanceEdgesForMemory,
  loadCompiledSuppressions,
  mapMemoryEntryRow,
  MemoryArchivedError,
  MemorySuppressedError,
  MemoryValidationError,
  upsertMemoryEntryInTx,
  type MemoryAccessContext,
  type MemoryEntryRow,
  type MemoryLayer,
  type MemoryScope,
  type ProjectedMemoryEntry,
  type UpsertMemoryEntryInput,
} from "../../../packages/memory/src/index.ts";
import {
  evaluateMemoryClosureForEntry,
  mintMemoryTruthRecord,
  validateProvenanceLinks,
  type ValidatedLink,
} from "./lineage-closure.ts";
import { searchMemoryWithLineageExpansion } from "./lineage-expansion.ts";
import { isUnrestrictedHuman, parseJsonBody, resolveAuthorizedSpaceId } from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import {
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
} from "./runtime-basis.ts";
import { collectLiveMemoryExclusions, resolveMemoryReadAccess } from "./runtime-bot-turn.ts";
import type { DaemonAuthContext } from "./types.ts";

export { evaluateMemoryClosureForEntry, searchMemoryWithLineageExpansion };

function findLatestVerifiedTruthRecordId(deps: DaemonRouterDeps, lineageId: string): string | null {
  const row = deps.memoryStore
    .getDatabase()
    .prepare(
      `SELECT truth_record_id FROM memory_entries
       WHERE lineage_id = ? AND truth_verified = 1 AND truth_record_id IS NOT NULL
       ORDER BY revision DESC LIMIT 1`,
    )
    .get(lineageId) as { truth_record_id: string } | undefined;
  if (!row?.truth_record_id) return null;
  return deps.kernel.getHoldShredState(row.truth_record_id) !== undefined ? row.truth_record_id : null;
}

function runCognitionTx<T>(deps: DaemonRouterDeps, fn: () => T): T {
  const db = deps.memoryStore.getDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function buildRevisionFromSource(
  source: ProjectedMemoryEntry,
  nextMemoryId: string,
  nextRecordedAtMs: number,
  truthRecordId: string,
): UpsertMemoryEntryInput {
  return {
    id: nextMemoryId,
    lineageId: source.lineageId,
    compartmentId: source.compartmentId,
    scope: source.scope,
    spaceId: source.spaceId ?? null,
    conversationId: source.conversationId ?? null,
    botId: source.botId ?? null,
    layer: source.layer,
    title: source.title,
    content: source.content,
    validFromMs: source.validFromMs,
    validToMs: source.validToMs,
    expiresAtMs: source.expiresAtMs,
    recordedAtMs: nextRecordedAtMs,
    provenance: source.provenance,
    worldScope: source.worldScope,
    evidenceQuote: source.evidenceQuote,
    sourceRef: source.sourceRef,
    confidence: source.confidence,
    pinned: source.pinned,
    decayScore: source.decayScore,
    tags: source.tags,
    truthRecordId,
    truthVerified: true,
  };
}

function commitNextVerifiedRevision(
  deps: DaemonRouterDeps,
  auth: DaemonAuthContext,
  source: ProjectedMemoryEntry,
  links: readonly ValidatedLink[],
  ring0Deps: Array<{ targetId: string; kind: DepKind; andGroup?: number }>,
): { entry: ProjectedMemoryEntry; truthRecordId: string; edges: MemoryProvenanceEdge[] } {
  const cogDb = deps.memoryStore.getDatabase();
  const nextMemoryId = `mem_${crypto.randomUUID()}`;
  const nextRecordedAtMs = Math.max(deps.nowMs(), source.recordedAtMs + 1);
  const truthRecordId = mintMemoryTruthRecord(deps, auth, {
    memoryId: nextMemoryId,
    lineageId: source.lineageId,
    compartmentId: source.compartmentId,
    scope: source.scope,
    spaceId: source.spaceId ?? null,
    worldScope: source.worldScope,
    provenance: source.provenance,
    title: source.title,
    content: source.content,
    evidenceQuote: source.evidenceQuote,
    validFromMs: source.validFromMs,
    validToMs: source.validToMs,
    recordedAtMs: nextRecordedAtMs,
    deps: ring0Deps,
  });

  const { entry, edges } = runCognitionTx(deps, () => {
    const nextEntry = upsertMemoryEntryInTx(
      cogDb,
      buildRevisionFromSource(source, nextMemoryId, nextRecordedAtMs, truthRecordId),
      nextRecordedAtMs,
    );
    const createdEdges =
      links.length > 0
        ? insertProvenanceEdgesInTx(
            cogDb,
            links.map((l) => ({
              compartmentId: nextEntry.compartmentId,
              srcId: nextEntry.id,
              srcLineageId: nextEntry.lineageId,
              dstId: l.target.id,
              dstCompartmentId: l.target.compartmentId,
              relation: l.relation,
              andGroup: l.andGroup,
              truthRecordId,
              createdAtMs: nextRecordedAtMs,
            })),
          )
        : [];
    return { entry: nextEntry, edges: createdEdges };
  });
  return { entry, truthRecordId, edges };
}

export function upsertMemoryWithProvenance(
  deps: DaemonRouterDeps,
  auth: DaemonAuthContext,
  body: {
    id?: string;
    lineageId?: string;
    scope: MemoryScope;
    conversationId?: string | null;
    botId?: string | null;
    layer: MemoryLayer;
    title: string;
    content: string;
    validFromMs?: number;
    validToMs?: number | null;
    expiresAtMs?: number | null;
    worldScope: ProjectedMemoryEntry["worldScope"];
    evidenceQuote: string;
    sourceRef?: string;
    pinned: boolean;
    decayScore: number;
    tags: string[];
    truthRecordId?: string;
    bindTruthRecord?: boolean;
    links?: MemoryProvenanceLinkInput[];
  },
  resolved: {
    compartmentId: string;
    effectiveSpaceId: string | null;
    provenance: ProjectedMemoryEntry["provenance"];
    confidence: number;
  },
): { ok: true; entry: ProjectedMemoryEntry; edges: MemoryProvenanceEdge[] } | { ok: false; status: 400 | 403 | 404 | 409 | 410; error: string } {
  if (body.truthRecordId) {
    return { ok: false, status: 400, error: "ValidationError: cannot pass untrusted truthRecordId alongside bindTruthRecord or links" };
  }

  const cogDb = deps.memoryStore.getDatabase();
  const now = deps.nowMs();
  const entryId = body.id ?? `mem_${crypto.randomUUID()}`;
  const lineageId = body.lineageId ?? entryId;

  if (cogDb.prepare(`SELECT id FROM memory_entries WHERE id = ?`).get(entryId)) {
    return { ok: false, status: 400, error: `DuplicateMemoryEntryId: '${entryId}' already exists` };
  }
  const prevHeadRow = cogDb
    .prepare(`SELECT * FROM memory_entries WHERE lineage_id = ? AND is_head = 1`)
    .get(lineageId) as MemoryEntryRow | undefined;
  const prevHead = prevHeadRow ? mapMemoryEntryRow(prevHeadRow) : null;
  if (
    prevHead &&
    (prevHead.compartmentId !== resolved.compartmentId ||
      prevHead.scope !== body.scope ||
      (prevHead.spaceId ?? null) !== resolved.effectiveSpaceId ||
      (prevHead.conversationId ?? null) !== (body.conversationId ?? null) ||
      (prevHead.botId ?? null) !== (body.botId ?? null))
  ) {
    return { ok: false, status: 400, error: `LineageBoundaryViolation: lineage '${lineageId}' cannot change compartment or scope identity` };
  }
  if (prevHead && prevHead.lifecycleState === "archived") {
    return {
      ok: false,
      status: 409,
      error: `MemoryArchived: wake memory lineage '${lineageId}' before writing a new revision`,
    };
  }

  const suppression = findMatchingSuppression(cogDb, {
    scope: body.scope,
    spaceId: resolved.effectiveSpaceId,
    conversationId: body.conversationId ?? null,
    botId: body.botId ?? null,
    provenance: resolved.provenance,
    title: body.title,
    content: body.content,
    evidenceQuote: body.evidenceQuote,
    tags: body.tags,
  });
  if (suppression) return { ok: false, status: 409, error: "MemorySuppressed" };

  const linkRes = validateProvenanceLinks(
    deps,
    auth,
    { id: entryId, lineageId, spaceId: resolved.effectiveSpaceId, botId: body.botId ?? null, conversationId: body.conversationId ?? null, worldScope: body.worldScope },
    body.links ?? [],
    now,
  );
  if (!linkRes.ok) return linkRes;

  const ring0Deps = [...linkRes.ring0Deps];
  const prevVerifiedId = findLatestVerifiedTruthRecordId(deps, lineageId);
  if (prevVerifiedId) {
    ring0Deps.push({ targetId: prevVerifiedId, kind: "causal", andGroup: 0 });
  }

  const recordedAtMs = prevHead ? Math.max(now, prevHead.recordedAtMs + 1) : now;
  const validFromMs = body.validFromMs ?? recordedAtMs;
  const validToMs = body.validToMs ?? null;

  try {
    const truthRecordId = mintMemoryTruthRecord(deps, auth, {
      memoryId: entryId,
      lineageId,
      compartmentId: resolved.compartmentId,
      scope: body.scope,
      spaceId: resolved.effectiveSpaceId,
      worldScope: body.worldScope,
      provenance: resolved.provenance,
      title: body.title,
      content: body.content,
      evidenceQuote: body.evidenceQuote,
      validFromMs,
      validToMs,
      recordedAtMs,
      deps: ring0Deps,
    });

    const { entry, edges } = runCognitionTx(deps, () => {
      const upserted = upsertMemoryEntryInTx(
        cogDb,
        {
          id: entryId, lineageId, compartmentId: resolved.compartmentId, scope: body.scope,
          spaceId: resolved.effectiveSpaceId, conversationId: body.conversationId ?? null, botId: body.botId ?? null,
          layer: body.layer, title: body.title, content: body.content, validFromMs, validToMs,
          expiresAtMs: body.expiresAtMs, recordedAtMs, provenance: resolved.provenance, worldScope: body.worldScope,
          evidenceQuote: body.evidenceQuote, sourceRef: body.sourceRef, confidence: resolved.confidence,
          pinned: body.pinned, decayScore: body.decayScore, tags: body.tags, truthRecordId, truthVerified: true,
        },
        recordedAtMs,
      );
      const insertedEdges =
        linkRes.links.length > 0
          ? insertProvenanceEdgesInTx(
              cogDb,
              linkRes.links.map((l) => ({
                compartmentId: upserted.compartmentId, srcId: upserted.id, srcLineageId: upserted.lineageId,
                dstId: l.target.id, dstCompartmentId: l.target.compartmentId, relation: l.relation,
                andGroup: l.andGroup, truthRecordId, createdAtMs: recordedAtMs,
              })),
            )
          : [];
      return { entry: upserted, edges: insertedEdges };
    });

    deps.store.emitEvent({
      type: "memory.upserted",
      spaceId: entry.spaceId ?? null,
      entityId: entry.id,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { compartmentId: entry.compartmentId, scope: entry.scope, layer: entry.layer, revision: entry.revision, truthRecordId, truthVerified: true, ...(entry.botId ? { botId: entry.botId } : {}) },
    });
    if (edges.length > 0) {
      deps.store.emitEvent({
        type: "provenance.linked",
        spaceId: entry.spaceId ?? null,
        entityId: entry.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { newMemoryId: entry.id, lineageId: entry.lineageId, revision: entry.revision, truthRecordId, edgeCount: edges.length, ...(entry.botId ? { botId: entry.botId } : {}) },
      });
    }
    return { ok: true, entry, edges };
  } catch (err) {
    if (err instanceof CompartmentShreddedError) return { ok: false, status: 410, error: err.message };
    if (err instanceof MemoryArchivedError) return { ok: false, status: 409, error: err.message };
    if (err instanceof MemorySuppressedError) return { ok: false, status: 409, error: "MemorySuppressed" };
    if (err instanceof MemoryValidationError) return { ok: false, status: 400, error: err.message };
    const msg = err instanceof Error ? err.message : "MemoryUpsertFailed";
    if (msg.includes("WorldScopeViolation")) return { ok: false, status: 409, error: msg };
    return { ok: false, status: 400, error: msg };
  }
}

function authorizeMemoryWriteSource(
  deps: DaemonRouterDeps,
  auth: DaemonAuthContext,
  memoryId: string,
  requestedSpaceId?: string | null,
): { ok: true; source: ProjectedMemoryEntry } | { ok: false; status: 403 | 404 | 409 | 410; error: string } {
  if (requestedSpaceId !== undefined) {
    const reqScope = resolveAuthorizedSpaceId(auth, requestedSpaceId);
    if (!reqScope.ok) return reqScope;
  }
  const cogDb = deps.memoryStore.getDatabase();
  const source = getMemoryEntryRawInDb(cogDb, memoryId);
  if (!source) return { ok: false, status: 404, error: "MemoryNotFound" };

  if (source.spaceId) {
    const spaceCheck = resolveAuthorizedSpaceId(auth, source.spaceId);
    if (!spaceCheck.ok) return { ok: false, status: 404, error: "MemoryNotFound" };
    if (requestedSpaceId !== undefined && requestedSpaceId !== null && requestedSpaceId !== source.spaceId) {
      return { ok: false, status: 403, error: "CrossSpaceAccessDenied: requested spaceId does not match source memory" };
    }
    const space = deps.store.getSpace(source.spaceId);
    if (space && isSpaceCompartmentShredded(deps, space)) return { ok: false, status: 410, error: `CompartmentShredded: space '${space.id}'` };
    if (space && space.lifecycleState === "archived") return { ok: false, status: 409, error: `SpaceArchived: wake space '${space.id}' first` };
  } else if (!isUnrestrictedHuman(auth)) {
    return { ok: false, status: 404, error: "MemoryNotFound" };
  }

  if (source.botId) {
    const bot = deps.store.bots.getBot(source.botId);
    if (bot && isBotCompartmentShredded(deps, bot)) return { ok: false, status: 410, error: `CompartmentShredded: bot '${bot.id}'` };
    if (bot && bot.lifecycleState === "archived") return { ok: false, status: 409, error: `BotArchived: wake bot '${bot.id}' first` };
  }
  if (isCompartmentShreddedAnywhere(deps, source.compartmentId)) {
    return { ok: false, status: 410, error: `CompartmentShredded: compartment '${source.compartmentId}'` };
  }
  if (source.lifecycleState === "archived") return { ok: false, status: 409, error: `MemoryArchived: wake memory '${source.id}' first` };
  if (!source.isHead) return { ok: false, status: 409, error: `MemoryNotHead: '${source.id}' was superseded; link from current head revision` };
  if (!auth.isHuman && (source.provenance === "stated" || source.provenance === "verified")) {
    return { ok: false, status: 403, error: "SovereignGateDenied: non-human principal cannot mint a new 'stated' or 'verified' revision" };
  }
  if (findMatchingSuppression(cogDb, source) !== null) return { ok: false, status: 409, error: "MemorySuppressed" };
  return { ok: true, source };
}

function resolveReadQuery(deps: DaemonRouterDeps, c: Context<{ Variables: DaemonVariables }>) {
  const callerModeParam = c.req.query("callerMode") || undefined;
  const callerMode = callerModeParam ? MemoryCallerModeSchema.safeParse(callerModeParam) : null;
  if (callerMode && !callerMode.success) return { ok: false as const, status: 400 as const, error: "InvalidCallerMode" };
  const includeArchived = c.req.query("includeArchived") === "true";
  const resolved = resolveMemoryReadAccess(deps, c.get("auth"), {
    spaceId: c.req.query("spaceId") || undefined,
    conversationId: c.req.query("conversationId") || null,
    botId: c.req.query("botId") || null,
    callerMode: callerMode?.data,
    allowCrossSpace: c.req.query("allowCrossSpace") === "true",
    includeArchived,
  });
  return resolved.ok ? { ok: true as const, ctx: resolved.ctx, includeArchived } : resolved;
}

export function registerLineageRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  app.post("/api/lineage", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, CreateMemoryLineageInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const srcRes = authorizeMemoryWriteSource(deps, auth, body.sourceMemoryId, body.spaceId);
    if (!srcRes.ok) return c.json({ error: srcRes.error }, srcRes.status);
    const source = srcRes.source;

    const cogDb = deps.memoryStore.getDatabase();
    const combinedLinks: MemoryProvenanceLinkInput[] = [];
    if (body.inheritPriorLinks) {
      for (const prior of getOutgoingEdgesForMemory(cogDb, source.id)) {
        if (getMemoryEntryRawInDb(cogDb, prior.dstId)) {
          combinedLinks.push({ targetMemoryId: prior.dstId, relation: prior.relation, andGroup: prior.andGroup });
        }
      }
    }
    combinedLinks.push(...body.links);

    const validatedRes = validateProvenanceLinks(
      deps,
      auth,
      { id: source.id, lineageId: source.lineageId, spaceId: source.spaceId ?? null, botId: source.botId ?? null, conversationId: source.conversationId ?? null, worldScope: source.worldScope },
      combinedLinks,
      deps.nowMs(),
    );
    if (!validatedRes.ok) return c.json({ error: validatedRes.error }, validatedRes.status);

    const ring0Deps = [...validatedRes.ring0Deps];
    const priorVerifiedId = findLatestVerifiedTruthRecordId(deps, source.lineageId);
    if (priorVerifiedId) {
      ring0Deps.push({ targetId: priorVerifiedId, kind: "causal", andGroup: 0 });
    }

    try {
      const { entry, truthRecordId, edges } = commitNextVerifiedRevision(deps, auth, source, validatedRes.links, ring0Deps);
      deps.store.emitEvent({
        type: "provenance.linked",
        spaceId: entry.spaceId ?? null,
        entityId: entry.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          sourceMemoryId: source.id, newMemoryId: entry.id, lineageId: entry.lineageId,
          revision: entry.revision, truthRecordId, edgeCount: edges.length, ...(entry.botId ? { botId: entry.botId } : {}), ...(body.note ? { note: body.note } : {}),
        },
      });
      return c.json({ entry, previousMemoryId: source.id, truthRecordId, edges }, 201);
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      if (err instanceof MemoryArchivedError) return c.json({ error: err.message }, 409);
      if (err instanceof MemorySuppressedError) return c.json({ error: "MemorySuppressed" }, 409);
      const msg = err instanceof Error ? err.message : "CreateLineageFailed";
      return c.json({ error: msg }, msg.includes("WorldScopeViolation") ? 409 : 400);
    }
  });

  app.post("/api/memory/:id/bind-truth", (c) => {
    const auth = c.get("auth");
    const memoryId = c.req.param("id");
    if (!IdSchema.safeParse(memoryId).success) return c.json({ error: "InvalidMemoryId" }, 400);
    const srcRes = authorizeMemoryWriteSource(deps, auth, memoryId);
    if (!srcRes.ok) return c.json({ error: srcRes.error }, srcRes.status);
    const source = srcRes.source;

    if (source.truthVerified && source.truthRecordId && deps.kernel.getHoldShredState(source.truthRecordId) === "Active") {
      return c.json({ entry: source, truthRecordId: source.truthRecordId, alreadyVerified: true }, 200);
    }

    const cogDb = deps.memoryStore.getDatabase();
    const priorLinks: MemoryProvenanceLinkInput[] = getOutgoingEdgesForMemory(cogDb, source.id)
      .filter((e) => getMemoryEntryRawInDb(cogDb, e.dstId) !== null)
      .map((e) => ({ targetMemoryId: e.dstId, relation: e.relation, andGroup: e.andGroup }));
    const validatedPrior = validateProvenanceLinks(
      deps,
      auth,
      { id: source.id, lineageId: source.lineageId, spaceId: source.spaceId ?? null, botId: source.botId ?? null, conversationId: source.conversationId ?? null, worldScope: source.worldScope },
      priorLinks,
      deps.nowMs(),
    );
    if (!validatedPrior.ok) return c.json({ error: validatedPrior.error }, validatedPrior.status);

    const bindDeps = [...validatedPrior.ring0Deps];
    const priorVerifiedId = findLatestVerifiedTruthRecordId(deps, source.lineageId);
    if (priorVerifiedId) {
      bindDeps.push({ targetId: priorVerifiedId, kind: "causal", andGroup: 0 });
    }
    const { entry, truthRecordId } = commitNextVerifiedRevision(deps, auth, source, validatedPrior.links, bindDeps);
    deps.store.emitEvent({
      type: "memory.upserted",
      spaceId: entry.spaceId ?? null,
      entityId: entry.id,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { compartmentId: entry.compartmentId, revision: entry.revision, truthRecordId, truthVerified: true, ...(entry.botId ? { botId: entry.botId } : {}) },
    });
    return c.json({ entry, previousMemoryId: source.id, truthRecordId, alreadyVerified: false }, 201);
  });

  app.get("/api/lineage/:kind/:id", (c) => {
    if (c.req.param("kind") !== "memory") return c.json({ error: "UnsupportedLineageKind" }, 400);
    const memoryId = c.req.param("id");
    if (!IdSchema.safeParse(memoryId).success) return c.json({ error: "InvalidMemoryId" }, 400);
    const rq = resolveReadQuery(deps, c);
    if (!rq.ok) return c.json({ error: rq.error }, rq.status);

    const cogDb = deps.memoryStore.getDatabase();
    const now = deps.nowMs();
    const compiledSuppressions = loadCompiledSuppressions(cogDb);
    const includeExpired = c.req.query("includeExpired") === "true";
    const readOpts = { asOfMs: now, includeHistory: true, includeExpired, includeArchived: rq.includeArchived, compiledSuppressions };
    const entry = getAuthorizedMemoryEntryInDb(cogDb, memoryId, rq.ctx, readOpts);
    if (!entry) return c.json({ error: "MemoryNotFound" }, 404);

    const rawEdges = listProvenanceEdgesForMemory(cogDb, entry.id);
    const outgoing = rawEdges.outgoing.filter((e) => getAuthorizedMemoryEntryInDb(cogDb, e.dstId, rq.ctx, readOpts) !== null);
    const incoming = rawEdges.incoming.filter((e) => getAuthorizedMemoryEntryInDb(cogDb, e.srcId, rq.ctx, readOpts) !== null);
    return c.json({
      memoryId: entry.id, lineageId: entry.lineageId, revision: entry.revision,
      truthRecordId: entry.truthRecordId ?? null, truthVerified: entry.truthVerified,
      outgoing, incoming, outgoingCount: outgoing.length, incomingCount: incoming.length,
    });
  });

  app.get("/api/memory/:id/closure", (c) => {
    const auth = c.get("auth");
    const memoryId = c.req.param("id");
    if (!IdSchema.safeParse(memoryId).success) return c.json({ error: "InvalidMemoryId" }, 400);
    const rq = resolveReadQuery(deps, c);
    if (!rq.ok) return c.json({ error: rq.error }, rq.status);

    const cogDb = deps.memoryStore.getDatabase();
    const entry = getAuthorizedMemoryEntryInDb(cogDb, memoryId, rq.ctx, {
      asOfMs: deps.nowMs(), includeHistory: true, includeExpired: true, includeArchived: rq.includeArchived,
    });
    if (!entry) return c.json({ error: "MemoryNotFound" }, 404);

    const rawAllowCross = c.req.query("allowCrossSpace");
    const brainExcl =
      isUnrestrictedHuman(auth) && rq.ctx.callerMode !== "bot" && !rq.ctx.botId && rawAllowCross !== "false"
        ? collectLiveMemoryExclusions(deps, { callerMode: "silan_brain" })
        : null;
    const closureCtx: MemoryAccessContext = brainExcl
      ? {
          ...rq.ctx,
          callerMode: rq.ctx.callerMode ?? "silan_brain",
          allowCrossSpace: true,
          includeAllBots: true,
          excludedCompartmentIds: [
            ...new Set([...(rq.ctx.excludedCompartmentIds ?? []), ...(brainExcl.excludedCompartmentIds ?? [])]),
          ],
          excludedBotIds: [...new Set([...(rq.ctx.excludedBotIds ?? []), ...(brainExcl.excludedBotIds ?? [])])],
        }
      : rq.ctx;
    return c.json({ closure: evaluateMemoryClosureForEntry(deps, entry, closureCtx) });
  });
}
