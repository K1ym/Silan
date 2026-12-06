import type { CommandId } from "@t3tools/contracts";
import {
  SilanBotId,
  type SilanRevision,
  type SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanCreateNoteBlockInput,
  SilanCreateNotePageInput,
  SilanDeleteNoteBlocksInput,
  SilanExportNoteMarkdownInput,
  type SilanExportNoteMarkdownResult,
  SilanFindNotePagesInput,
  type SilanFindNotePagesResult,
  SilanImportNoteMarkdownInput,
  SilanMoveNoteBlocksInput,
  SilanMoveNotePageInput,
  type SilanObjectRef,
  SilanSetNotePageLifecycleInput,
  SilanUpdateNoteBlocksInput,
  SilanUpdateNotePageInput,
  type SilanGetNoteHistoryInput,
  type SilanGetNoteHistoryResult,
  type SilanGetNoteInput,
  type SilanGetNoteResult,
  type SilanListNoteBacklinksInput,
  type SilanListNoteBacklinksResult,
  type SilanListNoteHistoryInput,
  type SilanListNoteHistoryResult,
  type SilanListNotesInput,
  type SilanListNotesResult,
  SilanMutateNotesInput,
  type SilanMutateNotesResult,
  type SilanNoteActor,
  type SilanNoteBlock,
  SilanNoteBlockData,
  SilanNoteBlockId,
  SilanNotePageFields,
  SilanNoteError,
  type SilanNoteHistoryEntry,
  type SilanNoteMutation,
  type SilanNoteMutationError,
  type SilanNoteReadError,
  type SilanWorkObject,
} from "@t3tools/contracts/silan/notes";
import {
  type SilanAccessDeniedError,
  SilanRevisionConflictError,
} from "@t3tools/contracts/silan/protocol";
import { blocksInOrder, newPage, normalizeBlockTree } from "@t3tools/notes/core/block-tree";
import { inlinePlainText } from "@t3tools/notes/core/inline-content";
import type { Block, BlockMutation, HistoryPart, NotePage } from "@t3tools/notes/core/types";
import {
  createBlock as createModelBlock,
  deleteBlocks as deleteModelBlocks,
  exportMarkdown as exportModelMarkdown,
  importMarkdown as importModelMarkdown,
  moveBlocks as moveModelBlocks,
  updateBlocks as updateModelBlocks,
  type Model,
} from "@t3tools/notes/model/operations";
import { stableStringify } from "@t3tools/shared/relaySigning";
import { applyMutations, emptyWorkspace } from "@t3tools/notes/core/workspace-state";
import {
  blockWrites,
  pagePatchWrites,
  pageVersion,
  type Author,
  type PagePatch,
} from "@t3tools/notes/model/actions";
import { historyParts } from "@t3tools/notes/platform/history-record";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { silanFtsLiteralQuery, silanFtsTerms } from "../foundation/SilanFtsTerms.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import { buildNoteSnippet, extractNoteBlockPlainText } from "./noteSearchText.ts";
import {
  extractNoteBlockBacklinkExcerpt,
  extractNoteBlockPageLinks,
  extractWikilinkCandidateTitles,
  resolveWikilinksInBlock,
} from "./noteLinks.ts";
import * as SilanNoteFiles from "./SilanNoteFiles.ts";
import * as SilanWorkObjects from "./SilanWorkObjects.ts";

type Read<Input, Result> = (
  caller: SilanStore.SilanCaller,
  input: Input,
) => Effect.Effect<Result, SilanNoteReadError>;
type StoredPage = Omit<NotePage, "block_tree">;
type BlockRow = {
  readonly id: string;
  readonly revision: SilanRevision;
  readonly json: string | null;
  readonly createdActor: SilanNoteActor;
  readonly updatedActor: SilanNoteActor;
  readonly botAuthorId: string | null;
};

export interface SilanNoteBotAuthor {
  readonly botId: SilanBotId;
  readonly sourceThreadId?: string | undefined;
}
type Change = SilanMutateNotesResult["changes"][number];

const json = Schema.fromJsonString(Schema.Unknown);
const encodeJson = Schema.encodeSync(json);
const decodeJson = Schema.decodeSync(json);
const decodeJsonOption = Schema.decodeUnknownOption(json);
const strict = { onExcessProperty: "error" } as const;
const decodeFind = Schema.decodeUnknownResult(SilanFindNotePagesInput, strict);
const decodeExport = Schema.decodeUnknownResult(SilanExportNoteMarkdownInput, strict);
const decodeCreatePage = Schema.decodeUnknownResult(SilanCreateNotePageInput, strict);
const decodeCreateBlock = Schema.decodeUnknownResult(SilanCreateNoteBlockInput, strict);
const decodeImport = Schema.decodeUnknownResult(SilanImportNoteMarkdownInput, strict);
const decodeUpdatePage = Schema.decodeUnknownResult(SilanUpdateNotePageInput, strict);
const decodeMovePage = Schema.decodeUnknownResult(SilanMoveNotePageInput, strict);
const decodeSetLifecycle = Schema.decodeUnknownResult(SilanSetNotePageLifecycleInput, strict);
const decodeUpdateBlocks = Schema.decodeUnknownResult(SilanUpdateNoteBlocksInput, strict);
const decodeDeleteBlocks = Schema.decodeUnknownResult(SilanDeleteNoteBlocksInput, strict);
const decodeMoveBlocks = Schema.decodeUnknownResult(SilanMoveNoteBlocksInput, strict);
const maxPageBlocks = 1024;
const maxImportBlocks = 256;
const lossLimit = 16;
const maxExportBlockTextBytes = 240;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

