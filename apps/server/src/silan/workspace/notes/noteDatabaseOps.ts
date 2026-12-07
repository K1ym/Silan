// @effect-diagnostics nodeBuiltinImport:off -- deterministic SHA-256 row IDs avoid adding a Digest layer dependency to SilanNotes.
import * as NodeCrypto from "node:crypto";
import type { CommandId } from "@t3tools/contracts";
import {
  SilanRevision,
  type SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanCreateNoteDatabaseInput,
  type SilanExportNoteDatabase,
  type SilanMutateNotesResult,
  type SilanNoteActor,
  SilanNoteBlockData,
  SilanNoteBlockId,
  SilanNoteError,
  type SilanNoteMutation,
  type SilanNoteMutationError,
  type SilanNotePageFields,
  SilanUpsertNoteDatabaseRowsInput,
} from "@t3tools/contracts/silan/notes";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import {
  BLOCK_ORDER_STEP,
  blockOrderBetween,
  isBlankBody,
  lastRootOrder,
  orderedBlocks,
  pageLine,
} from "@t3tools/notes/core/block-tree";
import { createId } from "@t3tools/notes/core/ids";
import type { Block } from "@t3tools/notes/core/types";
import { markdownToBlockTree } from "@t3tools/notes/editor/adapters";
import { statusOptions } from "@t3tools/notes/database/database-model";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import type * as SilanStore from "../../foundation/SilanStore.ts";
import type * as SilanWorkObjects from "../SilanWorkObjects.ts";
import { buildDatabaseConfig, resolveDatabaseRowProperties } from "./noteDatabaseSchema.ts";
import {
  checkRevision,
  maxPageBlocks,
  type SilanNoteBotAuthor,
  type StoredPage,
} from "./noteHistory.ts";

const strict = { onExcessProperty: "error" } as const;
const decodeCreateDatabase = Schema.decodeUnknownResult(SilanCreateNoteDatabaseInput, strict);
const decodeUpsertRows = Schema.decodeUnknownResult(SilanUpsertNoteDatabaseRowsInput, strict);
const decodeJson = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));
const validBlock = Schema.is(SilanNoteBlockData);
const MAX_EXPORT_DATABASE_ROWS = 64;

type Authorize = Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>;
type Change = SilanMutateNotesResult["changes"][number];

export interface NoteDatabaseOpsDeps {
  readonly sql: SqlClient.SqlClient;
  readonly store: SilanStore.SilanStore["Service"];
  readonly objects: SilanWorkObjects.SilanWorkObjects["Service"];
  readonly readPage: (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
  ) => Effect.Effect<StoredPage>;
  readonly readBlocks: (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
    blockIds?: ReadonlyArray<string>,
  ) => Effect.Effect<{ readonly by_id: Record<string, Block> }, SilanNoteError>;
  readonly resolveAgentWikilinksInBlocks: (
    owner: SilanStore.SilanOwner,
    sourceSpaceId: SilanSpaceId | null,
    blocks: ReadonlyArray<Block>,
  ) => Effect.Effect<ReadonlyArray<Block>, SqlError.SqlError>;
  readonly mutateObject: (
    owner: SilanStore.SilanOwner,
    change: SilanNoteMutation,
    actor: SilanNoteActor,
    now: string,
    botAuthor?: SilanNoteBotAuthor,
  ) => Effect.Effect<Change, SilanNoteMutationError | SqlError.SqlError>;
  readonly commitNotes: (
    authorize: Authorize,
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
  ) => Effect.Effect<SilanStore.Committed<SilanMutateNotesResult>, SilanNoteMutationError>;
}

