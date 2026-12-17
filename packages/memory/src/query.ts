import type { DatabaseSync } from "node:sqlite";
import { mapAccessLogRow, mapMemoryEntryRow, mapSuppressionRow } from "./schema.ts";
import type { AccessLogRow, MemoryEntryRow, SuppressionRow } from "./schema.ts";
import { MemoryValidationError } from "./types.ts";
import type {
  MemoryAccessContext,
  MemoryAccessLogEntry,
  MemoryAccessOperation,
  MemoryLayer,
  MemorySuppression,
  ProjectedMemoryEntry,
  SearchMemoryHit,
  SearchMemoryParams,
} from "./types.ts";

export interface NormalizedAccessContext {
  actorId: string;
  spaceId: string | null;
  conversationId: string | null;
  botId: string | null;
  allowCrossSpace: boolean;
  targetSpaceIds: string[] | null;
}

const ZERO_WIDTH_AND_FORMAT_RX =
  /[\u00AD\u034F\u061C\u115F\u1160\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}]/gu;

export function normalizeForMatch(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{Mn}/gu, "")
    .normalize("NFKC")
    .replace(ZERO_WIDTH_AND_FORMAT_RX, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function escapeSqlLike(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function extractQueryTokens(rawQuery: string): string[] {
  const matches = rawQuery.match(/[\p{L}\p{N}_]+/gu);
  if (!matches) return [];
  return [...new Set(matches.map((t) => t.trim()).filter((t) => t.length > 0))];
}

export function assertValidContext(ctx: MemoryAccessContext): NormalizedAccessContext {
  const actorId = ctx.actorId?.trim();
  if (!actorId) {
    throw new MemoryValidationError("actorId is required for real-name memory access auditing");
  }
  const spaceId = ctx.spaceId ?? null;
  const conversationId = ctx.conversationId ?? null;
  const botId = ctx.botId ?? null;
  const allowCrossSpace = ctx.allowCrossSpace === true;
  const targetSpaceIds =
    ctx.targetSpaceIds && ctx.targetSpaceIds.length > 0
      ? [...new Set(ctx.targetSpaceIds.map((s) => s.trim()).filter(Boolean))]
      : null;
  return { actorId, spaceId, conversationId, botId, allowCrossSpace, targetSpaceIds };
}

export function isForeignSpaceEntry(entry: ProjectedMemoryEntry, callerSpaceId: string | null): boolean {
  if (!entry.spaceId) return false;
  return callerSpaceId === null || entry.spaceId !== callerSpaceId;
}

export function listActiveSuppressions(db: DatabaseSync): MemorySuppression[] {
  const rows = db
    .prepare(`SELECT * FROM memory_suppressions WHERE active = 1 ORDER BY created_at_ms ASC`)
    .all() as unknown as SuppressionRow[];
  return rows.map(mapSuppressionRow);
}

function suppressionAppliesTo(
  sup: MemorySuppression,
  candidate: { spaceId?: string | null; conversationId?: string | null; botId?: string | null },
): boolean {
  const candSpace = candidate.spaceId ?? null;
  switch (sup.scope) {
    case "global":
      return sup.spaceId === null || sup.spaceId === candSpace;
    case "space":
      return sup.spaceId !== null && sup.spaceId === candSpace;
    case "conversation":
      return (
        sup.conversationId !== null &&
        sup.conversationId === (candidate.conversationId ?? null) &&
        (sup.spaceId === null || sup.spaceId === candSpace)
      );
    case "bot":
      return (
        sup.botId !== null &&
        sup.botId === (candidate.botId ?? null) &&
        (sup.spaceId === null || sup.spaceId === candSpace)
      );
    case "botInSpace":
      return (
        sup.botId !== null &&
        sup.spaceId !== null &&
        sup.botId === (candidate.botId ?? null) &&
        sup.spaceId === candSpace
      );
  }
}

export function findMatchingSuppression(
  db: DatabaseSync,
  candidate: {
    scope: ProjectedMemoryEntry["scope"];
    spaceId?: string | null;
    conversationId?: string | null;
    botId?: string | null;
    provenance: ProjectedMemoryEntry["provenance"];
    title: string;
    content: string;
    evidenceQuote: string;
    tags: readonly string[];
  },
): MemorySuppression | null {
  const suppressions = listActiveSuppressions(db);
  if (suppressions.length === 0) return null;
  const haystack = normalizeForMatch(
    `${candidate.title} ${candidate.content} ${candidate.evidenceQuote} ${candidate.tags.join(" ")}`,
  );
  const isUnverifiedOrAgent =
    candidate.provenance === "inferred" ||
    candidate.provenance === "claimed" ||
    candidate.provenance === "peer";
  for (const sup of suppressions) {
    if (!isUnverifiedOrAgent && !sup.blockAllProvenance) continue;
    if (!suppressionAppliesTo(sup, candidate)) continue;
    const needle = normalizeForMatch(sup.topicPattern);
    if (needle.length > 0 && haystack.includes(needle)) {
      return sup;
    }
  }
  return null;
}

export function buildScopeVisibilitySql(
  ctx: NormalizedAccessContext,
  tableAlias: string,
): { clause: string; params: Array<string | number> } {
  const p = (col: string) => `${tableAlias}.${col}`;
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  const effectiveTargetSpaces =
    ctx.allowCrossSpace && ctx.targetSpaceIds
      ? [...new Set([...(ctx.spaceId ? [ctx.spaceId] : []), ...ctx.targetSpaceIds])]
      : null;

  // 1. global scope: never leak global entries tagged with a foreign spaceId unless allowCrossSpace is set
  if (ctx.allowCrossSpace) {
    if (effectiveTargetSpaces) {
      const ph = effectiveTargetSpaces.map(() => "?").join(", ");
      clauses.push(`(${p("scope")} = 'global' AND (${p("space_id")} IS NULL OR ${p("space_id")} IN (${ph})))`);
      params.push(...effectiveTargetSpaces);
    } else {
      clauses.push(`${p("scope")} = 'global'`);
    }
  } else if (ctx.spaceId !== null) {
    clauses.push(`(${p("scope")} = 'global' AND (${p("space_id")} IS NULL OR ${p("space_id")} = ?))`);
    params.push(ctx.spaceId);
  } else {
    clauses.push(`(${p("scope")} = 'global' AND ${p("space_id")} IS NULL)`);
  }

  // 2. space scope
  if (ctx.allowCrossSpace) {
    if (effectiveTargetSpaces) {
      const ph = effectiveTargetSpaces.map(() => "?").join(", ");
      clauses.push(`(${p("scope")} = 'space' AND ${p("space_id")} IN (${ph}))`);
      params.push(...effectiveTargetSpaces);
    } else {
      clauses.push(`${p("scope")} = 'space'`);
    }
  } else if (ctx.spaceId !== null) {
    clauses.push(`(${p("scope")} = 'space' AND ${p("space_id")} = ?)`);
    params.push(ctx.spaceId);
  }

  // 3. conversation scope (always bound to caller's conversationId)
  if (ctx.conversationId !== null) {
    if (ctx.allowCrossSpace) {
      if (effectiveTargetSpaces) {
        const ph = effectiveTargetSpaces.map(() => "?").join(", ");
        clauses.push(
          `(${p("scope")} = 'conversation' AND ${p("conversation_id")} = ? AND (${p("space_id")} IS NULL OR ${p("space_id")} IN (${ph})))`,
        );
        params.push(ctx.conversationId, ...effectiveTargetSpaces);
      } else {
        clauses.push(`(${p("scope")} = 'conversation' AND ${p("conversation_id")} = ?)`);
        params.push(ctx.conversationId);
      }
    } else if (ctx.spaceId !== null) {
      clauses.push(
        `(${p("scope")} = 'conversation' AND ${p("conversation_id")} = ? AND (${p("space_id")} IS NULL OR ${p("space_id")} = ?))`,
      );
      params.push(ctx.conversationId, ctx.spaceId);
    } else {
      clauses.push(`(${p("scope")} = 'conversation' AND ${p("conversation_id")} = ? AND ${p("space_id")} IS NULL)`);
      params.push(ctx.conversationId);
    }
  }

  // 4. bot & botInSpace scopes (always bound to caller's botId, and space-isolated unless allowCrossSpace)
  if (ctx.botId !== null) {
    if (ctx.allowCrossSpace) {
      if (effectiveTargetSpaces) {
        const ph = effectiveTargetSpaces.map(() => "?").join(", ");
        clauses.push(
          `(${p("scope")} = 'bot' AND ${p("bot_id")} = ? AND (${p("space_id")} IS NULL OR ${p("space_id")} IN (${ph})))`,
        );
        params.push(ctx.botId, ...effectiveTargetSpaces);
        clauses.push(`(${p("scope")} = 'botInSpace' AND ${p("bot_id")} = ? AND ${p("space_id")} IN (${ph}))`);
        params.push(ctx.botId, ...effectiveTargetSpaces);
      } else {
        clauses.push(`(${p("scope")} = 'bot' AND ${p("bot_id")} = ?)`);
        params.push(ctx.botId);
        clauses.push(`(${p("scope")} = 'botInSpace' AND ${p("bot_id")} = ?)`);
        params.push(ctx.botId);
      }
    } else if (ctx.spaceId !== null) {
      clauses.push(`(${p("scope")} = 'bot' AND ${p("bot_id")} = ? AND (${p("space_id")} IS NULL OR ${p("space_id")} = ?))`);
      params.push(ctx.botId, ctx.spaceId);
      clauses.push(`(${p("scope")} = 'botInSpace' AND ${p("bot_id")} = ? AND ${p("space_id")} = ?)`);
      params.push(ctx.botId, ctx.spaceId);
    } else {
      clauses.push(`(${p("scope")} = 'bot' AND ${p("bot_id")} = ? AND ${p("space_id")} IS NULL)`);
      params.push(ctx.botId);
    }
  }

  return { clause: `(${clauses.join(" OR ")})`, params };
}

export function queryVisibleEntries(
  db: DatabaseSync,
  ctx: NormalizedAccessContext,
  asOfMs: number,
  opts?: { layers?: readonly MemoryLayer[]; scopes?: readonly ProjectedMemoryEntry["scope"][]; includeHistory?: boolean },
): ProjectedMemoryEntry[] {
  const scopeSql = buildScopeVisibilitySql(ctx, "e");
  const where: string[] = [scopeSql.clause];
  const params: Array<string | number> = [...scopeSql.params];

  if (!opts?.includeHistory) {
    where.push(
      `e.is_head = 1`,
      `e.superseded_at IS NULL`,
      `e.valid_from <= ?`,
      `(e.valid_until IS NULL OR e.valid_until > ?)`,
      `(e.expires_at IS NULL OR e.expires_at > ?)`,
    );
    params.push(asOfMs, asOfMs, asOfMs);
  }
  if (opts?.layers && opts.layers.length > 0) {
    where.push(`e.layer IN (${opts.layers.map(() => "?").join(", ")})`);
    params.push(...opts.layers);
  }
  if (opts?.scopes && opts.scopes.length > 0) {
    where.push(`e.scope IN (${opts.scopes.map(() => "?").join(", ")})`);
    params.push(...opts.scopes);
  }

  const sql = `
    SELECT e.* FROM memory_entries e
    WHERE ${where.join(" AND ")}
    ORDER BY e.pinned DESC, (e.confidence * e.decay_score) DESC, e.recorded_at DESC, e.id ASC
  `;
  const rows = db.prepare(sql).all(...params) as unknown as MemoryEntryRow[];
  return rows.map(mapMemoryEntryRow).filter((entry) => findMatchingSuppression(db, entry) === null);
}

export function executeMemorySearch(
  db: DatabaseSync,
  params: SearchMemoryParams,
  ctx: NormalizedAccessContext,
  asOfMs: number,
): SearchMemoryHit[] {
  const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 20)));
  const trimmed = params.query.trim();
  if (!trimmed) return [];

  const scopeSql = buildScopeVisibilitySql(ctx, "e");
  const baseWhere: string[] = [scopeSql.clause];
  const baseParams: Array<string | number> = [...scopeSql.params];

  if (!params.includeHistory) {
    baseWhere.push(
      `e.is_head = 1`,
      `e.superseded_at IS NULL`,
      `e.valid_from <= ?`,
      `(e.valid_until IS NULL OR e.valid_until > ?)`,
      `(e.expires_at IS NULL OR e.expires_at > ?)`,
    );
    baseParams.push(asOfMs, asOfMs, asOfMs);
  }
  if (params.layers && params.layers.length > 0) {
    baseWhere.push(`e.layer IN (${params.layers.map(() => "?").join(", ")})`);
    baseParams.push(...params.layers);
  }
  if (params.scopes && params.scopes.length > 0) {
    baseWhere.push(`e.scope IN (${params.scopes.map(() => "?").join(", ")})`);
    baseParams.push(...params.scopes);
  }

  const tokens = extractQueryTokens(trimmed);
  const hits: SearchMemoryHit[] = [];

  const runFtsQuery = (matchExpr: string): Array<MemoryEntryRow & { bm25_rank: number }> => {
    const sql = `
      SELECT e.*, bm25(memory_fts) AS bm25_rank
      FROM memory_fts
      JOIN memory_entries e ON e.id = memory_fts.entry_id
      WHERE memory_fts MATCH ? AND ${baseWhere.join(" AND ")}
      ORDER BY bm25_rank ASC, e.pinned DESC, (e.confidence * e.decay_score) DESC
      LIMIT ?
    `;
    return db.prepare(sql).all(matchExpr, ...baseParams, limit) as unknown as Array<
      MemoryEntryRow & { bm25_rank: number }
    >;
  };

  if (tokens.length > 0) {
    const andExpr = tokens.map((t) => `"${t}"`).join(" ");
    let ftsRows = runFtsQuery(andExpr);
    if (ftsRows.length === 0 && tokens.length > 1) {
      const orExpr = tokens.map((t) => `"${t}"`).join(" OR ");
      ftsRows = runFtsQuery(orExpr);
    }
    for (const row of ftsRows) {
      const entry = mapMemoryEntryRow(row);
      if (findMatchingSuppression(db, entry) !== null) continue;
      const score = 1 / (1 + Math.exp(row.bm25_rank * 0.5));
      hits.push({ entry, score, matchKind: "fts5" });
    }
  }

  if (hits.length === 0) {
    const likeTerm = `%${escapeSqlLike(trimmed)}%`;
    const sql = `
      SELECT e.* FROM memory_entries e
      WHERE ${baseWhere.join(" AND ")}
        AND (
          e.title LIKE ? ESCAPE '\\' OR
          e.content LIKE ? ESCAPE '\\' OR
          e.tags_json LIKE ? ESCAPE '\\' OR
          e.evidence_quote LIKE ? ESCAPE '\\'
        )
      ORDER BY e.pinned DESC, (e.confidence * e.decay_score) DESC, e.recorded_at DESC
      LIMIT ?
    `;
    const fallbackRows = db
      .prepare(sql)
      .all(...baseParams, likeTerm, likeTerm, likeTerm, likeTerm, limit) as unknown as MemoryEntryRow[];
    for (const row of fallbackRows) {
      const entry = mapMemoryEntryRow(row);
      if (findMatchingSuppression(db, entry) !== null) continue;
      hits.push({ entry, score: 0.5 * entry.confidence * entry.decayScore, matchKind: "substring_fallback" });
    }
  }

  return hits;
}

