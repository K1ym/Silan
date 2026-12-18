import type { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema } from "../../contracts/src/common.ts";
import {
  buildTokenLikeFilter,
  parseSearchQuery,
  quoteFtsTerm,
  runStrictWalTruncateAndVacuum,
  scoreTextMatch,
} from "../../memory/src/index.ts";
import type {
  NoteSearchHit,
  PurgeCompartmentNotesResult,
  SearchNotesParams,
} from "./types.ts";

function buildSnippet(content: string, query: string): string {
  const collapsed = content.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  const lower = collapsed.toLowerCase();
  const tokens = parseSearchQuery(query).allTokens.map((t) => t.toLowerCase());
  let hitIdx = -1;
  for (const tok of tokens) {
    const idx = lower.indexOf(tok);
    if (idx !== -1 && (hitIdx === -1 || idx < hitIdx)) hitIdx = idx;
  }
  const start = hitIdx === -1 ? 0 : Math.max(0, hitIdx - 48);
  const end = Math.min(collapsed.length, start + 220);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < collapsed.length ? "…" : "";
  return `${prefix}${collapsed.slice(start, end)}${suffix}`;
}

const NOTE_FTS_LIKE_COLS = ["f.title", "f.section_title", "f.content"] as const;
const NOTE_JOIN_LIKE_COLS = ["n.title", "COALESCE(s.title, '')", "COALESCE(b.content, '')"] as const;

export function searchNotesInDb(db: DatabaseSync, params: SearchNotesParams): NoteSearchHit[] {
  const parsed = parseSearchQuery(params.query);
  if (!parsed.raw) return [];
  const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 20)));
  const fetchLimit = Math.min(250, Math.max(limit * 3, 30));

  const where: string[] = [];
  const sqlParams: Array<string | number> = [];

  if (params.spaceId !== undefined) {
    where.push(`n.space_id = ?`);
    sqlParams.push(params.spaceId);
  }
  if (params.allowedSpaceIds !== undefined) {
    if (params.allowedSpaceIds.length === 0) return [];
    const ph = params.allowedSpaceIds.map(() => "?").join(", ");
    where.push(`n.space_id IN (${ph})`);
    sqlParams.push(...params.allowedSpaceIds);
  }
  if (params.compartmentId !== undefined) {
    where.push(`n.compartment_id = ?`);
    sqlParams.push(params.compartmentId);
  }

  const extraWhere = where.length > 0 ? `AND ${where.join(" AND ")}` : "";
  const baseWhere = where.length > 0 ? `${where.join(" AND ")} AND` : "";
  const hitMap = new Map<string, NoteSearchHit>();

  const addHit = (
    r: {
      note_id: string;
      block_id: string;
      section_id: string | null;
      space_id: string;
      compartment_id: string;
      title: string;
      section_title: string;
      content: string;
      updated_at_ms: number;
    },
    matchKind: "fts5" | "substring_fallback",
    bm25Rank?: number,
  ) => {
    const key = `${r.note_id}:${r.block_id}`;
    const score = scoreTextMatch(
      { title: `${r.title} ${r.section_title}`, body: r.content },
      parsed,
      { bm25Rank },
    );
    const prev = hitMap.get(key);
    if (!prev || score > prev.score || (prev.matchKind === "substring_fallback" && matchKind === "fts5")) {
      hitMap.set(key, {
        noteId: r.note_id,
        blockId: r.block_id,
        sectionId: r.section_id || null,
        spaceId: r.space_id,
        compartmentId: r.compartment_id,
        title: r.title,
        sectionTitle: r.section_title,
        snippet: buildSnippet(r.content || r.title, parsed.raw),
        score,
        updatedAtMs: r.updated_at_ms,
        matchKind,
      });
    }
  };

  const runFts = (matchExpr: string, shortTokens?: readonly string[], shortMode: "AND" | "OR" = "AND") => {
    const like =
      shortTokens && shortTokens.length > 0 ? buildTokenLikeFilter(NOTE_FTS_LIKE_COLS, shortTokens, shortMode) : null;
    const likeWhere = like ? `AND ${like.clause}` : "";
    const sql = `
      SELECT f.note_id, f.block_id, f.section_id, f.space_id, f.compartment_id,
             f.title, f.section_title, f.content, n.updated_at_ms, bm25(note_fts) AS bm25_rank
      FROM note_fts f
      JOIN notes n ON n.id = f.note_id
      WHERE note_fts MATCH ? ${extraWhere} ${likeWhere}
      ORDER BY bm25_rank ASC, n.updated_at_ms DESC
      LIMIT ?
    `;
    const rows = db
      .prepare(sql)
      .all(matchExpr, ...sqlParams, ...(like?.params ?? []), fetchLimit) as unknown as Array<{
      note_id: string;
      block_id: string;
      section_id: string;
      space_id: string;
      compartment_id: string;
      title: string;
      section_title: string;
      content: string;
      updated_at_ms: number;
      bm25_rank: number;
    }>;
    for (const r of rows) addHit(r, "fts5", r.bm25_rank);
  };

  const runTokenLike = (tokens: readonly string[], mode: "AND" | "OR") => {
    if (tokens.length === 0) return;
    const like = buildTokenLikeFilter(NOTE_JOIN_LIKE_COLS, tokens, mode);
    const sql = `
      SELECT n.id AS note_id, COALESCE(b.id, '') AS block_id, b.section_id, n.space_id, n.compartment_id,
             n.title, COALESCE(s.title, n.title) AS section_title, COALESCE(b.content, '') AS content, n.updated_at_ms
      FROM notes n
      LEFT JOIN note_blocks b ON b.note_id = n.id
      LEFT JOIN note_sections s ON s.note_id = n.id AND s.id = b.section_id
      WHERE ${baseWhere} ${like.clause}
      ORDER BY n.updated_at_ms DESC, COALESCE(b.position, 0) ASC
      LIMIT ?
    `;
    const rows = db.prepare(sql).all(...sqlParams, ...like.params, fetchLimit) as unknown as Array<{
      note_id: string;
      block_id: string;
      section_id: string | null;
      space_id: string;
      compartment_id: string;
      title: string;
      section_title: string;
      content: string;
      updated_at_ms: number;
    }>;
    for (const r of rows) addHit(r, "substring_fallback");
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
    if (hitMap.size < limit && parsed.shortTokens.length > 1) {
      runTokenLike(parsed.shortTokens, "OR");
    }
  }

  return [...hitMap.values()]
    .sort((a, b) => b.score - a.score || b.updatedAtMs - a.updatedAtMs || a.noteId.localeCompare(b.noteId))
    .slice(0, limit);
}

