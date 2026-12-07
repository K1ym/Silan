import {
  SilanCreateNoteBlockInput,
  SilanCreateNoteDatabaseInput,
  SilanCreateNotePageInput,
  SilanDeleteNoteBlocksInput,
  SilanExportNoteMarkdownInput,
  SilanExportNoteMarkdownResult,
  SilanFindNotePagesInput,
  SilanFindNotePagesResult,
  SilanImportNoteMarkdownInput,
  SilanInsertNoteMediaInput,
  SilanMoveNoteBlocksInput,
  SilanMoveNotePageInput,
  SilanMutateNotesResult,
  SilanNoteMutationError,
  SilanNoteReadError,
  SilanReplaceNoteMarkdownInput,
  SilanSetNotePageLifecycleInput,
  SilanUpdateNoteBlocksInput,
  SilanUpdateNotePageInput,
  SilanUpsertNoteDatabaseRowsInput,
} from "@t3tools/contracts/silan/notes";
import { Tool, Toolkit } from "effect/ai";

import { SilanService } from "../../../silan/runtime/SilanService.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";

const dependencies = [McpInvocationContext, SilanService];
const read = { dependencies, failure: SilanNoteReadError, failureMode: "return" as const };
const write = {
  dependencies,
  failure: SilanNoteMutationError,
  failureMode: "return" as const,
  success: SilanMutateNotesResult,
};

export const SilanNotesToolkit = Toolkit.make(
  Tool.make("t3_notes_find_pages", {
    ...read,
    description:
      "Search the owner's active Notes pages by title or body text, or list them. Page with nextCursor as after.",
    parameters: SilanFindNotePagesInput,
    success: SilanFindNotePagesResult,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_export_markdown", {
    ...read,
    description:
      "Export a Notes page or selected blocks as Markdown together with ordered blocks ({id, kind, text} plus optional color, icon, checked, language, parentBlockId when set; table blocks include cell text), database schema and child rows when kind is database, and loss reports. Continue with nextCursor.",
    parameters: SilanExportNoteMarkdownInput,
    success: SilanExportNoteMarkdownResult,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_create_page", {
    ...write,
    description:
      "Create an empty Notes page with a new objectId and commandId. Optionally set a 64px top icon, gradient cover (slate, dawn, moss, tide, orchid, clay, ink, paper), font (default, serif, mono), and fullWidth.",
    parameters: SilanCreateNotePageInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_create_block", {
    ...write,
    description:
      "Add a text block to a Notes page at expectedRevision. Optionally specify a parent or preceding sibling.",
    parameters: SilanCreateNoteBlockInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_import_markdown", {
    ...write,
    description:
      "Append Markdown blocks (including Markdown tables) to a Notes page at expectedRevision. Reuse commandId only for an exact retry.",
    parameters: SilanImportNoteMarkdownInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_replace_markdown", {
    ...write,
    description:
      "Atomically replace an entire Notes page body (when targetBlockIds is omitted) or replace targetBlockIds and their descendants at expectedRevision with parsed Markdown in one revision.",
    parameters: SilanReplaceNoteMarkdownInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, true),
  Tool.make("t3_notes_update_page", {
    ...write,
    description:
      "Change a Notes page's title, 64px top icon, favorite flag, gradient cover (slate, dawn, moss, tide, orchid, clay, ink, paper, or null to clear cover and cover_image), font (default, serif, mono), or fullWidth at expectedRevision. At least one is required.",
    parameters: SilanUpdateNotePageInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_insert_media", {
    ...write,
    description:
      "Sanitize and upload a self-contained vector SVG diagram (<=128KB, no scripts or external URLs) and insert it into a Notes page as an inline image block (placement: 'block', default) or set it as the page's top banner (placement: 'cover') at expectedRevision.",
    parameters: SilanInsertNoteMediaInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_create_database", {
    ...write,
    description:
      "Create a Notes database (standalone, nested under parentNoteId, or embedded inline inside a document via inlineInObjectId + expectedRevision) with custom properties, option colors, and views (table, board, list, gallery, calendar).",
    parameters: SilanCreateNoteDatabaseInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_upsert_database_rows", {
    ...write,
    description:
      "Batch create or update up to 64 rows in a Notes database. Maps property names/IDs and status/select option names/IDs against the database schema and optionally sets row markdown content.",
    parameters: SilanUpsertNoteDatabaseRowsInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_move_page", {
    ...write,
    description:
      "Move a Notes page under another page or to the top level at expectedRevision, optionally at rowOrder. Cycles are refused.",
    parameters: SilanMoveNotePageInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_set_page_lifecycle", {
    ...write,
    description:
      "Archive, trash or restore a Notes page at expectedRevision: lifecycle is archived, trashed or active.",
    parameters: SilanSetNotePageLifecycleInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, true),
  Tool.make("t3_notes_update_blocks", {
    ...write,
    description:
      "Rewrite existing blocks of a Notes page in place by blockId (from t3_notes_export_markdown's blocks array) at expectedRevision: text or one-block markdown, kind, checked, language, color or icon.",
    parameters: SilanUpdateNoteBlocksInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_delete_blocks", {
    ...write,
    description: "Delete blocks and their nested children from a Notes page at expectedRevision.",
    parameters: SilanDeleteNoteBlocksInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, true),
  Tool.make("t3_notes_move_blocks", {
    ...write,
    description:
      "Move blocks within a Notes page at expectedRevision: under a parent block or before/after a sibling. Exactly one anchor; subtree cycles are refused.",
    parameters: SilanMoveNoteBlocksInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, false),
);
