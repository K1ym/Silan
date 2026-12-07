import {
  SilanCreateNoteBlockInput,
  SilanCreateNotePageInput,
  SilanDeleteNoteBlocksInput,
  SilanExportNoteMarkdownInput,
  SilanFindNotePagesInput,
  SilanImportNoteMarkdownInput,
  SilanMoveNoteBlocksInput,
  SilanMoveNotePageInput,
  SilanNoteBlockPatch,
  SilanReplaceNoteMarkdownInput,
  SilanSetNotePageLifecycleInput,
  SilanUpdateNoteBlocksInput,
  SilanUpdateNotePageInput,
  type SilanExportNoteMarkdownResult,
  type SilanFindNotePagesResult,
  type SilanMutateNotesResult,
  type SilanNoteMutationError,
  type SilanNoteReadError,
} from "@t3tools/contracts/silan/notes";
import type { SilanModelToolCall } from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  executeNoteVisualAndDbTool,
  noteCoverIds,
  noteFonts,
  noteVisualAndDbToolEntries,
  type NoteVisualAndDbActions,
} from "./noteVisualAndDbTools.ts";
import {
  blockIdsProperty,
  cursorProperties,
  formatToolSchemaError,
  idProperty,
  noteArgs,
  revisionProperty,
  summarizeSilanToolTarget,
  type SilanToolInventoryEntry,
  type SilanToolRespond,
  type SilanToolResult,
} from "./shared.ts";

const noteBlockKinds = SilanCreateNoteBlockInput.fields.kind.schema.literals;
const noteBlockColors = SilanNoteBlockPatch.fields.color.schema.literals;

