import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  MemoryClosureResultSchema,
  type MemoryClosureResult,
  type MemoryProvenanceLinkInput,
} from "../../../packages/contracts/src/index.ts";
import type { DepKind, HoldShredState } from "../../../packages/kernel/src/index.ts";
import {
  assertValidContext,
  detectProvenanceCycle,
  getAuthorizedMemoryEntryInDb,
  getMemoryEntryRawInDb,
  isMemoryEntryReadableByContext,
  loadCompiledSuppressions,
  mapMemoryEntryRow,
  matchesCompiledSuppression,
  type MemoryAccessContext,
  type MemoryEntryRow,
  type MemoryScope,
  type ProjectedMemoryEntry,
} from "../../../packages/memory/src/index.ts";
import { deriveActorId, isUnrestrictedHuman } from "./route-helpers.ts";
import type { DaemonRouterDeps } from "./routes.ts";
import { isBotCompartmentShredded, isCompartmentShreddedAnywhere } from "./runtime-basis.ts";
import { collectLiveMemoryExclusions, resolveMemoryReadAccess } from "./runtime-bot-turn.ts";
import { DAEMON_PORT_ID, HUMAN_PORT_ID, type DaemonAuthContext } from "./types.ts";

export interface Ring0ClosureSnapshot {
  records: Map<string, { compartment: string; holdShredState: HoldShredState; worldScope: string }>;
  depEdges: Array<{ srcId: string; targetId: string; kind: DepKind }>;
}

export interface PrecomputedClosureState {
  snapshot: Ring0ClosureSnapshot;
  forbiddenIds: Set<string>;
}

