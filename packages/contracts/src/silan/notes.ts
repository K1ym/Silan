import * as Schema from "effect/Schema";

import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
} from "../baseSchemas.ts";
import {
  SilanBotId,
  SilanNoteChange,
  SilanNoteBlockId,
  SilanObjectRef,
  SilanNoteLifecycle,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeContextEpoch,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
  isWellFormedUnicode,
} from "./domain.ts";
import {
  SilanAccessDeniedError,
  SilanCommandConflictError,
  SilanModelError,
  SilanReceipt,
  SilanRevisionConflictError,
} from "./protocol.ts";
import { SilanMemoryEntry, SilanMemoryEntryError } from "./memory.ts";

export { SilanNoteBlockId, SilanObjectRef } from "./domain.ts";

const noteLimit = Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(32)));
const title = Schema.String.check(Schema.isMaxLength(512), Schema.makeFilter(isWellFormedUnicode));
export const SilanNoteBlockData = Schema.StructWithRest(
  Schema.Struct({
    id: SilanNoteBlockId,
    parent_id: Schema.NullOr(SilanNoteBlockId),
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
export type SilanNoteBlockData = typeof SilanNoteBlockData.Type;

const actor = Schema.Literals(["client", "silan"]);
export type SilanNoteActor = typeof actor.Type;
const author = Schema.Struct({ principalId: SilanPrincipalId, actor });
export type SilanNoteAuthor = typeof author.Type;

const lifecycle = SilanNoteLifecycle;
const noteAction = Schema.Literals([
  "create",
  "edit",
  "setReadOnly",
  "archive",
  "trash",
  "restore",
  "permanentlyDelete",
]);
export const SilanWorkObject = Schema.Struct({
  id: SilanWorkObjectId,
  kind: Schema.Literal("note"),
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  revision: SilanRevision,
  lifecycle,
  readOnly: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  createdBy: author,
  updatedBy: author,
  participants: Schema.Array(author),
});
export type SilanWorkObject = typeof SilanWorkObject.Type;

export const SilanNoteStoredFile = Schema.Struct({
  path: Schema.String,
  owner: Schema.String,
  space: Schema.optionalKey(Schema.String),
  name: Schema.String,
  size: Schema.Finite,
  type: Schema.String,
  width: Schema.optionalKey(Schema.Finite),
  height: Schema.optionalKey(Schema.Finite),
  preview: Schema.optionalKey(Schema.String),
});
export type SilanNoteStoredFile = typeof SilanNoteStoredFile.Type;

export const SilanNoteCoverId = Schema.Literals([
  "slate",
  "dawn",
  "moss",
  "tide",
  "orchid",
  "clay",
  "ink",
  "paper",
]);
export type SilanNoteCoverId = typeof SilanNoteCoverId.Type;
export const SilanNoteFont = Schema.Literals(["default", "serif", "mono"]);
export type SilanNoteFont = typeof SilanNoteFont.Type;

export const SilanNotePageFields = Schema.Struct({
  kind: Schema.optionalKey(Schema.Literals(["document", "database"])),
  parent_id: Schema.optionalKey(Schema.NullOr(SilanWorkObjectId)),
  icon: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  title_content: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Json))),
  cover: Schema.optionalKey(Schema.NullOr(Schema.String)),
  cover_image: Schema.optionalKey(Schema.NullOr(SilanNoteStoredFile)),
  font: Schema.optionalKey(Schema.NullOr(SilanNoteFont)),
  full_width: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  layout: Schema.optionalKey(Schema.NullOr(Schema.Literals(["list", "gallery"]))),
  row_order: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  favorite: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  properties: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
  property_files: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
  database: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
}).check(
  Schema.makeFilter((fields) => new TextEncoder().encode(JSON.stringify(fields)).length <= 16_384),
);
export type SilanNotePageFields = typeof SilanNotePageFields.Type;

const fields = Schema.optionalKey(SilanNotePageFields);
const notePage = Schema.Struct({ ...SilanWorkObject.fields, title, fields });
export type SilanNotePage = typeof notePage.Type;

export const SilanListNotesInput = Schema.Struct({
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  lifecycle: Schema.optionalKey(lifecycle),
  after: Schema.optionalKey(SilanWorkObjectId),
  limit: noteLimit,
});
export type SilanListNotesInput = typeof SilanListNotesInput.Type;
export const SilanListNotesResult = Schema.Struct({
  pages: Schema.Array(notePage),
  nextCursor: Schema.NullOr(SilanWorkObjectId),
});
export type SilanListNotesResult = typeof SilanListNotesResult.Type;

