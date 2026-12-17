import type { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema } from "../../contracts/src/common.ts";
import { runStrictWalTruncateAndVacuum } from "../../memory/src/index.ts";
import type {
  NoteSearchHit,
  PurgeCompartmentNotesResult,
  SearchNotesParams,
} from "./types.ts";

function extractSearchTokens(rawQuery: string): string[] {
  const matches = rawQuery.match(/[\p{L}\p{N}_]+/gu);
  if (!matches) return [];
  return [...new Set(matches.map((t) => t.trim()).filter((t) => t.length > 0))];
}

function escapeSqlLike(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function buildSnippet(content: string, query: string): string {
  const collapsed = content.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  const lower = collapsed.toLowerCase();
  const tokens = extractSearchTokens(query.toLowerCase());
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

export function searchNotesInDb(db: DatabaseSync, params: SearchNotesParams): NoteSearchHit[] {
  const trimmed = params.query.trim();
  if (!trimmed) return [];
  const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 20)));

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
  const tokens = extractSearchTokens(trimmed);
  const hits: NoteSearchHit[] = [];

  const runFts = (matchExpr: string) => {
    const sql = `
      SELECT f.note_id, f.block_id, f.section_id, f.space_id, f.compartment_id,
             f.title, f.section_title, f.content, n.updated_at_ms, bm25(note_fts) AS bm25_rank
      FROM note_fts f
      JOIN notes n ON n.id = f.note_id
      WHERE note_fts MATCH ? ${extraWhere}
      ORDER BY bm25_rank ASC, n.updated_at_ms DESC
      LIMIT ?
    `;
    return db.prepare(sql).all(matchExpr, ...sqlParams, limit) as unknown as Array<{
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
  };

  if (tokens.length > 0) {
    const andExpr = tokens.map((t) => `"${t}"`).join(" ");
    let rows = runFts(andExpr);
    if (rows.length === 0 && tokens.length > 1) {
      rows = runFts(tokens.map((t) => `"${t}"`).join(" OR "));
    }
    for (const r of rows) {
      const score = 1 / (1 + Math.exp(r.bm25_rank * 0.5));
      hits.push({
        noteId: r.note_id,
        blockId: r.block_id,
        sectionId: r.section_id || null,
        spaceId: r.space_id,
        compartmentId: r.compartment_id,
        title: r.title,
        sectionTitle: r.section_title,
        snippet: buildSnippet(r.content || r.title, trimmed),
        score,
        updatedAtMs: r.updated_at_ms,
        matchKind: "fts5",
      });
    }
  }

  if (hits.length === 0) {
    const likeTerm = `%${escapeSqlLike(trimmed)}%`;
    const baseWhere = where.length > 0 ? `${where.join(" AND ")} AND` : "";
    const sql = `
      SELECT n.id AS note_id, COALESCE(b.id, '') AS block_id, b.section_id, n.space_id, n.compartment_id,
             n.title, COALESCE(s.title, n.title) AS section_title, COALESCE(b.content, '') AS content, n.updated_at_ms
      FROM notes n
      LEFT JOIN note_blocks b ON b.note_id = n.id
      LEFT JOIN note_sections s ON s.note_id = n.id AND s.id = b.section_id
      WHERE ${baseWhere} (
        n.title LIKE ? ESCAPE '\\' OR
        COALESCE(s.title, '') LIKE ? ESCAPE '\\' OR
        COALESCE(b.content, '') LIKE ? ESCAPE '\\'
      )
      ORDER BY n.updated_at_ms DESC, COALESCE(b.position, 0) ASC
      LIMIT ?
    `;
    const rows = db
      .prepare(sql)
      .all(...sqlParams, likeTerm, likeTerm, likeTerm, limit) as unknown as Array<{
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
    for (const r of rows) {
      hits.push({
        noteId: r.note_id,
        blockId: r.block_id,
        sectionId: r.section_id,
        spaceId: r.space_id,
        compartmentId: r.compartment_id,
        title: r.title,
        sectionTitle: r.section_title,
        snippet: buildSnippet(r.content, trimmed),
        score: 0.45,
        updatedAtMs: r.updated_at_ms,
        matchKind: "substring_fallback",
      });
    }
  }

  return hits;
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