export interface ValidatedLink {
  target: ProjectedMemoryEntry;
  relation: MemoryProvenanceLinkInput["relation"];
  andGroup: number;
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function inspectRing0ClosureSnapshot(kernelDbPath: string): Ring0ClosureSnapshot {
  const roDb = new DatabaseSync(kernelDbPath, { readOnly: true });
  try {
    const recRows = roDb
      .prepare(`SELECT id, compartment, hold_shred_state, world_scope FROM records`)
      .all() as Array<{ id: string; compartment: string; hold_shred_state: HoldShredState; world_scope: string }>;
    const edgeRows = roDb
      .prepare(`SELECT src_id, target_id, kind FROM dep_edges`)
      .all() as Array<{ src_id: string; target_id: string; kind: DepKind }>;

    const records = new Map<string, { compartment: string; holdShredState: HoldShredState; worldScope: string }>();
    for (const r of recRows) {
      records.set(r.id, { compartment: r.compartment, holdShredState: r.hold_shred_state, worldScope: r.world_scope });
    }
    return {
      records,
      depEdges: edgeRows.map((e) => ({ srcId: e.src_id, targetId: e.target_id, kind: e.kind })),
    };
  } finally {
    roDb.close();
  }
}

export function buildClosureState(deps: DaemonRouterDeps, ctx: MemoryAccessContext): PrecomputedClosureState {
  const snapshot = inspectRing0ClosureSnapshot(deps.kernel.dbPath);
  const forbiddenIds = new Set<string>();
  const shreddedCmpCache = new Map<string, boolean>();
  const isCmpShredded = (cmp: string): boolean => {
    const cached = shreddedCmpCache.get(cmp);
    if (cached !== undefined) return cached;
    const val = isCompartmentShreddedAnywhere(deps, cmp);
    shreddedCmpCache.set(cmp, val);
    return val;
  };

  for (const [recId, rec] of snapshot.records.entries()) {
    if (rec.holdShredState !== "Active" || isCmpShredded(rec.compartment)) {
      forbiddenIds.add(recId);
    }
  }

  const cogDb = deps.memoryStore.getDatabase();
  const normCtx = assertValidContext(ctx);
  const compiledSuppressions = loadCompiledSuppressions(cogDb);
  const excludedBotCmps = new Set<string>(deps.store.bots.getExcludedBotCompartmentIds());
  const includeArchived = normCtx.disclosure.includeArchived;
  const effectiveNowMs = normCtx.validAtMs ?? ctx.asOfMs ?? deps.nowMs();

  const seenVerifiedTruthIds = new Set<string>();
  const memRows = cogDb
    .prepare(`SELECT * FROM memory_entries WHERE truth_record_id IS NOT NULL AND truth_verified = 1`)
    .all() as unknown as MemoryEntryRow[];
  for (const row of memRows) {
    const trId = row.truth_record_id;
    if (!trId) continue;
    const rec = snapshot.records.get(trId);
    if (!rec || rec.compartment !== row.compartment_id) continue;
    seenVerifiedTruthIds.add(trId);

    if (excludedBotCmps.has(row.compartment_id)) {
      const isOwningBot =
        normCtx.disclosure.callerMode === "bot" && normCtx.botId != null && normCtx.botId === row.bot_id;
      if (!isOwningBot) {
        forbiddenIds.add(trId);
        continue;
      }
    }
    if (!includeArchived && row.lifecycle_state === "archived") {
      forbiddenIds.add(trId);
      continue;
    }
    if (row.expires_at !== null && row.expires_at <= effectiveNowMs) {
      forbiddenIds.add(trId);
      continue;
    }
    const entry = mapMemoryEntryRow(row);
    if (!isMemoryEntryReadableByContext(entry, normCtx)) {
      forbiddenIds.add(trId);
      continue;
    }
    if (matchesCompiledSuppression(compiledSuppressions, entry) !== null) {
      forbiddenIds.add(trId);
    }
  }

  // Fail closed on orphaned server-minted `rec_mem_*` Ring-0 records whose cognition projection row
  // was erased (e.g. post-Bot-shred or post-DELETE /api/memory/:id) BEFORE causal taint propagation.
  for (const recId of snapshot.records.keys()) {
    if (recId.startsWith("rec_mem_") && !seenVerifiedTruthIds.has(recId)) {
      forbiddenIds.add(recId);
    }
  }

  // Propagate causal taint transitively through forbiddenIds so `supports` edges cannot launder
  // causally dirty ancestors. Pure `supports` edges are intentionally NOT propagated.
  const causalChildrenByTarget = new Map<string, string[]>();
  for (const e of snapshot.depEdges) {
    if (e.kind !== "causal") continue;
    const list = causalChildrenByTarget.get(e.targetId) ?? [];
    list.push(e.srcId);
    causalChildrenByTarget.set(e.targetId, list);
  }
  const taintQueue = [...forbiddenIds];
  for (let i = 0; i < taintQueue.length; i++) {
    const cur = taintQueue[i]!;
    for (const child of causalChildrenByTarget.get(cur) ?? []) {
      if (!forbiddenIds.has(child)) {
        forbiddenIds.add(child);
        taintQueue.push(child);
      }
    }
  }

  return { snapshot, forbiddenIds };
}

function countForbiddenAncestors(
  candidateId: string,
  snapshot: Ring0ClosureSnapshot,
  forbiddenIds: ReadonlySet<string>,
): number {
  const outBySrc = new Map<string, string[]>();
  for (const e of snapshot.depEdges) {
    if (e.kind !== "causal" && e.kind !== "support") continue;
    const list = outBySrc.get(e.srcId) ?? [];
    list.push(e.targetId);
    outBySrc.set(e.srcId, list);
  }
  const visited = new Set<string>([candidateId]);
  const queue: string[] = [candidateId];
  let forbiddenCount = 0;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (forbiddenIds.has(cur)) forbiddenCount += 1;
    for (const parent of outBySrc.get(cur) ?? []) {
      if (!visited.has(parent)) {
        visited.add(parent);
        queue.push(parent);
      }
    }
  }
  return forbiddenCount;
}

export function evaluateMemoryClosureForEntry(
  deps: DaemonRouterDeps,
  entry: ProjectedMemoryEntry,
  ctx: MemoryAccessContext,
  precomputed?: PrecomputedClosureState,
): MemoryClosureResult {
  if (!entry.truthVerified || !entry.truthRecordId) {
    return MemoryClosureResultSchema.parse({
      memoryId: entry.id,
      truthRecordId: entry.truthRecordId ?? null,
      verifiedTruth: false,
      justified: false,
      clean: false,
      authorized: false,
      publishable: false,
      forbiddenAncestorsDetected: 0,
      note: "Unverified truth record: only server-minted Ring-0 truth records satisfy ternary closure.",
    });
  }

  const state = precomputed ?? buildClosureState(deps, ctx);
  const recMeta = state.snapshot.records.get(entry.truthRecordId);
  if (!recMeta || recMeta.compartment !== entry.compartmentId) {
    return MemoryClosureResultSchema.parse({
      memoryId: entry.id,
      truthRecordId: entry.truthRecordId,
      verifiedTruth: false,
      justified: false,
      clean: false,
      authorized: false,
      publishable: false,
      forbiddenAncestorsDetected: 0,
      note: "Ring-0 truth record missing or compartment mismatch; failing closed.",
    });
  }

  const authorizedIds = new Set<string>([entry.truthRecordId]);
  const closure = deps.kernel.evaluateTernaryClosure(entry.truthRecordId, state.forbiddenIds, authorizedIds);
  const forbiddenAncestorsDetected = countForbiddenAncestors(
    entry.truthRecordId,
    state.snapshot,
    state.forbiddenIds,
  );
  const note = closure.publishable
    ? "Verified via Ring-0 evaluateTernaryClosure over dep_edges and forbiddenIds (chain hash validates headers and content commits, not dep_edges)."
    : !closure.clean
      ? "Blocked by Ring-0 evaluateTernaryClosure: forbidden or shredded causal ancestor detected in dep_edges."
      : !closure.justified
        ? "Blocked by Ring-0 evaluateTernaryClosure: no active DNF support group justifies this revision."
        : "Blocked by Ring-0 evaluateTernaryClosure: caller not authorized for this revision.";

  return MemoryClosureResultSchema.parse({
    memoryId: entry.id,
    truthRecordId: entry.truthRecordId,
    verifiedTruth: true,
    justified: closure.justified,
    clean: closure.clean,
    authorized: closure.authorized,
    publishable: closure.publishable,
    forbiddenAncestorsDetected,
    note,
  });
}