export const SilanNoteBacklink = Schema.Struct({
  sourceObjectId: SilanWorkObjectId,
  sourceTitle: title,
  sourceSpaceId: Schema.NullOr(SilanSpaceId),
  sourceBlockId: SilanNoteBlockId,
  excerpt: Schema.String,
  updatedAt: IsoDateTime,
});
export type SilanNoteBacklink = typeof SilanNoteBacklink.Type;

export const SilanListNoteBacklinksInput = Schema.Struct({
  objectId: SilanWorkObjectId,
  limit: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(64))),
});
export type SilanListNoteBacklinksInput = typeof SilanListNoteBacklinksInput.Type;

export const SilanListNoteBacklinksResult = Schema.Struct({
  backlinks: Schema.Array(SilanNoteBacklink),
});
export type SilanListNoteBacklinksResult = typeof SilanListNoteBacklinksResult.Type;

const blockCursor = Schema.Struct({ revision: SilanRevision, id: SilanNoteBlockId });
export const SilanGetNoteInput = Schema.Struct({
  objectId: SilanWorkObjectId,
  limit: noteLimit,
  sinceRevision: Schema.optionalKey(SilanRevision),
  cursor: Schema.optionalKey(
    Schema.Struct({
      objectId: SilanWorkObjectId,
      pageRevision: SilanRevision,
      sinceRevision: Schema.NullOr(SilanRevision),
      after: blockCursor,
    }),
  ),
});
export type SilanGetNoteInput = typeof SilanGetNoteInput.Type;

const blockFields = {
  id: SilanNoteBlockId,
  revision: SilanRevision,
};
const noteBlock = Schema.Union([
  Schema.Struct({
    ...blockFields,
    data: SilanNoteBlockData,
    createdBy: author,
    updatedBy: author,
    botAuthorId: Schema.optionalKey(SilanBotId),
  }),
  Schema.Struct({ ...blockFields, data: Schema.Null }),
]);
export type SilanNoteBlock = typeof noteBlock.Type;

export const SilanGetNoteResult = Schema.Struct({
  page: notePage,
  blocks: Schema.Array(noteBlock),
  sinceRevision: Schema.NullOr(SilanRevision),
  nextCursor: Schema.NullOr(SilanGetNoteInput.fields.cursor.schema),
});
export type SilanGetNoteResult = typeof SilanGetNoteResult.Type;

const blockChange = Schema.Union([
  Schema.Struct({ action: Schema.Literal("put"), block: SilanNoteBlockData }),
  Schema.Struct({ action: Schema.Literal("delete"), blockId: SilanNoteBlockId }),
]);
export const SilanNoteBlockChanges = Schema.Array(blockChange).check(Schema.isMaxLength(64));
export type SilanNoteBlockChanges = typeof SilanNoteBlockChanges.Type;
const blockChanges = Schema.optionalKey(SilanNoteBlockChanges);
const target = { objectId: SilanWorkObjectId, expectedRevision: SilanRevision };
const mutation = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("create"),
    objectId: SilanWorkObjectId,
    spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
    title,
    fields,
    blocks: blockChanges,
  }),
  Schema.Struct({
    action: Schema.Literal("edit"),
    ...target,
    spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
    title: Schema.optionalKey(title),
    fields,
    blocks: blockChanges,
  }),
  Schema.Struct({ action: Schema.Literal("setReadOnly"), ...target, readOnly: Schema.Boolean }),
  ...(["archive", "trash", "restore", "permanentlyDelete"] as const).map((action) =>
    Schema.Struct({ action: Schema.Literal(action), ...target }),
  ),
]);
export type SilanNoteMutation = typeof mutation.Type;
export const SilanMutateNotesInput = Schema.Struct({
  commandId: CommandId.check(Schema.isMaxLength(128)),
  mutations: Schema.NonEmptyArray(mutation).check(Schema.isMaxLength(64)),
}).check(
  Schema.makeFilter(
    ({ mutations }) =>
      mutations.reduce(
        (count, change) => count + ("blocks" in change ? (change.blocks?.length ?? 0) : 0),
        0,
      ) <= 64,
  ),
);
export type SilanMutateNotesInput = typeof SilanMutateNotesInput.Type;