export const noteToolEntries = [
  {
    name: "findNotes",
    access: "readOnly",
    description:
      "Search active Notes pages by title or body text, or list them. Use the exact title the user named to resolve an append target.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 512 },
        after: idProperty,
        limit: { type: "integer", minimum: 1, maximum: 32 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "readNote",
    access: "readOnly",
    description:
      "Read a page or selected blocks as Markdown together with ordered blocks ({id, kind, text} plus optional color, icon, checked, language, parentBlockId when set; table blocks include cell text) for block-level or section edits (updateNoteBlocks, deleteNoteBlocks, moveNoteBlocks, replaceNoteMarkdown). When reading a database page (kind: 'database'), also returns its database schema (properties, options, views) and child rows (rowId, revision, title, icon, properties). Supply the reference revision and block IDs when reading a selection. Continue with nextCursor.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        blockIds: blockIdsProperty,
        expectedRevision: revisionProperty,
        cursor: {
          type: "object",
          properties: cursorProperties,
          required: ["objectId", "revision", "offset", "lossOffset"],
          additionalProperties: false,
        },
        limitBytes: { type: "integer", minimum: 4, maximum: 8192 },
      },
      required: ["objectId"],
      additionalProperties: false,
    },
  },
  {
    name: "createNote",
    access: "write",
    description:
      "Create a new Notes page when the user asks for one. Optionally set a 64px top page icon (prefer icon over putting emoji inside title), a gradient cover banner (slate, dawn, moss, tide, orchid, clay, ink, paper), page font (default, serif, mono), and fullWidth layout.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 512 },
        icon: { type: "string", maxLength: 64 },
        cover: { enum: noteCoverIds },
        font: { enum: noteFonts },
        fullWidth: { type: "boolean" },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "appendToNote",
    access: "write",
    description:
      "Append Markdown or one block (including callout with optional icon/color) to a user-referenced page or one you created in this conversation. markdown natively supports headings, lists, todos, code blocks, quotes, [[Note Title]] wikilinks, and Markdown tables (converted to native table blocks). On revision conflict, read the latest revision and decide again before appending.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        markdown: { type: "string", minLength: 1, maxLength: 16_384 },
        text: { type: "string", minLength: 1, maxLength: 16_384 },
        kind: { enum: noteBlockKinds },
        icon: { type: "string", maxLength: 64 },
        color: { enum: noteBlockColors },
        parentBlockId: idProperty,
        afterBlockId: idProperty,
      },
      required: ["objectId", "expectedRevision"],
      additionalProperties: false,
    },
  },
  {
    name: "replaceNoteMarkdown",
    access: "write",
    description:
      "Atomically rewrite an entire Notes page body (when targetBlockIds is omitted) or replace a section of blocks (targetBlockIds, preserving targetBlockIds[0]'s position and removing all targetBlockIds and their children) with parsed Markdown in one revision. Resolves same-space [[Note Title]] wikilinks and converts Markdown tables to native table blocks.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        markdown: { type: "string", minLength: 1, maxLength: 65_536 },
        targetBlockIds: {
          type: "array",
          items: idProperty,
          minItems: 1,
          maxItems: 128,
          uniqueItems: true,
        },
      },
      required: ["objectId", "expectedRevision", "markdown"],
      additionalProperties: false,
    },
  },
  {
    name: "updateNote",
    access: "write",
    description:
      "Change a Notes page's title, 64px top icon (prefer icon over emoji inside title), favorite flag, gradient cover banner (slate, dawn, moss, tide, orchid, clay, ink, paper, or null to clear cover and cover_image), font (default, serif, mono), or fullWidth layout in place. At least one field is required. On revision conflict, read the latest revision and decide again.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        title: { type: "string", minLength: 1, maxLength: 512 },
        icon: { type: "string", maxLength: 64 },
        favorite: { type: "boolean" },
        cover: { anyOf: [{ enum: noteCoverIds }, { type: "null" }] },
        font: { enum: noteFonts },
        fullWidth: { type: "boolean" },
      },
      required: ["objectId", "expectedRevision"],
      additionalProperties: false,
    },
  },
  {
    name: "moveNote",
    access: "write",
    description:
      "Move a Notes page under another page (parentId) or back to the top level (parentId null), optionally at rowOrder. Moving a page into itself or its own subtree is refused.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        parentId: { anyOf: [idProperty, { type: "null" }] },
        rowOrder: { anyOf: [{ type: "number" }, { type: "null" }] },
      },
      required: ["objectId", "expectedRevision", "parentId"],
      additionalProperties: false,
    },
  },
  {
    name: "setNoteLifecycle",
    access: "write",
    description:
      "Archive, trash or restore a Notes page: lifecycle is archived, trashed or active. Trashing or archiving detaches sub-pages; restoring an archived page needs a current expectedRevision.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        lifecycle: { enum: ["archived", "trashed", "active"] },
      },
      required: ["objectId", "expectedRevision", "lifecycle"],
      additionalProperties: false,
    },
  },
  {
    name: "updateNoteBlocks",
    access: "write",
    description:
      "Rewrite existing blocks of a Notes page in place by blockId (from readNote's blocks array or createNote/appendToNote blockIds): set text (or one-block markdown), kind, checked, language, color or icon. Block ids stay stable; siblings are untouched.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        blocks: {
          type: "array",
          minItems: 1,
          maxItems: 64,
          items: {
            type: "object",
            properties: {
              blockId: idProperty,
              text: { type: "string", maxLength: 16_384 },
              markdown: { type: "string", maxLength: 16_384 },
              kind: { enum: noteBlockKinds },
              checked: { type: "boolean" },
              language: { type: "string", maxLength: 64 },
              color: { enum: noteBlockColors },
              icon: { type: "string", maxLength: 64 },
            },
            required: ["blockId"],
            additionalProperties: false,
          },
        },
      },
      required: ["objectId", "expectedRevision", "blocks"],
      additionalProperties: false,
    },
  },
  {
    name: "deleteNoteBlocks",
    access: "write",
    description:
      "Delete blocks and their nested children from a Notes page. The page keeps one empty paragraph when emptied.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        blockIds: blockIdsProperty,
      },
      required: ["objectId", "expectedRevision", "blockIds"],
      additionalProperties: false,
    },
  },
  {
    name: "moveNoteBlocks",
    access: "write",
    description:
      "Move blocks within a Notes page: under a parent block (parentBlockId), or before/after a sibling (beforeBlockId/afterBlockId). Exactly one anchor; moving a block into its own subtree is refused.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        blockIds: blockIdsProperty,
        parentBlockId: idProperty,
        beforeBlockId: idProperty,
        afterBlockId: idProperty,
      },
      required: ["objectId", "expectedRevision", "blockIds"],
      additionalProperties: false,
    },
  },
  ...noteVisualAndDbToolEntries,
] as const satisfies ReadonlyArray<SilanToolInventoryEntry>;

