import { type SilanSpaceId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { SilanNoteError } from "@t3tools/contracts/silan/notes";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as SilanStore from "../../foundation/SilanStore.ts";
import type * as SilanWorkObjects from "../SilanWorkObjects.ts";
import type { StoredPage } from "./noteHistory.ts";

export function makeNoteSpaceHelpers(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly objects: SilanWorkObjects.SilanWorkObjects["Service"];
  readonly readPage: (
    owner: SilanStore.SilanOwner,
    id: SilanWorkObjectId,
  ) => Effect.Effect<StoredPage>;
}) {
  const { sql, objects, readPage } = deps;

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

  return { ensureValidSpace, resolveParentSpace, propagateDescendantSpace };
}
