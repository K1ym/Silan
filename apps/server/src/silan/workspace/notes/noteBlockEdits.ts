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
  SilanUpdateNoteBlocksInput,
} from "@t3tools/contracts/silan/notes";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import type { Block } from "@t3tools/notes/core/types";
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
import type * as SqlError from "effect/sql/SqlError";

import type * as SilanStore from "../../foundation/SilanStore.ts";
import type * as SilanWorkObjects from "../SilanWorkObjects.ts";
import {
  checkRevision,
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
const validBlock = Schema.is(SilanNoteBlockData);

export interface NoteBlockEditsDeps {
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

  return {
    updateBlocks,
    deleteBlocks,
    moveBlocks,
  };
}
