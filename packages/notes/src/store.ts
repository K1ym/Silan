import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema, IdSchema, SpaceIdSchema } from "../../contracts/src/common.ts";
import {
  NoteBlockAuthorSchema,
  NoteBlockKindSchema,
  NoteBlockSchema,
} from "../../contracts/src/v03-cognition.ts";
import {
  applyEditOperationsToBlocks,
  buildStaleConflicts,
  mergeImportedMarkdownBlocks,
  normalizeNoteTags,
  resolveHeadingLevel,
} from "./edits.ts";
import {
  computeBlockContentHash,
  deriveNoteSections,
  exportBlocksToMarkdown,
  parseMarkdownToBlocks,
} from "./markdown.ts";
import {
  initNotesSchema,
  mapNoteBlockRow,
  mapNoteDocument,
  mapNoteSectionRow,
} from "./schema.ts";
import type { NoteBlockRow, NoteRow, NoteSectionRow } from "./schema.ts";
import { purgeCompartmentNotes, searchNotesInDb } from "./search.ts";
import {
  NoteBoundaryError,
  NoteNotFoundError,
  NoteValidationError,
  RevisionConflictError,
} from "./types.ts";
import type {
  ApplyNoteEditsInput,
  CreateNoteInput,
  ExportMarkdownOptions,
  ImportMarkdownIntoNoteInput,
  NoteBlock,
  NoteBlockDraft,
  NoteDocument,
  NoteSearchHit,
  NoteSection,
  NoteStoreOptions,
  PurgeCompartmentNotesResult,
  ReadNoteSectionResult,
  SearchNotesParams,
} from "./types.ts";

/**
 * Ring-1.5 Canonical Block-Note Store (`F-01.06`).
 * Guarantees baseRevision optimistic locking, human-block anti-overwrite protection,
 * deterministic bidirectional Markdown import/export, section catalog reads, and 0-byte compartment purge.
 */
export class NoteStore {
  readonly dbPath: string | null;
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly nowMs: () => number;
  private closed = false;

  constructor(opts: NoteStoreOptions = {}) {
    if (opts.db && opts.dbPath) {
      throw new NoteValidationError("Provide either 'db' or 'dbPath', not both");
    }
    this.ownsDb = !opts.db;
    this.dbPath = opts.db ? null : (opts.dbPath ?? ":memory:");
    this.db = opts.db ?? new DatabaseSync(this.dbPath!);
    this.nowMs = opts.nowMs ?? (() => Date.now());
    initNotesSchema(this.db);
  }

  getDatabase(): DatabaseSync {
    return this.db;
  }

  private runInTx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const res = fn();
      this.db.exec("COMMIT");
      return res;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private loadNoteInTx(noteId: string, expectedSpaceId?: string): NoteDocument {
    const row = this.db.prepare(`SELECT * FROM notes WHERE id = ?`).get(noteId) as NoteRow | undefined;
    if (!row) throw new NoteNotFoundError(noteId);
    if (expectedSpaceId !== undefined && row.space_id !== expectedSpaceId) {
      throw new NoteBoundaryError(noteId, expectedSpaceId, row.space_id);
    }
    const blockRows = this.db
      .prepare(`SELECT * FROM note_blocks WHERE note_id = ? ORDER BY position ASC`)
      .all(noteId) as unknown as NoteBlockRow[];
    const sectionRows = this.db
      .prepare(`SELECT * FROM note_sections WHERE note_id = ? ORDER BY position ASC`)
      .all(noteId) as unknown as NoteSectionRow[];
    return mapNoteDocument(row, blockRows, sectionRows);
  }