export const SilanMutateNotesResult = Schema.Struct({
  receipt: SilanReceipt,
  changes: Schema.Array(SilanNoteChange),
  createdBlockIds: Schema.optionalKey(Schema.Array(SilanNoteBlockId)),
  scopeContextEpoch: SilanScopeContextEpoch,
});
export type SilanMutateNotesResult = typeof SilanMutateNotesResult.Type;

export const SilanListNoteHistoryInput = Schema.Struct({
  objectId: SilanWorkObjectId,
  before: Schema.optionalKey(SilanRevision),
  limit: noteLimit,
});
export type SilanListNoteHistoryInput = typeof SilanListNoteHistoryInput.Type;
export const SilanNoteHistoryEntry = Schema.Struct({
  revision: SilanRevision,
  author,
  createdAt: IsoDateTime,
  action: noteAction,
  partCount: PositiveInt,
  removedBlockIds: Schema.Array(SilanNoteBlockId),
});
export type SilanNoteHistoryEntry = typeof SilanNoteHistoryEntry.Type;
export const SilanListNoteHistoryResult = Schema.Struct({
  entries: Schema.Array(SilanNoteHistoryEntry),
  nextCursor: Schema.NullOr(SilanRevision),
});
export type SilanListNoteHistoryResult = typeof SilanListNoteHistoryResult.Type;

