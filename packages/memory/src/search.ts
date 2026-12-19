import type { DatabaseSync } from "node:sqlite";
import { executeHistoricalMemorySearch } from "./bitemporal.ts";
import { linkExistingCheckpointCompartment } from "./checkpoints.ts";
import { isEntryExplicitlyGranted, isForeignBotEntry } from "./disclosure.ts";
import { buildTokenLikeFilter, parseSearchQuery, quoteFtsTerm, scoreTextMatch } from "./fts.ts";
import {
  buildVisibilityWhere,
  isForeignSpaceEntry,
  loadCompiledSuppressions,
  matchesCompiledSuppression,
  RANK_ORDER_SQL,
  recordAccessLogEntry,
} from "./query.ts";
import type { NormalizedAccessContext } from "./query.ts";
import { mapMemoryEntryRow } from "./schema.ts";
import type { MemoryEntryRow } from "./schema.ts";
import { CrossSpaceMemoryAccessError } from "./types.ts";
import type { ProjectedMemoryEntry, SearchMemoryHit, SearchMemoryParams } from "./types.ts";

const MEMORY_LIKE_COLS = ["e.title", "e.content", "e.tags_json", "e.evidence_quote"] as const;

/**
 * Executes bilingual CJK/Latin trigram FTS5 + short-token LIKE intersection/weighted search
 * under full scope visibility and precompiled NFKC/zero-width suppression filtering.
 */
export function executeMemorySearch(
  db: DatabaseSync,
  params: SearchMemoryParams,
  ctx: NormalizedAccessContext,
  asOfMs: number,
): SearchMemoryHit[] {
  const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 20)));
  const parsed = parseSearchQuery(params.query);
  if (!parsed.raw) return [];

  if (params.asOfRecordedMs !== undefined || ctx.asOfRecordedMs !== null) {
    return executeHistoricalMemorySearch(db, params, ctx, asOfMs);
  }

  const { whereSql, params: baseParams } = buildVisibilityWhere(ctx, asOfMs, {
    layers: params.layers,
    scopes: params.scopes,
    includeHistory: params.includeHistory,
    includeArchived: params.includeArchived,
    validAtMs: params.validAtMs ?? ctx.validAtMs ?? undefined,
  });
  const compiledSuppressions = loadCompiledSuppressions(db);
  const fetchLimit = Math.min(250, Math.max(limit * 3, 30));

  const hitMap = new Map<string, SearchMemoryHit>();
  const addCandidate = (row: MemoryEntryRow, matchKind: "fts5" | "substring_fallback", bm25Rank?: number) => {
    const entry = mapMemoryEntryRow(row);
    if (matchesCompiledSuppression(compiledSuppressions, entry) !== null) return;
    const weight = 0.65 + 0.35 * Math.min(1, entry.confidence * entry.decayScore);
    const score = scoreTextMatch(
      { title: entry.title, body: entry.content, extra: `${entry.tags.join(" ")} ${entry.evidenceQuote}` },
      parsed,
      { bm25Rank, baseWeight: weight },
    );
    const prev = hitMap.get(entry.id);
    if (!prev || score > prev.score || (prev.matchKind === "substring_fallback" && matchKind === "fts5")) {
      hitMap.set(entry.id, { entry, score, matchKind });
    }
  };

  const runFts = (matchExpr: string, shortTokens?: readonly string[], shortMode: "AND" | "OR" = "AND") => {
    const like =
      shortTokens && shortTokens.length > 0
        ? buildTokenLikeFilter(MEMORY_LIKE_COLS, shortTokens, shortMode)
        : null;
    const extraLike = like ? `AND ${like.clause}` : "";
    const sql = `
      SELECT e.*, bm25(memory_fts) AS bm25_rank
      FROM memory_fts
      JOIN memory_entries e ON e.id = memory_fts.entry_id
      WHERE memory_fts MATCH ? AND ${whereSql} ${extraLike}
      ORDER BY bm25_rank ASC, ${RANK_ORDER_SQL}
      LIMIT ?
    `;
    const rows = db
      .prepare(sql)
      .all(matchExpr, ...baseParams, ...(like?.params ?? []), fetchLimit) as unknown as Array<
      MemoryEntryRow & { bm25_rank: number }
    >;
    for (const r of rows) addCandidate(r, "fts5", r.bm25_rank);
  };

  const runTokenLike = (tokens: readonly string[], mode: "AND" | "OR") => {
    if (tokens.length === 0) return;
    const like = buildTokenLikeFilter(MEMORY_LIKE_COLS, tokens, mode);
    const sql = `
      SELECT e.* FROM memory_entries e
      WHERE ${whereSql} AND ${like.clause}
      ORDER BY ${RANK_ORDER_SQL}
      LIMIT ?
    `;
    const rows = db.prepare(sql).all(...baseParams, ...like.params, fetchLimit) as unknown as MemoryEntryRow[];
    for (const r of rows) addCandidate(r, "substring_fallback");
  };

  if (parsed.longTokens.length > 0) {
    // Tier 1: Strict trigram AND intersected with any 1-2 char short tokens
    const andExpr = parsed.longTokens.map(quoteFtsTerm).join(" ");
    runFts(andExpr, parsed.shortTokens, "AND");

    // Tier 2: Relaxed FTS5 OR across long tokens / CJK trigrams when strict intersection yields < limit
    if (hitMap.size < limit && parsed.longTokens.length > 1) {
      runFts(parsed.longTokens.map(quoteFtsTerm).join(" OR "));
    } else if (hitMap.size < limit && parsed.shortTokens.length > 0) {
      runFts(andExpr);
    }

    if (hitMap.size < limit && parsed.cjkTrigrams.length > 0) {
      runFts(parsed.cjkTrigrams.map(quoteFtsTerm).join(" OR "));
    }
    if (hitMap.size < limit && parsed.shortTokens.length > 0) {
      runTokenLike(parsed.shortTokens, "AND");
      if (hitMap.size < limit && parsed.shortTokens.length > 1) {
        runTokenLike(parsed.shortTokens, "OR");
      }
    }
    if (hitMap.size === 0 && parsed.cjkBigrams.length > 0) {
      runTokenLike(parsed.cjkBigrams, "OR");
    }
  } else if (parsed.shortTokens.length > 0) {
    // Pure 1-2 char query (e.g. "碎钥", "翻案", "碎钥 翻案"): token-level LIKE intersection -> union
    runTokenLike(parsed.shortTokens, "AND");
    if (hitMap.size < limit && parsed.shortTokens.length > 1) {
      runTokenLike(parsed.shortTokens, "OR");
    }
  }

  return [...hitMap.values()]
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.entry.pinned) - Number(a.entry.pinned) ||
        b.entry.recordedAtMs - a.entry.recordedAtMs ||
        a.entry.id.localeCompare(b.entry.id),
    )
    .slice(0, limit);
}