  private persistNoteStateInTx(params: {
    id: string;
    spaceId: string;
    compartmentId: string;
    title: string;
    revision: number;
    tags: readonly string[];
    blocks: readonly NoteBlock[];
    createdAtMs: number;
    updatedAtMs: number;
    isNew: boolean;
  }): NoteDocument {
    const { sections, blocksWithSections } = deriveNoteSections(params.id, params.title, params.blocks);
    const sectionTitles = new Map(sections.map((s) => [s.id, s.title]));

    if (params.isNew) {
      this.db
        .prepare(
          `INSERT INTO notes(id, space_id, compartment_id, title, revision, tags_json, created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          params.id,
          params.spaceId,
          params.compartmentId,
          params.title,
          params.revision,
          JSON.stringify(params.tags),
          params.createdAtMs,
          params.updatedAtMs,
        );
    } else {
      this.db
        .prepare(`UPDATE notes SET title = ?, revision = ?, tags_json = ?, updated_at_ms = ? WHERE id = ?`)
        .run(params.title, params.revision, JSON.stringify(params.tags), params.updatedAtMs, params.id);
      this.db.prepare(`DELETE FROM note_fts WHERE note_id = ?`).run(params.id);
      this.db.prepare(`DELETE FROM note_blocks WHERE note_id = ?`).run(params.id);
      this.db.prepare(`DELETE FROM note_sections WHERE note_id = ?`).run(params.id);
    }

    const insertSection = this.db.prepare(
      `INSERT INTO note_sections(
         id, note_id, space_id, compartment_id, heading_block_id, title, level, position, summary, block_count, estimated_tokens
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const sec of sections) {
      insertSection.run(
        sec.id,
        params.id,
        params.spaceId,
        params.compartmentId,
        sec.headingBlockId,
        sec.title,
        sec.level,
        sec.position,
        sec.summary,
        sec.blockCount,
        sec.estimatedTokens,
      );
    }

    const insertBlock = this.db.prepare(
      `INSERT INTO note_blocks(
         id, note_id, space_id, compartment_id, section_id, position, kind, heading_level,
         content, content_hash, author, actor_id, source_ref, block_revision, created_at_ms, updated_at_ms
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertFts = this.db.prepare(
      `INSERT INTO note_fts(note_id, block_id, section_id, space_id, compartment_id, title, section_title, content)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    if (blocksWithSections.length === 0) {
      insertFts.run(
        params.id,
        "",
        sections[0]?.id ?? "",
        params.spaceId,
        params.compartmentId,
        params.title,
        params.title,
        "",
      );
    }

    for (const blk of blocksWithSections) {
      insertBlock.run(
        blk.id,
        params.id,
        params.spaceId,
        params.compartmentId,
        blk.sectionId,
        blk.position,
        blk.kind,
        blk.headingLevel,
        blk.content,
        blk.contentHash,
        blk.author,
        blk.attribution.actorId,
        blk.attribution.sourceRef ?? null,
        blk.attribution.revision,
        blk.attribution.createdAtMs,
        blk.attribution.updatedAtMs,
      );
      insertFts.run(
        params.id,
        blk.id,
        blk.sectionId ?? "",
        params.spaceId,
        params.compartmentId,
        params.title,
        blk.sectionId ? (sectionTitles.get(blk.sectionId) ?? params.title) : params.title,
        blk.content,
      );
    }

    return this.loadNoteInTx(params.id);
  }

  createNote(input: CreateNoteInput): NoteDocument {
    const id = input.id ? IdSchema.parse(input.id) : `note_${crypto.randomUUID().slice(0, 12)}`;
    const spaceId = SpaceIdSchema.parse(input.spaceId);
    const compartmentId = CompartmentIdSchema.parse(input.compartmentId);
    const title = input.title.trim();
    if (!title) throw new NoteValidationError("Note title must be non-empty");
    const defaultAuthor = NoteBlockAuthorSchema.parse(input.author);
    const defaultActorId = IdSchema.parse(input.actorId);
    const now = input.nowMs ?? this.nowMs();
    const tags = normalizeNoteTags(input.tags);

    if (input.markdown !== undefined && input.blocks !== undefined) {
      throw new NoteValidationError("Provide either 'blocks' or 'markdown', not both");
    }

    const drafts: NoteBlockDraft[] = [];
    if (input.markdown !== undefined) {
      for (const parsed of parseMarkdownToBlocks(input.markdown)) {
        const author = defaultAuthor === "user" && parsed.anchorAuthor ? parsed.anchorAuthor : defaultAuthor;
        drafts.push({
          id: parsed.anchorId,
          kind: parsed.kind,
          headingLevel: parsed.headingLevel,
          content: parsed.content,
          author,
          actorId: defaultActorId,
        });
      }
    } else if (input.blocks) {
      for (const b of input.blocks) {
        const blockAuthor = b.author ?? defaultAuthor;
        if (defaultAuthor !== "user" && blockAuthor === "user") {
          throw new NoteValidationError("Non-user caller cannot forge user-authored blocks");
        }
        drafts.push(b);
      }
    }

    const seenIds = new Set<string>();
    const blocks: NoteBlock[] = drafts.map((d, idx) => {
      const kind = NoteBlockKindSchema.parse(d.kind);
      const headingLevel = resolveHeadingLevel(kind, d.headingLevel);
      const blockId = d.id ? IdSchema.parse(d.id) : `blk_${crypto.randomUUID().slice(0, 12)}`;
      if (seenIds.has(blockId)) {
        throw new NoteValidationError(`Duplicate block id '${blockId}' in note '${id}'`);
      }
      seenIds.add(blockId);
      const author = NoteBlockAuthorSchema.parse(d.author ?? defaultAuthor);
      const actorId = IdSchema.parse(d.actorId ?? defaultActorId);
      return NoteBlockSchema.parse({
        id: blockId,
        noteId: id,
        sectionId: null,
        position: idx,
        kind,
        headingLevel,
        content: d.content,
        contentHash: computeBlockContentHash(kind, headingLevel, d.content),
        author,
        attribution: {
          author,
          actorId,
          createdAtMs: now,
          updatedAtMs: now,
          revision: 1,
          ...(d.sourceRef ? { sourceRef: d.sourceRef } : {}),
        },
      });
    });

    return this.runInTx(() => {
      const exists = this.db.prepare(`SELECT id FROM notes WHERE id = ?`).get(id) as { id: string } | undefined;
      if (exists) {
        throw new NoteValidationError(`DuplicateNoteId: note '${id}' already exists`);
      }
      return this.persistNoteStateInTx({
        id,
        spaceId,
        compartmentId,
        title,
        revision: 1,
        tags,
        blocks,
        createdAtMs: now,
        updatedAtMs: now,
        isNew: true,
      });
    });
  }

  getNote(noteId: string, opts?: { spaceId?: string }): NoteDocument | null {
    const row = this.db.prepare(`SELECT * FROM notes WHERE id = ?`).get(noteId) as NoteRow | undefined;
    if (!row) return null;
    if (opts?.spaceId !== undefined && row.space_id !== opts.spaceId) {
      throw new NoteBoundaryError(noteId, opts.spaceId, row.space_id);
    }
    const blockRows = this.db
      .prepare(`SELECT * FROM note_blocks WHERE note_id = ? ORDER BY position ASC`)
      .all(noteId) as unknown as NoteBlockRow[];
    const sectionRows = this.db
      .prepare(`SELECT * FROM note_sections WHERE note_id = ? ORDER BY position ASC`)
      .all(noteId) as unknown as NoteSectionRow[];
    return mapNoteDocument(row, blockRows, sectionRows);
  }

  listNotes(opts?: { spaceId?: string; compartmentId?: string }): NoteDocument[] {
    const where: string[] = [];
    const params: string[] = [];
    if (opts?.spaceId) {
      where.push(`space_id = ?`);
      params.push(opts.spaceId);
    }
    if (opts?.compartmentId) {
      where.push(`compartment_id = ?`);
      params.push(opts.compartmentId);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM notes ${clause} ORDER BY updated_at_ms DESC, id ASC`)
      .all(...params) as unknown as NoteRow[];
    return rows.map((row) => {
      const blockRows = this.db
        .prepare(`SELECT * FROM note_blocks WHERE note_id = ? ORDER BY position ASC`)
        .all(row.id) as unknown as NoteBlockRow[];
      const sectionRows = this.db
        .prepare(`SELECT * FROM note_sections WHERE note_id = ? ORDER BY position ASC`)
        .all(row.id) as unknown as NoteSectionRow[];
      return mapNoteDocument(row, blockRows, sectionRows);
    });
  }

  applyEdits(noteId: string, input: ApplyNoteEditsInput): NoteDocument {
    const validNoteId = IdSchema.parse(noteId);
    if (!Number.isInteger(input.baseRevision) || input.baseRevision < 1) {
      throw new NoteValidationError("baseRevision must be an integer >= 1");
    }
    const callerAuthor = NoteBlockAuthorSchema.parse(input.author);
    const callerActorId = IdSchema.parse(input.actorId);

    return this.runInTx(() => {
      const current = this.loadNoteInTx(validNoteId, input.spaceId);
      if (current.revision !== input.baseRevision) {
        throw new RevisionConflictError({
          noteId: validNoteId,
          expectedRevision: input.baseRevision,
          actualRevision: current.revision,
          conflicts: buildStaleConflicts(
            validNoteId,
            input.baseRevision,
            current.revision,
            current.blocks,
            input.operations,
            callerAuthor,
          ),
        });
      }

      const nextRevision = current.revision + 1;
      const now = Math.max(current.updatedAtMs, input.nowMs ?? this.nowMs());
      const nextBlocks = applyEditOperationsToBlocks({
        current,
        operations: input.operations,
        callerAuthor,
        callerActorId,
        nextRevision,
        now,
      });

      const nextTitle = input.title !== undefined ? input.title.trim() : current.title;
      if (!nextTitle) throw new NoteValidationError("Note title must be non-empty");
      const nextTags = input.tags !== undefined ? normalizeNoteTags(input.tags) : current.tags;

      return this.persistNoteStateInTx({
        id: current.id,
        spaceId: current.spaceId,
        compartmentId: current.compartmentId,
        title: nextTitle,
        revision: nextRevision,
        tags: nextTags,
        blocks: nextBlocks,
        createdAtMs: current.createdAtMs,
        updatedAtMs: now,
        isNew: false,
      });
    });
  }

  exportMarkdown(noteId: string, opts?: ExportMarkdownOptions & { spaceId?: string }): string {
    const doc = this.getNote(noteId, opts?.spaceId !== undefined ? { spaceId: opts.spaceId } : undefined);
    if (!doc) throw new NoteNotFoundError(noteId);
    return exportBlocksToMarkdown(doc.blocks, { includeAnchors: opts?.includeAnchors });
  }

  importMarkdownIntoNote(noteId: string, input: ImportMarkdownIntoNoteInput): NoteDocument {
    const validNoteId = IdSchema.parse(noteId);
    if (!Number.isInteger(input.baseRevision) || input.baseRevision < 1) {
      throw new NoteValidationError("baseRevision must be an integer >= 1");
    }
    const callerAuthor = NoteBlockAuthorSchema.parse(input.author);
    const callerActorId = IdSchema.parse(input.actorId);

    return this.runInTx(() => {
      const current = this.loadNoteInTx(validNoteId, input.spaceId);
      if (current.revision !== input.baseRevision) {
        throw new RevisionConflictError({
          noteId: validNoteId,
          expectedRevision: input.baseRevision,
          actualRevision: current.revision,
          conflicts: [
            {
              blockId: validNoteId,
              kind: "revision_stale",
              reason: `Markdown import targeted stale baseRevision ${input.baseRevision} (latest is ${current.revision})`,
            },
          ],
        });
      }

      const nextRevision = current.revision + 1;
      const now = Math.max(current.updatedAtMs, input.nowMs ?? this.nowMs());
      const nextBlocks = mergeImportedMarkdownBlocks({
        current,
        markdown: input.markdown,
        callerAuthor,
        callerActorId,
        nextRevision,
        now,
      });

      const nextTitle = input.title !== undefined ? input.title.trim() : current.title;
      if (!nextTitle) throw new NoteValidationError("Note title must be non-empty");
      const nextTags = input.tags !== undefined ? normalizeNoteTags(input.tags) : current.tags;

      return this.persistNoteStateInTx({
        id: current.id,
        spaceId: current.spaceId,
        compartmentId: current.compartmentId,
        title: nextTitle,
        revision: nextRevision,
        tags: nextTags,
        blocks: nextBlocks,
        createdAtMs: current.createdAtMs,
        updatedAtMs: now,
        isNew: false,
      });
    });
  }

  /** Lightweight section catalog for L1 memory assembly (eliminates silent truncation). */
  listSections(noteId: string, opts?: { spaceId?: string }): NoteSection[] {
    const noteRow = this.db
      .prepare(`SELECT id, space_id FROM notes WHERE id = ?`)
      .get(noteId) as { id: string; space_id: string } | undefined;
    if (!noteRow) throw new NoteNotFoundError(noteId);
    if (opts?.spaceId !== undefined && noteRow.space_id !== opts.spaceId) {
      throw new NoteBoundaryError(noteId, opts.spaceId, noteRow.space_id);
    }
    const rows = this.db
      .prepare(`SELECT * FROM note_sections WHERE note_id = ? ORDER BY position ASC`)
      .all(noteId) as unknown as NoteSectionRow[];
    return rows.map(mapNoteSectionRow);
  }

  /** Lossless full-section read by sectionId. */
  readSection(
    noteId: string,
    sectionId: string,
    opts?: { spaceId?: string; includeAnchors?: boolean },
  ): ReadNoteSectionResult | null {
    const noteRow = this.db
      .prepare(`SELECT id, space_id, compartment_id, revision FROM notes WHERE id = ?`)
      .get(noteId) as { id: string; space_id: string; compartment_id: string; revision: number } | undefined;
    if (!noteRow) throw new NoteNotFoundError(noteId);
    if (opts?.spaceId !== undefined && noteRow.space_id !== opts.spaceId) {
      throw new NoteBoundaryError(noteId, opts.spaceId, noteRow.space_id);
    }
    const sectionRow = this.db
      .prepare(`SELECT * FROM note_sections WHERE note_id = ? AND id = ?`)
      .get(noteId, sectionId) as NoteSectionRow | undefined;
    if (!sectionRow) return null;
    const blockRows = this.db
      .prepare(`SELECT * FROM note_blocks WHERE note_id = ? AND section_id = ? ORDER BY position ASC`)
      .all(noteId, sectionId) as unknown as NoteBlockRow[];
    const section = mapNoteSectionRow(sectionRow);
    const blocks = blockRows.map(mapNoteBlockRow);
    return {
      noteId: noteRow.id,
      spaceId: noteRow.space_id,
      compartmentId: noteRow.compartment_id,
      revision: noteRow.revision,
      section,
      blocks,
      markdown: exportBlocksToMarkdown(blocks, { includeAnchors: opts?.includeAnchors ?? true }),
    };
  }

  searchNotes(params: SearchNotesParams): NoteSearchHit[] {
    return searchNotesInDb(this.db, params);
  }

  deleteNote(
    noteId: string,
    spaceId?: string,
  ): { deleted: true; noteId: string; spaceId: string; compartmentId: string; deletedBlocks: number } {
    const validNoteId = IdSchema.parse(noteId);
    return this.runInTx(() => {
      const row = this.db
        .prepare(`SELECT id, space_id, compartment_id FROM notes WHERE id = ?`)
        .get(validNoteId) as { id: string; space_id: string; compartment_id: string } | undefined;
      if (!row) throw new NoteNotFoundError(validNoteId);
      if (spaceId !== undefined && row.space_id !== spaceId) {
        throw new NoteBoundaryError(validNoteId, spaceId, row.space_id);
      }
      this.db.prepare(`DELETE FROM note_fts WHERE note_id = ?`).run(validNoteId);
      this.db.exec(`INSERT INTO note_fts(note_fts) VALUES('optimize')`);
      const blkDel = this.db.prepare(`DELETE FROM note_blocks WHERE note_id = ?`).run(validNoteId);
      this.db.prepare(`DELETE FROM note_sections WHERE note_id = ?`).run(validNoteId);
      this.db.prepare(`DELETE FROM notes WHERE id = ?`).run(validNoteId);
      return {
        deleted: true as const,
        noteId: row.id,
        spaceId: row.space_id,
        compartmentId: row.compartment_id,
        deletedBlocks: Number(blkDel.changes),
      };
    });
  }

  purgeCompartmentNotes(
    compartmentId: string,
    opts?: { inExistingTx?: boolean; skipVacuum?: boolean },
  ): PurgeCompartmentNotesResult {
    return purgeCompartmentNotes(this.db, compartmentId, opts);
  }

  close(): void {
    if (this.closed) return;
    if (this.ownsDb) this.db.close();
    this.closed = true;
  }
}
