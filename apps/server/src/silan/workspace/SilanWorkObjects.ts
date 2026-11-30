import {
  SilanRevision,
  type SilanSpaceId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanNoteError,
  type SilanNoteActor,
  type SilanWorkObject,
} from "@t3tools/contracts/silan/notes";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import type { SilanOwner } from "../foundation/SilanStore.ts";

type Lifecycle = SilanWorkObject["lifecycle"] | "deleted";
type ObjectRow = Pick<SilanWorkObject, "id" | "kind" | "revision" | "createdAt" | "updatedAt"> & {
  readonly spaceId: SilanSpaceId | null;
  readonly lifecycle: Lifecycle;
  readonly readOnly: number;
  readonly createdActor: SilanNoteActor;
  readonly updatedActor: SilanNoteActor;
  readonly hasOtherActor: number;
};

const asWorkObject = (
  owner: SilanOwner,
  row: ObjectRow,
  lifecycle: SilanWorkObject["lifecycle"],
): SilanWorkObject => {
  const { id, kind, spaceId, revision, createdAt, updatedAt } = row;
  const { environmentId, ownerScope, principalId } = owner;
  const createdBy = { principalId, actor: row.createdActor };
  return {
    id,
    kind,
    spaceId,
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
        : [createdBy, { principalId, actor: row.createdActor === "client" ? "silan" : "client" }],
  };
};

export class SilanWorkObjects extends Context.Service<
  SilanWorkObjects,
  {
    readonly read: (
      owner: SilanOwner,
      id: SilanWorkObjectId,
    ) => Effect.Effect<SilanWorkObject, SilanNoteError>;
    readonly list: (
      owner: SilanOwner,
      lifecycle: SilanWorkObject["lifecycle"],
      after: SilanWorkObjectId | undefined,
      limit: number,
      spaceId?: SilanSpaceId | null,
    ) => Effect.Effect<ReadonlyArray<SilanWorkObject>>;
    readonly create: (
      owner: SilanOwner,
      id: SilanWorkObjectId,
      actor: SilanNoteActor,
      now: string,
      spaceId?: SilanSpaceId | null,
    ) => Effect.Effect<SilanWorkObject, SilanNoteError | SqlError.SqlError>;
    readonly revise: (
      object: SilanWorkObject,
      lifecycle: Lifecycle,
      readOnly: boolean,
      actor: SilanNoteActor,
      now: string,
      spaceId?: SilanSpaceId | null,
    ) => Effect.Effect<SilanRevision, SqlError.SqlError>;
  }
>()("t3/silan/workspace/SilanWorkObjects") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = sql`object_id AS id, kind, space_id AS spaceId, revision, lifecycle, read_only AS readOnly,
    created_at AS createdAt, updated_at AS updatedAt, created_actor AS createdActor,
    updated_actor AS updatedActor, has_other_actor AS hasOtherActor`;

  const read = Effect.fn("SilanWorkObjects.read")(function* (
    owner: SilanOwner,
    id: SilanWorkObjectId,
  ) {
    const [row] = yield* sql<ObjectRow>`
      SELECT ${columns} FROM silan_work_objects
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND object_id = ${id}
    `.pipe(Effect.orDie);
    if (!row || row.lifecycle === "deleted") {
      return yield* new SilanNoteError({
        objectId: id,
        reason: "notFound",
        ...(row ? { deletedRevision: row.revision } : {}),
      });
    }
    return asWorkObject(owner, row, row.lifecycle);
  });

  const list = Effect.fn("SilanWorkObjects.list")(function* (
    owner: SilanOwner,
    lifecycle: SilanWorkObject["lifecycle"],
    after: SilanWorkObjectId | undefined,
    limit: number,
    spaceId?: SilanSpaceId | null,
  ) {
    const spaceFilter =
      spaceId === undefined
        ? sql``
        : spaceId === null
          ? sql`AND space_id IS NULL`
          : sql`AND space_id = ${spaceId}`;
    const rows = yield* sql<ObjectRow>`
      SELECT ${columns} FROM silan_work_objects
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND kind = 'note' AND lifecycle = ${lifecycle}
        ${spaceFilter}
        AND object_id > ${after ?? ""}
      ORDER BY object_id LIMIT ${limit}
    `.pipe(Effect.orDie);
    return rows.map((row) => asWorkObject(owner, row, lifecycle));
  });

  const create = Effect.fn("SilanWorkObjects.create")(function* (
    owner: SilanOwner,
    id: SilanWorkObjectId,
    actor: SilanNoteActor,
    now: string,
    spaceId: SilanSpaceId | null = null,
  ) {
    const [row] = yield* sql<ObjectRow>`
      INSERT INTO silan_work_objects (
        environment_id, owner_scope, object_id, space_id, kind, revision, lifecycle, read_only,
        created_at, updated_at, created_actor, updated_actor, has_other_actor
      ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${id}, ${spaceId}, 'note', 1, 'active', 0,
        ${now}, ${now}, ${actor}, ${actor}, 0)
      ON CONFLICT (environment_id, owner_scope, object_id) DO NOTHING
      RETURNING ${columns}
    `;
    if (!row) return yield* new SilanNoteError({ objectId: id, reason: "exists" });
    return asWorkObject(owner, row, "active");
  });

  const revise = Effect.fn("SilanWorkObjects.revise")(function* (
    object: SilanWorkObject,
    lifecycle: Lifecycle,
    readOnly: boolean,
    actor: SilanNoteActor,
    now: string,
    spaceId?: SilanSpaceId | null,
  ) {
    const revision = SilanRevision.make(object.revision + 1);
    const nextSpaceId = spaceId === undefined ? (object.spaceId ?? null) : spaceId;
    yield* sql`
      UPDATE silan_work_objects
      SET space_id = ${nextSpaceId}, revision = ${revision}, lifecycle = ${lifecycle},
        read_only = ${readOnly ? 1 : 0}, updated_at = ${now}, updated_actor = ${actor},
        has_other_actor = (has_other_actor OR created_actor <> ${actor})
      WHERE environment_id = ${object.environmentId} AND owner_scope = ${object.ownerScope}
        AND object_id = ${object.id}
    `;
    return revision;
  });

  return SilanWorkObjects.of({ read, list, create, revise });
});

export const layer = Layer.effect(SilanWorkObjects, make);
