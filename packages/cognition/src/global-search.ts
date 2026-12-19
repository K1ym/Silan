import { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema, IdSchema, SpaceIdSchema } from "../../contracts/src/common.ts";
import { DeliberationSchema } from "../../contracts/src/domain.ts";
import type { Deliberation } from "../../contracts/src/domain.ts";
import {
  GLOBAL_SEARCH_ENTITY_KINDS,
  GlobalSearchHitSchema,
} from "../../contracts/src/v03-cognition.ts";
import type {
  GlobalSearchEntityKind,
  GlobalSearchHit,
} from "../../contracts/src/v03-cognition.ts";
import {
  buildTokenLikeFilter,
  ftsTableNeedsTrigramUpgrade,
  parseSearchQuery,
  quoteFtsTerm,
  runFtsMigrationInSavepoint,
  runStrictWalTruncateAndVacuum,
  scoreTextMatch,
} from "../../memory/src/index.ts";
import type { MemoryProjectionStore } from "../../memory/src/index.ts";
import type { NoteStore } from "../../notes/src/index.ts";
import type { CommitmentStore } from "./commitments.ts";

export type { GlobalSearchEntityKind, GlobalSearchHit };

const REDACTED_ID = "[REDACTED_CROSS_SPACE]";
const REDACTED_SPACE = "[REDACTED_CROSS_SPACE]";
const REDACTED_COMPARTMENT = "[REDACTED]";
const REDACTED_TITLE = "[Redacted cross-space result]";
const REDACTED_SNIPPET = "[Redacted: explicit cross-space disclosure required]";

function escapeRegex(term: string): string {
  return term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function highlightSnippet(text: string, query: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  const tokens = parseSearchQuery(query).allTokens.sort((a, b) => b.length - a.length);
  const lower = collapsed.toLowerCase();
  let firstIdx = -1;
  for (const tok of tokens) {
    const idx = lower.indexOf(tok.toLowerCase());
    if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) firstIdx = idx;
  }
  const start = firstIdx === -1 ? 0 : Math.max(0, firstIdx - 48);
  const end = Math.min(collapsed.length, start + 220);
  let excerpt = `${start > 0 ? "…" : ""}${collapsed.slice(start, end)}${end < collapsed.length ? "…" : ""}`;
  if (tokens.length > 0) {
    const rx = new RegExp(`(${tokens.slice(0, 6).map(escapeRegex).join("|")})`, "gi");
    excerpt = excerpt.replace(rx, "[[$1]]");
  }
  return excerpt.slice(0, 1000);
}

interface DeliberationDocRow {
  id: string;
  space_id: string;
  compartment_id: string;
  question: string;
  chosen_option: string;
  rationale: string;
  status: string;
  updated_at_ms: number;
}

const DELIB_FTS_LIKE_COLS = ["f.question", "f.chosen_option", "f.rationale", "f.assumptions"] as const;
const DELIB_DOC_LIKE_COLS = ["d.question", "d.chosen_option", "d.rationale"] as const;

function createDeliberationFtsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS deliberation_fts USING fts5(
      deliberation_id UNINDEXED,
      space_id UNINDEXED,
      compartment_id UNINDEXED,
      question,
      chosen_option,
      rationale,
      assumptions,
      tokenize = 'trigram'
    );
  `);
}

function ensureDeliberationFtsTrigram(db: DatabaseSync): void {
  const status = ftsTableNeedsTrigramUpgrade(db, "deliberation_fts");
  if (!status.exists) {
    createDeliberationFtsTable(db);
    return;
  }
  if (!status.needsUpgrade) return;

  runFtsMigrationInSavepoint(db, "sp_upgrade_deliberation_fts_trigram", () => {
    const savedAssumptions = new Map<string, string>();
    try {
      const oldRows = db
        .prepare(`SELECT deliberation_id, assumptions FROM deliberation_fts`)
        .all() as unknown as Array<{ deliberation_id: string; assumptions: string }>;
      for (const r of oldRows) savedAssumptions.set(r.deliberation_id, r.assumptions ?? "");
    } catch {
      // Fallback gracefully if old FTS shadow cannot be read
    }

    db.exec(`DROP TABLE deliberation_fts`);
    createDeliberationFtsTable(db);

    const docs = db
      .prepare(`SELECT id, space_id, compartment_id, question, chosen_option, rationale FROM deliberation_search_docs`)
      .all() as unknown as Array<{
      id: string;
      space_id: string;
      compartment_id: string;
      question: string;
      chosen_option: string;
      rationale: string;
    }>;
    const insertFts = db.prepare(
      `INSERT INTO deliberation_fts(deliberation_id, space_id, compartment_id, question, chosen_option, rationale, assumptions)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const d of docs) {
      insertFts.run(
        d.id,
        d.space_id,
        d.compartment_id,
        d.question,
        d.chosen_option,
        d.rationale,
        savedAssumptions.get(d.id) ?? "",
      );
    }
  });
}