function buildTargetReadContext(
  deps: DaemonRouterDeps,
  auth: DaemonAuthContext,
  source: { spaceId: string | null; botId: string | null; conversationId: string | null },
): { ok: true; ctx: MemoryAccessContext } | { ok: false; status: 400 | 403 | 404 | 410; error: string } {
  if (isUnrestrictedHuman(auth)) {
    const sourceBot = source.botId ? deps.store.bots.getBot(source.botId) : undefined;
    const excl = collectLiveMemoryExclusions(deps, { callerMode: "silan_brain" });
    const allowSelfCmp = sourceBot && !isBotCompartmentShredded(deps, sourceBot) ? sourceBot.compartmentId : null;
    const excludedCmps = (excl.excludedCompartmentIds ?? []).filter((cmp) => cmp !== allowSelfCmp);
    return {
      ok: true,
      ctx: {
        actorId: deriveActorId(auth),
        spaceId: source.spaceId,
        conversationId: source.conversationId,
        botId: source.botId,
        callerMode: source.botId ? undefined : "silan_brain",
        allowCrossSpace: true,
        includeAllBots: true,
        includeArchived: false,
        shareOwnPrivateInSpaces: true,
        excludedCompartmentIds: excludedCmps.length > 0 ? excludedCmps : undefined,
        excludedBotIds: excl.excludedBotIds,
      },
    };
  }
  const resolved = resolveMemoryReadAccess(deps, auth, {
    spaceId: source.spaceId,
    conversationId: source.conversationId,
    botId: source.botId,
    allowCrossSpace: false,
    includeArchived: false,
  });
  return resolved.ok ? { ok: true, ctx: resolved.ctx } : resolved;
}

