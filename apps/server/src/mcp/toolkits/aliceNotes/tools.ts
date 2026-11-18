import {
  AliceCreateNoteBlockInput,
  AliceCreateNotePageInput,
  AliceExportNoteMarkdownInput,
  AliceExportNoteMarkdownResult,
  AliceFindNotePagesInput,
  AliceFindNotePagesResult,
  AliceImportNoteMarkdownInput,
  AliceMutateNotesResult,
  AliceNoteMutationError,
  AliceNoteReadError,
} from "@t3tools/contracts/alice/notes";
import { Tool, Toolkit } from "effect/ai";

import { AliceService } from "../../../alice/runtime/AliceService.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";

const dependencies = [McpInvocationContext, AliceService];
const read = { dependencies, failure: AliceNoteReadError, failureMode: "return" as const };
const write = {
  dependencies,
  failure: AliceNoteMutationError,
  failureMode: "return" as const,
  success: AliceMutateNotesResult,
};

export const AliceNotesToolkit = Toolkit.make(
  Tool.make("t3_notes_find_pages", {
    ...read,
    description:
      "Search the owner's active Notes pages by title, or list them. Page with nextCursor as after.",
    parameters: AliceFindNotePagesInput,
    success: AliceFindNotePagesResult,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_export_markdown", {
    ...read,
    description:
      "Export a Notes page or selected blocks as Markdown with loss reports. Continue with nextCursor.",
    parameters: AliceExportNoteMarkdownInput,
    success: AliceExportNoteMarkdownResult,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_create_page", {
    ...write,
    description: "Create an empty Notes page with a new objectId and a commandId for safe retries.",
    parameters: AliceCreateNotePageInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_create_block", {
    ...write,
    description:
      "Add a text block to a Notes page at expectedRevision. Optionally specify a parent or preceding sibling.",
    parameters: AliceCreateNoteBlockInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_notes_import_markdown", {
    ...write,
    description:
      "Append Markdown blocks to a Notes page at expectedRevision. Reuse commandId only for an exact retry.",
    parameters: AliceImportNoteMarkdownInput,
  })
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.Destructive, false),
);
