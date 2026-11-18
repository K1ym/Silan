import { AliceRevision, type AliceWorkObjectId } from "@t3tools/contracts/alice/domain";
import {
  AliceNoteError,
  type AliceNoteActor,
  type AliceWorkObject,
} from "@t3tools/contracts/alice/notes";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import type { AliceOwner } from "../foundation/AliceStore.ts";

type Lifecycle = AliceWorkObject["lifecycle"] | "deleted";
type ObjectRow = Pick<AliceWorkObject, "id" | "kind" | "revision" | "createdAt" | "updatedAt"> & {
  readonly lifecycle: Lifecycle;
  readonly readOnly: number;
  readonly createdActor: AliceNoteActor;
  readonly updatedActor: AliceNoteActor;
  readonly hasOtherActor: number;
};

const asWorkObject = (
  owner: AliceOwner,
  row: ObjectRow,
  lifecycle: AliceWorkObject["lifecycle"],
): AliceWorkObject => {
  const { id, kind, revision, createdAt, updatedAt } = row;
  const { environmentId, ownerScope, principalId } = owner;
  const createdBy = { principalId, actor: row.createdActor };
  return {
    id,
    kind,
    revision,
    createdAt,
    updatedAt,
    environmentId,
    ownerScope,
    lifecycle,
    readOnly: row.readOnly === 1,
    createdBy,
    updatedBy: { principalId, actor: row.updatedActor },
    participants:
      row.hasOtherActor === 0
        ? [createdBy]
        : [createdBy, { principalId, actor: row.createdActor === "client" ? "alice" : "client" }],
  };
};

export class AliceWorkObjects extends Context.Service<
  AliceWorkObjects,
  {
    readonly read: (
      owner: AliceOwner,
      id: AliceWorkObjectId,
    ) => Effect.Effect<AliceWorkObject, AliceNoteError>;
    readonly list: (
      owner: AliceOwner,
      lifecycle: AliceWorkObject["lifecycle"],
      after: AliceWorkObjectId | undefined,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<AliceWorkObject>>;
    readonly create: (
      owner: AliceOwner,
      id: AliceWorkObjectId,
      actor: AliceNoteActor,
      now: string,
    ) => Effect.Effect<AliceWorkObject, AliceNoteError | SqlError.SqlError>;
    readonly revise: (
      object: AliceWorkObject,
      lifecycle: Lifecycle,
      readOnly: boolean,
      actor: AliceNoteActor,
      now: string,
    ) => Effect.Effect<AliceRevision, SqlError.SqlError>;
  }
>()("t3/alice/workspace/AliceWorkObjects") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = sql`object_id AS id, kind, revision, lifecycle, read_only AS readOnly,
    created_at AS createdAt, updated_at AS updatedAt, created_actor AS createdActor,
    updated_actor AS updatedActor, has_other_actor AS hasOtherActor`;

  const read = Effect.fn("AliceWorkObjects.read")(function* (
    owner: AliceOwner,
    id: AliceWorkObjectId,
  ) {
    const [row] = yield* sql<ObjectRow>`
      SELECT ${columns} FROM alice_work_objects
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND object_id = ${id}
    `.pipe(Effect.orDie);
    if (!row || row.lifecycle === "deleted") {
      return yield* new AliceNoteError({
        objectId: id,
        reason: "notFound",
        ...(row ? { deletedRevision: row.revision } : {}),
      });
    }
    return asWorkObject(owner, row, row.lifecycle);
  });

  const list = Effect.fn("AliceWorkObjects.list")(function* (
    owner: AliceOwner,
    lifecycle: AliceWorkObject["lifecycle"],
    after: AliceWorkObjectId | undefined,
    limit: number,
  ) {
    const rows = yield* sql<ObjectRow>`
      SELECT ${columns} FROM alice_work_objects
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND kind = 'note' AND lifecycle = ${lifecycle} AND object_id > ${after ?? ""}
      ORDER BY object_id LIMIT ${limit}
    `.pipe(Effect.orDie);
    return rows.map((row) => asWorkObject(owner, row, lifecycle));
  });

  const create = Effect.fn("AliceWorkObjects.create")(function* (
    owner: AliceOwner,
    id: AliceWorkObjectId,
    actor: AliceNoteActor,
    now: string,
  ) {
    const [row] = yield* sql<ObjectRow>`
      INSERT INTO alice_work_objects (
        environment_id, owner_scope, object_id, kind, revision, lifecycle, read_only,
        created_at, updated_at, created_actor, updated_actor, has_other_actor
      ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${id}, 'note', 1, 'active', 0,
        ${now}, ${now}, ${actor}, ${actor}, 0)
      ON CONFLICT (environment_id, owner_scope, object_id) DO NOTHING
      RETURNING ${columns}
    `;
    if (!row) return yield* new AliceNoteError({ objectId: id, reason: "exists" });
    return asWorkObject(owner, row, "active");
  });

  const revise = Effect.fn("AliceWorkObjects.revise")(function* (
    object: AliceWorkObject,
    lifecycle: Lifecycle,
    readOnly: boolean,
    actor: AliceNoteActor,
    now: string,
  ) {
    const revision = AliceRevision.make(object.revision + 1);
    yield* sql`
      UPDATE alice_work_objects
      SET revision = ${revision}, lifecycle = ${lifecycle}, read_only = ${readOnly ? 1 : 0},
        updated_at = ${now}, updated_actor = ${actor},
        has_other_actor = (has_other_actor OR created_actor <> ${actor})
      WHERE environment_id = ${object.environmentId} AND owner_scope = ${object.ownerScope}
        AND object_id = ${object.id}
    `;
    return revision;
  });

  return AliceWorkObjects.of({ read, list, create, revise });
});

export const layer = Layer.effect(AliceWorkObjects, make);