export function validateProvenanceLinks(
  deps: DaemonRouterDeps,
  auth: DaemonAuthContext,
  source: {
    id: string;
    lineageId: string;
    spaceId: string | null;
    botId: string | null;
    conversationId: string | null;
    worldScope: ProjectedMemoryEntry["worldScope"];
  },
  rawLinks: readonly MemoryProvenanceLinkInput[],
  now: number,
): { ok: true; links: ValidatedLink[]; ring0Deps: Array<{ targetId: string; kind: DepKind; andGroup: number }> } | { ok: false; status: 400 | 403 | 404 | 409 | 410; error: string } {
  const deduped: MemoryProvenanceLinkInput[] = [];
  const seen = new Set<string>();
  for (const link of rawLinks) {
    const key = `${link.targetMemoryId}|${link.relation}|${link.andGroup}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(link);
    }
  }
  if (deduped.length === 0) return { ok: true, links: [], ring0Deps: [] };

  const cogDb = deps.memoryStore.getDatabase();
  const targetCtxRes = buildTargetReadContext(deps, auth, source);
  if (!targetCtxRes.ok) return targetCtxRes;

  // Authorize EVERY target memory BEFORE cycle detection to eliminate cross-space topology oracles.
  const authorizedTargets: Array<{ link: MemoryProvenanceLinkInput; target: ProjectedMemoryEntry }> = [];
  for (const link of deduped) {
    const rawTarget = getMemoryEntryRawInDb(cogDb, link.targetMemoryId);
    if (!rawTarget) {
      return { ok: false, status: 404, error: `TargetMemoryNotFound: '${link.targetMemoryId}'` };
    }
    if (isCompartmentShreddedAnywhere(deps, rawTarget.compartmentId)) {
      return {
        ok: false,
        status: isUnrestrictedHuman(auth) ? 410 : 404,
        error: isUnrestrictedHuman(auth)
          ? `CompartmentShredded: target memory '${link.targetMemoryId}' compartment was shredded`
          : `TargetMemoryNotFound: '${link.targetMemoryId}'`,
      };
    }
    const target = getAuthorizedMemoryEntryInDb(cogDb, link.targetMemoryId, targetCtxRes.ctx, {
      asOfMs: now,
      includeHistory: true,
      includeExpired: true,
    });
    if (!target) {
      return { ok: false, status: 404, error: `TargetMemoryNotFound: '${link.targetMemoryId}'` };
    }
    authorizedTargets.push({ link, target });
  }

  const cycle = detectProvenanceCycle(
    cogDb,
    source.id,
    source.lineageId,
    authorizedTargets.map((item) => item.target.id),
  );
  if (cycle.hasCycle) {
    return {
      ok: false,
      status: 400,
      error: `ProvenanceCycleDetected: linking '${source.id}' -> '${cycle.cycleTargetId}' creates a cycle`,
    };
  }

  const validated: ValidatedLink[] = [];
  const ring0Deps: Array<{ targetId: string; kind: DepKind; andGroup: number }> = [];

  for (const { link, target } of authorizedTargets) {
    if (link.relation === "derived_from" || link.relation === "supports") {
      if (
        !target.truthVerified ||
        !target.truthRecordId ||
        deps.kernel.getHoldShredState(target.truthRecordId) !== "Active"
      ) {
        return {
          ok: false,
          status: 409,
          error: `TargetTruthUnverified: target '${target.id}' requires a server-verified active Ring-0 truth record for '${link.relation}'`,
        };
      }
      if (link.relation === "supports" && source.worldScope === "real" && target.worldScope !== "real") {
        return {
          ok: false,
          status: 409,
          error: `WorldScopeViolation: real memory cannot take logical support from '${target.worldScope}' target '${target.id}'`,
        };
      }
      ring0Deps.push({
        targetId: target.truthRecordId,
        kind: link.relation === "derived_from" ? "causal" : "support",
        andGroup: link.andGroup,
      });
    }

    validated.push({ target, relation: link.relation, andGroup: link.andGroup });
  }

  return { ok: true, links: validated, ring0Deps };
}

export function mintMemoryTruthRecord(
  deps: DaemonRouterDeps,
  auth: DaemonAuthContext,
  params: {
    memoryId: string;
    lineageId: string;
    compartmentId: string;
    scope: MemoryScope;
    spaceId: string | null;
    worldScope: ProjectedMemoryEntry["worldScope"];
    provenance: ProjectedMemoryEntry["provenance"];
    title: string;
    content: string;
    evidenceQuote: string;
    validFromMs: number;
    validToMs: number | null;
    recordedAtMs: number;
    deps: Array<{ targetId: string; kind: DepKind; andGroup?: number }>;
  },
): string {
  const truthRecordId = `rec_mem_${crypto.randomUUID()}`;
  const ring0Provenance = params.provenance === "peer" ? "claimed" : params.provenance;
  const portId =
    auth.isHuman && (ring0Provenance === "stated" || ring0Provenance === "verified")
      ? HUMAN_PORT_ID
      : DAEMON_PORT_ID;
  const canonicalPayload = JSON.stringify({
    kind: "memory_revision",
    memoryId: params.memoryId,
    lineageId: params.lineageId,
    compartmentId: params.compartmentId,
    scope: params.scope,
    spaceId: params.spaceId,
    title: params.title,
    contentSha256: sha256Hex(params.content),
    evidenceSha256: sha256Hex(params.evidenceQuote),
    validFromMs: params.validFromMs,
    validToMs: params.validToMs,
    recordedAtMs: params.recordedAtMs,
  });

  deps.kekManager.ensureCompartmentKek(deps.kernel, params.compartmentId);
  deps.kernel.appendRecord({
    id: truthRecordId,
    compartment: params.compartmentId,
    worldScope: params.worldScope,
    modality: "Is",
    provenance: ring0Provenance,
    portId,
    plaintext: canonicalPayload,
    sensitive: true,
    indexInFts: false,
    deps: params.deps,
  });
  deps.store.trackCompartmentRecord(params.compartmentId, truthRecordId);
  return truthRecordId;
}
