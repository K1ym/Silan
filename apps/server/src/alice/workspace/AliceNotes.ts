import { type AliceRevision, AliceWorkObjectId } from "@t3tools/contracts/alice/domain";
import {
  AliceCreateNoteBlockInput,
  AliceCreateNotePageInput,
  AliceExportNoteMarkdownInput,
  type AliceExportNoteMarkdownResult,
  AliceFindNotePagesInput,
  type AliceFindNotePagesResult,
  AliceImportNoteMarkdownInput,
  type AliceObjectRef,
  type AliceGetNoteHistoryInput,
  type AliceGetNoteHistoryResult,
  type AliceGetNoteInput,
  type AliceGetNoteResult,
  type AliceListNoteHistoryInput,
  type AliceListNoteHistoryResult,
  type AliceListNotesInput,
  type AliceListNotesResult,
  AliceMutateNotesInput,
  type AliceMutateNotesResult,
  type AliceNoteActor,
  type AliceNoteBlock,
  AliceNoteBlockData,
  AliceNotePageFields,
  AliceNoteError,
  type AliceNoteHistoryEntry,
  type AliceNoteMutation,
  type AliceNoteMutationError,
  type AliceNoteReadError,
  type AliceWorkObject,
} from "@t3tools/contracts/alice/notes";
import {
  type AliceAccessDeniedError,
  AliceRevisionConflictError,
} from "@t3tools/contracts/alice/protocol";
import { newPage, normalizeBlockTree } from "@t3tools/notes/core/block-tree";
import type { Block, BlockMutation, HistoryPart, NotePage } from "@t3tools/notes/core/types";
import {
  createBlock as createModelBlock,
  exportMarkdown as exportModelMarkdown,
  importMarkdown as importModelMarkdown,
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
import * as Schema from "effect/Schema";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as AliceStore from "../foundation/AliceStore.ts";
import * as AliceWorkObjects from "./AliceWorkObjects.ts";

type Read<Input, Result> = (
  caller: AliceStore.AliceCaller,
  input: Input,
) => Effect.Effect<Result, AliceNoteReadError>;
type StoredPage = Omit<NotePage, "block_tree">;
type BlockRow = {
  readonly id: string;
  readonly revision: AliceRevision;
  readonly json: string | null;
  readonly createdActor: AliceNoteActor;
  readonly updatedActor: AliceNoteActor;
};
type Change = AliceMutateNotesResult["changes"][number];

const json = Schema.fromJsonString(Schema.Unknown);
const encodeJson = Schema.encodeSync(json);
const decodeJson = Schema.decodeSync(json);
const strict = { onExcessProperty: "error" } as const;
const decodeFind = Schema.decodeUnknownResult(AliceFindNotePagesInput, strict);
const decodeExport = Schema.decodeUnknownResult(AliceExportNoteMarkdownInput, strict);
const decodeCreatePage = Schema.decodeUnknownResult(AliceCreateNotePageInput, strict);
const decodeCreateBlock = Schema.decodeUnknownResult(AliceCreateNoteBlockInput, strict);
const decodeImport = Schema.decodeUnknownResult(AliceImportNoteMarkdownInput, strict);
const maxPageBlocks = 1024;
const lossLimit = 16;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const validMutation = Schema.is(AliceMutateNotesInput);
const validBlock = Schema.is(AliceNoteBlockData);
const pageFields = Object.keys(AliceNotePageFields.fields) as Array<keyof AliceNotePageFields>;
const decodePageFields = Schema.decodeUnknownOption(AliceNotePageFields);

function editableFields(page: StoredPage) {
  return Object.fromEntries(
    pageFields.flatMap((key) => {
      const value = page[key];
      return value === undefined ? [] : [[key, value]];
    }),
  );
}

function editablePatch(fields: AliceNotePageFields | undefined): PagePatch {
  return Object.fromEntries(
    pageFields.flatMap((key) => {
      const value = fields?.[key];
      if (value === undefined) return [];
      return [[key, value === null && key !== "parent_id" ? undefined : value]];
    }),
  ) as PagePatch;
}

const blockId = (
  change: NonNullable<Extract<AliceNoteMutation, { action: "edit" }>["blocks"]>[number],
) => (change.action === "put" ? change.block.id : change.blockId);

function pageState(page: NotePage) {
  return { ...emptyWorkspace(), pages: { [page.id]: page } };
}

function blocksFromRow(owner: AliceStore.AliceOwner, row: BlockRow): AliceNoteBlock {
  const { id, revision, json, createdActor, updatedActor } = row;
  return json === null
    ? { id, revision, data: null }
    : {
        id,
        revision,
        data: decodeJson(json) as AliceNoteBlockData,
        createdBy: { principalId: owner.principalId, actor: createdActor },
        updatedBy: { principalId: owner.principalId, actor: updatedActor },
      };
}

function checkRevision(
  objectId: AliceWorkObjectId,
  expectedRevision: AliceRevision,
  actualRevision: AliceRevision,
) {
  return expectedRevision === actualRevision
    ? Effect.void
    : Effect.fail(new AliceRevisionConflictError({ objectId, expectedRevision, actualRevision }));
}

type Authorize = Effect.Effect<AliceStore.AliceOwner, AliceAccessDeniedError>;
type NoteWrite<Input> = (
  authorize: Authorize,
  input: Input,
  actor: AliceNoteActor,
) => Effect.Effect<AliceStore.Committed<AliceMutateNotesResult>, AliceNoteMutationError>;

export class AliceNotes extends Context.Service<
  AliceNotes,
  {
    readonly findPages: (
      authorize: Authorize,
      input: AliceFindNotePagesInput,
    ) => Effect.Effect<AliceFindNotePagesResult, AliceNoteReadError>;
    readonly exportMarkdown: (
      authorize: Authorize,
      input: AliceExportNoteMarkdownInput,
    ) => Effect.Effect<AliceExportNoteMarkdownResult, AliceNoteReadError>;
    readonly pinReference: (
      owner: AliceStore.AliceOwner,
      reference: AliceObjectRef,
    ) => Effect.Effect<AliceRevision | undefined>;
    readonly createPage: NoteWrite<AliceCreateNotePageInput>;
    readonly createBlock: NoteWrite<AliceCreateNoteBlockInput>;
    readonly importMarkdown: NoteWrite<AliceImportNoteMarkdownInput>;
    readonly list: Read<AliceListNotesInput, AliceListNotesResult>;
    readonly get: Read<AliceGetNoteInput, AliceGetNoteResult>;
    readonly listHistory: Read<AliceListNoteHistoryInput, AliceListNoteHistoryResult>;
    readonly getHistory: Read<AliceGetNoteHistoryInput, AliceGetNoteHistoryResult>;
    readonly mutate: (
      authorize: Effect.Effect<AliceStore.AliceOwner, AliceAccessDeniedError>,
      input: AliceMutateNotesInput,
      actor: AliceNoteActor,
    ) => Effect.Effect<AliceStore.Committed<AliceMutateNotesResult>, AliceNoteMutationError>;
  }
>()("t3/alice/workspace/AliceNotes") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* AliceStore.AliceStore;
  const objects = yield* AliceWorkObjects.AliceWorkObjects;
  const scope = (owner: AliceStore.AliceOwner) =>
    sql`environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}`;
  const target = (owner: AliceStore.AliceOwner, id: AliceWorkObjectId) =>
    sql`${scope(owner)} AND object_id = ${id}`;

  const readPage = Effect.fn("AliceNotes.readPage")(function* (
    owner: AliceStore.AliceOwner,
    id: AliceWorkObjectId,
  ) {
    const [row] = yield* sql<{ json: string }>`
      SELECT page_json AS json FROM alice_note_pages WHERE ${target(owner, id)}
    `.pipe(Effect.orDie);
    if (!row) return yield* Effect.die(new Error("Alice work object is missing its note page."));
    return decodeJson(row.json) as StoredPage;
  });

  const findPages = Effect.fn("AliceNotes.findPages")(function* (
    authorize: Authorize,
    input: AliceFindNotePagesInput,
  ) {
    const owner = yield* authorize;
    const decoded = decodeFind(input);
    if (Result.isFailure(decoded))
      return yield* new AliceNoteError({
        objectId: input.after ?? AliceWorkObjectId.make("notes"),
        reason: "invalidChange",
      });
    const { query, after, limit = 16 } = decoded.success;
    const rows = yield* sql<AliceFindNotePagesResult["pages"][number]>`
      SELECT p.object_id AS objectId, o.revision, json_extract(p.page_json, '$.title') AS title
      FROM alice_note_pages p JOIN alice_work_objects o USING (environment_id, owner_scope, object_id)
      WHERE p.environment_id = ${owner.environmentId} AND p.owner_scope = ${owner.ownerScope}
        AND o.lifecycle = 'active' AND p.object_id > ${after ?? ""}
        ${query?.trim() ? sql`AND instr(lower(json_extract(p.page_json, '$.title')), lower(${query.trim()})) > 0` : sql``}
      ORDER BY p.object_id LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const pages = rows.slice(0, limit);
    return { pages, nextCursor: rows.length > limit ? pages.at(-1)!.objectId : null };
  }, store.readSnapshot);

  const readBlocks = Effect.fn("AliceNotes.readBlocks")(function* (
    owner: AliceStore.AliceOwner,
    id: AliceWorkObjectId,
    blockIds?: ReadonlyArray<string>,
  ) {
    const rows = yield* (
      blockIds
        ? sql<{ json: string }>`
          WITH RECURSIVE selected(id) AS (
            SELECT block_id FROM alice_note_blocks WHERE ${target(owner, id)}
              AND block_json IS NOT NULL AND block_id IN ${sql.in(blockIds)}
            UNION
            SELECT block_id FROM alice_note_blocks JOIN selected ON parent_id = selected.id
            WHERE ${target(owner, id)} AND block_json IS NOT NULL
            LIMIT ${maxPageBlocks + 1}
          )
          SELECT block_json AS json FROM alice_note_blocks WHERE ${target(owner, id)}
            AND block_id IN (SELECT id FROM selected)
        `
        : sql<{ json: string }>`
          SELECT block_json AS json FROM alice_note_blocks WHERE ${target(owner, id)}
            AND block_json IS NOT NULL LIMIT ${maxPageBlocks + 1}
        `
    ).pipe(Effect.orDie);
    if (rows.length > maxPageBlocks)
      return yield* new AliceNoteError({ objectId: id, reason: "pageTooLarge" });
    const blocks = new Map(
      rows.map(({ json }) => {
        const block = decodeJson(json) as Block;
        return [block.id, block] as const;
      }),
    );
    if (blockIds?.some((blockId) => !blocks.has(blockId)))
      return yield* new AliceNoteError({ objectId: id, reason: "notFound" });
    return {
      by_id: Object.fromEntries(
        Array.from(blocks, ([blockId, block]) => [
          blockId,
          block.parent_id && !blocks.has(block.parent_id) ? { ...block, parent_id: null } : block,
        ]),
      ),
    };
  });

  const pinReference = Effect.fn("AliceNotes.pinReference")(
    function* (owner: AliceStore.AliceOwner, { objectId, blockIds }: AliceObjectRef) {
      const object = yield* objects.read(owner, objectId);
      if (object.lifecycle !== "active") return undefined;
      if (blockIds) {
        const rows = yield* sql`
        SELECT block_id FROM alice_note_blocks WHERE ${target(owner, objectId)}
          AND block_json IS NOT NULL AND block_id IN ${sql.in(blockIds)}
      `.pipe(Effect.orDie);
        if (rows.length !== blockIds.length) return undefined;
      }
      return object.revision;
    },
    Effect.catchTags({ AliceNoteError: () => Effect.undefined }),
  );

  const exportMarkdown = Effect.fn("AliceNotes.exportMarkdown")(function* (
    authorize: Authorize,
    input: AliceExportNoteMarkdownInput,
  ) {
    const owner = yield* authorize;
    const decoded = decodeExport(input);
    if (Result.isFailure(decoded))
      return yield* new AliceNoteError({ objectId: input.objectId, reason: "invalidCursor" });
    const { objectId, expectedRevision, cursor, limitBytes = 4096 } = decoded.success;
    const blockIds = decoded.success.blockIds ?? cursor?.blockIds;
    if (
      cursor &&
      (cursor.objectId !== objectId ||
        stableStringify(cursor.blockIds ?? []) !== stableStringify(blockIds ?? []))
    )
      return yield* new AliceNoteError({ objectId, reason: "invalidCursor" });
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
    const offset = cursor?.offset ?? 0;
    const lossOffset = cursor?.lossOffset ?? 0;
    if (offset > body.length || lossOffset > losses.length || (body[offset]! & 0xc0) === 0x80)
      return yield* new AliceNoteError({ objectId, reason: "invalidCursor" });
    let end = Math.min(offset + limitBytes, body.length);
    while ((body[end]! & 0xc0) === 0x80) end--;
    const nextLoss = Math.min(lossOffset + lossLimit, losses.length);
    return {
      objectId,
      title: page.title,
      revision: object.revision,
      markdown: decoder.decode(body.subarray(offset, end)),
      losses: losses.slice(lossOffset, nextLoss),
      nextCursor:
        end < body.length || nextLoss < losses.length
          ? {
              objectId,
              ...(blockIds ? { blockIds } : {}),
              revision: object.revision,
              offset: end,
              lossOffset: nextLoss,
            }
          : null,
    };
  }, store.readSnapshot);

  const list = Effect.fn("AliceNotes.list")(function* (
    caller: AliceStore.AliceCaller,
    input: AliceListNotesInput,
  ) {
    const owner = yield* store.resolveOwnerPrincipal(caller);
    const limit = input.limit ?? 16;
    const rows = yield* objects.list(owner, input.lifecycle ?? "active", input.after, limit + 1);
    const pageObjects = rows.slice(0, limit);
    if (pageObjects.length === 0) return { pages: [], nextCursor: null };
    const headers = yield* sql<{ id: AliceWorkObjectId; json: string }>`
      SELECT object_id AS id, page_json AS json FROM alice_note_pages
      WHERE ${scope(owner)} AND object_id IN ${sql.in(pageObjects.map((object) => object.id))}
    `.pipe(Effect.orDie);
    const byId = new Map(headers.map(({ id, json }) => [id, decodeJson(json) as StoredPage]));
    return {
      pages: pageObjects.map((object) => {
        const page = byId.get(object.id)!;
        return {
          ...object,
          title: page.title,
          fields: editableFields(page) as AliceNotePageFields,
        };
      }),
      nextCursor: rows.length > limit ? pageObjects.at(-1)!.id : null,
    };
  }, store.readSnapshot);

  const get = Effect.fn("AliceNotes.get")(function* (
    caller: AliceStore.AliceCaller,
    { objectId, limit = 16, sinceRevision, cursor }: AliceGetNoteInput,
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
      return yield* new AliceNoteError({ objectId, reason: "invalidCursor" });
    }
    if (cursor) yield* checkRevision(objectId, cursor.pageRevision, object.revision);
    const since = cursor ? cursor.sinceRevision : (sinceRevision ?? null);
    if (since !== null && since > object.revision) {
      return yield* new AliceRevisionConflictError({
        objectId,
        expectedRevision: since,
        actualRevision: object.revision,
      });
    }
    const page = yield* readPage(owner, objectId);
    const rows = yield* sql<BlockRow>`
      SELECT block_id AS id, revision, block_json AS json, created_actor AS createdActor,
        updated_actor AS updatedActor
      FROM alice_note_blocks WHERE ${target(owner, objectId)}
        AND (revision, block_id) > (${cursor?.after.revision ?? since ?? 0}, ${cursor?.after.id ?? "\uffff"})
        ${since === null ? sql`AND block_json IS NOT NULL` : sql``}
      ORDER BY revision, block_id LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const blocks = rows.slice(0, limit).map((row) => blocksFromRow(owner, row));
    const last = blocks.at(-1);
    return {
      page: { ...object, title: page.title, fields: editableFields(page) as AliceNotePageFields },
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

  const listHistory = Effect.fn("AliceNotes.listHistory")(function* (
    caller: AliceStore.AliceCaller,
    { objectId, before, limit = 16 }: AliceListNoteHistoryInput,
  ) {
    const owner = yield* store.resolveOwnerPrincipal(caller);
    yield* objects.read(owner, objectId);
    const rows = yield* sql<{ json: string }>`
      SELECT entry_json AS json FROM alice_note_history WHERE ${target(owner, objectId)}
        ${before === undefined ? sql`` : sql`AND revision < ${before}`}
      ORDER BY revision DESC LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const entries = rows
      .slice(0, limit)
      .map((row) => decodeJson(row.json) as AliceNoteHistoryEntry);
    return { entries, nextCursor: rows.length > limit ? entries.at(-1)!.revision : null };
  }, store.readSnapshot);

  const getHistory = Effect.fn("AliceNotes.getHistory")(function* (
    caller: AliceStore.AliceCaller,
    { objectId, revision, afterPart, limit = 4 }: AliceGetNoteHistoryInput,
  ) {
    const owner = yield* store.resolveOwnerPrincipal(caller);
    yield* objects.read(owner, objectId);
    const [record] = yield* sql<{ json: string }>`
      SELECT entry_json AS json FROM alice_note_history
      WHERE ${target(owner, objectId)} AND revision = ${revision}
    `.pipe(Effect.orDie);
    if (!record) return yield* new AliceNoteError({ objectId, reason: "notFound" });
    const rows = yield* sql<{ part: number; json: string }>`
      SELECT part, part_json AS json FROM alice_note_history_parts
      WHERE ${target(owner, objectId)} AND revision = ${revision} AND part > ${afterPart ?? -1}
      ORDER BY part LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const slice = rows.slice(0, limit);
    return {
      entry: decodeJson(record.json) as AliceNoteHistoryEntry,
      parts: slice.map((row) => ({ ...(decodeJson(row.json) as HistoryPart), page: objectId })),
      nextCursor: rows.length > limit ? slice.at(-1)!.part : null,
    };
  }, store.readSnapshot);

  const writeHistory = Effect.fn("AliceNotes.writeHistory")(function* (
    owner: AliceStore.AliceOwner,
    id: AliceWorkObjectId,
    version: ReturnType<typeof pageVersion>,
    entry: Omit<AliceNoteHistoryEntry, "partCount">,
  ) {
    const parts = historyParts(version);
    if (!Arr.isArrayNonEmpty(parts))
      return yield* Effect.die(new Error("Empty Alice note history."));
    const { environmentId, ownerScope } = owner;
    yield* sql`
      INSERT INTO alice_note_history (environment_id, owner_scope, object_id, revision, entry_json)
      VALUES (${environmentId}, ${ownerScope}, ${id}, ${entry.revision},
        ${encodeJson({ ...entry, partCount: parts.length })})
    `;
    yield* sql`
      INSERT INTO alice_note_history_parts ${sql.insert(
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

  const writeBlocks = Effect.fn("AliceNotes.writeBlocks")(function* (
    owner: AliceStore.AliceOwner,
    id: AliceWorkObjectId,
    revision: AliceRevision,
    actor: AliceNoteActor,
    page: NotePage,
    removedBlockIds: ReadonlyArray<string>,
  ) {
    const blocks = Object.values(page.block_tree.by_id);
    if (Arr.isArrayNonEmpty(blocks)) {
      yield* sql`
        INSERT INTO alice_note_blocks ${sql.insert(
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
          SELECT block_id, block_id, parent_id FROM alice_note_blocks
          WHERE ${target(owner, id)} AND block_id IN ${sql.in(aimed)}
          UNION
          SELECT a.origin, b.block_id, b.parent_id FROM ancestors a
          JOIN alice_note_blocks b ON b.block_id = a.parent
          WHERE b.environment_id = ${owner.environmentId} AND b.owner_scope = ${owner.ownerScope}
            AND b.object_id = ${id} AND b.block_json IS NOT NULL
        )
        SELECT origin FROM ancestors GROUP BY origin HAVING COUNT(*) FILTER (WHERE parent IS NULL) = 0
        LIMIT 1
      `;
      if (invalid) return yield* new AliceNoteError({ objectId: id, reason: "invalidChange" });
    }
    if (removedBlockIds.length) {
      const removed = yield* sql`
        UPDATE alice_note_blocks SET revision = ${revision}, parent_id = NULL,
          block_json = NULL, updated_actor = ${actor}
        WHERE ${target(owner, id)} AND block_json IS NOT NULL AND block_id IN ${sql.in(removedBlockIds)}
        RETURNING block_id
      `;
      const [orphan] = yield* sql`
        SELECT 1 FROM alice_note_blocks
        WHERE ${target(owner, id)} AND block_json IS NOT NULL AND parent_id IN ${sql.in(removedBlockIds)}
        LIMIT 1
      `;
      if (removed.length !== removedBlockIds.length || orphan) {
        return yield* new AliceNoteError({ objectId: id, reason: "invalidChange" });
      }
    }
  });

  const mutateObject = Effect.fn("AliceNotes.mutateObject")(function* (
    owner: AliceStore.AliceOwner,
    change: AliceNoteMutation,
    actor: AliceNoteActor,
    now: string,
  ): Effect.fn.Return<Change, AliceNoteMutationError | SqlError.SqlError> {
    const { objectId: id, action } = change;
    const invalid = new AliceNoteError({ objectId: id, reason: "invalidChange" });
    const readOnlyError = new AliceNoteError({ objectId: id, reason: "readOnly" });
    const author: Author = {
      id: owner.principalId,
      name: actor === "alice" ? "Alice" : owner.principalId,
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
    let revision: AliceRevision;
    let lifecycle: AliceWorkObject["lifecycle"] = "active";
    if (action === "create") {
      if (removedBlockIds.length) return yield* invalid;
      revision = (yield* objects.create(owner, id, actor, now)).revision;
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
        yield* sql`DELETE FROM alice_note_pages WHERE ${target(owner, id)}`;
        return { objectId: id, revision, lifecycle: null };
      }
      if (
        action === "edit" &&
        (current.lifecycle !== "active" ||
          (change.title === undefined &&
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
      const readOnly = action === "setReadOnly" ? change.readOnly : current.readOnly;
      revision = yield* objects.revise(current, lifecycle, readOnly, actor, now);
      page = { ...(yield* readPage(owner, id)), block_tree: { by_id: {} } };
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
      ...(actor === "alice" ? { by_agent: true } : {}),
    };
    if (!Object.values(updated.block_tree.by_id).every(validBlock)) return yield* invalid;
    const { block_tree: _blocks, ...header } = version.snapshot;
    if (decodePageFields(editableFields(header))._tag === "None") return yield* invalid;
    yield* sql`
      INSERT INTO alice_note_pages (environment_id, owner_scope, object_id, page_json)
      VALUES (${owner.environmentId}, ${owner.ownerScope}, ${id}, ${encodeJson(header)})
      ON CONFLICT (environment_id, owner_scope, object_id) DO UPDATE SET page_json = excluded.page_json
    `;
    yield* writeBlocks(owner, id, revision, actor, version.snapshot, removedBlockIds);
    // These versions contain changed blocks only. The history entry records deletions alongside them.
    yield* writeHistory(owner, id, version, {
      revision,
      action,
      author: { principalId: owner.principalId, actor },
      createdAt: now,
      removedBlockIds,
    });
    return { objectId: id, revision, lifecycle };
  });

  const mutate = Effect.fn("AliceNotes.mutate")(function* (
    authorize: Effect.Effect<AliceStore.AliceOwner, AliceAccessDeniedError>,
    input: AliceMutateNotesInput,
    actor: AliceNoteActor,
  ) {
    const [first] = input.mutations;
    if (
      !validMutation(input) ||
      new Set(input.mutations.map(({ objectId }) => objectId)).size !== input.mutations.length
    ) {
      return yield* new AliceNoteError({ objectId: first.objectId, reason: "invalidChange" });
    }
    return yield* store.commitNotes(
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

  const createPage = Effect.fn("AliceNotes.createPage")(function* (
    authorize: Authorize,
    input: AliceCreateNotePageInput,
    actor: AliceNoteActor,
  ) {
    const decoded = decodeCreatePage(input);
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* new AliceNoteError({ objectId: input.objectId, reason: "invalidChange" });
    }
    const { commandId, objectId, title } = decoded.success;
    return yield* store.commitNotes(
      authorize,
      { commandId, objectId, fingerprint: ["createPage", objectId, title] },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const change = yield* mutateObject(
            owner,
            { action: "create", objectId, title },
            actor,
            now,
          );
          return { changes: [change], scopeContextEpoch: yield* store.readEpoch(owner) };
        }),
    );
  });

  const append = Effect.fn("AliceNotes.append")(function* (
    authorize: Authorize,
    input: AliceCreateNoteBlockInput | AliceImportNoteMarkdownInput,
    actor: AliceNoteActor,
  ) {
    const decoded = "markdown" in input ? decodeImport(input) : decodeCreateBlock(input);
    const invalid = new AliceNoteError({ objectId: input.objectId, reason: "invalidChange" });
    if (decoded._tag === "Failure") {
      yield* authorize;
      return yield* invalid;
    }
    const { commandId, objectId, expectedRevision, ...payload } = decoded.success;
    return yield* store.commitNotes(
      authorize,
      {
        commandId,
        objectId,
        fingerprint: ["append", objectId, expectedRevision, stableStringify(payload)],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const current = yield* objects.read(owner, objectId);
          yield* checkRevision(objectId, expectedRevision, current.revision);
          if (current.readOnly) return yield* new AliceNoteError({ objectId, reason: "readOnly" });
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
              name: actor === "alice" ? "Alice" : owner.principalId,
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
            additions.length > 32 ||
            !additions.every(validBlock) ||
            additions.some(({ id }) => Object.hasOwn(page.block_tree.by_id, id)) ||
            !Array.from(roots).every((root) => additions.some(({ id }) => id === root))
          )
            return yield* invalid;
          const ids = additions.map(({ id }) => id);
          if (new Set(ids).size !== ids.length) return yield* invalid;
          const [existing] = yield* sql`
          SELECT block_id FROM alice_note_blocks WHERE ${target(owner, objectId)}
            AND block_id IN ${sql.in(ids)} LIMIT 1
        `;
          if (existing) return yield* invalid;
          const change = yield* mutateObject(
            owner,
            {
              action: "edit",
              objectId,
              expectedRevision,
              blocks: additions.map((block) => ({ action: "put" as const, block })),
            },
            actor,
            now,
          );
          return {
            changes: [change],
            createdBlockIds: ids,
            scopeContextEpoch: yield* store.readEpoch(owner),
          };
        }),
    );
  });

  const createBlock = Effect.fn("AliceNotes.createBlock")(
    (authorize: Authorize, input: AliceCreateNoteBlockInput, actor: AliceNoteActor) =>
      append(authorize, input, actor),
  );
  const importMarkdown = Effect.fn("AliceNotes.importMarkdown")(
    (authorize: Authorize, input: AliceImportNoteMarkdownInput, actor: AliceNoteActor) =>
      append(authorize, input, actor),
  );

  return AliceNotes.of({
    list,
    get,
    listHistory,
    getHistory,
    mutate,
    findPages,
    exportMarkdown,
    pinReference,
    createPage,
    createBlock,
    importMarkdown,
  });
});

export const layer = Layer.effect(AliceNotes, make);