/**
 * Lightweight SQLite FTS5 trigram index for Deliberation entries so Global Search executes
 * millisecond CJK/Latin queries uniformly across Notes, Memories, Commitments, and Deliberations.
 */
export class DeliberationSearchStore {
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private closed = false;

  constructor(opts: { db?: DatabaseSync; dbPath?: string } = {}) {
    this.ownsDb = !opts.db;
    this.db = opts.db ?? new DatabaseSync(opts.dbPath ?? ":memory:");
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS deliberation_search_docs (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        question TEXT NOT NULL,
        chosen_option TEXT NOT NULL,
        rationale TEXT NOT NULL,
        status TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_delib_search_space ON deliberation_search_docs(space_id);
      CREATE INDEX IF NOT EXISTS idx_delib_search_compartment ON deliberation_search_docs(compartment_id);
    `);
    ensureDeliberationFtsTrigram(this.db);
  }

  indexDeliberation(deliberation: Deliberation, compartmentId: string): void {
    const d = DeliberationSchema.parse(deliberation);
    const validCmp = CompartmentIdSchema.parse(compartmentId);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db
        .prepare(`SELECT space_id, compartment_id FROM deliberation_search_docs WHERE id = ?`)
        .get(d.id) as { space_id: string; compartment_id: string } | undefined;
      if (existing && (existing.space_id !== d.spaceId || existing.compartment_id !== validCmp)) {
        throw new Error(`CrossSpaceDeliberationOverwriteDenied: '${d.id}' belongs to a different space or compartment`);
      }
      this.db
        .prepare(
          `INSERT INTO deliberation_search_docs(id, space_id, compartment_id, question, chosen_option, rationale, status, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             question = excluded.question, chosen_option = excluded.chosen_option,
             rationale = excluded.rationale, status = excluded.status, updated_at_ms = excluded.updated_at_ms`,
        )
        .run(d.id, d.spaceId, validCmp, d.question, d.chosenOption, d.rationale, d.status, d.updatedAtMs);
      this.db.prepare(`DELETE FROM deliberation_fts WHERE deliberation_id = ?`).run(d.id);
      this.db
        .prepare(
          `INSERT INTO deliberation_fts(deliberation_id, space_id, compartment_id, question, chosen_option, rationale, assumptions)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(d.id, d.spaceId, validCmp, d.question, d.chosenOption, d.rationale, d.assumptions.join(" "));
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  search(params: {
    query: string;
    allowedSpaceIds?: readonly string[];
    compartmentId?: string;
    limit?: number;
  }): Array<{ doc: DeliberationDocRow; score: number }> {
    const parsed = parseSearchQuery(params.query);
    if (!parsed.raw) return [];
    const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 20)));
    const fetchLimit = Math.min(250, Math.max(limit * 3, 30));
    const where: string[] = [];
    const sqlParams: Array<string | number> = [];

    if (params.allowedSpaceIds !== undefined) {
      if (params.allowedSpaceIds.length === 0) return [];
      where.push(`d.space_id IN (${params.allowedSpaceIds.map(() => "?").join(", ")})`);
      sqlParams.push(...params.allowedSpaceIds);
    }
    if (params.compartmentId !== undefined) {
      where.push(`d.compartment_id = ?`);
      sqlParams.push(params.compartmentId);
    }
    const extraWhere = where.length > 0 ? `AND ${where.join(" AND ")}` : "";
    const baseWhere = where.length > 0 ? `${where.join(" AND ")} AND` : "";
    const hitMap = new Map<string, { doc: DeliberationDocRow; score: number }>();

    const addDoc = (doc: DeliberationDocRow, bm25Rank?: number) => {
      const score = scoreTextMatch(
        { title: doc.question, body: `${doc.chosen_option} ${doc.rationale}` },
        parsed,
        { bm25Rank },
      );
      const prev = hitMap.get(doc.id);
      if (!prev || score > prev.score) hitMap.set(doc.id, { doc, score });
    };

    const runFts = (expr: string, shortTokens?: readonly string[], shortMode: "AND" | "OR" = "AND") => {
      const like =
        shortTokens && shortTokens.length > 0 ? buildTokenLikeFilter(DELIB_FTS_LIKE_COLS, shortTokens, shortMode) : null;
      const likeWhere = like ? `AND ${like.clause}` : "";
      const rows = this.db
        .prepare(
          `SELECT d.*, bm25(deliberation_fts) AS bm25_rank FROM deliberation_fts f
           JOIN deliberation_search_docs d ON d.id = f.deliberation_id
           WHERE deliberation_fts MATCH ? ${extraWhere} ${likeWhere}
           ORDER BY bm25_rank ASC, d.updated_at_ms DESC LIMIT ?`,
        )
        .all(expr, ...sqlParams, ...(like?.params ?? []), fetchLimit) as unknown as Array<
        DeliberationDocRow & { bm25_rank: number }
      >;
      for (const r of rows) addDoc(r, r.bm25_rank);
    };

    const runTokenLike = (tokens: readonly string[], mode: "AND" | "OR") => {
      if (tokens.length === 0) return;
      const like = buildTokenLikeFilter(DELIB_DOC_LIKE_COLS, tokens, mode);
      const rows = this.db
        .prepare(
          `SELECT d.* FROM deliberation_search_docs d
           WHERE ${baseWhere} ${like.clause}
           ORDER BY d.updated_at_ms DESC LIMIT ?`,
        )
        .all(...sqlParams, ...like.params, fetchLimit) as unknown as DeliberationDocRow[];
      for (const r of rows) addDoc(r);
    };

    if (parsed.longTokens.length > 0) {
      const andExpr = parsed.longTokens.map(quoteFtsTerm).join(" ");
      runFts(andExpr, parsed.shortTokens, "AND");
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
        if (hitMap.size < limit && parsed.shortTokens.length > 1) runTokenLike(parsed.shortTokens, "OR");
      }
      if (hitMap.size === 0 && parsed.cjkBigrams.length > 0) {
        runTokenLike(parsed.cjkBigrams, "OR");
      }
    } else if (parsed.shortTokens.length > 0) {
      runTokenLike(parsed.shortTokens, "AND");
      if (hitMap.size < limit && parsed.shortTokens.length > 1) runTokenLike(parsed.shortTokens, "OR");
    }

