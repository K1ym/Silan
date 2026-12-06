import {
  SilanBotId,
  type SilanRevision,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanExportNoteMarkdownInput,
  type SilanGetNoteHistoryInput,
  type SilanGetNoteInput,
  type SilanListNoteHistoryInput,
  type SilanListNotesInput,
  type SilanNoteActor,
  type SilanNoteBlock,
  type SilanNoteBlockData,
  SilanNoteBlockId,
  SilanNoteError,
  type SilanNoteHistoryEntry,
  SilanNotePageFields,
  type SilanObjectRef,
} from "@t3tools/contracts/silan/notes";
import {
  type SilanAccessDeniedError,
  SilanRevisionConflictError,
} from "@t3tools/contracts/silan/protocol";
import { blocksInOrder } from "@t3tools/notes/core/block-tree";
import { inlinePlainText } from "@t3tools/notes/core/inline-content";
import { tableCells, tableGrid, tableToTabs } from "@t3tools/notes/core/simple-table";
import type { Block, HistoryPart, NotePage } from "@t3tools/notes/core/types";
import { emptyWorkspace } from "@t3tools/notes/core/workspace-state";
import type { PagePatch, pageVersion } from "@t3tools/notes/model/actions";
import { exportMarkdown as exportModelMarkdown } from "@t3tools/notes/model/operations";
import { historyParts } from "@t3tools/notes/platform/history-record";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as SilanStore from "../../foundation/SilanStore.ts";
import type * as SilanWorkObjects from "../SilanWorkObjects.ts";

export type StoredPage = Omit<NotePage, "block_tree">;

export interface SilanNoteBotAuthor {
  readonly botId: SilanBotId;
  readonly sourceThreadId?: string | undefined;
}

type BlockRow = {
  readonly id: string;
  readonly revision: SilanRevision;
  readonly json: string | null;
  readonly createdActor: SilanNoteActor;
  readonly updatedActor: SilanNoteActor;
  readonly botAuthorId: string | null;
};

type Authorize = Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>;

const json = Schema.fromJsonString(Schema.Unknown);
export const encodeJson = Schema.encodeSync(json);
const decodeJson = Schema.decodeSync(json);

const strict = { onExcessProperty: "error" } as const;
const decodeExport = Schema.decodeUnknownResult(SilanExportNoteMarkdownInput, strict);

export const maxPageBlocks = 1024;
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

const pageFields = Object.keys(SilanNotePageFields.fields) as Array<keyof SilanNotePageFields>;

export function editableFields(page: StoredPage) {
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

export function editablePatch(fields: SilanNotePageFields | undefined): PagePatch {
  return Object.fromEntries(
    pageFields.flatMap((key) => {
      const value = fields?.[key];
      if (value === undefined) return [];
      return [[key, value === null && key !== "parent_id" ? undefined : value]];
    }),
  ) as PagePatch;
}

export function pageState(page: NotePage) {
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

export function checkRevision(
  objectId: SilanWorkObjectId,
  expectedRevision: SilanRevision,
  actualRevision: SilanRevision,
) {
  return expectedRevision === actualRevision
    ? Effect.void
    : Effect.fail(new SilanRevisionConflictError({ objectId, expectedRevision, actualRevision }));
}

export interface NoteHistoryDeps {
  readonly sql: SqlClient.SqlClient;
  readonly store: SilanStore.SilanStore["Service"];
  readonly objects: SilanWorkObjects.SilanWorkObjects["Service"];
}

export function makeNoteHistory(deps: NoteHistoryDeps) {
  const { sql, store, objects } = deps;
  const scope = (owner: SilanStore.SilanOwner) =>
    sql`environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}`;
  const target = (owner: SilanStore.SilanOwner, id: SilanWorkObjectId) =>
    sql`${scope(owner)} AND object_id = ${id}`;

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
      const rawText =
        block.kind === "table" && block.table
          ? tableToTabs(tableCells(tableGrid(block.table)))
          : inlinePlainText(block.content) || block.name || "";
      return {
        id: SilanNoteBlockId.make(block.id),
        kind: block.kind,
        text: utf8Prefix(rawText, blockTextCap),
        ...(block.color ? { color: block.color } : {}),
        ...(block.icon ? { icon: block.icon } : {}),
        ...(block.kind === "todo" && typeof block.checked === "boolean"
          ? { checked: block.checked }
          : {}),
        ...(block.language ? { language: block.language } : {}),
        ...(block.parent_id ? { parentBlockId: SilanNoteBlockId.make(block.parent_id) } : {}),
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

  return {
    readPage,
    readBlocks,
    pinReference,
    exportMarkdown,
    list,
    get,
    listHistory,
    getHistory,
    writeHistory,
    writeBlocks,
  };
}
