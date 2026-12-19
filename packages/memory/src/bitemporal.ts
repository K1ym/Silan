import type { DatabaseSync } from "node:sqlite";
import { buildTokenLikeFilter, parseSearchQuery, scoreTextMatch } from "./fts.ts";
import {
  buildVisibilityWhere,
  loadCompiledSuppressions,
  matchesCompiledSuppression,
  RANK_ORDER_SQL,
} from "./query.ts";
import type { NormalizedAccessContext } from "./query.ts";
import { mapMemoryEntryRow } from "./schema.ts";
import type { MemoryEntryRow } from "./schema.ts";
import type { SearchMemoryHit, SearchMemoryParams } from "./types.ts";

const MEMORY_LIKE_COLS = ["e.title", "e.content", "e.tags_json", "e.evidence_quote"] as const;

/**
 * Builds half-open bitemporal SQL WHERE predicates:
 *  - Event time V = validAtMs ?? asOfMs: `e.valid_from <= V AND (e.valid_until IS NULL OR V < e.valid_until)`
 *  - Transaction time T = asOfRecordedMs:
 *    - omitted: current head (`e.is_head = 1 AND e.superseded_at IS NULL`, plus `expires_at` vs V)
 *    - supplied: historical revision active at T (`e.recorded_at <= T AND (e.superseded_at IS NULL OR T < e.superseded_at)`),
 *      deduplicating same-millisecond revisions per `lineage_id` by keeping ONLY the highest `revision` with `recorded_at <= T`.
 */
export function buildBitemporalWhereClauses(params: {
  alias: string;
  asOfMs: number;
  validAtMs?: number | null;
  asOfRecordedMs?: number | null;
  includeHistory?: boolean;
  includeExpired?: boolean;
}): { clauses: string[]; values: Array<string | number> } {
  const p = (col: string) => `${params.alias}.${col}`;
  const validAt = params.validAtMs ?? params.asOfMs;
  const recordedAt = params.asOfRecordedMs ?? null;
  const includeExpired = params.includeExpired === true;

  if (recordedAt !== null) {
    const clauses = [
      `${p("recorded_at")} <= ?`,
      `(${p("superseded_at")} IS NULL OR ? < ${p("superseded_at")})`,
      `${p("revision")} = (SELECT MAX(e2.revision) FROM memory_entries e2 WHERE e2.lineage_id = ${p("lineage_id")} AND e2.recorded_at <= ? AND (e2.superseded_at IS NULL OR ? < e2.superseded_at))`,
      `${p("valid_from")} <= ?`,
      `(${p("valid_until")} IS NULL OR ? < ${p("valid_until")})`,
    ];
    const values: Array<string | number> = [recordedAt, recordedAt, recordedAt, recordedAt, validAt, validAt];
    if (!includeExpired) {
      clauses.push(`(${p("expires_at")} IS NULL OR ${p("expires_at")} > ?)`);
      values.push(validAt);
    }
    return { clauses, values };
  }

  if (!params.includeHistory) {
    const clauses = [
      `${p("is_head")} = 1`,
      `${p("superseded_at")} IS NULL`,
      `${p("valid_from")} <= ?`,
      `(${p("valid_until")} IS NULL OR ? < ${p("valid_until")})`,
    ];
    const values: Array<string | number> = [validAt, validAt];
    if (!includeExpired) {
      clauses.push(`(${p("expires_at")} IS NULL OR ${p("expires_at")} > ?)`);
      values.push(validAt);
    }
    return { clauses, values };
  }

  const clauses: string[] = [];
  const values: Array<string | number> = [];
  if (params.validAtMs !== undefined && params.validAtMs !== null) {
    clauses.push(`${p("valid_from")} <= ?`, `(${p("valid_until")} IS NULL OR ? < ${p("valid_until")})`);
    values.push(validAt, validAt);
  }
  if (!includeExpired) {
    clauses.push(`(${p("expires_at")} IS NULL OR ${p("expires_at")} > ?)`);
    values.push(validAt);
  }
  return { clauses, values };
}

