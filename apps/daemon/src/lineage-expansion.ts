import type { BotDisclosurePolicy } from "../../../packages/contracts/src/index.ts";
import {
  assertValidContext,
  auditExpandedMemoryHits,
  auditSearchMemoryBatch,
  collectOneHopNeighbors,
  executeMemorySearch,
  getAuthorizedMemoryEntryInDb,
  loadCompiledSuppressions,
  MAX_LINEAGE_EXPANSION_NEIGHBORS,
  type MemoryAccessContext,
  type MemoryLayer,
  type MemoryScope,
  type SearchMemoryHit,
} from "../../../packages/memory/src/index.ts";
import {
  buildClosureState,
  evaluateMemoryClosureForEntry,
  type PrecomputedClosureState,
} from "./lineage-closure.ts";
import type { DaemonRouterDeps } from "./routes.ts";

/**
 * Executes lexical/bitemporal memory search followed by bounded, closure-verified
 * 1-hop provenance lineage expansion (`expandLineage: true`).
 *
 * Security invariants:
 * - Pure unlogged search + expansion runs BEFORE Ring-0 disclosure budget charging so
 *   a `403 DisclosureBudgetExceeded` returns cleanly with ZERO access-log or checkpoint writes.
 * - Bot cross-compartment charging is checked against the caller's native authorized
 *   compartments (`callerSpaceCompartmentId`, plus own `botCompartmentId` when
 *   `shareOwnPrivateInSpaces` is active), never seed-vs-neighbor compartment equality.
 * - Under lexical noise (`directHits.length >= limit`), reserves up to
 *   `Math.min(4, Math.floor(limit / 2))` bottom slots for verified 1-hop neighbors while
 *   keeping top lexical seeds ranked strictly above expanded neighbors.
 */