export const noteWriteTools = new Set([
  "appendToNote",
  "replaceNoteMarkdown",
  "updateNote",
  "insertNoteMedia",
  "upsertNoteDatabaseRows",
  "moveNote",
  "setNoteLifecycle",
  "updateNoteBlocks",
  "deleteNoteBlocks",
  "moveNoteBlocks",
]);

const decodeFindNotes = Schema.decodeUnknownResult(SilanFindNotePagesInput, noteArgs);
const decodeReadNote = Schema.decodeUnknownResult(SilanExportNoteMarkdownInput, noteArgs);
const CreateNoteArguments = Schema.Struct({
  title: SilanCreateNotePageInput.fields.title,
  icon: SilanCreateNotePageInput.fields.icon,
  cover: SilanCreateNotePageInput.fields.cover,
  font: SilanCreateNotePageInput.fields.font,
  fullWidth: SilanCreateNotePageInput.fields.fullWidth,
});
const decodeCreateNote = Schema.decodeUnknownResult(CreateNoteArguments, noteArgs);
const { commandId: _blockCommandId, ...blockFields } = SilanCreateNoteBlockInput.fields;
const { commandId: _importCommandId, ...importFields } = SilanImportNoteMarkdownInput.fields;
const { commandId: _replaceCommandId, ...replaceFields } = SilanReplaceNoteMarkdownInput.fields;
const { commandId: _updatePageCommandId, ...updatePageFields } = SilanUpdateNotePageInput.fields;
const { commandId: _movePageCommandId, ...movePageFields } = SilanMoveNotePageInput.fields;
const { commandId: _lifecycleCommandId, ...lifecycleFields } =
  SilanSetNotePageLifecycleInput.fields;
const { commandId: _updateBlocksCommandId, ...updateBlocksFields } =
  SilanUpdateNoteBlocksInput.fields;
const { commandId: _deleteBlocksCommandId, ...deleteBlocksFields } =
  SilanDeleteNoteBlocksInput.fields;
const { commandId: _moveBlocksCommandId, ...moveBlocksFields } = SilanMoveNoteBlocksInput.fields;

const CreateBlockArguments = Schema.Struct(blockFields).check(
  Schema.makeFilter(
    (input) =>
      !(input.parentBlockId && input.afterBlockId) ||
      "Give parentBlockId or afterBlockId, not both",
  ),
);
const ImportMarkdownArguments = Schema.Struct(importFields);
const ReplaceNoteMarkdownArguments = Schema.Struct(replaceFields).check(
  Schema.makeFilter(
    (input) =>
      input.targetBlockIds === undefined ||
      new Set(input.targetBlockIds).size === input.targetBlockIds.length ||
      "targetBlockIds must not contain duplicates",
  ),
);
const UpdateNotePageArguments = Schema.Struct(updatePageFields).check(
  Schema.makeFilter(
    (input) =>
      input.title !== undefined ||
      input.icon !== undefined ||
      input.favorite !== undefined ||
      input.cover !== undefined ||
      input.font !== undefined ||
      input.fullWidth !== undefined ||
      "updateNote changes at least one of title, icon, favorite, cover, font or fullWidth",
  ),
);
const MoveNotePageArguments = Schema.Struct(movePageFields);
const SetNoteLifecycleArguments = Schema.Struct(lifecycleFields);
const UpdateNoteBlocksArguments = Schema.Struct(updateBlocksFields);
const DeleteNoteBlocksArguments = Schema.Struct(deleteBlocksFields);
const MoveNoteBlocksArguments = Schema.Struct(moveBlocksFields).check(
  Schema.makeFilter((input) => {
    const anchors = [input.parentBlockId, input.beforeBlockId, input.afterBlockId].filter(
      (anchor) => anchor !== undefined,
    ).length;
    return (
      anchors === 1 ||
      "moveNoteBlocks takes exactly one of parentBlockId, beforeBlockId or afterBlockId"
    );
  }),
);