export const SilanGetNoteHistoryInput = Schema.Struct({
  objectId: SilanWorkObjectId,
  revision: SilanRevision,
  afterPart: Schema.optionalKey(NonNegativeInt),
  limit: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(8))),
});
export type SilanGetNoteHistoryInput = typeof SilanGetNoteHistoryInput.Type;
export const SilanGetNoteHistoryResult = Schema.Struct({
  entry: SilanNoteHistoryEntry,
  parts: Schema.Array(
    Schema.Struct({
      page: SilanWorkObjectId,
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
export type SilanGetNoteHistoryResult = typeof SilanGetNoteHistoryResult.Type;

export class SilanNoteError extends Schema.TaggedError<SilanNoteError>()("SilanNoteError", {
  objectId: SilanWorkObjectId,
  deletedRevision: Schema.optionalKey(SilanRevision),
  reason: Schema.Literals([
    "notFound",
    "blockNotFound",
    "exists",
    "readOnly",
    "invalidChange",
    "invalidCursor",
    "pageTooLarge",
    "saveFailed",
  ]),
}) {}

export const SilanNoteReadError = Schema.Union([
  SilanAccessDeniedError,
  SilanNoteError,
  SilanRevisionConflictError,
]);
export const SilanNoteMutationError = Schema.Union([
  ...SilanNoteReadError.members,
  SilanCommandConflictError,
]);
export type SilanNoteReadError = typeof SilanNoteReadError.Type;
export type SilanNoteMutationError = typeof SilanNoteMutationError.Type;

/** One note media file may be at most 7.5 MiB, matching the editor's `MAX_FILE_BYTES`. */
export const MAX_SILAN_NOTE_FILE_BYTES = 7_864_320;
/** A stored note file's public path prefix, as `StoredFile.path` records it. */
const SILAN_NOTE_FILE_PATH_PREFIX = "files/";

export const SilanNoteFileId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{8,128}$/u),
).pipe(Schema.brand("SilanNoteFileId"));
export type SilanNoteFileId = typeof SilanNoteFileId.Type;

const noteFileIdFromPathPattern = /^files\/([A-Za-z0-9_-]{8,128})$/;

/** The `StoredFile.path` a committed block or page cover records for this file. */
export function silanNoteFilePath(fileId: SilanNoteFileId) {
  return `${SILAN_NOTE_FILE_PATH_PREFIX}${fileId}`;
}

/** The file id a `StoredFile.path` names, or undefined for foreign or nested paths. */
export function silanNoteFileIdFromPath(path: string): SilanNoteFileId | undefined {
  const match = noteFileIdFromPathPattern.exec(path);
  return match ? SilanNoteFileId.make(match[1]!) : undefined;
}

/** `staged`: uploaded, awaiting a referencing block, cover or property. `ready`: referenced. */
export const SilanNoteFileStatus = Schema.Literals(["staged", "ready"]);
export type SilanNoteFileStatus = typeof SilanNoteFileStatus.Type;

export const SilanNoteFile = Schema.Struct({
  fileId: SilanNoteFileId,
  path: Schema.String,
  fileName: Schema.String,
  mimeType: Schema.String,
  byteLength: NonNegativeInt,
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  width: Schema.optionalKey(PositiveInt),
  height: Schema.optionalKey(PositiveInt),
  status: SilanNoteFileStatus,
  createdAt: IsoDateTime,
});
export type SilanNoteFile = typeof SilanNoteFile.Type;

/** The upload route's JSON receipt; the client builds its `StoredFile` from it. */
export const SilanNoteFileUploadResult = Schema.Struct({
  file: SilanNoteFile,
});
export type SilanNoteFileUploadResult = typeof SilanNoteFileUploadResult.Type;

export class SilanNoteFileError extends Schema.TaggedError<SilanNoteFileError>()(
  "SilanNoteFileError",
  {
    fileId: Schema.optionalKey(SilanNoteFileId),
    objectId: Schema.optionalKey(SilanWorkObjectId),
    reason: Schema.Literals(["notFound", "forbidden", "tooLarge", "invalid", "uploadFailed"]),
  },
) {}

const noteText = Schema.String.check(
  Schema.isPattern(/\S/u),
  Schema.makeFilter(isWellFormedUnicode),
  Schema.isMaxLength(16_384),
  Schema.makeFilter((value) => new TextEncoder().encode(value).length <= 16_384),
);
const commandId = CommandId.check(Schema.isMaxLength(128));

export const SilanNoteRewritePreset = Schema.Literals(["tighten", "tone", "custom"]);
export type SilanNoteRewritePreset = typeof SilanNoteRewritePreset.Type;

/** A selection rewrite is a model call only: it never writes the note. */
export const SilanRewriteNoteSelectionInput = Schema.Struct({
  objectId: SilanWorkObjectId,
  blockIds: SilanObjectRef.fields.blockIds,
  selection: noteText,
  preset: SilanNoteRewritePreset,
  instruction: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(2_048), Schema.makeFilter(isWellFormedUnicode)),
  ),
});
export type SilanRewriteNoteSelectionInput = typeof SilanRewriteNoteSelectionInput.Type;

export const SilanRewriteNoteSelectionResult = Schema.Struct({
  text: Schema.String,
});
export type SilanRewriteNoteSelectionResult = typeof SilanRewriteNoteSelectionResult.Type;

/**
 * An edit the client computed locally — a confirmed selection rewrite, or a chat
 * reply placed into the note — written as Silan so the touched blocks carry her
 * authorship trace.
 */
export const SilanApplyNoteRewriteInput = Schema.Struct({
  commandId,
  objectId: SilanWorkObjectId,
  expectedRevision: SilanRevision,
  blocks: Schema.NonEmptyArray(blockChange),
});
export type SilanApplyNoteRewriteInput = typeof SilanApplyNoteRewriteInput.Type;

export const SilanApplyNoteRewriteResult = SilanMutateNotesResult;
export type SilanApplyNoteRewriteResult = SilanMutateNotesResult;

export const SilanNoteRewriteError = Schema.Union([
  ...SilanNoteMutationError.members,
  SilanModelError,
]);
export type SilanNoteRewriteError = typeof SilanNoteRewriteError.Type;

export const SilanRememberNoteSelectionInput = Schema.Struct({
  objectId: SilanWorkObjectId,
  blockIds: SilanObjectRef.fields.blockIds,
  selection: noteText,
  revision: Schema.optionalKey(SilanRevision),
});
export type SilanRememberNoteSelectionInput = typeof SilanRememberNoteSelectionInput.Type;

export const SilanRememberNoteSelectionResult = Schema.Struct({
  entry: SilanMemoryEntry,
});
export type SilanRememberNoteSelectionResult = typeof SilanRememberNoteSelectionResult.Type;

export const SilanRememberNoteSelectionError = Schema.Union([
  ...SilanNoteRewriteError.members,
  SilanMemoryEntryError,
]);
export type SilanRememberNoteSelectionError = typeof SilanRememberNoteSelectionError.Type;

export const SilanFindNotePagesInput = Schema.Struct({
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  query: Schema.optionalKey(title),
  after: Schema.optionalKey(SilanWorkObjectId),
  limit: noteLimit,
});
export const SilanFindNotePagesResult = Schema.Struct({
  pages: Schema.Array(
    Schema.Struct({
      objectId: SilanWorkObjectId,
      revision: SilanRevision,
      title,
      match: Schema.optionalKey(
        Schema.Struct({
          blockId: SilanNoteBlockId,
          snippet: Schema.String,
        }),
      ),
    }),
  ),
  nextCursor: Schema.NullOr(SilanWorkObjectId),
});
const exportCursor = Schema.Struct({
  objectId: SilanWorkObjectId,
  blockIds: SilanObjectRef.fields.blockIds,
  revision: SilanRevision,
  offset: NonNegativeInt,
  lossOffset: NonNegativeInt,
  blockOffset: Schema.optionalKey(NonNegativeInt),
});
export const SilanExportNoteMarkdownInput = Schema.Struct({
  objectId: SilanWorkObjectId,
  blockIds: SilanObjectRef.fields.blockIds,
  expectedRevision: Schema.optionalKey(SilanRevision),
  cursor: Schema.optionalKey(exportCursor),
  limitBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 4, maximum: 8192 }))),
});
export const SilanNoteBlockColor = Schema.Literals([
  "",
  "gray",
  "brown",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "red",
  "gray_background",
  "brown_background",
  "orange_background",
  "yellow_background",
  "green_background",
  "blue_background",
  "purple_background",
  "pink_background",
  "red_background",
]);
export type SilanNoteBlockColor = typeof SilanNoteBlockColor.Type;

