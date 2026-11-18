import * as Schema from "effect/Schema";

import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
} from "../baseSchemas.ts";
import {
  AliceNoteChange,
  AliceNoteBlockId,
  AliceObjectRef,
  AliceNoteLifecycle,
  AlicePrincipalId,
  AliceRevision,
  AliceScopeContextEpoch,
  AliceScopeId,
  AliceWorkObjectId,
  isWellFormedUnicode,
} from "./domain.ts";
import {
  AliceAccessDeniedError,
  AliceCommandConflictError,
  AliceReceipt,
  AliceRevisionConflictError,
} from "./protocol.ts";

export { AliceNoteBlockId, AliceObjectRef } from "./domain.ts";

const noteLimit = Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(32)));
const title = Schema.String.check(Schema.isMaxLength(512), Schema.makeFilter(isWellFormedUnicode));
export const AliceNoteBlockData = Schema.StructWithRest(
  Schema.Struct({
    id: AliceNoteBlockId,
    parent_id: Schema.NullOr(AliceNoteBlockId),
    order: Schema.Finite,
    kind: Schema.Literals([
      "text",
      "heading1",
      "heading2",
      "heading3",
      "todo",
      "bullet",
      "numbered",
      "quote",
      "callout",
      "divider",
      "code",
      "file",
      "table",
      "group",
      "page",
    ]),
    content: Schema.Array(Schema.Json),
  }),
  [Schema.Record(Schema.String, Schema.Json)],
).check(
  Schema.makeFilter((block) => {
    const json = JSON.stringify(block);
    return json.length <= 16_384 && new TextEncoder().encode(json).length <= 16_384;
  }),
);
export type AliceNoteBlockData = typeof AliceNoteBlockData.Type;

const actor = Schema.Literals(["client", "alice"]);
export type AliceNoteActor = typeof actor.Type;
const author = Schema.Struct({ principalId: AlicePrincipalId, actor });
export type AliceNoteAuthor = typeof author.Type;

const lifecycle = AliceNoteLifecycle;
const noteAction = Schema.Literals([
  "create",
  "edit",
  "setReadOnly",
  "archive",
  "trash",
  "restore",
  "permanentlyDelete",
]);
export const AliceWorkObject = Schema.Struct({
  id: AliceWorkObjectId,
  kind: Schema.Literal("note"),
  environmentId: EnvironmentId,
  ownerScope: AliceScopeId,
  revision: AliceRevision,
  lifecycle,
  readOnly: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  createdBy: author,
  updatedBy: author,
  participants: Schema.Array(author),
});
export type AliceWorkObject = typeof AliceWorkObject.Type;

export const AliceNotePageFields = Schema.Struct({
  kind: Schema.optionalKey(Schema.Literals(["document", "database"])),
  parent_id: Schema.optionalKey(Schema.NullOr(AliceWorkObjectId)),
  icon: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  title_content: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Json))),
  cover: Schema.optionalKey(Schema.NullOr(Schema.String)),
  font: Schema.optionalKey(Schema.NullOr(Schema.Literals(["default", "serif", "mono"]))),
  full_width: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  layout: Schema.optionalKey(Schema.NullOr(Schema.Literals(["list", "gallery"]))),
  row_order: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  properties: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
  property_files: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
  database: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
}).check(
  Schema.makeFilter((fields) => new TextEncoder().encode(JSON.stringify(fields)).length <= 16_384),
);
export type AliceNotePageFields = typeof AliceNotePageFields.Type;

const fields = Schema.optionalKey(AliceNotePageFields);
const notePage = Schema.Struct({ ...AliceWorkObject.fields, title, fields });
export type AliceNotePage = typeof notePage.Type;

export const AliceListNotesInput = Schema.Struct({
  lifecycle: Schema.optionalKey(lifecycle),
  after: Schema.optionalKey(AliceWorkObjectId),
  limit: noteLimit,
});
export type AliceListNotesInput = typeof AliceListNotesInput.Type;
export const AliceListNotesResult = Schema.Struct({
  pages: Schema.Array(notePage),
  nextCursor: Schema.NullOr(AliceWorkObjectId),
});
export type AliceListNotesResult = typeof AliceListNotesResult.Type;

const blockCursor = Schema.Struct({ revision: AliceRevision, id: AliceNoteBlockId });
export const AliceGetNoteInput = Schema.Struct({
  objectId: AliceWorkObjectId,
  limit: noteLimit,
  sinceRevision: Schema.optionalKey(AliceRevision),
  cursor: Schema.optionalKey(
    Schema.Struct({
      objectId: AliceWorkObjectId,
      pageRevision: AliceRevision,
      sinceRevision: Schema.NullOr(AliceRevision),
      after: blockCursor,
    }),
  ),
});
export type AliceGetNoteInput = typeof AliceGetNoteInput.Type;

