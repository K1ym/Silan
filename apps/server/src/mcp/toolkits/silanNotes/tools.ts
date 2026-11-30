import {
  SilanCreateNoteBlockInput,
  SilanCreateNotePageInput,
  SilanExportNoteMarkdownInput,
  SilanExportNoteMarkdownResult,
  SilanFindNotePagesInput,
  SilanFindNotePagesResult,
  SilanImportNoteMarkdownInput,
  SilanMutateNotesResult,
  SilanNoteMutationError,
  SilanNoteReadError,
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
      "Search the owner's active Notes pages by title, or list them. Page with nextCursor as after.",
    parameters: SilanFindNotePagesInput,
    success: SilanFindNotePagesResult,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_export_markdown", {
    ...read,
    description:
      "Export a Notes page or selected blocks as Markdown with loss reports. Continue with nextCursor.",
    parameters: SilanExportNoteMarkdownInput,
    success: SilanExportNoteMarkdownResult,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_create_page", {
    ...write,
    description: "Create an empty Notes page with a new objectId and a commandId for safe retries.",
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
      "Append Markdown blocks to a Notes page at expectedRevision. Reuse commandId only for an exact retry.",
    parameters: SilanImportNoteMarkdownInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, false),
);