    return [...hitMap.values()]
      .sort((a, b) => b.score - a.score || b.doc.updated_at_ms - a.doc.updated_at_ms)
      .slice(0, limit);
  }

  purgeCompartment(compartmentId: string, opts?: { inExistingTx?: boolean; skipVacuum?: boolean }): number {
    const valid = CompartmentIdSchema.parse(compartmentId);
    const runDelete = () => {
      this.db.prepare(`DELETE FROM deliberation_fts WHERE compartment_id = ?`).run(valid);
      const del = this.db.prepare(`DELETE FROM deliberation_search_docs WHERE compartment_id = ?`).run(valid);
      this.db.exec(`INSERT INTO deliberation_fts(deliberation_fts) VALUES('optimize')`);
      return Number(del.changes);
    };
    if (opts?.inExistingTx) return runDelete();
    let deleted = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try { deleted = runDelete(); this.db.exec("COMMIT"); }
    catch (err) { this.db.exec("ROLLBACK"); throw err; }
    runStrictWalTruncateAndVacuum(this.db, `deliberations:${valid}`, { skipVacuum: opts?.skipVacuum });
    return deleted;
  }

  close(): void {
    if (this.closed) return;
    if (this.ownsDb) this.db.close();
    this.closed = true;
  }
}

export interface GlobalSearchSources {
  noteStore?: Pick<NoteStore, "searchNotes">;
  memoryStore?: Pick<MemoryProjectionStore, "searchMemory">;
  commitmentStore?: Pick<CommitmentStore, "searchCommitments">;
  deliberationStore?: Pick<DeliberationSearchStore, "search">;
  /** Optional direct deliberation entries when caller does not maintain a DeliberationSearchStore. */
  deliberations?: readonly { deliberation: Deliberation; compartmentId: string }[];
}