/**
 * Hard-deletes all notes, blocks, sections, and FTS5 entries for a compartment.
 * Runs FTS5 optimize inside the transaction and strict WAL TRUNCATE + VACUUM outside an existing tx
 * (throws IncompletePurgeError if a concurrent reader blocks WAL truncation).
 */
export function purgeCompartmentNotes(
  db: DatabaseSync,
  compartmentId: string,
  opts?: { inExistingTx?: boolean; skipVacuum?: boolean },
): PurgeCompartmentNotesResult {
  const validCompartment = CompartmentIdSchema.parse(compartmentId);

  const execDelete = (): PurgeCompartmentNotesResult => {
    const ftsDel = db.prepare(`DELETE FROM note_fts WHERE compartment_id = ?`).run(validCompartment);
    const blockDel = db.prepare(`DELETE FROM note_blocks WHERE compartment_id = ?`).run(validCompartment);
    const sectionDel = db.prepare(`DELETE FROM note_sections WHERE compartment_id = ?`).run(validCompartment);
    const noteDel = db.prepare(`DELETE FROM notes WHERE compartment_id = ?`).run(validCompartment);
    db.exec(`INSERT INTO note_fts(note_fts) VALUES('optimize')`);
    return {
      compartmentId: validCompartment,
      deletedNotes: Number(noteDel.changes),
      deletedBlocks: Number(blockDel.changes),
      deletedSections: Number(sectionDel.changes),
      deletedFtsRows: Number(ftsDel.changes),
    };
  };

  if (opts?.inExistingTx) {
    return execDelete();
  }

  let result: PurgeCompartmentNotesResult;
  db.exec("BEGIN IMMEDIATE");
  try {
    result = execDelete();
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  runStrictWalTruncateAndVacuum(db, `notes:${validCompartment}`, { skipVacuum: opts?.skipVacuum });
  return result;
}