const blockFields = {
  id: AliceNoteBlockId,
  revision: AliceRevision,
};
const noteBlock = Schema.Union([
  Schema.Struct({
    ...blockFields,
    data: AliceNoteBlockData,
    createdBy: author,
    updatedBy: author,
  }),
  Schema.Struct({ ...blockFields, data: Schema.Null }),
]);
export type AliceNoteBlock = typeof noteBlock.Type;

export const AliceGetNoteResult = Schema.Struct({
  page: notePage,
  blocks: Schema.Array(noteBlock),
  sinceRevision: Schema.NullOr(AliceRevision),
  nextCursor: Schema.NullOr(AliceGetNoteInput.fields.cursor.schema),
});
export type AliceGetNoteResult = typeof AliceGetNoteResult.Type;

const blockChanges = Schema.optionalKey(
  Schema.Array(
    Schema.Union([
      Schema.Struct({ action: Schema.Literal("put"), block: AliceNoteBlockData }),
      Schema.Struct({ action: Schema.Literal("delete"), blockId: AliceNoteBlockId }),
    ]),
  ).check(Schema.isMaxLength(32)),
);
const target = { objectId: AliceWorkObjectId, expectedRevision: AliceRevision };
const mutation = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("create"),
    objectId: AliceWorkObjectId,
    title,
    fields,
    blocks: blockChanges,
  }),
  Schema.Struct({
    action: Schema.Literal("edit"),
    ...target,
    title: Schema.optionalKey(title),
    fields,
    blocks: blockChanges,
  }),
  Schema.Struct({ action: Schema.Literal("setReadOnly"), ...target, readOnly: Schema.Boolean }),
  ...(["archive", "trash", "restore", "permanentlyDelete"] as const).map((action) =>
    Schema.Struct({ action: Schema.Literal(action), ...target }),
  ),
]);
export type AliceNoteMutation = typeof mutation.Type;
export const AliceMutateNotesInput = Schema.Struct({
  commandId: CommandId.check(Schema.isMaxLength(128)),
  mutations: Schema.NonEmptyArray(mutation).check(Schema.isMaxLength(16)),
}).check(
  Schema.makeFilter(
    ({ mutations }) =>
      mutations.reduce(
        (count, change) => count + ("blocks" in change ? (change.blocks?.length ?? 0) : 0),
        0,
      ) <= 32,
  ),
);
export type AliceMutateNotesInput = typeof AliceMutateNotesInput.Type;

export const AliceMutateNotesResult = Schema.Struct({
  receipt: AliceReceipt,
  changes: Schema.Array(AliceNoteChange),
  createdBlockIds: Schema.optionalKey(Schema.Array(AliceNoteBlockId)),
  scopeContextEpoch: AliceScopeContextEpoch,
});
export type AliceMutateNotesResult = typeof AliceMutateNotesResult.Type;

export const AliceListNoteHistoryInput = Schema.Struct({
  objectId: AliceWorkObjectId,
  before: Schema.optionalKey(AliceRevision),
  limit: noteLimit,
});
export type AliceListNoteHistoryInput = typeof AliceListNoteHistoryInput.Type;
export const AliceNoteHistoryEntry = Schema.Struct({
  revision: AliceRevision,
  author,
  createdAt: IsoDateTime,
  action: noteAction,
  partCount: PositiveInt,
  removedBlockIds: Schema.Array(AliceNoteBlockId),
});
export type AliceNoteHistoryEntry = typeof AliceNoteHistoryEntry.Type;
export const AliceListNoteHistoryResult = Schema.Struct({
  entries: Schema.Array(AliceNoteHistoryEntry),
  nextCursor: Schema.NullOr(AliceRevision),
});
export type AliceListNoteHistoryResult = typeof AliceListNoteHistoryResult.Type;

export const AliceGetNoteHistoryInput = Schema.Struct({
  objectId: AliceWorkObjectId,
  revision: AliceRevision,
  afterPart: Schema.optionalKey(NonNegativeInt),
  limit: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(8))),
});
export type AliceGetNoteHistoryInput = typeof AliceGetNoteHistoryInput.Type;
export const AliceGetNoteHistoryResult = Schema.Struct({
  entry: AliceNoteHistoryEntry,
  parts: Schema.Array(
    Schema.Struct({
      page: AliceWorkObjectId,
      version: Schema.String,
      generation: Schema.String,
      created_at: IsoDateTime,
      part: NonNegativeInt,
      parts: PositiveInt,
      payload: Schema.String,
    }),
  ),
  nextCursor: Schema.NullOr(NonNegativeInt),
});
export type AliceGetNoteHistoryResult = typeof AliceGetNoteHistoryResult.Type;