export interface GlobalSearchAccessContext {
  actorId: string;
  callerSpaceId?: string | null;
  /** Hard ceiling of spaces the caller is permitted to search (empty array => 0 space-scoped hits). */
  allowedSpaceIds?: readonly string[];
  compartmentId?: string;
  conversationId?: string | null;
  botId?: string | null;
  /** Must be explicitly true to query beyond callerSpaceId. Default false (strict single-space isolation). */
  allowCrossSpace?: boolean;
  /** Must be explicitly true to reveal cross-space titles/snippets/ids. Default false (redacted by default). */
  discloseCrossSpace?: boolean;
  includeArchived?: boolean;
  callerMode?: "silan_brain" | "bot";
  excludedCompartmentIds?: readonly string[];
  excludedBotIds?: readonly string[];
  asOfMs?: number;
}

export interface GlobalSearchParams {
  query: string;
  entityKinds?: readonly GlobalSearchEntityKind[];
  limit?: number;
}

export interface GlobalSearchResult {
  query: string;
  hits: GlobalSearchHit[];
  totalMatched: number;
  searchedKinds: GlobalSearchEntityKind[];
  durationMs: number;
}

function resolveAllowedSpacesForNonGlobal(ctx: GlobalSearchAccessContext): string[] | undefined {
  const explicitAllowed =
    ctx.allowedSpaceIds !== undefined
      ? [...new Set(ctx.allowedSpaceIds.map((s) => SpaceIdSchema.parse(s)))]
      : undefined;
  const callerSpace = ctx.callerSpaceId ? SpaceIdSchema.parse(ctx.callerSpaceId) : null;

  if (!ctx.allowCrossSpace) {
    if (!callerSpace) return [];
    if (explicitAllowed !== undefined && !explicitAllowed.includes(callerSpace)) return [];
    return [callerSpace];
  }
  return explicitAllowed;
}

function applyCrossSpaceRedaction(
  hit: Omit<GlobalSearchHit, "crossSpace" | "redacted">,
  callerSpaceId: string | null,
  discloseCrossSpace: boolean,
): GlobalSearchHit {
  // Explicit unscoped-global check: NEVER confuse a real Space literally named "global" with unscoped global memory!
  const isGlobalUnscoped = hit.isGlobalScope === true && hit.spaceId === null;
  const crossSpace = !isGlobalUnscoped && (callerSpaceId === null || hit.spaceId !== callerSpaceId);
  if (!crossSpace || discloseCrossSpace) {
    return GlobalSearchHitSchema.parse({ ...hit, crossSpace, redacted: false });
  }
  return GlobalSearchHitSchema.parse({
    entityKind: hit.entityKind,
    entityId: REDACTED_ID,
    spaceId: REDACTED_SPACE,
    isGlobalScope: false,
    compartmentId: REDACTED_COMPARTMENT,
    title: REDACTED_TITLE,
    snippet: REDACTED_SNIPPET,
    score: 0.5,
    updatedAtMs: 0,
    crossSpace: true,
    redacted: true,
    metadata: {},
  });
}

