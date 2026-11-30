import type { CommandId } from "@t3tools/contracts";
import { SilanRevision, type SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import {
  type SilanNoteActor,
  SilanNoteError,
  type SilanNoteMutationError,
  SilanMutateNotesResult,
} from "@t3tools/contracts/silan/notes";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlError from "effect/sql/SqlError";

import type { SilanRunScope } from "../SilanRunStore.ts";
import type { Committed, SilanOwner, SilanSharedStore, SilanStoreDeps } from "./shared.ts";

const notesReceiptJson = Schema.fromJsonString(SilanMutateNotesResult);

export interface SilanWorkspaceNoteStore {
  readonly commitNotes: (
    authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
    command: {
      readonly commandId: CommandId;
      readonly objectId: SilanWorkObjectId;
      readonly fingerprint: ReadonlyArray<unknown>;
    },
    actor: SilanNoteActor,
    mutate: (
      owner: SilanOwner,
      now: string,
    ) => Effect.Effect<
      Omit<SilanMutateNotesResult, "receipt">,
      SilanNoteMutationError | SqlError.SqlError
    >,
  ) => Effect.Effect<Committed<SilanMutateNotesResult>, SilanNoteMutationError>;
  readonly hasNoteReference: (
    scope: SilanRunScope,
    objectId: SilanWorkObjectId,
  ) => Effect.Effect<boolean>;
  readonly hasNoteCreation: (
    scope: SilanRunScope,
    objectId: SilanWorkObjectId,
  ) => Effect.Effect<boolean>;
}

export function makeWorkspaceNoteStore(
  deps: SilanStoreDeps,
  shared: SilanSharedStore,
): SilanWorkspaceNoteStore {
  const { sql } = deps;

  const hasNoteReference = Effect.fn("SilanStore.hasNoteReference")(function* (
    scope: SilanRunScope,
    objectId: SilanWorkObjectId,
  ) {
    const [row] = yield* sql`
      SELECT 1 FROM silan_conversation_messages
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND conversation_id = ${scope.conversationId} AND lifecycle = 'active'
        AND json_extract(client_metadata_json, '$.noteReference.objectId') = ${objectId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const hasNoteCreation = Effect.fn("SilanStore.hasNoteCreation")(function* (
    scope: SilanRunScope,
    objectId: SilanWorkObjectId,
  ) {
    const [row] = yield* sql`
      SELECT 1 FROM silan_runs r, json_each(r.activity_json)
      WHERE r.environment_id = ${scope.environmentId} AND r.owner_scope = ${scope.ownerScope}
        AND r.conversation_id = ${scope.conversationId}
        AND json_extract(value, '$.kind') = 'note'
        AND json_extract(value, '$.tool') = 'createNote'
        AND json_extract(value, '$.objectId') = ${objectId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const commitNotes = Effect.fn("SilanStore.commitNotes")(
    function* (
      authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
      command: {
        readonly commandId: CommandId;
        readonly objectId: SilanWorkObjectId;
        readonly fingerprint: ReadonlyArray<unknown>;
      },
      actor: SilanNoteActor,
      mutate: (
        owner: SilanOwner,
        now: string,
      ) => Effect.Effect<
        Omit<SilanMutateNotesResult, "receipt">,
        SilanNoteMutationError | SqlError.SqlError
      >,
    ) {
      const owner = yield* authorize;
      return yield* shared.withReceipt(
        owner,
        authorize,
        "mutateNotes",
        command.commandId,
        [actor, ...command.fingerprint],
        notesReceiptJson,
        (result) =>
          SilanRevision.make(Math.max(...result.changes.map((change) => change.revision))),
        undefined,
        (now) => mutate(owner, now),
      );
    },
    (effect, _authorize, { objectId }) =>
      effect.pipe(
        Effect.catchTags({
          SqlError: () => Effect.fail(new SilanNoteError({ objectId, reason: "saveFailed" })),
        }),
      ),
  );

  return {
    commitNotes,
    hasNoteReference,
    hasNoteCreation,
  };
}
