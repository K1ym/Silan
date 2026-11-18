import * as Schema from "effect/Schema";

import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
} from "../baseSchemas.ts";
import {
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

export const AliceNoteBlockId = Schema.String.check(
  Schema.isPattern(/^(?!(?:__proto__|prototype|constructor)$)[A-Za-z0-9_-]{1,96}$/u),
);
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

const lifecycle = Schema.Literals(["active", "archived", "trashed"]);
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

export const AliceObjectRef = Schema.Struct({
  kind: Schema.Literal("note"),
  objectId: AliceWorkObjectId,
  blockIds: Schema.optionalKey(
    Schema.NonEmptyArray(AliceNoteBlockId).check(
      Schema.isMaxLength(32),
      Schema.makeFilter((ids) => new Set(ids).size === ids.length),
    ),
  ),
});
export type AliceObjectRef = typeof AliceObjectRef.Type;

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
  changes: Schema.Array(
    Schema.Struct({
      objectId: AliceWorkObjectId,
      revision: AliceRevision,
      lifecycle: Schema.NullOr(lifecycle),
    }),
  ),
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
  reason: Schema.Literals(["notFound", "exists", "readOnly", "invalidChange", "invalidCursor"]),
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