const decodeCreateBlock = Schema.decodeUnknownResult(CreateBlockArguments, noteArgs);
const decodeImportMarkdown = Schema.decodeUnknownResult(ImportMarkdownArguments, noteArgs);
const decodeReplaceNoteMarkdown = Schema.decodeUnknownResult(
  ReplaceNoteMarkdownArguments,
  noteArgs,
);
const decodeUpdateNotePage = Schema.decodeUnknownResult(UpdateNotePageArguments, noteArgs);
const decodeMoveNotePage = Schema.decodeUnknownResult(MoveNotePageArguments, noteArgs);
const decodeSetNoteLifecycle = Schema.decodeUnknownResult(SetNoteLifecycleArguments, noteArgs);
const decodeUpdateNoteBlocks = Schema.decodeUnknownResult(UpdateNoteBlocksArguments, noteArgs);
const decodeDeleteNoteBlocks = Schema.decodeUnknownResult(DeleteNoteBlocksArguments, noteArgs);
const decodeMoveNoteBlocks = Schema.decodeUnknownResult(MoveNoteBlocksArguments, noteArgs);

type AppendNoteArgumentsType =
  | typeof CreateBlockArguments.Type
  | typeof ImportMarkdownArguments.Type
  | typeof UpdateNotePageArguments.Type
  | typeof MoveNotePageArguments.Type
  | typeof SetNoteLifecycleArguments.Type
  | typeof UpdateNoteBlocksArguments.Type
  | typeof DeleteNoteBlocksArguments.Type
  | typeof MoveNoteBlocksArguments.Type;