export class AliceNoteError extends Schema.TaggedError<AliceNoteError>()("AliceNoteError", {
  objectId: AliceWorkObjectId,
  deletedRevision: Schema.optionalKey(AliceRevision),
  reason: Schema.Literals([
    "notFound",
    "exists",
    "readOnly",
    "invalidChange",
    "invalidCursor",
    "pageTooLarge",
    "saveFailed",
  ]),
}) {}

export const AliceNoteReadError = Schema.Union([
  AliceAccessDeniedError,
  AliceNoteError,
  AliceRevisionConflictError,
]);
export const AliceNoteMutationError = Schema.Union([
  ...AliceNoteReadError.members,
  AliceCommandConflictError,
]);
export type AliceNoteReadError = typeof AliceNoteReadError.Type;
export type AliceNoteMutationError = typeof AliceNoteMutationError.Type;

const noteText = Schema.String.check(
  Schema.isPattern(/\S/u),
  Schema.makeFilter(isWellFormedUnicode),
  Schema.isMaxLength(16_384),
  Schema.makeFilter((value) => new TextEncoder().encode(value).length <= 16_384),
);
const commandId = CommandId.check(Schema.isMaxLength(128));
export const AliceFindNotePagesInput = Schema.Struct({
  query: Schema.optionalKey(title),
  after: Schema.optionalKey(AliceWorkObjectId),
  limit: noteLimit,
});
export const AliceFindNotePagesResult = Schema.Struct({
  pages: Schema.Array(
    Schema.Struct({
      objectId: AliceWorkObjectId,
      revision: AliceRevision,
      title,
    }),
  ),
  nextCursor: Schema.NullOr(AliceWorkObjectId),
});
const exportCursor = Schema.Struct({
  objectId: AliceWorkObjectId,
  blockIds: AliceObjectRef.fields.blockIds,
  revision: AliceRevision,
  offset: NonNegativeInt,
  lossOffset: NonNegativeInt,
});
export const AliceExportNoteMarkdownInput = Schema.Struct({
  objectId: AliceWorkObjectId,
  blockIds: AliceObjectRef.fields.blockIds,
  expectedRevision: Schema.optionalKey(AliceRevision),
  cursor: Schema.optionalKey(exportCursor),
  limitBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 4, maximum: 8192 }))),
});
export const AliceExportNoteMarkdownResult = Schema.Struct({
  objectId: AliceWorkObjectId,
  title,
  revision: AliceRevision,
  markdown: Schema.String,
  losses: Schema.Array(
    Schema.Struct({
      blockId: Schema.optionalKey(AliceNoteBlockId),
      reason: Schema.String,
    }),
  ),
  nextCursor: Schema.NullOr(exportCursor),
});
export const AliceCreateNotePageInput = Schema.Struct({
  commandId,
  objectId: AliceWorkObjectId,
  title: title.check(Schema.isPattern(/\S/u)),
});
export const AliceCreateNoteBlockInput = Schema.Struct({
  commandId,
  ...target,
  parentBlockId: Schema.optionalKey(AliceNoteBlockId),
  afterBlockId: Schema.optionalKey(AliceNoteBlockId),
  kind: Schema.optionalKey(
    Schema.Literals([
      "text",
      "heading1",
      "heading2",
      "heading3",
      "todo",
      "bullet",
      "numbered",
      "quote",
      "divider",
      "code",
    ]),
  ),
  text: noteText,
}).check(Schema.makeFilter((input) => !(input.parentBlockId && input.afterBlockId)));
export const AliceImportNoteMarkdownInput = Schema.Struct({
  commandId,
  ...target,
  markdown: noteText,
});

export type AliceFindNotePagesInput = typeof AliceFindNotePagesInput.Type;
export type AliceFindNotePagesResult = typeof AliceFindNotePagesResult.Type;
export type AliceExportNoteMarkdownInput = typeof AliceExportNoteMarkdownInput.Type;
export type AliceExportNoteMarkdownResult = typeof AliceExportNoteMarkdownResult.Type;
export type AliceCreateNotePageInput = typeof AliceCreateNotePageInput.Type;
export type AliceCreateNoteBlockInput = typeof AliceCreateNoteBlockInput.Type;
export type AliceImportNoteMarkdownInput = typeof AliceImportNoteMarkdownInput.Type;