function utf8Prefix(value: string, maxBytes: number) {
  const data = encoder.encode(value);
  if (data.length <= maxBytes) return value;
  let end = maxBytes;
  while (end > 0 && ((data[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return decoder.decode(data.subarray(0, end));
}
const validMutation = Schema.is(SilanMutateNotesInput);
const validBlock = Schema.is(SilanNoteBlockData);
const pageFields = Object.keys(SilanNotePageFields.fields) as Array<keyof SilanNotePageFields>;
const decodePageFields = Schema.decodeUnknownOption(SilanNotePageFields);

function editableFields(page: StoredPage) {
  // `favorite` is written into page_json by fields edits but is not a
  // NotePage key (a window keeps favorites in preferences): read loosely.
  const record = page as Record<string, unknown>;
  return Object.fromEntries(
    pageFields.flatMap((key) => {
      const value = record[key];
      return value === undefined ? [] : [[key, value]];
    }),
  );
}

function editablePatch(fields: SilanNotePageFields | undefined): PagePatch {
  return Object.fromEntries(
    pageFields.flatMap((key) => {
      const value = fields?.[key];
      if (value === undefined) return [];
      return [[key, value === null && key !== "parent_id" ? undefined : value]];
    }),
  ) as PagePatch;
}

const blockId = (
  change: NonNullable<Extract<SilanNoteMutation, { action: "edit" }>["blocks"]>[number],
) => (change.action === "put" ? change.block.id : change.blockId);

function pageState(page: NotePage) {
  return { ...emptyWorkspace(), pages: { [page.id]: page } };
}

function blocksFromRow(owner: SilanStore.SilanOwner, row: BlockRow): SilanNoteBlock {
  const { id, revision, json, createdActor, updatedActor, botAuthorId } = row;
  return json === null
    ? { id, revision, data: null }
    : {
        id,
        revision,
        data: decodeJson(json) as SilanNoteBlockData,
        createdBy: { principalId: owner.principalId, actor: createdActor },
        updatedBy: { principalId: owner.principalId, actor: updatedActor },
        ...(botAuthorId === null ? {} : { botAuthorId: SilanBotId.make(botAuthorId) }),
      };
}

function checkRevision(
  objectId: SilanWorkObjectId,
  expectedRevision: SilanRevision,
  actualRevision: SilanRevision,
) {
  return expectedRevision === actualRevision
    ? Effect.void
    : Effect.fail(new SilanRevisionConflictError({ objectId, expectedRevision, actualRevision }));
}

// A query's title and body hits are ranked together and paged in memory, so each side is capped.
const FIND_NOTES_MATCH_CAP = 200;

type Authorize = Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>;
type NoteWrite<Input> = (
  authorize: Authorize,
  input: Input,
  actor: SilanNoteActor,
  botAuthor?: SilanNoteBotAuthor,
) => Effect.Effect<SilanStore.Committed<SilanMutateNotesResult>, SilanNoteMutationError>;

export class SilanNotes extends Context.Service<
  SilanNotes,
  {
    readonly findPages: (
      authorize: Authorize,
      input: SilanFindNotePagesInput,
    ) => Effect.Effect<SilanFindNotePagesResult, SilanNoteReadError>;
    readonly exportMarkdown: (
      authorize: Authorize,
      input: SilanExportNoteMarkdownInput,
    ) => Effect.Effect<SilanExportNoteMarkdownResult, SilanNoteReadError>;
    readonly pinReference: (
      owner: SilanStore.SilanOwner,
      reference: SilanObjectRef,
    ) => Effect.Effect<SilanRevision | undefined>;
    readonly readObject: (
      owner: SilanStore.SilanOwner,
      objectId: SilanWorkObjectId,
    ) => Effect.Effect<SilanWorkObject, SilanNoteError>;
    readonly createPage: NoteWrite<SilanCreateNotePageInput>;
    readonly createBlock: NoteWrite<SilanCreateNoteBlockInput>;
    readonly importMarkdown: NoteWrite<SilanImportNoteMarkdownInput>;
    readonly updatePage: NoteWrite<SilanUpdateNotePageInput>;
    readonly movePage: NoteWrite<SilanMoveNotePageInput>;
    readonly setPageLifecycle: NoteWrite<SilanSetNotePageLifecycleInput>;
    readonly updateBlocks: NoteWrite<SilanUpdateNoteBlocksInput>;
    readonly deleteBlocks: NoteWrite<SilanDeleteNoteBlocksInput>;
    readonly moveBlocks: NoteWrite<SilanMoveNoteBlocksInput>;
    readonly list: Read<SilanListNotesInput, SilanListNotesResult>;
    readonly get: Read<SilanGetNoteInput, SilanGetNoteResult>;
    readonly listBacklinks: Read<SilanListNoteBacklinksInput, SilanListNoteBacklinksResult>;
    readonly listHistory: Read<SilanListNoteHistoryInput, SilanListNoteHistoryResult>;
    readonly getHistory: Read<SilanGetNoteHistoryInput, SilanGetNoteHistoryResult>;
    readonly mutate: (
      authorize: Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>,
      input: SilanMutateNotesInput,
      actor: SilanNoteActor,
    ) => Effect.Effect<SilanStore.Committed<SilanMutateNotesResult>, SilanNoteMutationError>;
  }
>()("t3/silan/workspace/SilanNotes") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* SilanStore.SilanStore;
  const objects = yield* SilanWorkObjects.SilanWorkObjects;
  const noteFiles = yield* SilanNoteFiles.SilanNoteFiles;
  const scope = (owner: SilanStore.SilanOwner) =>
    sql`environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}`;
  const target = (owner: SilanStore.SilanOwner, id: SilanWorkObjectId) =>
    sql`${scope(owner)} AND object_id = ${id}`;

  // Every notes commit sweeps files whose last reference just dropped. The sweep runs after the
  // transaction commits so a failure never rolls the notes write back.
  const commitNotes = Effect.fn("SilanNotes.commitNotes")(function* (
    authorize: Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>,
    command: {
      readonly commandId: CommandId;
      readonly objectId: SilanWorkObjectId;
      readonly fingerprint: ReadonlyArray<unknown>;
    },
    actor: SilanNoteActor,
    mutate: (
      owner: SilanStore.SilanOwner,
      now: string,
    ) => Effect.Effect<
      Omit<SilanMutateNotesResult, "receipt">,
      SilanNoteMutationError | SqlError.SqlError
    >,
  ) {
    const owner = yield* authorize;
    const committed = yield* store.commitNotes(Effect.succeed(owner), command, actor, mutate).pipe(
      Effect.tapError((error) =>
        error._tag === "SilanRevisionConflictError"
          ? Effect.annotateCurrentSpan({
              "silan.notes.revision_conflict": true,
              "silan.notes.expected_revision": error.expectedRevision,
              "silan.notes.actual_revision": error.actualRevision,
            })
          : Effect.void,
      ),
    );
    if (!committed.replayed) {
      yield* noteFiles.collectGarbage(owner).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Failed to collect unreferenced Silan note files.", {
            objectId: command.objectId,
            cause,
          }),
        ),
      );
    }
    return committed;
  });

  const readPage = Effect.fn("SilanNotes.readPage")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
  ) {
    const [row] = yield* sql<{ json: string }>`
      SELECT page_json AS json FROM silan_note_pages WHERE ${target(owner, id)}
    `.pipe(Effect.orDie);
    if (!row) return yield* Effect.die(new Error("Silan work object is missing its note page."));
    return decodeJson(row.json) as StoredPage;
  });

  const ensureValidSpace = Effect.fn("SilanNotes.ensureValidSpace")(function* (
    owner: SilanStore.SilanOwner,
    objectId: SilanWorkObjectId,
    spaceId: SilanSpaceId | null | undefined,
  ) {
    if (spaceId === undefined || spaceId === null) return;
    const [row] = yield* sql`
      SELECT 1 FROM silan_spaces
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND space_id = ${spaceId} AND status <> 'candidate'
      LIMIT 1
    `;
    if (!row) {
      return yield* new SilanNoteError({ objectId, reason: "invalidChange" });
    }
  });

  const resolveParentSpace = Effect.fn("SilanNotes.resolveParentSpace")(function* (
    owner: SilanStore.SilanOwner,
    objectId: SilanWorkObjectId,
    parentId: SilanWorkObjectId,
    explicitSpaceId: SilanSpaceId | null | undefined,
  ) {
    const invalid = new SilanNoteError({ objectId, reason: "invalidChange" });
    if (parentId === objectId) return yield* invalid;
    const parentObject = yield* objects.read(owner, parentId).pipe(Effect.mapError(() => invalid));
    if (parentObject.lifecycle !== "active") return yield* invalid;
    let cursor: string | null | undefined = (yield* readPage(owner, parentId)).parent_id;
    let depth = 0;
    while (cursor !== null && cursor !== undefined) {
      const ancestorId = SilanWorkObjectId.make(cursor);
      if (ancestorId === objectId || depth > 64) return yield* invalid;
      depth += 1;
      const ancestorObj = yield* objects
        .read(owner, ancestorId)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (!ancestorObj) break;
      cursor = (yield* readPage(owner, ancestorId)).parent_id;
    }
    const inheritedSpaceId = parentObject.spaceId ?? null;
    if (explicitSpaceId !== undefined && explicitSpaceId !== inheritedSpaceId) {
      return yield* invalid;
    }
    return inheritedSpaceId;
  });

  const propagateDescendantSpace = Effect.fn("SilanNotes.propagateDescendantSpace")(function* (
    owner: SilanStore.SilanOwner,
    rootId: SilanWorkObjectId,
    spaceId: SilanSpaceId | null,
    now: string,
  ) {
    const descendants = yield* sql<{ objectId: SilanWorkObjectId }>`
      WITH RECURSIVE tree(object_id) AS (
        SELECT p.object_id
        FROM silan_note_pages p
        JOIN silan_work_objects o USING (environment_id, owner_scope, object_id)
        WHERE p.environment_id = ${owner.environmentId} AND p.owner_scope = ${owner.ownerScope}
          AND o.lifecycle <> 'deleted'
          AND json_extract(p.page_json, '$.parent_id') = ${rootId}
        UNION
        SELECT p.object_id
        FROM silan_note_pages p
        JOIN silan_work_objects o USING (environment_id, owner_scope, object_id)
        JOIN tree t ON json_extract(p.page_json, '$.parent_id') = t.object_id
        WHERE p.environment_id = ${owner.environmentId} AND p.owner_scope = ${owner.ownerScope}
          AND o.lifecycle <> 'deleted'
      )
      SELECT object_id AS objectId FROM tree
    `;
    if (descendants.length === 0) return;
    yield* sql`
      UPDATE silan_work_objects
      SET space_id = ${spaceId}, revision = revision + 1, updated_at = ${now}
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND object_id IN ${sql.in(descendants.map((row) => row.objectId))}
    `;
  });

  const dropPageSearchIndex = Effect.fn("SilanNotes.dropPageSearchIndex")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
  ) {
    const existing = yield* sql<{ readonly position: number }>`
      SELECT position FROM silan_note_block_search WHERE ${target(owner, id)}
    `;
    if (existing.length === 0) return;
    yield* sql`
      DELETE FROM silan_note_block_fts
      WHERE rowid IN ${sql.in(existing.map((row) => row.position))}
    `;
    yield* sql`DELETE FROM silan_note_block_search WHERE ${target(owner, id)}`;
  });

  const syncBlocksSearchIndex = Effect.fn("SilanNotes.syncBlocksSearchIndex")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
    changedBlocks: ReadonlyArray<Block>,
    removedBlockIds: ReadonlyArray<string>,
  ) {
    const touchedIds = [...changedBlocks.map((block) => block.id), ...removedBlockIds];
    if (touchedIds.length === 0) return;
    const existingRows = yield* sql<{
      readonly position: number;
      readonly blockId: string;
      readonly plainText: string;
    }>`
      SELECT position, block_id AS blockId, plain_text AS plainText
      FROM silan_note_block_search
      WHERE ${target(owner, id)} AND block_id IN ${sql.in(touchedIds)}
    `;
    const existingByBlockId = new Map(existingRows.map((row) => [row.blockId, row]));
    const positionsToDeleteFromFts: number[] = [];
    const positionsToDeleteFromSearch: number[] = [];
    const toUpdate: Array<{
      readonly position: number;
      readonly blockId: string;
      readonly plainText: string;
      readonly tokens: string;
    }> = [];
    const toInsert: Array<{
      readonly blockId: string;
      readonly plainText: string;
      readonly tokens: string;
    }> = [];

    for (const removedId of removedBlockIds) {
      const existing = existingByBlockId.get(removedId);
      if (existing) {
        positionsToDeleteFromFts.push(existing.position);
        positionsToDeleteFromSearch.push(existing.position);
      }
    }

    for (const block of changedBlocks) {
      const plainText = extractNoteBlockPlainText(block);
      const tokens = plainText.length > 0 ? silanFtsTerms(plainText).join(" ") : "";
      const existing = existingByBlockId.get(block.id);
      if (tokens.length === 0) {
        if (existing) {
          positionsToDeleteFromFts.push(existing.position);
          positionsToDeleteFromSearch.push(existing.position);
        }
        continue;
      }
      if (existing) {
        if (existing.plainText === plainText) continue;
        positionsToDeleteFromFts.push(existing.position);
        toUpdate.push({ position: existing.position, blockId: block.id, plainText, tokens });
      } else {
        toInsert.push({ blockId: block.id, plainText, tokens });
      }
    }

    if (positionsToDeleteFromFts.length > 0) {
      yield* sql`
        DELETE FROM silan_note_block_fts WHERE rowid IN ${sql.in(positionsToDeleteFromFts)}
      `;
    }
    if (positionsToDeleteFromSearch.length > 0) {
      yield* sql`
        DELETE FROM silan_note_block_search WHERE position IN ${sql.in(positionsToDeleteFromSearch)}
      `;
    }
    for (const entry of toUpdate) {
      yield* sql`
        UPDATE silan_note_block_search
        SET plain_text = ${entry.plainText}
        WHERE position = ${entry.position}
      `;
      yield* sql`
        INSERT INTO silan_note_block_fts (
          rowid, tokens, environment_id, owner_scope, object_id, block_id
        ) VALUES (
          ${entry.position},
          ${entry.tokens},
          ${owner.environmentId},
          ${owner.ownerScope},
          ${id},
          ${entry.blockId}
        )
      `;
    }
    for (const entry of toInsert) {
      const [inserted] = yield* sql<{ readonly position: number }>`
        INSERT INTO silan_note_block_search (
          environment_id, owner_scope, object_id, block_id, plain_text
        ) VALUES (
          ${owner.environmentId},
          ${owner.ownerScope},
          ${id},
          ${entry.blockId},
          ${entry.plainText}
        ) RETURNING position
      `;
      if (!inserted) continue;
      yield* sql`
        INSERT INTO silan_note_block_fts (
          rowid, tokens, environment_id, owner_scope, object_id, block_id
        ) VALUES (
          ${inserted.position},
          ${entry.tokens},
          ${owner.environmentId},
          ${owner.ownerScope},
          ${id},
          ${entry.blockId}
        )
      `;
    }
  });

  const rebuildPageSearchIndex = Effect.fn("SilanNotes.rebuildPageSearchIndex")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
  ) {
    yield* dropPageSearchIndex(owner, id);
    const rows = yield* sql<{ readonly blockId: string; readonly blockJson: string }>`
      SELECT block_id AS blockId, block_json AS blockJson
      FROM silan_note_blocks
      WHERE ${target(owner, id)} AND block_json IS NOT NULL
      ORDER BY block_id ASC
    `;
    const liveBlocks: Block[] = [];
    for (const row of rows) {
      const parsed = decodeJsonOption(row.blockJson);
      if (Option.isSome(parsed)) {
        liveBlocks.push(parsed.value as Block);
      }
    }
    yield* syncBlocksSearchIndex(owner, id, liveBlocks, []);
  });

  const dropPageLinks = Effect.fn("SilanNotes.dropPageLinks")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
  ) {
    yield* sql`
      DELETE FROM silan_note_links
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND source_object_id = ${id}
    `;
  });

  const syncBlocksLinks = Effect.fn("SilanNotes.syncBlocksLinks")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
    changedBlocks: ReadonlyArray<Block>,
    removedBlockIds: ReadonlyArray<string>,
  ) {
    const touchedIds = [...changedBlocks.map((block) => block.id), ...removedBlockIds];
    if (touchedIds.length === 0) return;
    yield* sql`
      DELETE FROM silan_note_links
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND source_object_id = ${id}
        AND source_block_id IN ${sql.in(touchedIds)}
    `;
    const blockTargets: Array<{ readonly block: Block; readonly targets: readonly string[] }> = [];
    const allTargetIds = new Set<string>();
    for (const block of changedBlocks) {
      const targets = extractNoteBlockPageLinks(block, id);
      if (targets.length === 0) continue;
      blockTargets.push({ block, targets });
      for (const targetId of targets) allTargetIds.add(targetId);
    }
    if (blockTargets.length === 0) return;
    const titleRows = yield* sql<{ readonly objectId: string; readonly title: string | null }>`
      SELECT object_id AS objectId, json_extract(page_json, '$.title') AS title
      FROM silan_note_pages
      WHERE ${scope(owner)} AND object_id IN ${sql.in([...allTargetIds])}
    `;
    const titleById = new Map<string, string>();
    for (const row of titleRows) {
      if (typeof row.title === "string" && row.title.trim().length > 0) {
        titleById.set(row.objectId, row.title);
      }
    }
    for (const { block, targets } of blockTargets) {
      const excerpt = extractNoteBlockBacklinkExcerpt(block, (pageId) => titleById.get(pageId));
      for (const targetObjectId of targets) {
        yield* sql`
          INSERT OR REPLACE INTO silan_note_links (
            environment_id, owner_scope, source_object_id, source_block_id, target_object_id, excerpt
          ) VALUES (
            ${owner.environmentId},
            ${owner.ownerScope},
            ${id},
            ${block.id},
            ${targetObjectId},
            ${excerpt}
          )
        `;
      }
    }
  });

  const rebuildPageLinks = Effect.fn("SilanNotes.rebuildPageLinks")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
  ) {
    yield* dropPageLinks(owner, id);
    const rows = yield* sql<{ readonly blockJson: string }>`
      SELECT block_json AS blockJson
      FROM silan_note_blocks
      WHERE ${target(owner, id)} AND block_json IS NOT NULL
      ORDER BY block_id ASC
    `;
    const liveBlocks: Block[] = [];
    for (const row of rows) {
      const parsed = decodeJsonOption(row.blockJson);
      if (Option.isSome(parsed)) {
        liveBlocks.push(parsed.value as Block);
      }
    }
    yield* syncBlocksLinks(owner, id, liveBlocks, []);
  });

  const refreshIncomingLinkExcerpts = Effect.fn("SilanNotes.refreshIncomingLinkExcerpts")(
    function* (owner: SilanStore.SilanOwner, targetId: SilanWorkObjectId) {
      const incoming = yield* sql<{
        readonly sourceObjectId: SilanWorkObjectId;
        readonly sourceBlockId: string;
        readonly blockJson: string | null;
      }>`
        SELECT
          l.source_object_id AS sourceObjectId,
          l.source_block_id AS sourceBlockId,
          b.block_json AS blockJson
        FROM silan_note_links l
        JOIN silan_note_blocks b
          ON b.environment_id = l.environment_id
         AND b.owner_scope = l.owner_scope
         AND b.object_id = l.source_object_id
         AND b.block_id = l.source_block_id
        WHERE l.environment_id = ${owner.environmentId}
          AND l.owner_scope = ${owner.ownerScope}
          AND l.target_object_id = ${targetId}
          AND b.block_json IS NOT NULL
      `;
      if (incoming.length === 0) return;
      const bySource = new Map<SilanWorkObjectId, Block[]>();
      for (const row of incoming) {
        if (!row.blockJson) continue;
        const parsed = decodeJsonOption(row.blockJson);
        if (Option.isNone(parsed)) continue;
        const list = bySource.get(row.sourceObjectId) ?? [];
        list.push(parsed.value as Block);
        bySource.set(row.sourceObjectId, list);
      }
      for (const [sourceObjectId, blocks] of bySource) {
        yield* syncBlocksLinks(owner, sourceObjectId, blocks, []);
      }
    },
  );

  const resolveAgentWikilinksInBlocks = Effect.fn("SilanNotes.resolveAgentWikilinksInBlocks")(
    function* (
      owner: SilanStore.SilanOwner,
      sourceSpaceId: SilanSpaceId | null,
      blocks: ReadonlyArray<Block>,
    ) {
      const candidateTitles = extractWikilinkCandidateTitles(blocks);
      if (candidateTitles.length === 0) return blocks;
      const spaceFilter =
        sourceSpaceId === null
          ? sql`AND o.space_id IS NULL`
          : sql`AND (o.space_id = ${sourceSpaceId} OR o.space_id IS NULL)`;
      const matches = yield* sql<{
        readonly objectId: SilanWorkObjectId;
        readonly title: string;
        readonly spaceId: SilanSpaceId | null;
        readonly updatedAt: string;
      }>`
        SELECT
          p.object_id AS objectId,
          json_extract(p.page_json, '$.title') AS title,
          o.space_id AS spaceId,
          o.updated_at AS updatedAt
        FROM silan_note_pages p
        JOIN silan_work_objects o USING (environment_id, owner_scope, object_id)
        WHERE p.environment_id = ${owner.environmentId}
          AND p.owner_scope = ${owner.ownerScope}
          AND o.lifecycle = 'active'
          ${spaceFilter}
          AND json_extract(p.page_json, '$.title') IN ${sql.in(candidateTitles)}
        ORDER BY
          CASE WHEN o.space_id IS NOT NULL THEN 0 ELSE 1 END ASC,
          o.updated_at DESC,
          p.object_id ASC
      `;
      if (matches.length === 0) return blocks;
      const titleToPageId = new Map<string, string>();
      for (const row of matches) {
        const key = row.title.trim();
        if (key && !titleToPageId.has(key)) {
          titleToPageId.set(key, row.objectId);
        }
      }
      if (titleToPageId.size === 0) return blocks;
      return blocks.map((block) => resolveWikilinksInBlock(block, titleToPageId));
    },
  );

  const findPages = Effect.fn("SilanNotes.findPages")(function* (
    authorize: Authorize,
    input: SilanFindNotePagesInput,
  ) {
    const owner = yield* authorize;
    const decoded = decodeFind(input);
    if (Result.isFailure(decoded))
      return yield* new SilanNoteError({
        objectId: input.after ?? SilanWorkObjectId.make("notes"),
        reason: "invalidChange",
      });
    const { spaceId, query, after, limit = 16 } = decoded.success;
    const spaceFilter =
      spaceId === undefined
        ? sql``
        : spaceId === null
          ? sql`AND o.space_id IS NULL`
          : sql`AND o.space_id = ${spaceId}`;
    const trimmedQuery = query?.trim() ?? "";

    if (trimmedQuery.length === 0) {
      const rows = yield* sql<{
        readonly objectId: SilanWorkObjectId;
        readonly revision: SilanRevision;
        readonly title: string;
      }>`
        SELECT p.object_id AS objectId, o.revision, json_extract(p.page_json, '$.title') AS title
        FROM silan_note_pages p JOIN silan_work_objects o USING (environment_id, owner_scope, object_id)
        WHERE p.environment_id = ${owner.environmentId} AND p.owner_scope = ${owner.ownerScope}
          AND o.lifecycle = 'active'
          ${spaceFilter}
          AND p.object_id > ${after ?? ""}
        ORDER BY p.object_id LIMIT ${limit + 1}
      `.pipe(Effect.orDie);
      const pages = rows.slice(0, limit);
      return { pages, nextCursor: rows.length > limit ? pages.at(-1)!.objectId : null };
    }

    const titleRows = yield* sql<{
      readonly objectId: SilanWorkObjectId;
      readonly revision: SilanRevision;
      readonly title: string;
    }>`
      SELECT p.object_id AS objectId, o.revision, json_extract(p.page_json, '$.title') AS title
      FROM silan_note_pages p JOIN silan_work_objects o USING (environment_id, owner_scope, object_id)
      WHERE p.environment_id = ${owner.environmentId} AND p.owner_scope = ${owner.ownerScope}
        AND o.lifecycle = 'active'
        ${spaceFilter}
        AND instr(lower(json_extract(p.page_json, '$.title')), lower(${trimmedQuery})) > 0
      ORDER BY p.object_id ASC
      LIMIT ${FIND_NOTES_MATCH_CAP}
    `.pipe(Effect.orDie);

    const literal = silanFtsLiteralQuery(trimmedQuery);
    const bodyRows = literal
      ? yield* sql<{
          readonly objectId: SilanWorkObjectId;
          readonly revision: SilanRevision;
          readonly title: string;
          readonly blockId: SilanNoteBlockId;
          readonly plainText: string;
          readonly score: number;
        }>`
          WITH matched AS (
            SELECT
              p.object_id AS objectId,
              o.revision AS revision,
              json_extract(p.page_json, '$.title') AS title,
              s.block_id AS blockId,
              s.plain_text AS plainText,
              s.position AS position,
              bm25(silan_note_block_fts) AS score
            FROM silan_note_block_fts fts
            JOIN silan_note_block_search s ON s.position = fts.rowid
            JOIN silan_note_pages p
              ON p.environment_id = s.environment_id
             AND p.owner_scope = s.owner_scope
             AND p.object_id = s.object_id
            JOIN silan_work_objects o
              ON o.environment_id = p.environment_id
             AND o.owner_scope = p.owner_scope
             AND o.object_id = p.object_id
            WHERE silan_note_block_fts MATCH ${literal.match}
              AND fts.environment_id = ${owner.environmentId}
              AND fts.owner_scope = ${owner.ownerScope}
              AND o.lifecycle = 'active'
              ${spaceFilter}
          ),
          ranked AS (
            SELECT
              objectId,
              revision,
              title,
              blockId,
              plainText,
              score,
              ROW_NUMBER() OVER (
                PARTITION BY objectId
                ORDER BY score ASC, position ASC
              ) AS blockRank
            FROM matched
          )
          SELECT objectId, revision, title, blockId, plainText, score
          FROM ranked
          WHERE blockRank = 1
          ORDER BY score ASC, objectId ASC
          LIMIT ${FIND_NOTES_MATCH_CAP}
        `.pipe(Effect.orDie)
      : [];

    const bodyHitByObjectId = new Map(bodyRows.map((row) => [row.objectId, row]));
    const titleObjectIds = new Set(titleRows.map((row) => row.objectId));
    const combined: Array<SilanFindNotePagesResult["pages"][number]> = [
      ...titleRows.map((row) => {
        const bodyHit = bodyHitByObjectId.get(row.objectId);
        return bodyHit
          ? {
              objectId: row.objectId,
              revision: row.revision,
              title: row.title,
              match: {
                blockId: bodyHit.blockId,
                snippet: buildNoteSnippet(bodyHit.plainText, trimmedQuery),
              },
            }
          : { objectId: row.objectId, revision: row.revision, title: row.title };
      }),
      ...bodyRows
        .filter((row) => !titleObjectIds.has(row.objectId))
        .map((row) => ({
          objectId: row.objectId,
          revision: row.revision,
          title: row.title,
          match: {
            blockId: row.blockId,
            snippet: buildNoteSnippet(row.plainText, trimmedQuery),
          },
        })),
    ];

    const startIndex =
      after === undefined ? 0 : combined.findIndex((page) => page.objectId === after) + 1;
    const slice = after !== undefined && startIndex === 0 ? [] : combined.slice(startIndex);
    const pages = slice.slice(0, limit);
    return {
      pages,
      nextCursor: slice.length > limit ? pages.at(-1)!.objectId : null,
    };
  }, store.readSnapshot);

  const readBlocks = Effect.fn("SilanNotes.readBlocks")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
    blockIds?: ReadonlyArray<string>,
  ) {
    const rows = yield* (
      blockIds
        ? sql<{ json: string }>`
          WITH RECURSIVE selected(id) AS (
            SELECT block_id FROM silan_note_blocks WHERE ${target(owner, id)}
              AND block_json IS NOT NULL AND block_id IN ${sql.in(blockIds)}
            UNION
            SELECT block_id FROM silan_note_blocks JOIN selected ON parent_id = selected.id
            WHERE ${target(owner, id)} AND block_json IS NOT NULL
            LIMIT ${maxPageBlocks + 1}
          )
          SELECT block_json AS json FROM silan_note_blocks WHERE ${target(owner, id)}
            AND block_id IN (SELECT id FROM selected)
        `
        : sql<{ json: string }>`
          SELECT block_json AS json FROM silan_note_blocks WHERE ${target(owner, id)}
            AND block_json IS NOT NULL LIMIT ${maxPageBlocks + 1}
        `
    ).pipe(Effect.orDie);
    if (rows.length > maxPageBlocks)
      return yield* new SilanNoteError({ objectId: id, reason: "pageTooLarge" });
    const blocks = new Map(
      rows.map(({ json }) => {
        const block = decodeJson(json) as Block;
        return [block.id, block] as const;
      }),
    );
    if (blockIds?.some((blockId) => !blocks.has(blockId)))
      return yield* new SilanNoteError({ objectId: id, reason: "notFound" });
    return {
      by_id: Object.fromEntries(
        Array.from(blocks, ([blockId, block]) => [
          blockId,
          block.parent_id && !blocks.has(block.parent_id) ? { ...block, parent_id: null } : block,
        ]),
      ),
    };
  });

  const pinReference = Effect.fn("SilanNotes.pinReference")(
    function* (owner: SilanStore.SilanOwner, { objectId, blockIds }: SilanObjectRef) {
      const object = yield* objects.read(owner, objectId);
      if (object.lifecycle !== "active") return undefined;
      if (blockIds) {
        const rows = yield* sql`
        SELECT block_id FROM silan_note_blocks WHERE ${target(owner, objectId)}
          AND block_json IS NOT NULL AND block_id IN ${sql.in(blockIds)}
      `.pipe(Effect.orDie);
        if (rows.length !== blockIds.length) return undefined;
      }
      return object.revision;
    },
    Effect.catchTags({ SilanNoteError: () => Effect.undefined }),
  );

  const exportMarkdown = Effect.fn("SilanNotes.exportMarkdown")(function* (
    authorize: Authorize,
    input: SilanExportNoteMarkdownInput,
  ) {
    const owner = yield* authorize;
    const decoded = decodeExport(input);
    if (Result.isFailure(decoded))
      return yield* new SilanNoteError({ objectId: input.objectId, reason: "invalidCursor" });
    const { objectId, expectedRevision, cursor, limitBytes = 4096 } = decoded.success;
    const blockIds = decoded.success.blockIds ?? cursor?.blockIds;
    if (
      cursor &&
      (cursor.objectId !== objectId ||
        stableStringify(cursor.blockIds ?? []) !== stableStringify(blockIds ?? []))
    )
      return yield* new SilanNoteError({ objectId, reason: "invalidCursor" });
    const object = yield* objects.read(owner, objectId);
    if (expectedRevision) yield* checkRevision(objectId, expectedRevision, object.revision);
    if (cursor) yield* checkRevision(objectId, cursor.revision, object.revision);
    const page = {
      ...(yield* readPage(owner, objectId)),
      block_tree: yield* readBlocks(owner, objectId, blockIds),
    };
    const rendered = exportModelMarkdown(
      {
        state: pageState(page),
        author: { id: owner.principalId, name: owner.principalId, now: object.updatedAt },
        selectedPageId: objectId,
        canEdit: () => false,
        commit: () => {},
      },
      { page_id: objectId },
    );
    const losses = (rendered.losses ?? []).map((loss) => ({
      ...("block_id" in loss ? { blockId: loss.block_id } : {}),
      reason: loss.reason,
    }));
    const markers = losses.map(
      ({ blockId, reason }) => `[Notes export loss: ${reason}${blockId ? ` (${blockId})` : ""}]`,
    );
    const body = encoder.encode([rendered.markdown, ...markers].filter(Boolean).join("\n"));
    const blockTextCap = Math.min(maxExportBlockTextBytes, limitBytes);
    const allBlocks = Array.from(blocksInOrder(page.block_tree), (block) => {
      const rawText = inlinePlainText(block.content) || block.name || "";
      return {
        id: SilanNoteBlockId.make(block.id),
        kind: block.kind,
        text: utf8Prefix(rawText, blockTextCap),
      };
    });
    const offset = cursor?.offset ?? 0;
    const lossOffset = cursor?.lossOffset ?? 0;
    const blockOffset = cursor?.blockOffset ?? 0;
    if (
      offset > body.length ||
      lossOffset > losses.length ||
      blockOffset > allBlocks.length ||
      (body[offset]! & 0xc0) === 0x80
    )
      return yield* new SilanNoteError({ objectId, reason: "invalidCursor" });
    let end = Math.min(offset + limitBytes, body.length);
    while ((body[end]! & 0xc0) === 0x80) end--;
    const nextLoss = Math.min(lossOffset + lossLimit, losses.length);
    const pageBlocks: Array<(typeof allBlocks)[number]> = [];
    let nextBlock = blockOffset;
    let blockBytes = 2;
    while (nextBlock < allBlocks.length) {
      const entry = allBlocks[nextBlock]!;
      const entryBytes =
        encoder.encode(encodeJson(entry)).byteLength + (pageBlocks.length > 0 ? 1 : 0);
      if (pageBlocks.length > 0 && blockBytes + entryBytes > limitBytes) break;
      pageBlocks.push(entry);
      blockBytes += entryBytes;
      nextBlock += 1;
    }
    return {
      objectId,
      title: page.title,
      revision: object.revision,
      markdown: decoder.decode(body.subarray(offset, end)),
      blocks: pageBlocks,
      losses: losses.slice(lossOffset, nextLoss),
      nextCursor:
        end < body.length || nextLoss < losses.length || nextBlock < allBlocks.length
          ? {
              objectId,
              ...(blockIds ? { blockIds } : {}),
              revision: object.revision,
              offset: end,
              lossOffset: nextLoss,
              blockOffset: nextBlock,
            }
          : null,
    };
  }, store.readSnapshot);

  const list = Effect.fn("SilanNotes.list")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListNotesInput,
  ) {
    const owner = yield* store.resolveOwnerPrincipal(caller);
    const limit = input.limit ?? 16;
    const rows = yield* objects.list(
      owner,
      input.lifecycle ?? "active",
      input.after,
      limit + 1,
      input.spaceId,
    );
    const pageObjects = rows.slice(0, limit);
    if (pageObjects.length === 0) return { pages: [], nextCursor: null };
    const headers = yield* sql<{ id: SilanWorkObjectId; json: string }>`
      SELECT object_id AS id, page_json AS json FROM silan_note_pages
      WHERE ${scope(owner)} AND object_id IN ${sql.in(pageObjects.map((object) => object.id))}
    `.pipe(Effect.orDie);
    const byId = new Map(headers.map(({ id, json }) => [id, decodeJson(json) as StoredPage]));
    return {
      pages: pageObjects.map((object) => {
        const page = byId.get(object.id)!;
        return {
          ...object,
          title: page.title,
          fields: editableFields(page) as SilanNotePageFields,
        };
      }),
      nextCursor: rows.length > limit ? pageObjects.at(-1)!.id : null,
    };
  }, store.readSnapshot);

  const get = Effect.fn("SilanNotes.get")(function* (
    caller: SilanStore.SilanCaller,
    { objectId, limit = 16, sinceRevision, cursor }: SilanGetNoteInput,
  ) {
    const owner = yield* store.resolveOwnerPrincipal(caller);
    const object = yield* objects.read(owner, objectId);
    if (
      cursor &&
      (cursor.objectId !== objectId ||
        sinceRevision !== undefined ||
        cursor.after.revision > cursor.pageRevision ||
        cursor.after.revision <= (cursor.sinceRevision ?? 0))
    ) {
      return yield* new SilanNoteError({ objectId, reason: "invalidCursor" });
    }
    if (cursor) yield* checkRevision(objectId, cursor.pageRevision, object.revision);
    const since = cursor ? cursor.sinceRevision : (sinceRevision ?? null);
    if (since !== null && since > object.revision) {
      return yield* new SilanRevisionConflictError({
        objectId,
        expectedRevision: since,
        actualRevision: object.revision,
      });
    }
    const page = yield* readPage(owner, objectId);
    const rows = yield* sql<BlockRow>`
      SELECT b.block_id AS id, b.revision, b.block_json AS json, b.created_actor AS createdActor,
        b.updated_actor AS updatedActor, a.bot_id AS botAuthorId
      FROM silan_note_blocks b
      LEFT JOIN silan_note_block_authors a
        ON a.environment_id = b.environment_id
        AND a.owner_scope = b.owner_scope
        AND a.object_id = b.object_id
        AND a.block_id = b.block_id
      WHERE b.environment_id = ${owner.environmentId} AND b.owner_scope = ${owner.ownerScope}
        AND b.object_id = ${objectId}
        AND (b.revision, b.block_id) > (${cursor?.after.revision ?? since ?? 0}, ${cursor?.after.id ?? "\uffff"})
        ${since === null ? sql`AND b.block_json IS NOT NULL` : sql``}
      ORDER BY b.revision, b.block_id LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const blocks = rows.slice(0, limit).map((row) => blocksFromRow(owner, row));
    const last = blocks.at(-1);
    return {
      page: { ...object, title: page.title, fields: editableFields(page) as SilanNotePageFields },
      blocks,
      sinceRevision: since,
      nextCursor:
        last && rows.length > limit
          ? {
              objectId,
              pageRevision: object.revision,
              sinceRevision: since,
              after: { id: last.id, revision: last.revision },
            }
          : null,
    };
  }, store.readSnapshot);

  const listBacklinks = Effect.fn("SilanNotes.listBacklinks")(function* (
    caller: SilanStore.SilanCaller,
    { objectId, limit = 32 }: SilanListNoteBacklinksInput,
  ) {
    const owner = yield* store.resolveOwnerPrincipal(caller);
    const targetObject = yield* objects.read(owner, objectId);
    const targetSpaceId = targetObject.spaceId ?? null;
    const spaceIsolation =
      targetSpaceId === null
        ? sql`AND src_obj.space_id IS NULL`
        : sql`AND (src_obj.space_id = ${targetSpaceId} OR src_obj.space_id IS NULL)`;
    const rows = yield* sql<{
      readonly sourceObjectId: SilanWorkObjectId;
      readonly sourceTitle: string;
      readonly sourceSpaceId: SilanSpaceId | null;
      readonly sourceBlockId: SilanNoteBlockId;
      readonly excerpt: string;
      readonly updatedAt: string;
    }>`
      SELECT
        l.source_object_id AS sourceObjectId,
        COALESCE(json_extract(src_page.page_json, '$.title'), '') AS sourceTitle,
        src_obj.space_id AS sourceSpaceId,
        l.source_block_id AS sourceBlockId,
        l.excerpt AS excerpt,
        src_obj.updated_at AS updatedAt
      FROM silan_note_links l
      JOIN silan_work_objects src_obj
        ON src_obj.environment_id = l.environment_id
       AND src_obj.owner_scope = l.owner_scope
       AND src_obj.object_id = l.source_object_id
      JOIN silan_note_pages src_page
        ON src_page.environment_id = l.environment_id
       AND src_page.owner_scope = l.owner_scope
       AND src_page.object_id = l.source_object_id
      WHERE l.environment_id = ${owner.environmentId}
        AND l.owner_scope = ${owner.ownerScope}
        AND l.target_object_id = ${objectId}
        AND l.source_object_id <> ${objectId}
        AND src_obj.lifecycle = 'active'
        ${spaceIsolation}
      ORDER BY
        CASE WHEN src_obj.space_id IS NOT NULL THEN 0 ELSE 1 END ASC,
        src_obj.updated_at DESC,
        l.source_object_id ASC,
        l.source_block_id ASC
      LIMIT ${limit}
    `.pipe(Effect.orDie);
    return {
      backlinks: rows.map((row) => ({
        sourceObjectId: row.sourceObjectId,
        sourceTitle: row.sourceTitle,
        sourceSpaceId: row.sourceSpaceId,
        sourceBlockId: row.sourceBlockId,
        excerpt: row.excerpt,
        updatedAt: row.updatedAt,
      })),
    };
  }, store.readSnapshot);

  const listHistory = Effect.fn("SilanNotes.listHistory")(function* (
    caller: SilanStore.SilanCaller,
    { objectId, before, limit = 16 }: SilanListNoteHistoryInput,
  ) {
    const owner = yield* store.resolveOwnerPrincipal(caller);
    yield* objects.read(owner, objectId);
    const rows = yield* sql<{ json: string }>`
      SELECT entry_json AS json FROM silan_note_history WHERE ${target(owner, objectId)}
        ${before === undefined ? sql`` : sql`AND revision < ${before}`}
      ORDER BY revision DESC LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const entries = rows
      .slice(0, limit)
      .map((row) => decodeJson(row.json) as SilanNoteHistoryEntry);
    return { entries, nextCursor: rows.length > limit ? entries.at(-1)!.revision : null };
  }, store.readSnapshot);

  const getHistory = Effect.fn("SilanNotes.getHistory")(function* (
    caller: SilanStore.SilanCaller,
    { objectId, revision, afterPart, limit = 4 }: SilanGetNoteHistoryInput,
  ) {
    const owner = yield* store.resolveOwnerPrincipal(caller);
    yield* objects.read(owner, objectId);
    const [record] = yield* sql<{ json: string }>`
      SELECT entry_json AS json FROM silan_note_history
      WHERE ${target(owner, objectId)} AND revision = ${revision}
    `.pipe(Effect.orDie);
    if (!record) return yield* new SilanNoteError({ objectId, reason: "notFound" });
    const rows = yield* sql<{ part: number; json: string }>`
      SELECT part, part_json AS json FROM silan_note_history_parts
      WHERE ${target(owner, objectId)} AND revision = ${revision} AND part > ${afterPart ?? -1}
      ORDER BY part LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const slice = rows.slice(0, limit);
    return {
      entry: decodeJson(record.json) as SilanNoteHistoryEntry,
      parts: slice.map((row) => ({ ...(decodeJson(row.json) as HistoryPart), page: objectId })),
      nextCursor: rows.length > limit ? slice.at(-1)!.part : null,
    };
  }, store.readSnapshot);

  const writeHistory = Effect.fn("SilanNotes.writeHistory")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
    version: ReturnType<typeof pageVersion>,
    entry: Omit<SilanNoteHistoryEntry, "partCount">,
  ) {
    const parts = historyParts(version);
    if (!Arr.isArrayNonEmpty(parts))
      return yield* Effect.die(new Error("Empty Silan note history."));
    const { environmentId, ownerScope } = owner;
    yield* sql`
      INSERT INTO silan_note_history (environment_id, owner_scope, object_id, revision, entry_json)
      VALUES (${environmentId}, ${ownerScope}, ${id}, ${entry.revision},
        ${encodeJson({ ...entry, partCount: parts.length })})
    `;
    yield* sql`
      INSERT INTO silan_note_history_parts ${sql.insert(
        Arr.map(parts, ({ value }) => ({
          environment_id: environmentId,
          owner_scope: ownerScope,
          object_id: id,
          revision: entry.revision,
          part: value.part,
          part_json: encodeJson(value),
        })),
      )}
    `;
  });

  const writeBlocks = Effect.fn("SilanNotes.writeBlocks")(function* (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
    revision: SilanRevision,
    actor: SilanNoteActor,
    page: NotePage,
    removedBlockIds: ReadonlyArray<string>,
    now: string,
    botAuthor?: SilanNoteBotAuthor,
  ) {
    const blocks = Object.values(page.block_tree.by_id);
    if (Arr.isArrayNonEmpty(blocks)) {
      yield* sql`
        INSERT INTO silan_note_blocks ${sql.insert(
          Arr.map(blocks, (block) => ({
            environment_id: owner.environmentId,
            owner_scope: owner.ownerScope,
            object_id: id,
            block_id: block.id,
            revision,
            parent_id: block.parent_id,
            block_json: encodeJson(block),
            created_actor: actor,
            updated_actor: actor,
          })),
        )}
        ON CONFLICT (environment_id, owner_scope, object_id, block_id) DO UPDATE
        SET revision = excluded.revision, parent_id = excluded.parent_id,
          block_json = excluded.block_json, updated_actor = excluded.updated_actor
      `;

      // Walk only ancestors of changed blocks. UNION terminates a cycle without walking the full body.
      const aimed = blocks.map((block) => block.id);
      const [invalid] = yield* sql`
        WITH RECURSIVE ancestors(origin, id, parent) AS (
          SELECT block_id, block_id, parent_id FROM silan_note_blocks
          WHERE ${target(owner, id)} AND block_id IN ${sql.in(aimed)}
          UNION
          SELECT a.origin, b.block_id, b.parent_id FROM ancestors a
          JOIN silan_note_blocks b ON b.block_id = a.parent
          WHERE b.environment_id = ${owner.environmentId} AND b.owner_scope = ${owner.ownerScope}
            AND b.object_id = ${id} AND b.block_json IS NOT NULL
        )
        SELECT origin FROM ancestors GROUP BY origin HAVING COUNT(*) FILTER (WHERE parent IS NULL) = 0
        LIMIT 1
      `;
      if (invalid) return yield* new SilanNoteError({ objectId: id, reason: "invalidChange" });

      if (botAuthor !== undefined) {
        yield* sql`
          INSERT INTO silan_note_block_authors ${sql.insert(
            Arr.map(blocks, (block) => ({
              environment_id: owner.environmentId,
              owner_scope: owner.ownerScope,
              object_id: id,
              block_id: block.id,
              bot_id: botAuthor.botId,
              revision,
              source_thread_id: botAuthor.sourceThreadId ?? null,
              updated_at: now,
            })),
          )}
          ON CONFLICT (environment_id, owner_scope, object_id, block_id) DO UPDATE
          SET bot_id = excluded.bot_id, revision = excluded.revision,
            source_thread_id = excluded.source_thread_id, updated_at = excluded.updated_at
        `;
      }
    }
    if (removedBlockIds.length) {
      const removed = yield* sql`
        UPDATE silan_note_blocks SET revision = ${revision}, parent_id = NULL,
          block_json = NULL, updated_actor = ${actor}
        WHERE ${target(owner, id)} AND block_json IS NOT NULL AND block_id IN ${sql.in(removedBlockIds)}
        RETURNING block_id
      `;
      const [orphan] = yield* sql`
        SELECT 1 FROM silan_note_blocks
        WHERE ${target(owner, id)} AND block_json IS NOT NULL AND parent_id IN ${sql.in(removedBlockIds)}
        LIMIT 1
      `;
      if (removed.length !== removedBlockIds.length || orphan) {
        return yield* new SilanNoteError({ objectId: id, reason: "invalidChange" });
      }
    }
    if (actor === "client") {
      const clearedIds = [...blocks.map((block) => block.id), ...removedBlockIds];
      if (clearedIds.length > 0) {
        yield* sql`
          DELETE FROM silan_note_block_authors
          WHERE ${target(owner, id)} AND block_id IN ${sql.in(clearedIds)}
        `;
      }
    } else if (botAuthor === undefined && blocks.length > 0) {
      // Silan herself rewrote these blocks, replacing any prior Bot attribution.
      yield* sql`
        DELETE FROM silan_note_block_authors
        WHERE ${target(owner, id)} AND block_id IN ${sql.in(blocks.map((block) => block.id))}
      `;
    }
  });

  const mutateObject = Effect.fn("SilanNotes.mutateObject")(function* (
    owner: SilanStore.SilanOwner,
    change: SilanNoteMutation,
    actor: SilanNoteActor,
    now: string,
    botAuthor?: SilanNoteBotAuthor,
  ): Effect.fn.Return<Change, SilanNoteMutationError | SqlError.SqlError> {
    const { objectId: id, action } = change;
    const invalid = new SilanNoteError({ objectId: id, reason: "invalidChange" });
    const readOnlyError = new SilanNoteError({ objectId: id, reason: "readOnly" });
    const author: Author = {
      id: owner.principalId,
      name: actor === "silan" ? "Silan" : owner.principalId,
      now,
    };
    const changes = "blocks" in change ? (change.blocks ?? []) : [];
    if (new Set(changes.map(blockId)).size !== changes.length) return yield* invalid;
    const removedBlockIds = changes.flatMap((block) =>
      block.action === "delete" ? [block.blockId] : [],
    );
    const puts = changes.flatMap((block): BlockMutation[] => {
      if (block.action !== "put") return [];
      const { id } = block.block;
      const normalized = normalizeBlockTree({ by_id: { [id]: block.block } }).by_id[id]!;
      return [{ action: "put", block: normalized }];
    });
    let page: NotePage;
    let revision: SilanRevision;
    let lifecycle: SilanWorkObject["lifecycle"] = "active";
    let shouldPropagateSpace: { readonly spaceId: SilanSpaceId | null } | undefined;
    let titleChanged = false;

    if (action === "create") {
      if (removedBlockIds.length) return yield* invalid;
      const parentId = change.fields?.parent_id ?? null;
      let effectiveSpaceId: SilanSpaceId | null;
      if (parentId !== null) {
        effectiveSpaceId = yield* resolveParentSpace(
          owner,
          id,
          SilanWorkObjectId.make(parentId),
          change.spaceId,
        );
      } else {
        effectiveSpaceId = change.spaceId ?? null;
        yield* ensureValidSpace(owner, id, effectiveSpaceId);
      }
      revision = (yield* objects.create(owner, id, actor, now, effectiveSpaceId)).revision;
      const initial = newPage(
        id,
        "document",
        null,
        { now, author: author.name },
        `block_${id}_root`,
      );
      page = {
        ...initial,
        title: change.title,
        ...(puts.length ? { block_tree: { by_id: {} } } : {}),
      };
    } else {
      const current = yield* objects.read(owner, id);
      yield* checkRevision(id, change.expectedRevision, current.revision);
      if (action === "setReadOnly" ? actor !== "client" : current.readOnly)
        return yield* readOnlyError;
      if (action === "permanentlyDelete") {
        if (actor !== "client") return yield* readOnlyError;
        revision = yield* objects.revise(current, "deleted", current.readOnly, actor, now);
        yield* dropPageSearchIndex(owner, id);
        yield* dropPageLinks(owner, id);
        yield* sql`DELETE FROM silan_note_pages WHERE ${target(owner, id)}`;
        yield* noteFiles.dropPageReferences(owner, id);
        return { objectId: id, revision, lifecycle: null };
      }
      if (
        action === "edit" &&
        (current.lifecycle !== "active" ||
          (change.title === undefined &&
            change.spaceId === undefined &&
            !Object.keys(change.fields ?? {}).length &&
            !changes.length))
      ) {
        return yield* invalid;
      }
      lifecycle =
        action === "archive"
          ? "archived"
          : action === "trash"
            ? "trashed"
            : action === "restore"
              ? "active"
              : current.lifecycle;
      if (
        (action === "archive" || action === "trash" || action === "restore") &&
        lifecycle === current.lifecycle
      ) {
        return yield* invalid;
      }
      const storedPage = yield* readPage(owner, id);
      titleChanged =
        action === "edit" && change.title !== undefined && change.title !== storedPage.title;
      const currentSpaceId = current.spaceId ?? null;
      let nextSpaceId = currentSpaceId;
      if (action === "edit") {
        const previousParentId = storedPage.parent_id ?? null;
        const nextParentId =
          change.fields?.parent_id === undefined ? previousParentId : change.fields.parent_id;
        if (nextParentId !== null) {
          nextSpaceId = yield* resolveParentSpace(
            owner,
            id,
            SilanWorkObjectId.make(nextParentId),
            change.spaceId,
          );
        } else if (change.spaceId !== undefined) {
          nextSpaceId = change.spaceId;
          yield* ensureValidSpace(owner, id, nextSpaceId);
        }
        if (nextSpaceId !== currentSpaceId) {
          shouldPropagateSpace = { spaceId: nextSpaceId };
        }
      }
      const readOnly = action === "setReadOnly" ? change.readOnly : current.readOnly;
      revision = yield* objects.revise(current, lifecycle, readOnly, actor, now, nextSpaceId);
      page = { ...storedPage, block_tree: { by_id: {} } };
    }
    const state = pageState(page);
    const updated = applyMutations(state, [
      ...pagePatchWrites(
        state,
        id,
        action === "create" || action === "edit"
          ? {
              ...editablePatch(change.fields),
              ...(action === "edit" && change.title !== undefined ? { title: change.title } : {}),
            }
          : {},
        author,
      ),
      ...blockWrites(id, puts, author),
    ]).pages[id]!;
    const version = {
      ...pageVersion(
        { ...updated, updated_at: now, updated_by: author.name },
        author,
        action,
        action === "restore",
      ),
      delta: true as const,
      ...(actor === "silan" ? { by_agent: true } : {}),
    };
    if (!Object.values(updated.block_tree.by_id).every(validBlock)) return yield* invalid;
    const { block_tree: _blocks, ...header } = version.snapshot;
    if (decodePageFields(editableFields(header))._tag === "None") return yield* invalid;
    yield* sql`
      INSERT INTO silan_note_pages (environment_id, owner_scope, object_id, page_json)
      VALUES (${owner.environmentId}, ${owner.ownerScope}, ${id}, ${encodeJson(header)})
      ON CONFLICT (environment_id, owner_scope, object_id) DO UPDATE SET page_json = excluded.page_json
    `;
    if (shouldPropagateSpace !== undefined) {
      yield* propagateDescendantSpace(owner, id, shouldPropagateSpace.spaceId, now);
    }
    yield* writeBlocks(
      owner,
      id,
      revision,
      actor,
      version.snapshot,
      removedBlockIds,
      now,
      botAuthor,
    );
    if (action === "archive" || action === "trash") {
      yield* dropPageSearchIndex(owner, id);
      yield* dropPageLinks(owner, id);
    } else if (action === "restore") {
      yield* rebuildPageSearchIndex(owner, id);
      yield* rebuildPageLinks(owner, id);
    } else if (lifecycle === "active") {
      const updatedBlocks = Object.values(version.snapshot.block_tree.by_id);
      yield* syncBlocksSearchIndex(owner, id, updatedBlocks, removedBlockIds);
      yield* syncBlocksLinks(owner, id, updatedBlocks, removedBlockIds);
    }
    if (titleChanged) {
      yield* refreshIncomingLinkExcerpts(owner, id);
    }
    // These versions contain changed blocks only. The history entry records deletions alongside them.
    yield* writeHistory(owner, id, version, {
      revision,
      action,
      author: { principalId: owner.principalId, actor },
      createdAt: now,
      removedBlockIds,
    });
    yield* noteFiles.syncPageReferences(
      owner,
      id,
      header,
      Object.values(version.snapshot.block_tree.by_id),
      removedBlockIds,
      now,
    );
    return { objectId: id, revision, lifecycle };
  });

  const mutate = Effect.fn("SilanNotes.mutate")(function* (
    authorize: Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>,
    input: SilanMutateNotesInput,
    actor: SilanNoteActor,
  ) {
    const [first] = input.mutations;
    if (
      !validMutation(input) ||
      new Set(input.mutations.map(({ objectId }) => objectId)).size !== input.mutations.length
    ) {
      return yield* new SilanNoteError({ objectId: first.objectId, reason: "invalidChange" });
    }
    return yield* commitNotes(
      authorize,
      {
        commandId: input.commandId,
        objectId: first.objectId,
        fingerprint: [stableStringify(input.mutations)],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const changes = yield* Effect.forEach(input.mutations, (change) =>
            mutateObject(owner, change, actor, now),
          );
          const scopeContextEpoch = yield* changes.some(({ lifecycle }) => lifecycle === null)
            ? store.advanceEpoch(owner, now)
            : store.readEpoch(owner);
          return { changes, scopeContextEpoch };
        }),
    );
  });

  const createPage = Effect.fn("SilanNotes.createPage")(function* (
    authorize: Authorize,
    input: SilanCreateNotePageInput,
    actor: SilanNoteActor,
  ) {
    const decoded = decodeCreatePage(input);
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    }
    const { commandId, objectId, spaceId, title } = decoded.success;
    return yield* commitNotes(
      authorize,
      {
        commandId,
        objectId,
        fingerprint: [
          "createPage",
          objectId,
          title,
          ...(spaceId === undefined ? [] : [["space", spaceId]]),
        ],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const change = yield* mutateObject(
            owner,
            {
              action: "create",
              objectId,
              title,
              ...(spaceId === undefined ? {} : { spaceId }),
            },
            actor,
            now,
          );
          return { changes: [change], scopeContextEpoch: yield* store.readEpoch(owner) };
        }),
    );
  });

  const append = Effect.fn("SilanNotes.append")(function* (
    authorize: Authorize,
    input: SilanCreateNoteBlockInput | SilanImportNoteMarkdownInput,
    actor: SilanNoteActor,
    botAuthor?: SilanNoteBotAuthor,
  ) {
    const decoded = "markdown" in input ? decodeImport(input) : decodeCreateBlock(input);
    const invalid = new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    if (decoded._tag === "Failure") {
      yield* authorize;
      return yield* invalid;
    }
    const { commandId, objectId, expectedRevision, ...payload } = decoded.success;
    return yield* commitNotes(
      authorize,
      {
        commandId,
        objectId,
        fingerprint: [
          "append",
          objectId,
          expectedRevision,
          stableStringify(payload),
          botAuthor?.botId ?? null,
        ],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const current = yield* objects.read(owner, objectId);
          yield* checkRevision(objectId, expectedRevision, current.revision);
          if (current.readOnly) return yield* new SilanNoteError({ objectId, reason: "readOnly" });
          if (current.lifecycle !== "active") return yield* invalid;
          const page = {
            ...(yield* readPage(owner, objectId)),
            block_tree: yield* readBlocks(owner, objectId),
          };
          const state = pageState(page);
          const writes: Parameters<Model["commit"]>[0] = [];
          const model: Model = {
            state,
            selectedPageId: objectId,
            author: {
              id: owner.principalId,
              name: actor === "silan" ? "Silan" : owner.principalId,
              now,
            },
            canEdit: (id) => id === objectId,
            commit: (mutations) => {
              writes.push(...mutations);
            },
          };
          const result = yield* Effect.try({
            try: () =>
              "markdown" in payload
                ? importModelMarkdown(
                    model,
                    { page_id: objectId, markdown: payload.markdown },
                    { preserveBlank: true },
                  )
                : createModelBlock(model, {
                    page_id: objectId,
                    text: payload.text,
                    ...(payload.kind === undefined ? {} : { kind: payload.kind }),
                    ...(payload.parentBlockId === undefined
                      ? {}
                      : { parent_block_id: payload.parentBlockId }),
                    ...(payload.afterBlockId === undefined
                      ? {}
                      : { after_id: payload.afterBlockId }),
                  }),
            catch: () => invalid,
          });
          const roots = new Set("block_id" in result ? [result.block_id] : result.block_ids);
          const additions = writes.flatMap((write) => {
            if (
              write.type !== "set" ||
              write.path.length !== 5 ||
              write.path[0] !== "pages" ||
              write.path[1] !== objectId ||
              write.path[2] !== "block_tree" ||
              write.path[3] !== "by_id"
            )
              return [];
            return [write.value];
          });
          if (
            additions.length === 0 ||
            additions.length > maxImportBlocks ||
            Object.keys(page.block_tree.by_id).length + additions.length > maxPageBlocks ||
            !additions.every(validBlock) ||
            additions.some(({ id }) => Object.hasOwn(page.block_tree.by_id, id)) ||
            !Array.from(roots).every((root) => additions.some(({ id }) => id === root))
          )
            return yield* invalid;
          const ids = additions.map(({ id }) => id);
          if (new Set(ids).size !== ids.length) return yield* invalid;
          const [existing] = yield* sql`
          SELECT block_id FROM silan_note_blocks WHERE ${target(owner, objectId)}
            AND block_id IN ${sql.in(ids)} LIMIT 1
        `;
          if (existing) return yield* invalid;
          const resolvedAdditions = yield* resolveAgentWikilinksInBlocks(
            owner,
            current.spaceId ?? null,
            additions as unknown as ReadonlyArray<Block>,
          );
          if (!resolvedAdditions.every(validBlock)) return yield* invalid;
          const change = yield* mutateObject(
            owner,
            {
              action: "edit",
              objectId,
              expectedRevision,
              blocks: resolvedAdditions.map((block) => ({ action: "put" as const, block })),
            },
            actor,
            now,
            botAuthor,
          );
          return {
            changes: [change],
            createdBlockIds: ids,
            scopeContextEpoch: yield* store.readEpoch(owner),
          };
        }),
    );
  });

  const createBlock = Effect.fn("SilanNotes.createBlock")(
    (
      authorize: Authorize,
      input: SilanCreateNoteBlockInput,
      actor: SilanNoteActor,
      botAuthor?: SilanNoteBotAuthor,
    ) => append(authorize, input, actor, botAuthor),
  );
  const importMarkdown = Effect.fn("SilanNotes.importMarkdown")(
    (
      authorize: Authorize,
      input: SilanImportNoteMarkdownInput,
      actor: SilanNoteActor,
      botAuthor?: SilanNoteBotAuthor,
    ) => append(authorize, input, actor, botAuthor),
  );

  const updatePage = Effect.fn("SilanNotes.updatePage")(function* (
    authorize: Authorize,
    input: SilanUpdateNotePageInput,
    actor: SilanNoteActor,
  ) {
    const decoded = decodeUpdatePage(input);
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    }
    const { commandId, objectId, expectedRevision, ...payload } = decoded.success;
    return yield* commitNotes(
      authorize,
      {
        commandId,
        objectId,
        fingerprint: ["updatePage", objectId, expectedRevision, stableStringify(payload)],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const fields: SilanNotePageFields = {
            ...(payload.icon === undefined ? {} : { icon: payload.icon }),
            ...(payload.favorite === undefined ? {} : { favorite: payload.favorite }),
          };
          const change = yield* mutateObject(
            owner,
            {
              action: "edit",
              objectId,
              expectedRevision,
              ...(payload.title === undefined ? {} : { title: payload.title }),
              ...(Object.keys(fields).length ? { fields } : {}),
            },
            actor,
            now,
          );
          return { changes: [change], scopeContextEpoch: yield* store.readEpoch(owner) };
        }),
    );
  });

  const movePage = Effect.fn("SilanNotes.movePage")(function* (
    authorize: Authorize,
    input: SilanMoveNotePageInput,
    actor: SilanNoteActor,
  ) {
    const decoded = decodeMovePage(input);
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    }
    const { commandId, objectId, expectedRevision, ...payload } = decoded.success;
    return yield* commitNotes(
      authorize,
      {
        commandId,
        objectId,
        fingerprint: ["movePage", objectId, expectedRevision, stableStringify(payload)],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const change = yield* mutateObject(
            owner,
            {
              action: "edit",
              objectId,
              expectedRevision,
              fields: {
                parent_id: payload.parentId,
                ...(payload.rowOrder === undefined ? {} : { row_order: payload.rowOrder }),
              },
            },
            actor,
            now,
          );
          return { changes: [change], scopeContextEpoch: yield* store.readEpoch(owner) };
        }),
    );
  });

  const setPageLifecycle = Effect.fn("SilanNotes.setPageLifecycle")(function* (
    authorize: Authorize,
    input: SilanSetNotePageLifecycleInput,
    actor: SilanNoteActor,
  ) {
    const decoded = decodeSetLifecycle(input);
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    }
    const { commandId, objectId, expectedRevision, lifecycle } = decoded.success;
    return yield* commitNotes(
      authorize,
      {
        commandId,
        objectId,
        fingerprint: ["setPageLifecycle", objectId, expectedRevision, lifecycle],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const change = yield* mutateObject(
            owner,
            {
              action:
                lifecycle === "archived"
                  ? "archive"
                  : lifecycle === "trashed"
                    ? "trash"
                    : "restore",
              objectId,
              expectedRevision,
            },
            actor,
            now,
          );
          const scopeContextEpoch = yield* store.readEpoch(owner);
          return { changes: [change], scopeContextEpoch };
        }),
    );
  });

  const commitBlockEdit = (
    authorize: Authorize,
    input: { commandId: CommandId; objectId: SilanWorkObjectId; expectedRevision: SilanRevision },
    actor: SilanNoteActor,
    botAuthor: SilanNoteBotAuthor | undefined,
    op: "updateBlocks" | "deleteBlocks" | "moveBlocks",
    payload: unknown,
    run: (model: Model) => void,
  ) =>
    commitNotes(
      authorize,
      {
        commandId: input.commandId,
        objectId: input.objectId,
        fingerprint: [
          op,
          input.objectId,
          input.expectedRevision,
          stableStringify(payload),
          botAuthor?.botId ?? null,
        ],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const invalid = new SilanNoteError({
            objectId: input.objectId,
            reason: "invalidChange",
          });
          const current = yield* objects.read(owner, input.objectId);
          yield* checkRevision(input.objectId, input.expectedRevision, current.revision);
          if (current.readOnly)
            return yield* new SilanNoteError({ objectId: input.objectId, reason: "readOnly" });
          if (current.lifecycle !== "active") return yield* invalid;
          const page = {
            ...(yield* readPage(owner, input.objectId)),
            block_tree: yield* readBlocks(owner, input.objectId),
          };
          const state = pageState(page);
          const writes: Parameters<Model["commit"]>[0] = [];
          const model: Model = {
            state,
            selectedPageId: input.objectId,
            author: {
              id: owner.principalId,
              name: actor === "silan" ? "Silan" : owner.principalId,
              now,
            },
            canEdit: (id) => id === input.objectId,
            commit: (mutations) => {
              writes.push(...mutations);
            },
          };
          yield* Effect.try({ try: () => run(model), catch: () => invalid });
          const puts: unknown[] = [];
          const deletes: Array<SilanNoteBlockId> = [];
          for (const write of writes) {
            if (
              write.path.length === 5 &&
              write.path[0] === "pages" &&
              write.path[1] === input.objectId &&
              write.path[2] === "block_tree" &&
              write.path[3] === "by_id"
            ) {
              if (write.type === "set") puts.push(write.value);
              else deletes.push(SilanNoteBlockId.make(write.path[4]!));
              continue;
            }
            // Page stamps are written by mutateObject itself.
            if (
              write.type === "set" &&
              write.path.length === 3 &&
              write.path[0] === "pages" &&
              write.path[1] === input.objectId &&
              (write.path[2] === "updated_at" || write.path[2] === "updated_by")
            )
              continue;
            return yield* invalid;
          }
          if (
            (!puts.length && !deletes.length) ||
            puts.length + deletes.length > 32 ||
            !puts.every(validBlock)
          )
            return yield* invalid;
          const createdBlockIds = puts
            .filter((block) => !Object.hasOwn(page.block_tree.by_id, block.id))
            .map((block) => block.id);
          const resolvedPuts =
            op === "updateBlocks" && puts.length > 0
              ? yield* resolveAgentWikilinksInBlocks(
                  owner,
                  current.spaceId ?? null,
                  puts as unknown as ReadonlyArray<Block>,
                )
              : puts;
          if (!resolvedPuts.every(validBlock)) return yield* invalid;
          const change = yield* mutateObject(
            owner,
            {
              action: "edit",
              objectId: input.objectId,
              expectedRevision: input.expectedRevision,
              blocks: [
                ...resolvedPuts.map((block) => ({ action: "put" as const, block })),
                ...deletes.map((blockId) => ({ action: "delete" as const, blockId })),
              ],
            },
            actor,
            now,
            botAuthor,
          );
          return {
            changes: [change],
            ...(createdBlockIds.length ? { createdBlockIds } : {}),
            scopeContextEpoch: yield* store.readEpoch(owner),
          };
        }),
    );

  const updateBlocks = Effect.fn("SilanNotes.updateBlocks")(function* (
    authorize: Authorize,
    input: SilanUpdateNoteBlocksInput,
    actor: SilanNoteActor,
    botAuthor?: SilanNoteBotAuthor,
  ) {
    const decoded = decodeUpdateBlocks(input);
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    }
    const { commandId, objectId, expectedRevision, blocks } = decoded.success;
    return yield* commitBlockEdit(
      authorize,
      { commandId, objectId, expectedRevision },
      actor,
      botAuthor,
      "updateBlocks",
      blocks,
      (model) => {
        updateModelBlocks(model, {
          page_id: objectId,
          blocks: blocks.map(({ blockId, ...patch }) => ({ block_id: blockId, ...patch })),
        });
      },
    );
  });

  const deleteBlocks = Effect.fn("SilanNotes.deleteBlocks")(function* (
    authorize: Authorize,
    input: SilanDeleteNoteBlocksInput,
    actor: SilanNoteActor,
    botAuthor?: SilanNoteBotAuthor,
  ) {
    const decoded = decodeDeleteBlocks(input);
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    }
    const { commandId, objectId, expectedRevision, blockIds } = decoded.success;
    return yield* commitBlockEdit(
      authorize,
      { commandId, objectId, expectedRevision },
      actor,
      botAuthor,
      "deleteBlocks",
      blockIds,
      (model) => {
        deleteModelBlocks(model, { page_id: objectId, block_ids: blockIds });
      },
    );
  });

  const moveBlocks = Effect.fn("SilanNotes.moveBlocks")(function* (
    authorize: Authorize,
    input: SilanMoveNoteBlocksInput,
    actor: SilanNoteActor,
    botAuthor?: SilanNoteBotAuthor,
  ) {
    const decoded = decodeMoveBlocks(input);
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    }
    const {
      commandId,
      objectId,
      expectedRevision,
      blockIds,
      parentBlockId,
      beforeBlockId,
      afterBlockId,
    } = decoded.success;
    return yield* commitBlockEdit(
      authorize,
      { commandId, objectId, expectedRevision },
      actor,
      botAuthor,
      "moveBlocks",
      { blockIds, parentBlockId, beforeBlockId, afterBlockId },
      (model) => {
        moveModelBlocks(model, {
          page_id: objectId,
          block_ids: blockIds,
          ...(parentBlockId === undefined ? {} : { parent_block_id: parentBlockId }),
          ...(beforeBlockId === undefined ? {} : { before_id: beforeBlockId }),
          ...(afterBlockId === undefined ? {} : { after_id: afterBlockId }),
        });
      },
    );
  });

  return SilanNotes.of({
    list,
    get,
    listBacklinks,
    listHistory,
    getHistory,
    mutate,
    findPages,
    exportMarkdown,
    pinReference,
    readObject: objects.read,
    createPage,
    createBlock,
    importMarkdown,
    updatePage,
    movePage,
    setPageLifecycle,
    updateBlocks,
    deleteBlocks,
    moveBlocks,
  });
});

export const layer = Layer.effect(SilanNotes, make);