type NoteActions = NoteVisualAndDbActions & {
  readonly findNotes: (
    input: SilanFindNotePagesInput,
  ) => Effect.Effect<SilanFindNotePagesResult, SilanNoteReadError>;
  readonly readNote: (
    input: SilanExportNoteMarkdownInput,
  ) => Effect.Effect<SilanExportNoteMarkdownResult, SilanNoteReadError>;
  readonly createNote: (
    input: typeof CreateNoteArguments.Type,
  ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
  readonly appendToNote: (
    input: AppendNoteArgumentsType,
  ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
  readonly replaceNoteMarkdown: (
    input: typeof ReplaceNoteMarkdownArguments.Type,
  ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
};

function noteError(error: SilanNoteMutationError) {
  switch (error._tag) {
    case "SilanRevisionConflictError":
      return {
        error: error._tag,
        objectId: error.objectId,
        expectedRevision: error.expectedRevision,
        actualRevision: error.actualRevision,
      };
    case "SilanNoteError":
      return { error: error._tag, reason: error.reason };
    default:
      return { error: error._tag };
  }
}

function invalidNoteArguments(respond: SilanToolRespond, failure: Schema.SchemaError | string) {
  return respond({
    error: "invalidArguments",
    message: typeof failure === "string" ? failure : formatToolSchemaError(failure),
  });
}

function decodeNoteWriteOperation(
  call: SilanModelToolCall,
  notes: NoteActions,
): Result.Result<
  Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>,
  Schema.SchemaError | string
> {
  switch (call.toolName) {
    case "createNote":
      return Result.map(decodeCreateNote(call.arguments), notes.createNote);
    case "appendToNote": {
      const hasMarkdown = "markdown" in call.arguments;
      const hasText = "text" in call.arguments;
      if (hasMarkdown && hasText) {
        return Result.fail("appendToNote takes either markdown or text, not both.");
      }
      if (!hasMarkdown && !hasText) {
        return Result.fail("appendToNote requires either markdown or text.");
      }
      return hasMarkdown
        ? Result.map(decodeImportMarkdown(call.arguments), notes.appendToNote)
        : Result.map(decodeCreateBlock(call.arguments), notes.appendToNote);
    }
    case "replaceNoteMarkdown":
      return Result.map(decodeReplaceNoteMarkdown(call.arguments), notes.replaceNoteMarkdown);
    case "updateNote":
      return Result.map(decodeUpdateNotePage(call.arguments), notes.appendToNote);
    case "moveNote":
      return Result.map(decodeMoveNotePage(call.arguments), notes.appendToNote);
    case "setNoteLifecycle":
      return Result.map(decodeSetNoteLifecycle(call.arguments), notes.appendToNote);
    case "updateNoteBlocks":
      return Result.map(decodeUpdateNoteBlocks(call.arguments), notes.appendToNote);
    case "deleteNoteBlocks":
      return Result.map(decodeDeleteNoteBlocks(call.arguments), notes.appendToNote);
    case "moveNoteBlocks":
      return Result.map(decodeMoveNoteBlocks(call.arguments), notes.appendToNote);
    default:
      return Result.fail(`Unsupported note tool: ${call.toolName}`);
  }
}

export type { NoteActions };

export const executeNoteTool = Effect.fnUntraced(function* (
  call: SilanModelToolCall,
  notes: NoteActions,
  respond: SilanToolRespond,
): Effect.fn.Return<SilanToolResult | undefined> {
  if (call.toolName === "findNotes" || call.toolName === "readNote") {
    const operation: Result.Result<
      Effect.Effect<Record<string, unknown>, SilanNoteReadError>,
      Schema.SchemaError
    > = call.toolName === "findNotes"
      ? Result.map(decodeFindNotes(call.arguments), notes.findNotes)
      : Result.map(decodeReadNote(call.arguments), notes.readNote);
    if (Result.isFailure(operation)) return invalidNoteArguments(respond, operation.failure);
    const queryTarget =
      call.toolName === "findNotes" ? summarizeSilanToolTarget(call.arguments.query) : undefined;
    const result = yield* Effect.result(operation.success);
    if (Result.isFailure(result)) {
      return respond(noteError(result.failure), undefined, false, queryTarget);
    }
    const noteTarget =
      call.toolName === "readNote" ? summarizeSilanToolTarget(result.success.title) : queryTarget;
    return respond(result.success, {
      kind: "tool",
      tool: call.toolName,
      ...(noteTarget === undefined ? {} : { target: noteTarget }),
    });
  }
  const fromVisualOrDb = yield* executeNoteVisualAndDbTool(call, notes, respond, noteError);
  if (fromVisualOrDb !== undefined) return fromVisualOrDb;
  if (call.toolName === "createNote" || noteWriteTools.has(call.toolName)) {
    const operation = decodeNoteWriteOperation(call, notes);
    if (Result.isFailure(operation)) return invalidNoteArguments(respond, operation.failure);
    const result = yield* Effect.result(operation.success);
    if (Result.isFailure(result)) return respond(noteError(result.failure));
    const { objectId, revision } = result.success.changes[0]!;
    return respond({
      objectId,
      revision,
      ...(result.success.createdBlockIds ? { blockIds: result.success.createdBlockIds } : {}),
    });
  }
  return undefined;
});
