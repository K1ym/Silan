import type { DatabaseSync } from "node:sqlite";
import {
  NoteBlockSchema,
  NoteDocumentSchema,
  NoteSectionSchema,
} from "../../contracts/src/v03-cognition.ts";
import { ftsTableNeedsTrigramUpgrade, runFtsMigrationInSavepoint } from "../../memory/src/index.ts";
import type {
  NoteBlock,
  NoteBlockAuthor,
  NoteBlockKind,
  NoteDocument,
  NoteSection,
} from "./types.ts";

export interface NoteRow {
  id: string;
  space_id: string;
  compartment_id: string;
  title: string;
  revision: number;
  tags_json: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface NoteBlockRow {
  id: string;
  note_id: string;
  space_id: string;
  compartment_id: string;
  section_id: string | null;
  position: number;
  kind: NoteBlockKind;
  heading_level: number | null;
  content: string;
  content_hash: string;
  author: NoteBlockAuthor;
  actor_id: string;
  source_ref: string | null;
  block_revision: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface NoteSectionRow {
  id: string;
  note_id: string;
  space_id: string;
  compartment_id: string;
  heading_block_id: string | null;
  title: string;
  level: number;
  position: number;
  summary: string;
  block_count: number;
  estimated_tokens: number;
}

export function initNotesSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA secure_delete = ON;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      title TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision >= 1),
      tags_json TEXT NOT NULL DEFAULT '[]',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_notes_space
      ON notes(space_id, updated_at_ms DESC);

    CREATE INDEX IF NOT EXISTS idx_notes_compartment
      ON notes(compartment_id);

    CREATE TABLE IF NOT EXISTS note_sections (
      id TEXT NOT NULL,
      note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      heading_block_id TEXT,
      title TEXT NOT NULL,
      level INTEGER NOT NULL CHECK(level >= 0 AND level <= 6),
      position INTEGER NOT NULL CHECK(position >= 0),
      summary TEXT NOT NULL DEFAULT '',
      block_count INTEGER NOT NULL DEFAULT 0,
      estimated_tokens INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (note_id, id)
    );

    CREATE INDEX IF NOT EXISTS idx_note_sections_note_pos
      ON note_sections(note_id, position ASC);

    CREATE INDEX IF NOT EXISTS idx_note_sections_compartment
      ON note_sections(compartment_id);

    CREATE TABLE IF NOT EXISTS note_blocks (
      id TEXT NOT NULL,
      note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      section_id TEXT,
      position INTEGER NOT NULL CHECK(position >= 0),
      kind TEXT NOT NULL CHECK(kind IN ('heading', 'paragraph', 'list', 'code', 'quote', 'table', 'divider')),
      heading_level INTEGER CHECK(heading_level IS NULL OR (heading_level >= 1 AND heading_level <= 6)),
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      author TEXT NOT NULL CHECK(author IN ('user', 'silan', 'persona')),
      actor_id TEXT NOT NULL,
      source_ref TEXT,
      block_revision INTEGER NOT NULL CHECK(block_revision >= 1),
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (note_id, id)
    );

    CREATE INDEX IF NOT EXISTS idx_note_blocks_note_pos
      ON note_blocks(note_id, position ASC);

    CREATE INDEX IF NOT EXISTS idx_note_blocks_section
      ON note_blocks(note_id, section_id, position ASC);

    CREATE INDEX IF NOT EXISTS idx_note_blocks_compartment
      ON note_blocks(compartment_id);
  `);

  ensureNoteFtsTrigram(db);
}

function createNoteFtsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS note_fts USING fts5(
      note_id UNINDEXED,
      block_id UNINDEXED,
      section_id UNINDEXED,
      space_id UNINDEXED,
      compartment_id UNINDEXED,
      title,
      section_title,
      content,
      tokenize = 'trigram'
    );
  `);
}