/**
 * Records real-name `memory_access_log` & checkpoint compartment links for direct search hits
 * after all pre-flight checks (e.g. Ring-0 Bot disclosure budgets on lineage expansion) succeed.
 */
export function auditSearchMemoryBatch(
  db: DatabaseSync,
  ctx: NormalizedAccessContext,
  entries: readonly ProjectedMemoryEntry[],
  nowMs: number,
): void {
  const linkCp = (convId: string, cmpId: string, ts: number) => {
    linkExistingCheckpointCompartment(db, convId, cmpId, "read", ts, ctx.spaceId);
  };
  const foreignEntries = entries.filter((e) => isForeignSpaceEntry(e, ctx.spaceId) || isForeignBotEntry(e, ctx));
  const localEntries = entries.filter((e) => !isForeignSpaceEntry(e, ctx.spaceId) && !isForeignBotEntry(e, ctx));
  const unauthorizedForeign = foreignEntries.filter((e) => {
    if (isEntryExplicitlyGranted(e, ctx.disclosure)) return false;
    if (isForeignBotEntry(e, ctx)) return true;
    return !ctx.allowCrossSpace;
  });

  if (unauthorizedForeign.length > 0) {
    const offender = unauthorizedForeign[0]!;
    recordAccessLogEntry(
      db,
      nowMs,
      {
        actorId: ctx.actorId,
        operation: "search_memory",
        layer: "L2",
        callerSpaceId: ctx.spaceId,
        callerConversationId: ctx.conversationId,
        targetMemoryId: offender.id,
        targetSpaceId: offender.spaceId ?? null,
        targetCompartmentId: offender.compartmentId,
        crossSpace: true,
        allowed: false,
        resultCount: 0,
      },
      linkCp,
    );
    throw new CrossSpaceMemoryAccessError({
      memoryId: offender.id,
      callerSpaceId: ctx.spaceId,
      targetSpaceId: offender.spaceId ?? null,
    });
  }

  if (ctx.allowCrossSpace || foreignEntries.length > 0) {
    if (foreignEntries.length > 0) {
      for (const foreign of foreignEntries) {
        recordAccessLogEntry(
          db,
          nowMs,
          {
            actorId: ctx.actorId,
            operation: "search_memory",
            layer: "L2",
            callerSpaceId: ctx.spaceId,
            callerConversationId: ctx.conversationId,
            targetMemoryId: foreign.id,
            targetSpaceId: foreign.spaceId ?? null,
            targetCompartmentId: foreign.compartmentId,
            crossSpace: true,
            allowed: true,
            resultCount: 1,
          },
          linkCp,
        );
      }
    } else {
      recordAccessLogEntry(
        db,
        nowMs,
        {
          actorId: ctx.actorId,
          operation: "search_memory",
          layer: "L2",
          callerSpaceId: ctx.spaceId,
          callerConversationId: ctx.conversationId,
          crossSpace: true,
          allowed: true,
          resultCount: 0,
        },
        linkCp,
      );
    }
  }

  const localCmps = [...new Set(localEntries.map((e) => e.compartmentId))];
  if (localCmps.length === 0 && !ctx.allowCrossSpace) {
    recordAccessLogEntry(
      db,
      nowMs,
      {
        actorId: ctx.actorId,
        operation: "search_memory",
        layer: "L2",
        callerSpaceId: ctx.spaceId,
        callerConversationId: ctx.conversationId,
        crossSpace: false,
        allowed: true,
        resultCount: 0,
      },
      linkCp,
    );
    return;
  }

  for (const cmp of localCmps) {
    const group = localEntries.filter((e) => e.compartmentId === cmp);
    recordAccessLogEntry(
      db,
      nowMs,
      {
        actorId: ctx.actorId,
        operation: "search_memory",
        layer: "L2",
        callerSpaceId: ctx.spaceId,
        callerConversationId: ctx.conversationId,
        targetSpaceId: group[0]?.spaceId ?? null,
        targetCompartmentId: cmp,
        crossSpace: false,
        allowed: true,
        resultCount: group.length,
      },
      linkCp,
    );
  }
}