/**
 * Deduplicates rows per `lineage_id` keeping ONLY the highest `revision` with `recorded_at <= T`.
 */
export function deduplicateHistoricalLineageRows(
  rows: readonly MemoryEntryRow[],
  asOfRecordedMs: number,
): MemoryEntryRow[] {
  const bestByLineage = new Map<string, MemoryEntryRow>();
  for (const row of rows) {
    if (row.recorded_at > asOfRecordedMs) continue;
    if (row.superseded_at !== null && !(asOfRecordedMs < row.superseded_at)) continue;
    const prev = bestByLineage.get(row.lineage_id);
    if (!prev || row.revision > prev.revision) {
      bestByLineage.set(row.lineage_id, row);
    }
  }
  return [...bestByLineage.values()];
}

/**
 * Dedicated bounded historical SQL search bypassing head-only `memory_fts`,
 * preserving full scope visibility, disclosure exclusions, lifecycle archive rules,
 * and precompiled NFKC/zero-width suppression dominance.
 */
export function executeHistoricalMemorySearch(
  db: DatabaseSync,
  params: SearchMemoryParams,
  ctx: NormalizedAccessContext,
  asOfMs: number,
): SearchMemoryHit[] {
  const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 20)));
  const parsed = parseSearchQuery(params.query);
  if (!parsed.raw) return [];

  const effectiveRecordedAt = params.asOfRecordedMs ?? ctx.asOfRecordedMs ?? asOfMs;
  const effectiveValidAt = params.validAtMs ?? ctx.validAtMs ?? asOfMs;
  const { whereSql, params: baseParams } = buildVisibilityWhere(ctx, asOfMs, {
    layers: params.layers,
    scopes: params.scopes,
    includeHistory: params.includeHistory,
    includeArchived: params.includeArchived,
    validAtMs: effectiveValidAt,
    asOfRecordedMs: effectiveRecordedAt,
  });

  const compiledSuppressions = loadCompiledSuppressions(db);
  const fetchLimit = Math.min(250, Math.max(limit * 3, 30));
  const hitByLineage = new Map<string, SearchMemoryHit>();

  const addCandidate = (row: MemoryEntryRow) => {
    const entry = mapMemoryEntryRow(row);
    if (matchesCompiledSuppression(compiledSuppressions, entry) !== null) return;
    const weight = 0.65 + 0.35 * Math.min(1, entry.confidence * entry.decayScore);
    const score = scoreTextMatch(
      { title: entry.title, body: entry.content, extra: `${entry.tags.join(" ")} ${entry.evidenceQuote}` },
      parsed,
      { baseWeight: weight },
    );
    const prev = hitByLineage.get(entry.lineageId);
    if (!prev || entry.revision > prev.entry.revision || (entry.revision === prev.entry.revision && score > prev.score)) {
      hitByLineage.set(entry.lineageId, { entry, score, matchKind: "substring_fallback" });
    }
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
    for (const r of deduplicateHistoricalLineageRows(rows, effectiveRecordedAt)) {
      addCandidate(r);
    }
  };

  if (parsed.allTokens.length > 0) {
    runTokenLike(parsed.allTokens, "AND");
    if (hitByLineage.size < limit && parsed.allTokens.length > 1) {
      runTokenLike(parsed.allTokens, "OR");
    }
    if (hitByLineage.size < limit && parsed.cjkTrigrams.length > 0) {
      runTokenLike(parsed.cjkTrigrams, "OR");
    }
    if (hitByLineage.size === 0 && parsed.cjkBigrams.length > 0) {
      runTokenLike(parsed.cjkBigrams, "OR");
    }
  }

  return [...hitByLineage.values()]
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.entry.pinned) - Number(a.entry.pinned) ||
        b.entry.recordedAtMs - a.entry.recordedAtMs ||
        a.entry.id.localeCompare(b.entry.id),
    )
    .slice(0, limit);
}