/**
 * Cross-Entity Global Search (`F-03.03`):
 * Unifies millisecond FTS5 trigram retrieval across Notes, Memories, Commitments, and Deliberations
 * with strict space/compartment access control and default cross-space redaction.
 */
export function executeGlobalSearch(
  sources: GlobalSearchSources,
  params: GlobalSearchParams,
  ctx: GlobalSearchAccessContext,
): GlobalSearchResult {
  const startedAt = performance.now();
  const actorId = IdSchema.parse(ctx.actorId);
  const query = params.query.trim();
  const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 20)));
  const searchedKinds: GlobalSearchEntityKind[] =
    params.entityKinds && params.entityKinds.length > 0
      ? [...new Set(params.entityKinds)]
      : [...GLOBAL_SEARCH_ENTITY_KINDS];

  if (!query) {
    return { query: "", hits: [], totalMatched: 0, searchedKinds, durationMs: 0 };
  }

  const callerSpaceId = ctx.callerSpaceId ? SpaceIdSchema.parse(ctx.callerSpaceId) : null;
  const allowedSpaces = resolveAllowedSpacesForNonGlobal(ctx);
  const compartmentFilter = ctx.compartmentId ? CompartmentIdSchema.parse(ctx.compartmentId) : undefined;
  const allowCrossSpace = ctx.allowCrossSpace === true;
  const discloseCrossSpace = ctx.discloseCrossSpace === true;
  const rawHits: Array<Omit<GlobalSearchHit, "crossSpace" | "redacted">> = [];

  if (searchedKinds.includes("note") && sources.noteStore && (allowedSpaces === undefined || allowedSpaces.length > 0)) {
    const noteHits = sources.noteStore.searchNotes({
      query,
      allowedSpaceIds: allowedSpaces,
      compartmentId: compartmentFilter,
      limit,
    });
    for (const h of noteHits) {
      rawHits.push({
        entityKind: "note",
        entityId: h.noteId,
        spaceId: h.spaceId,
        isGlobalScope: false,
        compartmentId: h.compartmentId,
        title: h.title,
        snippet: highlightSnippet(h.snippet, query),
        score: h.score,
        updatedAtMs: h.updatedAtMs,
        metadata: { blockId: h.blockId, sectionId: h.sectionId, sectionTitle: h.sectionTitle },
      });
    }
  }

  if (searchedKinds.includes("memory") && sources.memoryStore) {
    const emptyAllowedCeiling = allowedSpaces !== undefined && allowedSpaces.length === 0;
    const memAllowCrossSpace = emptyAllowedCeiling ? false : allowCrossSpace;
    const memTargetSpaces = emptyAllowedCeiling ? undefined : allowedSpaces;
    const memHits = sources.memoryStore.searchMemory(
      { query, limit, includeArchived: ctx.includeArchived },
      {
        actorId,
        spaceId: emptyAllowedCeiling ? null : callerSpaceId,
        conversationId: ctx.conversationId ?? null,
        botId: ctx.botId ?? null,
        allowCrossSpace: memAllowCrossSpace,
        targetSpaceIds: memTargetSpaces,
        callerMode: ctx.callerMode,
        includeArchived: ctx.includeArchived,
        excludedCompartmentIds: ctx.excludedCompartmentIds,
        excludedBotIds: ctx.excludedBotIds,
        asOfMs: ctx.asOfMs,
      },
    );
    for (const h of memHits) {
      if (compartmentFilter && h.entry.compartmentId !== compartmentFilter) continue;
      if (allowedSpaces !== undefined && h.entry.spaceId && !allowedSpaces.includes(h.entry.spaceId)) continue;
      const entrySpaceId = h.entry.spaceId ?? null;
      const isGlobalScope = h.entry.scope === "global" && entrySpaceId === null;
      rawHits.push({
        entityKind: "memory",
        entityId: h.entry.id,
        spaceId: entrySpaceId,
        isGlobalScope,
        compartmentId: h.entry.compartmentId,
        title: h.entry.title,
        snippet: highlightSnippet(h.entry.content, query),
        score: h.score,
        updatedAtMs: h.entry.recordedAtMs,
        metadata: { scope: h.entry.scope, layer: h.entry.layer, lineageId: h.entry.lineageId },
      });
    }
  }

  if (searchedKinds.includes("commitment") && sources.commitmentStore && (allowedSpaces === undefined || allowedSpaces.length > 0)) {
    const cmtHits = sources.commitmentStore.searchCommitments({
      query,
      allowedSpaceIds: allowedSpaces,
      compartmentId: compartmentFilter,
      limit,
    });
    for (const h of cmtHits) {
      const c = h.commitment;
      rawHits.push({
        entityKind: "commitment",
        entityId: c.id,
        spaceId: c.spaceId,
        isGlobalScope: false,
        compartmentId: c.compartmentId,
        title: c.title,
        snippet: highlightSnippet(`${c.title} ${c.counterparty ?? ""} ${c.description ?? ""}`, query),
        score: h.score,
        updatedAtMs: c.updatedAtMs,
        metadata: { direction: c.direction, posture: c.posture, status: c.status, dueAtMs: c.dueAtMs ?? null },
      });
    }
  }

  if (searchedKinds.includes("deliberation") && (allowedSpaces === undefined || allowedSpaces.length > 0)) {
    const seenDelibIds = new Set<string>();
    if (sources.deliberationStore) {
      const dHits = sources.deliberationStore.search({
        query,
        allowedSpaceIds: allowedSpaces,
        compartmentId: compartmentFilter,
        limit,
      });
      for (const { doc, score } of dHits) {
        seenDelibIds.add(doc.id);
        rawHits.push({
          entityKind: "deliberation",
          entityId: doc.id,
          spaceId: doc.space_id,
          isGlobalScope: false,
          compartmentId: doc.compartment_id,
          title: doc.question,
          snippet: highlightSnippet(`${doc.chosen_option} — ${doc.rationale}`, query),
          score,
          updatedAtMs: doc.updated_at_ms,
          metadata: { status: doc.status, chosenOption: doc.chosen_option },
        });
      }
    }
    if (sources.deliberations) {
      const parsedQuery = parseSearchQuery(query);
      for (const item of sources.deliberations) {
        const d = item.deliberation;
        if (seenDelibIds.has(d.id)) continue;
        if (allowedSpaces !== undefined && !allowedSpaces.includes(d.spaceId)) continue;
        if (compartmentFilter && item.compartmentId !== compartmentFilter) continue;
        const text = `${d.question} ${d.chosenOption} ${d.rationale} ${d.assumptions.join(" ")}`.toLowerCase();
        const matches =
          parsedQuery.allTokens.length > 0
            ? parsedQuery.allTokens.filter((t) => text.includes(t.toLowerCase())).length
            : text.includes(query.toLowerCase())
              ? 1
              : 0;
        if (matches === 0) continue;
        rawHits.push({
          entityKind: "deliberation",
          entityId: d.id,
          spaceId: d.spaceId,
          isGlobalScope: false,
          compartmentId: item.compartmentId,
          title: d.question,
          snippet: highlightSnippet(`${d.chosenOption} — ${d.rationale}`, query),
          score: scoreTextMatch(
            { title: d.question, body: `${d.chosenOption} ${d.rationale}`, extra: d.assumptions.join(" ") },
            parsedQuery,
          ),
          updatedAtMs: d.updatedAtMs,
          metadata: { status: d.status, chosenOption: d.chosenOption },
        });
      }
    }
  }

  const processed = rawHits
    .map((hit) => applyCrossSpaceRedaction(hit, callerSpaceId, discloseCrossSpace))
    .sort((a, b) => b.score - a.score || b.updatedAtMs - a.updatedAtMs || a.entityId.localeCompare(b.entityId));

  return {
    query,
    hits: processed.slice(0, limit),
    totalMatched: processed.length,
    searchedKinds,
    durationMs: Number((performance.now() - startedAt).toFixed(3)),
  };
}