export function makeNoteDatabaseOps(deps: NoteDatabaseOpsDeps) {
  const {
    sql,
    store,
    objects,
    readPage,
    readBlocks,
    resolveAgentWikilinksInBlocks,
    mutateObject,
    commitNotes,
  } = deps;

  const createDatabase = Effect.fn("SilanNotes.createDatabase")(function* (
    authorize: Authorize,
    input: SilanCreateNoteDatabaseInput,
    actor: SilanNoteActor,
    botAuthor?: SilanNoteBotAuthor,
  ) {
    const decoded = decodeCreateDatabase(input);
    const invalid = new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* invalid;
    }
    const {
      commandId,
      objectId,
      spaceId,
      parentNoteId,
      inlineInObjectId,
      expectedRevision,
      afterBlockId,
      title,
      titleName,
      icon,
      cover,
      font,
      fullWidth,
      properties,
      views,
    } = decoded.success;
    const databaseConfig = buildDatabaseConfig({ titleName, properties, views });
    if (!databaseConfig) {
      yield* authorize;
      return yield* invalid;
    }

    return yield* commitNotes(
      authorize,
      {
        commandId,
        objectId,
        fingerprint: [
          "createDatabase",
          objectId,
          spaceId ?? null,
          parentNoteId ?? null,
          inlineInObjectId ?? null,
          expectedRevision ?? null,
          afterBlockId ?? null,
          title,
          icon ?? null,
          cover ?? null,
          font ?? null,
          fullWidth ?? null,
          stableStringify(databaseConfig),
          botAuthor?.botId ?? null,
        ],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const dbFields: SilanNotePageFields = {
            kind: "database",
            ...(inlineInObjectId !== undefined
              ? { parent_id: inlineInObjectId }
              : parentNoteId !== undefined
                ? { parent_id: parentNoteId }
                : {}),
            ...(icon === undefined ? {} : { icon }),
            ...(cover === undefined ? {} : { cover }),
            ...(font === undefined ? {} : { font }),
            ...(fullWidth === undefined ? {} : { full_width: fullWidth }),
            database: databaseConfig as unknown as Record<string, Schema.Json>,
          };

          if (inlineInObjectId === undefined) {
            const dbChange = yield* mutateObject(
              owner,
              {
                action: "create",
                objectId,
                ...(spaceId === undefined ? {} : { spaceId }),
                title,
                fields: dbFields,
              },
              actor,
              now,
              botAuthor,
            );
            return { changes: [dbChange], scopeContextEpoch: yield* store.readEpoch(owner) };
          }

          const host = yield* objects.read(owner, inlineInObjectId);
          yield* checkRevision(inlineInObjectId, expectedRevision!, host.revision);
          if (host.readOnly) {
            return yield* new SilanNoteError({ objectId: inlineInObjectId, reason: "readOnly" });
          }
          if (host.lifecycle !== "active") return yield* invalid;
          const hostPage = yield* readPage(owner, inlineInObjectId);
          if (hostPage.kind !== "document") return yield* invalid;

          const hostTree = yield* readBlocks(owner, inlineInObjectId);
          if (Object.keys(hostTree.by_id).length + 1 > maxPageBlocks) {
            return yield* new SilanNoteError({
              objectId: inlineInObjectId,
              reason: "pageTooLarge",
            });
          }

          let embedParentId: string | null = null;
          let embedOrder = BLOCK_ORDER_STEP;
          let replaceBlankId: SilanNoteBlockId | undefined;
          if (afterBlockId !== undefined) {
            const anchor = hostTree.by_id[afterBlockId];
            if (!anchor) {
              return yield* new SilanNoteError({
                objectId: inlineInObjectId,
                reason: "blockNotFound",
              });
            }
            embedParentId = anchor.parent_id;
            const siblings = orderedBlocks(hostTree, embedParentId);
            const nextSibling = siblings[siblings.findIndex((b) => b.id === afterBlockId) + 1];
            embedOrder = blockOrderBetween(hostTree, embedParentId, afterBlockId, nextSibling?.id);
          } else if (isBlankBody(hostTree)) {
            const blank = Object.values(hostTree.by_id)[0]!;
            replaceBlankId = SilanNoteBlockId.make(blank.id);
            embedOrder = blank.order;
          } else {
            embedOrder = lastRootOrder(hostTree);
          }

          const dbChange = yield* mutateObject(
            owner,
            {
              action: "create",
              objectId,
              spaceId: host.spaceId ?? null,
              title,
              fields: dbFields,
            },
            actor,
            now,
            botAuthor,
          );
          const embedBlockId = SilanNoteBlockId.make(createId("block"));
          const embedBlock = pageLine(embedBlockId, objectId, {
            expanded: true,
            parent_id: embedParentId,
            order: embedOrder,
          });
          if (!validBlock(embedBlock)) return yield* invalid;
          const hostChange = yield* mutateObject(
            owner,
            {
              action: "edit",
              objectId: inlineInObjectId,
              expectedRevision: expectedRevision!,
              blocks: [
                { action: "put", block: embedBlock },
                ...(replaceBlankId !== undefined
                  ? [{ action: "delete" as const, blockId: replaceBlankId }]
                  : []),
              ],
            },
            actor,
            now,
            botAuthor,
          );
          return {
            changes: [dbChange, hostChange],
            createdBlockIds: [embedBlockId],
            scopeContextEpoch: yield* store.readEpoch(owner),
          };
        }),
    );
  });

  const upsertDatabaseRows = Effect.fn("SilanNotes.upsertDatabaseRows")(function* (
    authorize: Authorize,
    input: SilanUpsertNoteDatabaseRowsInput,
    actor: SilanNoteActor,
    botAuthor?: SilanNoteBotAuthor,
  ) {
    const decoded = decodeUpsertRows(input);
    const invalid = new SilanNoteError({
      objectId: input.databaseObjectId,
      reason: "invalidChange",
    });
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* invalid;
    }
    const { commandId, databaseObjectId, rows } = decoded.success;
    const updateIds = rows.flatMap((row) => (row.rowObjectId ? [row.rowObjectId] : []));
    if (new Set(updateIds).size !== updateIds.length) {
      yield* authorize;
      return yield* invalid;
    }

    return yield* commitNotes(
      authorize,
      {
        commandId,
        objectId: databaseObjectId,
        fingerprint: [
          "upsertDatabaseRows",
          databaseObjectId,
          stableStringify(rows),
          botAuthor?.botId ?? null,
        ],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const dbObj = yield* objects.read(owner, databaseObjectId);
          if (dbObj.readOnly) {
            return yield* new SilanNoteError({ objectId: databaseObjectId, reason: "readOnly" });
          }
          if (dbObj.lifecycle !== "active") return yield* invalid;
          const dbPage = yield* readPage(owner, databaseObjectId);
          if (dbPage.kind !== "database" || !dbPage.database) return yield* invalid;
          const dbConfig = dbPage.database;

          const [maxOrderRow] = yield* sql<{ readonly maxOrder: number | null }>`
            SELECT MAX(CAST(json_extract(p.page_json, '$.row_order') AS REAL)) AS maxOrder
            FROM silan_note_pages p
            JOIN silan_work_objects o USING (environment_id, owner_scope, object_id)
            WHERE p.environment_id = ${owner.environmentId}
              AND p.owner_scope = ${owner.ownerScope}
              AND o.lifecycle = 'active'
              AND json_extract(p.page_json, '$.parent_id') = ${databaseObjectId}
          `;
          let nextRowOrder =
            typeof maxOrderRow?.maxOrder === "number" && Number.isFinite(maxOrderRow.maxOrder)
              ? maxOrderRow.maxOrder + BLOCK_ORDER_STEP
              : BLOCK_ORDER_STEP;

          const changes: Change[] = [];
          for (const [index, row] of rows.entries()) {
            const resolvedProps =
              row.properties !== undefined
                ? resolveDatabaseRowProperties(dbConfig, row.properties)
                : {};
            if (resolvedProps === null) return yield* invalid;

            let parsedBlocks: ReadonlyArray<SilanNoteBlockData> | undefined;
            if (row.markdown !== undefined) {
              const fragment = markdownToBlockTree(row.markdown, () => createId("block"));
              const rawBlocks = Object.values(fragment.by_id);
              if (rawBlocks.length === 0 || rawBlocks.length > maxPageBlocks) {
                return yield* invalid;
              }
              const resolved = yield* resolveAgentWikilinksInBlocks(
                owner,
                dbObj.spaceId ?? null,
                rawBlocks,
              );
              if (!resolved.every(validBlock)) return yield* invalid;
              parsedBlocks = resolved;
            }

            if (row.rowObjectId === undefined) {
              const rowHash = NodeCrypto.createHash("sha256")
                .update(`${commandId}:row:${index}`)
                .digest("hex");
              const rowObjectId = SilanWorkObjectId.make(`note_row_${rowHash.slice(0, 32)}`);
              const rowOrder = nextRowOrder;
              nextRowOrder += BLOCK_ORDER_STEP;
              const fields: SilanNotePageFields = {
                kind: "document",
                parent_id: databaseObjectId,
                row_order: rowOrder,
                ...(row.icon === undefined ? {} : { icon: row.icon }),
                ...(row.cover === undefined ? {} : { cover: row.cover }),
                ...(Object.keys(resolvedProps).length > 0
                  ? { properties: resolvedProps as Record<string, Schema.Json> }
                  : {}),
              };
              const change = yield* mutateObject(
                owner,
                {
                  action: "create",
                  objectId: rowObjectId,
                  spaceId: dbObj.spaceId ?? null,
                  title: row.title!,
                  fields,
                  ...(parsedBlocks
                    ? { blocks: parsedBlocks.map((block) => ({ action: "put" as const, block })) }
                    : {}),
                },
                actor,
                now,
                botAuthor,
              );
              changes.push(change);
            } else {
              const existingObj = yield* objects.read(owner, row.rowObjectId);
              yield* checkRevision(row.rowObjectId, row.expectedRevision!, existingObj.revision);
              if (existingObj.readOnly) {
                return yield* new SilanNoteError({ objectId: row.rowObjectId, reason: "readOnly" });
              }
              if (existingObj.lifecycle !== "active") return yield* invalid;
              const storedRow = yield* readPage(owner, row.rowObjectId);
              if (storedRow.parent_id !== databaseObjectId) return yield* invalid;

              const mergedProperties =
                row.properties !== undefined
                  ? { ...storedRow.properties, ...resolvedProps }
                  : undefined;
              const fields: SilanNotePageFields = {
                ...(row.icon === undefined ? {} : { icon: row.icon }),
                ...(row.cover === undefined ? {} : { cover: row.cover, cover_image: null }),
                ...(mergedProperties !== undefined
                  ? { properties: mergedProperties as Record<string, Schema.Json> }
                  : {}),
              };

              let blockChanges:
                | Array<
                    | { readonly action: "put"; readonly block: SilanNoteBlockData }
                    | { readonly action: "delete"; readonly blockId: SilanNoteBlockId }
                  >
                | undefined;
              if (parsedBlocks) {
                const existingTree = yield* readBlocks(owner, row.rowObjectId);
                const existingBlocks = Object.values(existingTree.by_id);
                if (existingBlocks.some((b) => b.kind === "page")) return yield* invalid;
                blockChanges = [
                  ...parsedBlocks.map((block) => ({ action: "put" as const, block })),
                  ...existingBlocks.map((block) => ({
                    action: "delete" as const,
                    blockId: SilanNoteBlockId.make(block.id),
                  })),
                ];
              }
              if (
                row.title === undefined &&
                Object.keys(fields).length === 0 &&
                blockChanges === undefined
              ) {
                return yield* invalid;
              }
              const change = yield* mutateObject(
                owner,
                {
                  action: "edit",
                  objectId: row.rowObjectId,
                  expectedRevision: row.expectedRevision!,
                  ...(row.title === undefined ? {} : { title: row.title }),
                  ...(Object.keys(fields).length > 0 ? { fields } : {}),
                  ...(blockChanges !== undefined ? { blocks: blockChanges } : {}),
                },
                actor,
                now,
                botAuthor,
              );
              changes.push(change);
            }
          }

          return { changes, scopeContextEpoch: yield* store.readEpoch(owner) };
        }),
    );
  });

  const readDatabaseExport = Effect.fn("SilanNotes.readDatabaseExport")(function* (
    owner: SilanStore.SilanOwner,
    objectId: SilanWorkObjectId,
  ): Effect.fn.Return<
    { readonly kind: "document" | "database"; readonly database?: SilanExportNoteDatabase },
    never
  > {
    const storedPage = yield* readPage(owner, objectId);
    if (storedPage.kind !== "database" || !storedPage.database) {
      return { kind: storedPage.kind === "database" ? "database" : "document" };
    }
    const config = storedPage.database;
    const rowRecords = yield* sql<{
      readonly objectId: SilanWorkObjectId;
      readonly revision: number;
      readonly pageJson: string;
    }>`
      SELECT p.object_id AS objectId, o.revision AS revision, p.page_json AS pageJson
      FROM silan_note_pages p
      JOIN silan_work_objects o USING (environment_id, owner_scope, object_id)
      WHERE p.environment_id = ${owner.environmentId}
        AND p.owner_scope = ${owner.ownerScope}
        AND o.lifecycle = 'active'
        AND json_extract(p.page_json, '$.parent_id') = ${objectId}
      ORDER BY COALESCE(CAST(json_extract(p.page_json, '$.row_order') AS REAL), 0) ASC, p.object_id ASC
    `.pipe(Effect.orDie);

    const nameCount = new Map<string, number>();
    for (const prop of config.properties) {
      nameCount.set(prop.name, (nameCount.get(prop.name) ?? 0) + 1);
    }
    const propLabelById = new Map(
      config.properties.map((prop) => [
        prop.id,
        nameCount.get(prop.name) === 1 ? prop.name : prop.id,
      ]),
    );

    const exportedRows = rowRecords.slice(0, MAX_EXPORT_DATABASE_ROWS).map((record) => {
      const page = decodeJson(record.pageJson) as StoredPage;
      const formattedProps: Record<string, Schema.Json> = {};
      for (const [key, value] of Object.entries(page.properties ?? {})) {
        const label = propLabelById.get(key) ?? key;
        formattedProps[label] = value as Schema.Json;
      }
      return {
        rowId: record.objectId,
        revision: SilanRevision.make(record.revision),
        title: page.title,
        ...(page.icon ? { icon: page.icon } : {}),
        properties: formattedProps,
      };
    });

    return {
      kind: "database",
      database: {
        ...(config.title_name ? { titleName: config.title_name } : {}),
        properties: config.properties.map((prop) => ({
          id: prop.id,
          name: prop.name,
          type: prop.type,
          ...(prop.type === "status"
            ? {
                options: statusOptions(prop).map((opt) => ({
                  id: opt.id,
                  name: opt.name,
                  color: opt.color,
                  group: opt.group,
                })),
                ...(prop.default_status ? { defaultStatus: prop.default_status } : {}),
              }
            : prop.options
              ? { options: prop.options.map((opt) => ({ name: opt.name, color: opt.color })) }
              : {}),
        })),
        views: config.views.map((view) => ({
          id: view.id,
          name: view.name,
          kind: view.kind,
          ...(view.group_by ? { groupBy: view.group_by } : {}),
          ...(view.date_by ? { dateBy: view.date_by } : {}),
          ...(view.card_preview ? { cardPreview: view.card_preview } : {}),
          ...(view.card_properties ? { cardProperties: [...view.card_properties] } : {}),
        })),
        rows: exportedRows,
        totalRowCount: rowRecords.length,
      },
    };
  });

  return {
    createDatabase,
    upsertDatabaseRows,
    readDatabaseExport,
  };
}
