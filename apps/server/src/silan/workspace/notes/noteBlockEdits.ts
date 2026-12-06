import type { CommandId } from "@t3tools/contracts";
import type {
  SilanRevision,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanDeleteNoteBlocksInput,
  SilanMoveNoteBlocksInput,
  type SilanMutateNotesResult,
  type SilanNoteActor,
  SilanNoteBlockData,
  SilanNoteBlockId,
  SilanNoteError,
  type SilanNoteMutation,
  type SilanNoteMutationError,
  SilanReplaceNoteMarkdownInput,
  SilanUpdateNoteBlocksInput,
} from "@t3tools/contracts/silan/notes";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import { descendantsOf, orderedBlocks } from "@t3tools/notes/core/block-tree";
import { createId } from "@t3tools/notes/core/ids";
import type { Block } from "@t3tools/notes/core/types";
import { markdownToBlockTree } from "@t3tools/notes/editor/adapters";
import { ordersBetween } from "@t3tools/notes/editor/editor-commands";
import {
  deleteBlocks as deleteModelBlocks,
  moveBlocks as moveModelBlocks,
  updateBlocks as updateModelBlocks,
  type Model,
} from "@t3tools/notes/model/operations";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import type * as SilanStore from "../../foundation/SilanStore.ts";
import type * as SilanWorkObjects from "../SilanWorkObjects.ts";
import {
  checkRevision,
  maxPageBlocks,
  pageState,
  type SilanNoteBotAuthor,
  type StoredPage,
} from "./noteHistory.ts";

type Authorize = Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>;
type Change = SilanMutateNotesResult["changes"][number];

const strict = { onExcessProperty: "error" } as const;
const decodeUpdateBlocks = Schema.decodeUnknownResult(SilanUpdateNoteBlocksInput, strict);
const decodeDeleteBlocks = Schema.decodeUnknownResult(SilanDeleteNoteBlocksInput, strict);
const decodeMoveBlocks = Schema.decodeUnknownResult(SilanMoveNoteBlocksInput, strict);
const decodeReplaceMarkdown = Schema.decodeUnknownResult(SilanReplaceNoteMarkdownInput, strict);
const validBlock = Schema.is(SilanNoteBlockData);
const maxBlockEditChanges = 64;