export function queryAccessLogRows(
  db: DatabaseSync,
  opts?: { crossSpaceOnly?: boolean; actorId?: string; layer?: MemoryLayer; limit?: number },
): MemoryAccessLogEntry[] {
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (opts?.crossSpaceOnly) where.push(`cross_space = 1`);
  if (opts?.actorId) {
    where.push(`actor_id = ?`);
    params.push(opts.actorId);
  }
  if (opts?.layer) {
    where.push(`layer = ?`);
    params.push(opts.layer);
  }
  const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const limit = Math.min(1000, Math.max(1, Math.floor(opts?.limit ?? 200)));
  const rows = db
    .prepare(`SELECT * FROM memory_access_log ${whereClause} ORDER BY id ASC LIMIT ?`)
    .all(...params, limit) as unknown as AccessLogRow[];
  return rows.map(mapAccessLogRow);
}

export function recordAccessLogEntry(
  db: DatabaseSync,
  tsMs: number,
  params: {
    actorId: string;
    operation: MemoryAccessOperation;
    layer: MemoryLayer;
    callerSpaceId: string | null;
    callerConversationId: string | null;
    targetMemoryId?: string | null;
    targetSpaceId?: string | null;
    targetCompartmentId?: string | null;
    crossSpace: boolean;
    allowed: boolean;
    resultCount: number;
  },
  onAllowedRead?: (conversationId: string, compartmentId: string, tsMs: number) => void,
): void {
  db.prepare(
    `INSERT INTO memory_access_log(
       ts_ms, actor_id, operation, layer, caller_space_id, caller_conversation_id,
       target_memory_id, target_space_id, target_compartment_id, cross_space, allowed, result_count
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    tsMs,
    params.actorId,
    params.operation,
    params.layer,
    params.callerSpaceId,
    params.callerConversationId,
    params.targetMemoryId ?? null,
    params.targetSpaceId ?? null,
    params.targetCompartmentId ?? null,
    params.crossSpace ? 1 : 0,
    params.allowed ? 1 : 0,
    params.resultCount,
  );
  if (params.allowed && params.callerConversationId && params.targetCompartmentId) {
    onAllowedRead?.(params.callerConversationId, params.targetCompartmentId, tsMs);
  }
}
