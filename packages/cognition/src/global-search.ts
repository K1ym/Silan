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
import { runStrictWalTruncateAndVacuum } from "../../memory/src/index.ts";
import type { MemoryProjectionStore } from "../../memory/src/index.ts";
import type { NoteStore } from "../../notes/src/index.ts";
import type { CommitmentStore } from "./commitments.ts";

export type { GlobalSearchEntityKind, GlobalSearchHit };

const REDACTED_ID = "[REDACTED_CROSS_SPACE]";
const REDACTED_SPACE = "[REDACTED_CROSS_SPACE]";
const REDACTED_COMPARTMENT = "[REDACTED]";
const REDACTED_TITLE = "[Redacted cross-space result]";
const REDACTED_SNIPPET = "[Redacted: explicit cross-space disclosure required]";

function extractTokens(query: string): string[] {
  const m = query.match(/[\p{L}\p{N}_]+/gu);
  return m ? [...new Set(m.map((t) => t.trim()).filter(Boolean))] : [];
}

function escapeSqlLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function escapeRegex(term: string): string {
  return term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function highlightSnippet(text: string, query: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  const tokens = extractTokens(query).sort((a, b) => b.length - a.length);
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

/**
 * Lightweight SQLite FTS5 index for Deliberation entries so Global Search executes
 * millisecond FTS5 queries uniformly across Notes, Memories, Commitments, and Deliberations.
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
      CREATE VIRTUAL TABLE IF NOT EXISTS deliberation_fts USING fts5(
        deliberation_id UNINDEXED,
        space_id UNINDEXED,
        compartment_id UNINDEXED,
        question,
        chosen_option,
        rationale,
        assumptions,
        tokenize = 'unicode61'
      );
    `);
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
    const trimmed = params.query.trim();
    if (!trimmed) return [];
    const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 20)));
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
    const tokens = extractTokens(trimmed);
    const hits: Array<{ doc: DeliberationDocRow; score: number }> = [];

    const runFts = (expr: string) =>
      this.db
        .prepare(
          `SELECT d.*, bm25(deliberation_fts) AS bm25_rank FROM deliberation_fts f
           JOIN deliberation_search_docs d ON d.id = f.deliberation_id
           WHERE deliberation_fts MATCH ? ${extraWhere}
           ORDER BY bm25_rank ASC, d.updated_at_ms DESC LIMIT ?`,
        )
        .all(expr, ...sqlParams, limit) as unknown as Array<DeliberationDocRow & { bm25_rank: number }>;

    if (tokens.length > 0) {
      let rows = runFts(tokens.map((t) => `"${t}"`).join(" "));
      if (rows.length === 0 && tokens.length > 1) rows = runFts(tokens.map((t) => `"${t}"`).join(" OR "));
      for (const r of rows) hits.push({ doc: r, score: 1 / (1 + Math.exp(r.bm25_rank * 0.5)) });
    }

    if (hits.length === 0) {
      const likeTerm = `%${escapeSqlLike(trimmed)}%`;
      const baseWhere = where.length > 0 ? `${where.join(" AND ")} AND` : "";
      const rows = this.db
        .prepare(
          `SELECT d.* FROM deliberation_search_docs d
           WHERE ${baseWhere} (d.question LIKE ? ESCAPE '\\' OR d.chosen_option LIKE ? ESCAPE '\\' OR d.rationale LIKE ? ESCAPE '\\')
           ORDER BY d.updated_at_ms DESC LIMIT ?`,
        )
        .all(...sqlParams, likeTerm, likeTerm, likeTerm, limit) as unknown as DeliberationDocRow[];
      for (const r of rows) hits.push({ doc: r, score: 0.45 });
    }
    return hits;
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
  const isGlobalUnscoped = hit.spaceId === "global";
  const crossSpace = !isGlobalUnscoped && (callerSpaceId === null || hit.spaceId !== callerSpaceId);
  if (!crossSpace || discloseCrossSpace) {
    return GlobalSearchHitSchema.parse({ ...hit, crossSpace, redacted: false });
  }
  return GlobalSearchHitSchema.parse({
    entityKind: hit.entityKind,
    entityId: REDACTED_ID,
    spaceId: REDACTED_SPACE,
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
 * Unifies millisecond FTS5 retrieval across Notes, Memories, Commitments, and Deliberations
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

  // 1. Notes (FTS5)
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
        compartmentId: h.compartmentId,
        title: h.title,
        snippet: highlightSnippet(h.snippet, query),
        score: h.score,
        updatedAtMs: h.updatedAtMs,
        metadata: { blockId: h.blockId, sectionId: h.sectionId, sectionTitle: h.sectionTitle },
      });
    }
  }

  // 2. Memories (FTS5 + real-name audit + memory_suppressions)
  if (searchedKinds.includes("memory") && sources.memoryStore) {
    const emptyAllowedCeiling = allowedSpaces !== undefined && allowedSpaces.length === 0;
    const memAllowCrossSpace = emptyAllowedCeiling ? false : allowCrossSpace;
    const memTargetSpaces = emptyAllowedCeiling ? undefined : allowedSpaces;
    const memHits = sources.memoryStore.searchMemory(
      { query, limit },
      {
        actorId,
        spaceId: emptyAllowedCeiling ? null : callerSpaceId,
        conversationId: ctx.conversationId ?? null,
        botId: ctx.botId ?? null,
        allowCrossSpace: memAllowCrossSpace,
        targetSpaceIds: memTargetSpaces,
        asOfMs: ctx.asOfMs,
      },
    );
    for (const h of memHits) {
      if (compartmentFilter && h.entry.compartmentId !== compartmentFilter) continue;
      if (allowedSpaces !== undefined && h.entry.spaceId && !allowedSpaces.includes(h.entry.spaceId)) continue;
      rawHits.push({
        entityKind: "memory",
        entityId: h.entry.id,
        spaceId: h.entry.spaceId ?? "global",
        compartmentId: h.entry.compartmentId,
        title: h.entry.title,
        snippet: highlightSnippet(h.entry.content, query),
        score: h.score,
        updatedAtMs: h.entry.recordedAtMs,
        metadata: { scope: h.entry.scope, layer: h.entry.layer, lineageId: h.entry.lineageId },
      });
    }
  }

  // 3. Commitments (FTS5)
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
        compartmentId: c.compartmentId,
        title: c.title,
        snippet: highlightSnippet(`${c.title} ${c.counterparty ?? ""} ${c.description ?? ""}`, query),
        score: h.score,
        updatedAtMs: c.updatedAtMs,
        metadata: { direction: c.direction, posture: c.posture, status: c.status, dueAtMs: c.dueAtMs ?? null },
      });
    }
  }

  // 4. Deliberations (FTS5 store + optional direct list)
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
      const tokens = extractTokens(query.toLowerCase());
      for (const item of sources.deliberations) {
        const d = item.deliberation;
        if (seenDelibIds.has(d.id)) continue;
        if (allowedSpaces !== undefined && !allowedSpaces.includes(d.spaceId)) continue;
        if (compartmentFilter && item.compartmentId !== compartmentFilter) continue;
        const text = `${d.question} ${d.chosenOption} ${d.rationale} ${d.assumptions.join(" ")}`.toLowerCase();
        const matches = tokens.length > 0 ? tokens.filter((t) => text.includes(t)).length : text.includes(query.toLowerCase()) ? 1 : 0;
        if (matches === 0) continue;
        rawHits.push({
          entityKind: "deliberation",
          entityId: d.id,
          spaceId: d.spaceId,
          compartmentId: item.compartmentId,
          title: d.question,
          snippet: highlightSnippet(`${d.chosenOption} — ${d.rationale}`, query),
          score: Math.min(1, 0.4 + 0.5 * (matches / Math.max(1, tokens.length))),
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