export interface NoteBlockEditsDeps {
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

export function makeNoteBlockEdits(deps: NoteBlockEditsDeps) {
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
            puts.length + deletes.length > maxBlockEditChanges ||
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

  const replaceMarkdown = Effect.fn("SilanNotes.replaceMarkdown")(function* (
    authorize: Authorize,
    input: SilanReplaceNoteMarkdownInput,
    actor: SilanNoteActor,
    botAuthor?: SilanNoteBotAuthor,
  ) {
    const decoded = decodeReplaceMarkdown(input);
    const invalid = new SilanNoteError({ objectId: input.objectId, reason: "invalidChange" });
    if (Result.isFailure(decoded)) {
      yield* authorize;
      return yield* invalid;
    }
    const { commandId, objectId, expectedRevision, markdown, targetBlockIds } = decoded.success;
    return yield* commitNotes(
      authorize,
      {
        commandId,
        objectId,
        fingerprint: [
          "replaceMarkdown",
          objectId,
          expectedRevision,
          stableStringify({ markdown, targetBlockIds }),
          botAuthor?.botId ?? null,
        ],
      },
      actor,
      (owner, now) =>
        Effect.gen(function* () {
          const current = yield* objects.read(owner, objectId);
          yield* checkRevision(objectId, expectedRevision, current.revision);
          if (current.readOnly) {
            return yield* new SilanNoteError({ objectId, reason: "readOnly" });
          }
          if (current.lifecycle !== "active") return yield* invalid;
          const storedPage = yield* readPage(owner, objectId);
          if (storedPage.kind !== "document") return yield* invalid;
          const blockTree = yield* readBlocks(owner, objectId);
          const fragment = markdownToBlockTree(markdown, () => createId("block"));
          const fragmentRoots = orderedBlocks(fragment);
          if (fragmentRoots.length === 0) return yield* invalid;

          let placedBlocks: Array<Block>;
          let deleteIds: Array<SilanNoteBlockId>;
          if (targetBlockIds === undefined) {
            const existingBlocks = Object.values(blockTree.by_id);
            if (existingBlocks.some((block) => block.kind === "page")) return yield* invalid;
            deleteIds = existingBlocks.map((block) => SilanNoteBlockId.make(block.id));
            placedBlocks = Object.values(fragment.by_id);
          } else {
            for (const targetId of targetBlockIds) {
              if (!Object.hasOwn(blockTree.by_id, targetId)) {
                return yield* new SilanNoteError({ objectId, reason: "blockNotFound" });
              }
            }
            const deleteSet = new Set<string>();
            for (const targetId of targetBlockIds) {
              deleteSet.add(targetId);
              for (const descendant of descendantsOf(blockTree, targetId)) {
                deleteSet.add(descendant.id);
              }
            }
            for (const id of deleteSet) {
              if (blockTree.by_id[id]?.kind === "page") return yield* invalid;
            }
            // If targetBlockIds[0] sits inside another targeted ancestor, anchor at the highest deleted ancestor so the inserted blocks never inherit a deleted parent.
            let anchor = blockTree.by_id[targetBlockIds[0]!]!;
            while (anchor.parent_id !== null && deleteSet.has(anchor.parent_id)) {
              const parent = blockTree.by_id[anchor.parent_id];
              if (!parent) break;
              anchor = parent;
            }
            const anchorParentId = anchor.parent_id;
            const siblings = orderedBlocks(blockTree, anchorParentId);
            const anchorIndex = siblings.findIndex((block) => block.id === anchor.id);
            let leftOrder: number | undefined;
            for (let i = anchorIndex - 1; i >= 0; i -= 1) {
              if (!deleteSet.has(siblings[i]!.id)) {
                leftOrder = siblings[i]!.order;
                break;
              }
            }
            let rightOrder: number | undefined;
            for (let i = anchorIndex + 1; i < siblings.length; i += 1) {
              if (!deleteSet.has(siblings[i]!.id)) {
                rightOrder = siblings[i]!.order;
                break;
              }
            }
            const orders = ordersBetween(leftOrder, rightOrder, fragmentRoots.length);
            const rootUpdates = new Map(
              fragmentRoots.map((root, index) => [
                root.id,
                { ...root, parent_id: anchorParentId, order: orders[index]! },
              ]),
            );
            placedBlocks = Object.values(fragment.by_id).map(
              (block) => rootUpdates.get(block.id) ?? block,
            );
            deleteIds = Array.from(deleteSet, (id) => SilanNoteBlockId.make(id));
          }

          if (
            Object.keys(blockTree.by_id).length - deleteIds.length + placedBlocks.length >
            maxPageBlocks
          ) {
            return yield* new SilanNoteError({ objectId, reason: "pageTooLarge" });
          }
          const createdIds = placedBlocks.map((block) => SilanNoteBlockId.make(block.id));
          if (new Set(createdIds).size !== createdIds.length) return yield* invalid;
          const [existing] = yield* sql`
            SELECT block_id FROM silan_note_blocks
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
              AND object_id = ${objectId} AND block_id IN ${sql.in(createdIds)}
            LIMIT 1
          `;
          if (existing) return yield* invalid;

          const resolvedBlocks = yield* resolveAgentWikilinksInBlocks(
            owner,
            current.spaceId ?? null,
            placedBlocks,
          );
          if (!resolvedBlocks.every(validBlock)) return yield* invalid;
          const change = yield* mutateObject(
            owner,
            {
              action: "edit",
              objectId,
              expectedRevision,
              blocks: [
                ...resolvedBlocks.map((block) => ({ action: "put" as const, block })),
                ...deleteIds.map((blockId) => ({ action: "delete" as const, blockId })),
              ],
            },
            actor,
            now,
            botAuthor,
          );
          return {
            changes: [change],
            createdBlockIds: createdIds,
            scopeContextEpoch: yield* store.readEpoch(owner),
          };
        }),
    );
  });

  return {
    updateBlocks,
    deleteBlocks,
    moveBlocks,
    replaceMarkdown,
  };
}