const exportNoteBlock = Schema.Struct({
  id: SilanNoteBlockId,
  kind: Schema.String,
  text: Schema.String,
  color: Schema.optionalKey(SilanNoteBlockColor),
  icon: Schema.optionalKey(Schema.String),
  checked: Schema.optionalKey(Schema.Boolean),
  language: Schema.optionalKey(Schema.String),
  parentBlockId: Schema.optionalKey(SilanNoteBlockId),
});
const exportDbOption = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  name: Schema.String,
  color: Schema.String,
  group: Schema.optionalKey(Schema.String),
});
export const SilanExportNoteDatabase = Schema.Struct({
  titleName: Schema.optionalKey(Schema.String),
  properties: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      type: Schema.String,
      options: Schema.optionalKey(Schema.Array(exportDbOption)),
      defaultStatus: Schema.optionalKey(Schema.String),
    }),
  ),
  views: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      kind: Schema.String,
      groupBy: Schema.optionalKey(Schema.String),
      dateBy: Schema.optionalKey(Schema.String),
      cardPreview: Schema.optionalKey(Schema.String),
      cardProperties: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  rows: Schema.Array(
    Schema.Struct({
      rowId: SilanWorkObjectId,
      revision: SilanRevision,
      title: Schema.String,
      icon: Schema.optionalKey(Schema.String),
      properties: Schema.Record(Schema.String, Schema.Json),
    }),
  ),
  totalRowCount: NonNegativeInt,
});
export type SilanExportNoteDatabase = typeof SilanExportNoteDatabase.Type;