export function searchMemoryWithLineageExpansion(
  deps: DaemonRouterDeps,
  resolved: { ctx: MemoryAccessContext; effectiveBotDisclosure?: BotDisclosurePolicy | null },
  params: {
    query: string;
    limit: number;
    layers?: readonly MemoryLayer[];
    scopes?: readonly MemoryScope[];
    includeHistory: boolean;
    includeArchived: boolean;
    validAtMs?: number;
    asOfRecordedMs?: number;
  },
): { ok: true; hits: SearchMemoryHit[] } | { ok: false; status: 403; error: string } {
  const cogDb = deps.memoryStore.getDatabase();
  const now = resolved.ctx.asOfMs ?? deps.nowMs();
  const normCtx = assertValidContext(resolved.ctx);

  const directHits = executeMemorySearch(
    cogDb,
    {
      query: params.query,
      limit: params.limit,
      layers: params.layers,
      scopes: params.scopes,
      includeHistory: params.includeHistory,
      includeArchived: params.includeArchived,
      validAtMs: params.validAtMs,
      asOfRecordedMs: params.asOfRecordedMs,
    },
    normCtx,
    now,
  );
  if (directHits.length === 0) {
    auditSearchMemoryBatch(cogDb, normCtx, [], now);
    return { ok: true, hits: [] };
  }

  const candidates = collectOneHopNeighbors(
    cogDb,
    directHits.map((h) => ({ id: h.entry.id, compartmentId: h.entry.compartmentId, score: h.score })),
    MAX_LINEAGE_EXPANSION_NEIGHBORS,
  );
  if (candidates.length === 0) {
    auditSearchMemoryBatch(
      cogDb,
      normCtx,
      directHits.map((h) => h.entry),
      now,
    );
    return { ok: true, hits: directHits };
  }

  const nativeCompartments = new Set<string>();
  if (resolved.ctx.spaceId) {
    const space = deps.store.getSpace(resolved.ctx.spaceId);
    if (space) nativeCompartments.add(space.compartmentId);
  }
  if (resolved.ctx.botId) {
    const bot = deps.store.bots.getBot(resolved.ctx.botId);
    if (bot && (resolved.ctx.spaceId == null || resolved.ctx.shareOwnPrivateInSpaces !== false)) {
      nativeCompartments.add(bot.compartmentId);
    }
  }

  const compiledSuppressions = loadCompiledSuppressions(cogDb);
  const seenLineages = new Set<string>(directHits.map((h) => h.entry.lineageId));
  const minDirectScore = Math.min(...directHits.map((h) => h.score));
  const scoreCeiling = Math.max(0.0001, minDirectScore - 0.001);
  const closureCtx: MemoryAccessContext =
    params.validAtMs !== undefined && resolved.ctx.validAtMs === undefined
      ? { ...resolved.ctx, validAtMs: params.validAtMs }
      : resolved.ctx;
  let closureState: PrecomputedClosureState | null = null;

  const expanded: Array<{ hit: SearchMemoryHit; crossCompartment: boolean }> = [];
  for (const cand of candidates) {
    const entry = getAuthorizedMemoryEntryInDb(cogDb, cand.neighborId, normCtx, {
      asOfMs: now,
      validAtMs: params.validAtMs,
      asOfRecordedMs: params.asOfRecordedMs,
      includeArchived: params.includeArchived,
      includeHistory: params.includeHistory,
      layers: params.layers,
      scopes: params.scopes,
      compiledSuppressions,
    });
    if (!entry || seenLineages.has(entry.lineageId)) continue;

    if (entry.truthVerified) {
      if (!closureState) closureState = buildClosureState(deps, closureCtx);
      const closure = evaluateMemoryClosureForEntry(deps, entry, closureCtx, closureState);
      if (!closure.verifiedTruth || !closure.clean || !closure.justified) continue;
    }

    seenLineages.add(entry.lineageId);
    const relWeight = cand.relation === "derived_from" ? 0.85 : cand.relation === "supports" ? 0.8 : 0.75;
    const quality = 0.7 + 0.3 * Math.min(1, entry.confidence * entry.decayScore);
    const rawScore = Math.min(1, cand.seedScore * relWeight * quality);
    const score = Number(Math.max(0.0001, Math.min(scoreCeiling, scoreCeiling * rawScore)).toFixed(6));
    expanded.push({
      hit: { entry, score, matchKind: "lineage_expansion" },
      crossCompartment: !nativeCompartments.has(entry.compartmentId),
    });
  }

  expanded.sort(
    (a, b) =>
      b.hit.score - a.hit.score ||
      Number(b.hit.entry.pinned) - Number(a.hit.entry.pinned) ||
      b.hit.entry.recordedAtMs - a.hit.entry.recordedAtMs ||
      a.hit.entry.id.localeCompare(b.hit.entry.id),
  );

  const maxReserved = Math.min(4, Math.floor(params.limit / 2));
  const freeSlots = Math.max(0, params.limit - directHits.length);
  const expansionSlots =
    expanded.length > 0 ? Math.min(expanded.length, Math.max(freeSlots, maxReserved)) : 0;
  const directCap = Math.max(0, params.limit - expansionSlots);
  const keptDirect = directHits.slice(0, directCap);
  const keptExpanded = expanded.slice(0, expansionSlots);

  if (
    resolved.ctx.callerMode === "bot" &&
    resolved.ctx.botId &&
    resolved.effectiveBotDisclosure &&
    keptExpanded.length > 0
  ) {
    const crossCmpHits = keptExpanded.filter((x) => x.crossCompartment).length;
    if (crossCmpHits > 0) {
      try {
        deps.kernel.chargeSourceDisclosure(
          `bot_disclosure:${resolved.ctx.botId}:${resolved.ctx.spaceId ?? "direct"}`,
          crossCmpHits * 64,
          resolved.effectiveBotDisclosure.maxDisclosureBits,
        );
      } catch (err) {
        return { ok: false, status: 403, error: err instanceof Error ? err.message : "DisclosureBudgetExceeded" };
      }
    }
  }

  auditSearchMemoryBatch(
    cogDb,
    normCtx,
    keptDirect.map((h) => h.entry),
    now,
  );
  if (keptExpanded.length > 0) {
    auditExpandedMemoryHits(
      cogDb,
      resolved.ctx,
      keptExpanded.map((x) => x.hit.entry),
      now,
    );
  }
  return { ok: true, hits: [...keptDirect, ...keptExpanded.map((x) => x.hit)] };
}