function ensureNoteFtsTrigram(db: DatabaseSync): void {
  const status = ftsTableNeedsTrigramUpgrade(db, "note_fts");
  if (!status.exists) {
    createNoteFtsTable(db);
    return;
  }
  if (!status.needsUpgrade) return;

  runFtsMigrationInSavepoint(db, "sp_upgrade_note_fts_trigram", () => {
    db.exec(`DROP TABLE note_fts`);
    createNoteFtsTable(db);

    const noteRows = db
      .prepare(`SELECT id, space_id, compartment_id, title FROM notes`)
      .all() as unknown as Array<{ id: string; space_id: string; compartment_id: string; title: string }>;
    const sectionRows = db
      .prepare(`SELECT id, note_id, title, position FROM note_sections ORDER BY note_id ASC, position ASC`)
      .all() as unknown as Array<{ id: string; note_id: string; title: string; position: number }>;
    const blockRows = db
      .prepare(`SELECT id, note_id, section_id, space_id, compartment_id, content FROM note_blocks ORDER BY note_id ASC, position ASC`)
      .all() as unknown as Array<{
      id: string;
      note_id: string;
      section_id: string | null;
      space_id: string;
      compartment_id: string;
      content: string;
    }>;

    const noteMap = new Map(noteRows.map((n) => [n.id, n]));
    const sectionTitleByKey = new Map<string, string>();
    const firstSectionByNote = new Map<string, string>();
    for (const sec of sectionRows) {
      sectionTitleByKey.set(`${sec.note_id}:${sec.id}`, sec.title);
      if (!firstSectionByNote.has(sec.note_id)) firstSectionByNote.set(sec.note_id, sec.id);
    }

    const insertFts = db.prepare(
      `INSERT INTO note_fts(note_id, block_id, section_id, space_id, compartment_id, title, section_title, content)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const notesWithBlocks = new Set<string>();
    for (const blk of blockRows) {
      const note = noteMap.get(blk.note_id);
      if (!note) continue;
      notesWithBlocks.add(blk.note_id);
      const secTitle = blk.section_id
        ? (sectionTitleByKey.get(`${blk.note_id}:${blk.section_id}`) ?? note.title)
        : note.title;
      insertFts.run(
        blk.note_id,
        blk.id,
        blk.section_id ?? "",
        blk.space_id,
        blk.compartment_id,
        note.title,
        secTitle,
        blk.content,
      );
    }
    for (const note of noteRows) {
      if (notesWithBlocks.has(note.id)) continue;
      insertFts.run(
        note.id,
        "",
        firstSectionByNote.get(note.id) ?? "",
        note.space_id,
        note.compartment_id,
        note.title,
        note.title,
        "",
      );
    }
  });
}

export function mapNoteBlockRow(row: NoteBlockRow): NoteBlock {
  return NoteBlockSchema.parse({
    id: row.id,
    noteId: row.note_id,
    sectionId: row.section_id,
    position: row.position,
    kind: row.kind,
    headingLevel: row.heading_level,
    content: row.content,
    contentHash: row.content_hash,
    author: row.author,
    attribution: {
      author: row.author,
      actorId: row.actor_id,
      createdAtMs: row.created_at_ms,
      updatedAtMs: row.updated_at_ms,
      revision: row.block_revision,
      ...(row.source_ref ? { sourceRef: row.source_ref } : {}),
    },
  });
}

export function mapNoteSectionRow(row: NoteSectionRow): NoteSection {
  return NoteSectionSchema.parse({
    id: row.id,
    noteId: row.note_id,
    headingBlockId: row.heading_block_id,
    title: row.title,
    level: row.level,
    position: row.position,
    summary: row.summary,
    blockCount: row.block_count,
    estimatedTokens: row.estimated_tokens,
  });
}

export function mapNoteDocument(
  row: NoteRow,
  blockRows: readonly NoteBlockRow[],
  sectionRows: readonly NoteSectionRow[],
): NoteDocument {
  return NoteDocumentSchema.parse({
    id: row.id,
    spaceId: row.space_id,
    compartmentId: row.compartment_id,
    title: row.title,
    revision: row.revision,
    blocks: blockRows.map(mapNoteBlockRow),
    sections: sectionRows.map(mapNoteSectionRow),
    tags: JSON.parse(row.tags_json) as string[],
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  });
}
