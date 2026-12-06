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
  blockIdsProperty,
  cursorProperties,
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
      "Read a page or selected blocks as Markdown together with ordered blocks ({id, kind, text}) for block-level edits (updateNoteBlocks, deleteNoteBlocks, moveNoteBlocks). Supply the reference revision and block IDs when reading a selection. Continue with nextCursor.",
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
    description: "Create a new empty Notes page when the user asks for one.",
    parameters: {
      type: "object",
      properties: { title: { type: "string", minLength: 1, maxLength: 512 } },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "appendToNote",
    access: "write",
    description:
      "Append Markdown or one text block to a user-referenced page or one you created in this conversation. On revision conflict, read the latest revision and decide again before appending.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        markdown: { type: "string", minLength: 1, maxLength: 16_384 },
        text: { type: "string", minLength: 1, maxLength: 16_384 },
        kind: { enum: noteBlockKinds },
        parentBlockId: idProperty,
        afterBlockId: idProperty,
      },
      required: ["objectId", "expectedRevision"],
      additionalProperties: false,
    },
  },
  {
    name: "updateNote",
    access: "write",
    description:
      "Change a Notes page's title, icon or favorite flag in place. At least one is required. On revision conflict, read the latest revision and decide again.",
    parameters: {
      type: "object",
      properties: {
        objectId: idProperty,
        expectedRevision: revisionProperty,
        title: { type: "string", minLength: 1, maxLength: 512 },
        icon: { type: "string", maxLength: 64 },
        favorite: { type: "boolean" },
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
] as const satisfies ReadonlyArray<SilanToolInventoryEntry>;

export const noteWriteTools = new Set([
  "appendToNote",
  "updateNote",
  "moveNote",
  "setNoteLifecycle",
  "updateNoteBlocks",
  "deleteNoteBlocks",
  "moveNoteBlocks",
]);

const decodeFindNotes = Schema.decodeUnknownResult(SilanFindNotePagesInput, noteArgs);
const decodeReadNote = Schema.decodeUnknownResult(SilanExportNoteMarkdownInput, noteArgs);
const CreateNoteArguments = Schema.Struct({ title: SilanCreateNotePageInput.fields.title });
const decodeCreateNote = Schema.decodeUnknownResult(CreateNoteArguments, noteArgs);
const { commandId: _blockCommandId, ...blockFields } = SilanCreateNoteBlockInput.fields;
const { commandId: _importCommandId, ...importFields } = SilanImportNoteMarkdownInput.fields;
const { commandId: _updatePageCommandId, ...updatePageFields } = SilanUpdateNotePageInput.fields;
const { commandId: _movePageCommandId, ...movePageFields } = SilanMoveNotePageInput.fields;
const { commandId: _lifecycleCommandId, ...lifecycleFields } =
  SilanSetNotePageLifecycleInput.fields;
const { commandId: _updateBlocksCommandId, ...updateBlocksFields } =
  SilanUpdateNoteBlocksInput.fields;
const { commandId: _deleteBlocksCommandId, ...deleteBlocksFields } =
  SilanDeleteNoteBlocksInput.fields;
const { commandId: _moveBlocksCommandId, ...moveBlocksFields } = SilanMoveNoteBlocksInput.fields;
const AppendNoteArguments = Schema.Union([
  Schema.Struct(blockFields).check(
    Schema.makeFilter((input) => !(input.parentBlockId && input.afterBlockId)),
  ),
  Schema.Struct(importFields),
  Schema.Struct(updatePageFields).check(
    Schema.makeFilter(
      (input) =>
        input.title !== undefined ||
        input.icon !== undefined ||
        input.favorite !== undefined ||
        "updateNote changes at least one of title, icon or favorite",
    ),
  ),
  Schema.Struct(movePageFields),
  Schema.Struct(lifecycleFields),
  Schema.Struct(updateBlocksFields),
  Schema.Struct(deleteBlocksFields),
  Schema.Struct(moveBlocksFields).check(
    Schema.makeFilter((input) => {
      const anchors = [input.parentBlockId, input.beforeBlockId, input.afterBlockId].filter(
        (anchor) => anchor !== undefined,
      ).length;
      return (
        anchors === 1 ||
        "moveNoteBlocks takes exactly one of parentBlockId, beforeBlockId or afterBlockId"
      );
    }),
  ),
]);
const decodeAppendNote = Schema.decodeUnknownResult(AppendNoteArguments, noteArgs);
type NoteActions = {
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
    input: typeof AppendNoteArguments.Type,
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

export type { NoteActions };

export const executeNoteTool = Effect.fnUntraced(function* (
  call: SilanModelToolCall,
  notes: NoteActions,
  respond: SilanToolRespond,
): Effect.fn.Return<SilanToolResult | undefined> {
  const actions = { notes };
  if (call.toolName === "findNotes" || call.toolName === "readNote") {
    const operation: Result.Result<
      Effect.Effect<Record<string, unknown>, SilanNoteReadError>,
      Schema.SchemaError
    > = call.toolName === "findNotes"
      ? Result.map(decodeFindNotes(call.arguments), actions.notes.findNotes)
      : Result.map(decodeReadNote(call.arguments), actions.notes.readNote);
    if (Result.isFailure(operation)) return respond({ error: "invalidArguments" });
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
  if (call.toolName === "createNote" || noteWriteTools.has(call.toolName)) {
    const operation =
      call.toolName === "createNote"
        ? Result.map(decodeCreateNote(call.arguments), actions.notes.createNote)
        : Result.map(decodeAppendNote(call.arguments), actions.notes.appendToNote);
    if (Result.isFailure(operation)) return respond({ error: "invalidArguments" });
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