export const SilanExportNoteMarkdownResult = Schema.Struct({
  objectId: SilanWorkObjectId,
  title,
  revision: SilanRevision,
  kind: Schema.optionalKey(Schema.Literals(["document", "database"])),
  markdown: Schema.String,
  blocks: Schema.optionalKey(Schema.Array(exportNoteBlock)),
  database: Schema.optionalKey(SilanExportNoteDatabase),
  losses: Schema.Array(
    Schema.Struct({
      blockId: Schema.optionalKey(SilanNoteBlockId),
      reason: Schema.String,
    }),
  ),
  nextCursor: Schema.NullOr(exportCursor),
});
export const SilanCreateNotePageInput = Schema.Struct({
  commandId,
  objectId: SilanWorkObjectId,
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  title: title.check(Schema.isPattern(/\S/u)),
  icon: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  cover: Schema.optionalKey(SilanNoteCoverId),
  font: Schema.optionalKey(SilanNoteFont),
  fullWidth: Schema.optionalKey(Schema.Boolean),
});
export const SilanCreateNoteBlockInput = Schema.Struct({
  commandId,
  ...target,
  parentBlockId: Schema.optionalKey(SilanNoteBlockId),
  afterBlockId: Schema.optionalKey(SilanNoteBlockId),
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
      "callout",
      "divider",
      "code",
    ]),
  ),
  text: noteText,
  icon: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  color: Schema.optionalKey(SilanNoteBlockColor),
}).check(Schema.makeFilter((input) => !(input.parentBlockId && input.afterBlockId)));
export const SilanImportNoteMarkdownInput = Schema.Struct({
  commandId,
  ...target,
  markdown: noteText,
});
const replaceMarkdown = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isPattern(/\S/u),
  Schema.makeFilter(isWellFormedUnicode),
  Schema.isMaxLength(65_536),
  Schema.makeFilter((value) => new TextEncoder().encode(value).length <= 131_072),
);
export const SilanReplaceNoteMarkdownInput = Schema.Struct({
  commandId,
  ...target,
  markdown: replaceMarkdown,
  targetBlockIds: Schema.optionalKey(
    Schema.NonEmptyArray(SilanNoteBlockId).check(Schema.isMaxLength(128)),
  ),
}).check(
  Schema.makeFilter(
    (input) =>
      input.targetBlockIds === undefined ||
      new Set(input.targetBlockIds).size === input.targetBlockIds.length ||
      "targetBlockIds must not contain duplicates",
  ),
);
export const SilanUpdateNotePageInput = Schema.Struct({
  commandId,
  ...target,
  title: Schema.optionalKey(title),
  icon: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  favorite: Schema.optionalKey(Schema.Boolean),
  cover: Schema.optionalKey(Schema.NullOr(SilanNoteCoverId)),
  font: Schema.optionalKey(SilanNoteFont),
  fullWidth: Schema.optionalKey(Schema.Boolean),
}).check(
  Schema.makeFilter(
    (input) =>
      input.title !== undefined ||
      input.icon !== undefined ||
      input.favorite !== undefined ||
      input.cover !== undefined ||
      input.font !== undefined ||
      input.fullWidth !== undefined ||
      "updatePage changes at least one of title, icon, favorite, cover, font or fullWidth",
  ),
);
export const MAX_SILAN_NOTE_SVG_BYTES = 131_072;
export const SilanInsertNoteMediaInput = Schema.Struct({
  commandId,
  ...target,
  svg: Schema.optionalKey(
    Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_SILAN_NOTE_SVG_BYTES),
      Schema.makeFilter(isWellFormedUnicode),
      Schema.makeFilter((v) => new TextEncoder().encode(v).length <= MAX_SILAN_NOTE_SVG_BYTES),
    ),
  ),
  placement: Schema.optionalKey(Schema.Literals(["block", "cover"])),
  fileName: Schema.optionalKey(
    Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(255),
      Schema.makeFilter(isWellFormedUnicode),
    ),
  ),
  caption: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(2_048), Schema.makeFilter(isWellFormedUnicode)),
  ),
  width: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 40, maximum: 4000 }))),
  parentBlockId: Schema.optionalKey(SilanNoteBlockId),
  afterBlockId: Schema.optionalKey(SilanNoteBlockId),
}).check(
  Schema.makeFilter(
    (input) =>
      !(input.parentBlockId && input.afterBlockId) ||
      "Give parentBlockId or afterBlockId, not both",
  ),
  Schema.makeFilter(
    (input) =>
      input.placement !== "cover" ||
      (input.parentBlockId === undefined && input.afterBlockId === undefined) ||
      "cover placement does not take parentBlockId or afterBlockId",
  ),
);
export const SilanNoteDatabaseOptionColor = Schema.Literals([
  "default",
  "gray",
  "brown",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "red",
]);
export type SilanNoteDatabaseOptionColor = typeof SilanNoteDatabaseOptionColor.Type;
export const SilanNoteDatabasePropertyType = Schema.Literals([
  "text",
  "number",
  "checkbox",
  "select",
  "multi_select",
  "status",
  "date",
  "relation",
]);
export type SilanNoteDatabasePropertyType = typeof SilanNoteDatabasePropertyType.Type;
export const SilanNoteDatabaseViewKind = Schema.Literals([
  "table",
  "board",
  "list",
  "gallery",
  "calendar",
]);
export type SilanNoteDatabaseViewKind = typeof SilanNoteDatabaseViewKind.Type;
const dbLabel = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(120),
  Schema.makeFilter(isWellFormedUnicode),
);
const dbKeyId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/));
const dbOptionInput = Schema.Struct({
  id: Schema.optionalKey(dbKeyId),
  name: dbLabel,
  color: Schema.optionalKey(SilanNoteDatabaseOptionColor),
  group: Schema.optionalKey(Schema.Literals(["todo", "progress", "complete"])),
});
const dbPropertyInput = Schema.Struct({
  id: Schema.optionalKey(dbKeyId),
  name: dbLabel,
  type: SilanNoteDatabasePropertyType,
  options: Schema.optionalKey(Schema.Array(dbOptionInput).check(Schema.isMaxLength(64))),
  defaultStatus: Schema.optionalKey(dbLabel),
});
const dbViewInput = Schema.Struct({
  name: Schema.optionalKey(dbLabel),
  kind: SilanNoteDatabaseViewKind,
  groupBy: Schema.optionalKey(dbLabel),
  dateBy: Schema.optionalKey(dbLabel),
  cardPreview: Schema.optionalKey(Schema.Literals(["cover", "content", "none"])),
  cardProperties: Schema.optionalKey(Schema.Array(dbLabel).check(Schema.isMaxLength(16))),
});
export const SilanCreateNoteDatabaseInput = Schema.Struct({
  commandId,
  objectId: SilanWorkObjectId,
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  parentNoteId: Schema.optionalKey(SilanWorkObjectId),
  inlineInObjectId: Schema.optionalKey(SilanWorkObjectId),
  expectedRevision: Schema.optionalKey(SilanRevision),
  afterBlockId: Schema.optionalKey(SilanNoteBlockId),
  title: title.check(Schema.isPattern(/\S/u)),
  titleName: Schema.optionalKey(dbLabel),
  icon: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  cover: Schema.optionalKey(SilanNoteCoverId),
  font: Schema.optionalKey(SilanNoteFont),
  fullWidth: Schema.optionalKey(Schema.Boolean),
  properties: Schema.optionalKey(Schema.Array(dbPropertyInput).check(Schema.isMaxLength(32))),
  views: Schema.optionalKey(Schema.Array(dbViewInput).check(Schema.isMaxLength(12))),
}).check(
  Schema.makeFilter(
    (i) =>
      !(i.parentNoteId && i.inlineInObjectId) || "Give parentNoteId or inlineInObjectId, not both",
  ),
  Schema.makeFilter(
    (i) =>
      i.inlineInObjectId === undefined ||
      i.expectedRevision !== undefined ||
      "inlineInObjectId requires expectedRevision",
  ),
  Schema.makeFilter(
    (i) =>
      i.afterBlockId === undefined ||
      i.inlineInObjectId !== undefined ||
      "afterBlockId requires inlineInObjectId",
  ),
);
const dbRowPropertyValue = Schema.Union([
  Schema.String.check(Schema.isMaxLength(4_096), Schema.makeFilter(isWellFormedUnicode)),
  Schema.Finite,
  Schema.Boolean,
  Schema.Array(
    Schema.String.check(Schema.isMaxLength(256), Schema.makeFilter(isWellFormedUnicode)),
  ).check(Schema.isMaxLength(32)),
  Schema.Null,
]);
const dbRowInput = Schema.Struct({
  rowObjectId: Schema.optionalKey(SilanWorkObjectId),
  expectedRevision: Schema.optionalKey(SilanRevision),
  title: Schema.optionalKey(title),
  icon: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  cover: Schema.optionalKey(Schema.NullOr(SilanNoteCoverId)),
  properties: Schema.optionalKey(Schema.Record(Schema.String, dbRowPropertyValue)),
  markdown: Schema.optionalKey(noteText),
}).check(
  Schema.makeFilter(
    (r) =>
      r.rowObjectId !== undefined ||
      (r.title !== undefined && /\S/u.test(r.title)) ||
      "New rows require a non-empty title",
  ),
  Schema.makeFilter(
    (r) =>
      r.rowObjectId === undefined ||
      r.expectedRevision !== undefined ||
      "Updating an existing row requires expectedRevision",
  ),
);
export const SilanUpsertNoteDatabaseRowsInput = Schema.Struct({
  commandId,
  databaseObjectId: SilanWorkObjectId,
  rows: Schema.NonEmptyArray(dbRowInput).check(Schema.isMaxLength(64)),
});
export const SilanMoveNotePageInput = Schema.Struct({
  commandId,
  ...target,
  parentId: Schema.NullOr(SilanWorkObjectId),
  rowOrder: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
});
export const SilanSetNotePageLifecycleInput = Schema.Struct({
  commandId,
  ...target,
  lifecycle: Schema.Literals(["archived", "trashed", "active"]),
});
export const SilanNoteBlockPatch = Schema.Struct({
  blockId: SilanNoteBlockId,
  text: Schema.optionalKey(noteText),
  markdown: Schema.optionalKey(noteText),
  kind: SilanCreateNoteBlockInput.fields.kind,
  checked: Schema.optionalKey(Schema.Boolean),
  language: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  color: Schema.optionalKey(SilanNoteBlockColor),
  icon: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
}).check(
  Schema.makeFilter(
    (input) =>
      !(input.text !== undefined && input.markdown !== undefined) ||
      "Give text or markdown, not both",
  ),
  Schema.makeFilter(
    (input) =>
      ["text", "markdown", "kind", "checked", "language", "color", "icon"].some(
        (key) => input[key as keyof typeof input] !== undefined,
      ) || "A block patch changes at least one field",
  ),
);
export type SilanNoteBlockPatch = typeof SilanNoteBlockPatch.Type;
const blockIds = Schema.NonEmptyArray(SilanNoteBlockId).check(Schema.isMaxLength(32));
export const SilanUpdateNoteBlocksInput = Schema.Struct({
  commandId,
  ...target,
  blocks: Schema.NonEmptyArray(SilanNoteBlockPatch).check(Schema.isMaxLength(64)),
});
export const SilanDeleteNoteBlocksInput = Schema.Struct({
  commandId,
  ...target,
  blockIds,
});
export const SilanMoveNoteBlocksInput = Schema.Struct({
  commandId,
  ...target,
  blockIds,
  parentBlockId: Schema.optionalKey(SilanNoteBlockId),
  beforeBlockId: Schema.optionalKey(SilanNoteBlockId),
  afterBlockId: Schema.optionalKey(SilanNoteBlockId),
}).check(
  Schema.makeFilter(
    (input) =>
      [input.parentBlockId, input.beforeBlockId, input.afterBlockId].filter(
        (anchor) => anchor !== undefined,
      ).length === 1 || "Give exactly one of parentBlockId, beforeBlockId or afterBlockId",
  ),
);

export type SilanFindNotePagesInput = typeof SilanFindNotePagesInput.Type;
export type SilanFindNotePagesResult = typeof SilanFindNotePagesResult.Type;
export type SilanExportNoteMarkdownInput = typeof SilanExportNoteMarkdownInput.Type;
export type SilanExportNoteMarkdownResult = typeof SilanExportNoteMarkdownResult.Type;
export type SilanCreateNotePageInput = typeof SilanCreateNotePageInput.Type;
export type SilanCreateNoteBlockInput = typeof SilanCreateNoteBlockInput.Type;
export type SilanImportNoteMarkdownInput = typeof SilanImportNoteMarkdownInput.Type;
export type SilanReplaceNoteMarkdownInput = typeof SilanReplaceNoteMarkdownInput.Type;
export type SilanUpdateNotePageInput = typeof SilanUpdateNotePageInput.Type;
export type SilanInsertNoteMediaInput = typeof SilanInsertNoteMediaInput.Type;
export type SilanCreateNoteDatabaseInput = typeof SilanCreateNoteDatabaseInput.Type;
export type SilanUpsertNoteDatabaseRowsInput = typeof SilanUpsertNoteDatabaseRowsInput.Type;
export type SilanMoveNotePageInput = typeof SilanMoveNotePageInput.Type;
export type SilanSetNotePageLifecycleInput = typeof SilanSetNotePageLifecycleInput.Type;
export type SilanUpdateNoteBlocksInput = typeof SilanUpdateNoteBlocksInput.Type;
export type SilanDeleteNoteBlocksInput = typeof SilanDeleteNoteBlocksInput.Type;
export type SilanMoveNoteBlocksInput = typeof SilanMoveNoteBlocksInput.Type;
/** Every note write a gated run or tool may issue against one object. */
export type SilanNoteWriteInput =
  | SilanCreateNoteBlockInput
  | SilanImportNoteMarkdownInput
  | SilanReplaceNoteMarkdownInput
  | SilanUpdateNotePageInput
  | SilanMoveNotePageInput
  | SilanSetNotePageLifecycleInput
  | SilanUpdateNoteBlocksInput
  | SilanDeleteNoteBlocksInput
  | SilanMoveNoteBlocksInput;
