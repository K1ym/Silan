import {
  SilanMemory,
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
  type SilanConversationId,
  type SilanExperienceRef,
  type SilanMemoryReference,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanMemoryError,
  SilanValidationError,
  type SilanAccessDeniedError,
  type SilanInspectMemoryInput,
  type SilanListMemoriesInput,
  type SilanMutateMemoryInput,
} from "@t3tools/contracts/silan/protocol";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { SilanStore, type SilanOwner } from "../foundation/SilanStore.ts";
import { SilanExperiences } from "./SilanExperiences.ts";
import { SilanMemoryIndex, type MemoryRetriever } from "./SilanMemoryIndex.ts";
import * as UnifiedMemoryStore from "./SilanMemoryStore.ts";

const decodeMemory = Schema.decodeUnknownSync(SilanMemory);
const silanPrincipal = SilanPrincipalId.make("silan");
const PAGE_SIZE = 20;

type Row = Omit<SilanMemory, "source" | "reference"> & {
  readonly experienceId: SilanExperienceRef["experienceId"] | null;
  readonly experienceRevision: SilanExperienceRef["experienceRevision"] | null;
  readonly position: number;
  readonly lineageId: SilanMemoryId;
  readonly referenceKind: string | null;
  readonly referenceId: string | null;
  readonly referenceRevision: number | null;
};

function fromRow({
  experienceId,
  experienceRevision,
  referenceKind,
  referenceId,
  referenceRevision,
  ...row
}: Row): SilanMemory {
  return decodeMemory({
    ...row,
    source:
      experienceId === null || experienceRevision === null
        ? null
        : { experienceId, experienceRevision },
    reference:
      referenceKind === null
        ? null
        : { kind: referenceKind, id: referenceId, revision: referenceRevision },
  });
}

type Recall = Pick<
  SilanMemory,
  "id" | "revision" | "text" | "kind" | "origin" | "source" | "reference"
>;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* SilanStore;
  const experiences = yield* SilanExperiences;
  const index = yield* SilanMemoryIndex;
  const unifiedStore = yield* UnifiedMemoryStore.SilanMemoryStore;
  const random = yield* SecureRandom.SecureRandom;

  const columns = sql`
    position, memory_id AS id, lineage_id AS lineageId, environment_id AS environmentId,
    owner_scope AS ownerScope, conversation_id AS conversationId, author_principal_id AS authorPrincipalId,
    revision, text, kind, origin, status, experience_id AS experienceId, experience_revision AS experienceRevision,
    reference_kind AS referenceKind, reference_id AS referenceId, reference_revision AS referenceRevision,
    superseded_by AS supersededBy, created_at AS createdAt, updated_at AS updatedAt
  `;
  const scoped = (owner: Pick<SilanOwner, "environmentId" | "ownerScope">) => sql`
    environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
  `;

  const list = Effect.fn("SilanMemory.list")(function* (
    owner: SilanOwner,
    { before }: SilanListMemoriesInput,
  ) {
    const rows = yield* sql<Row>`
      SELECT ${columns} FROM silan_memories WHERE ${scoped(owner)}
        ${before === undefined ? sql`` : sql`AND position < ${before}`}
      ORDER BY position DESC LIMIT ${PAGE_SIZE + 1}
    `.pipe(Effect.orDie);
    const page = rows.slice(0, PAGE_SIZE);
    return {
      entries: page.map(fromRow),
      nextCursor: rows.length > PAGE_SIZE ? (page.at(-1)?.position ?? null) : null,
    };
  });

  const requireCurrent = Effect.fn("SilanMemory.requireCurrent")(function* (
    owner: SilanOwner,
    { memoryId, expectedRevision }: SilanInspectMemoryInput,
  ) {
    const [row] = yield* sql<Row>`
      SELECT ${columns} FROM silan_memories WHERE ${scoped(owner)} AND memory_id = ${memoryId}
    `.pipe(Effect.orDie);
    if (!row) return yield* new SilanMemoryError({ reason: "notFound" });
    if (row.revision !== expectedRevision || row.status === "superseded") {
      return yield* new SilanMemoryError({ reason: "revisionConflict" });
    }
    return row;
  });

  const inspect = Effect.fn("SilanMemory.inspect")(
    function* (owner: SilanOwner, input: SilanInspectMemoryInput) {
      const current = yield* requireCurrent(owner, input);
      const rows = yield* sql<Row>`
        SELECT ${columns} FROM silan_memories WHERE ${scoped(owner)} AND lineage_id = ${current.lineageId}
        ORDER BY position
      `;
      return {
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        revisions: rows.map(fromRow).map(({ id, revision, conversationId, source, reference }) => ({
          memoryId: id,
          revision,
          conversationId,
          source,
          reference,
        })),
      };
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const retrieve: MemoryRetriever<Recall>["retrieve"] = Effect.fn("SilanMemory.retrieve")(
    function* (scope, query) {
      const positions = yield* index.retrieveMemoryPositions(scope, query);
      if (positions.length === 0) return [];
      const rows = yield* sql<Row>`
        SELECT ${columns} FROM silan_memories
        WHERE ${scoped(scope)} AND status = 'active' AND position IN ${sql.in(positions)}
      `;
      const byPosition = new Map(rows.map((row) => [row.position, fromRow(row)]));
      return positions.flatMap((position) => {
        const memory = byPosition.get(position);
        if (!memory) return [];
        const { id, revision, text, kind, origin, source, reference } = memory;
        return [{ id, revision, text, kind, origin, source, reference }];
      });
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.orDie),
  );

  const insert = Effect.fn("SilanMemory.insert")(function* (
    entry: SilanMemory,
    lineageId: SilanMemoryId,
    previousMemoryId?: SilanMemoryId,
  ) {
    const [row] = yield* sql<{ position: number }>`
      INSERT INTO silan_memories (
        environment_id, owner_scope, memory_id, lineage_id, conversation_id, author_principal_id,
        revision, text, kind, origin, status, experience_id, experience_revision,
        reference_kind, reference_id, reference_revision, created_at, updated_at
      ) VALUES (
        ${entry.environmentId}, ${entry.ownerScope}, ${entry.id}, ${lineageId},
        ${entry.conversationId}, ${entry.authorPrincipalId}, ${entry.revision}, ${entry.text},
        ${entry.kind}, ${entry.origin}, ${entry.status}, ${entry.source?.experienceId ?? null},
        ${entry.source?.experienceRevision ?? null}, ${entry.reference?.kind ?? null},
        ${entry.reference?.id ?? null}, ${entry.reference?.revision ?? null}, ${entry.createdAt}, ${entry.updatedAt}
      ) RETURNING position
    `.pipe(Effect.orDie);
    if (!row) return yield* Effect.die("Silan memory insert returned no position.");
    yield* index.addMemory(row.position, entry);
    yield* unifiedStore.syncLegacyMemoryInsert(entry, lineageId, { previousMemoryId });
  });

  const eraseLineage = Effect.fn("SilanMemory.eraseLineage")(function* (
    owner: SilanOwner,
    previous: Row,
  ) {
    // The enclosing write transaction pins the connection while secure_delete is enabled.
    const [pragma] = yield* sql<{ secure_delete: number }>`PRAGMA secure_delete`.pipe(Effect.orDie);
    yield* Effect.acquireUseRelease(
      sql`PRAGMA secure_delete = ON`.pipe(Effect.orDie),
      () =>
        Effect.gen(function* () {
          const lineageRows = yield* sql<{
            readonly conversationId: string | null;
            readonly experienceId: string | null;
            readonly referenceKind: string | null;
            readonly referenceId: string | null;
          }>`
            SELECT conversation_id AS conversationId, experience_id AS experienceId,
              reference_kind AS referenceKind, reference_id AS referenceId
            FROM silan_memories WHERE ${scoped(owner)} AND lineage_id = ${previous.lineageId}
          `.pipe(Effect.orDie);
          const affectedConversations = new Set<string>();
          const expIds = new Set<string>();
          const spaceIds = new Set<string>();
          for (const item of lineageRows) {
            if (item.conversationId !== null) affectedConversations.add(item.conversationId);
            if (item.experienceId !== null) expIds.add(item.experienceId);
            if (
              (item.referenceKind === "space" || item.referenceKind === "matter") &&
              item.referenceId !== null
            ) {
              spaceIds.add(item.referenceId);
            }
          }
          if (expIds.size > 0) {
            const expRows = yield* sql<{ readonly conversationId: string }>`
              SELECT DISTINCT conversation_id AS conversationId
              FROM silan_experiences
              WHERE ${scoped(owner)} AND experience_id IN ${sql.in([...expIds])}
            `.pipe(Effect.orDie);
            for (const item of expRows) affectedConversations.add(item.conversationId);
          }
          if (spaceIds.size > 0) {
            const spaceRows = yield* sql<{ readonly conversationId: string }>`
              SELECT conversation_id AS conversationId
              FROM silan_conversations
              WHERE ${scoped(owner)} AND space_id IN ${sql.in([...spaceIds])}
            `.pipe(Effect.orDie);
            for (const item of spaceRows) affectedConversations.add(item.conversationId);
          }
          if (previous.status === "active") yield* index.removeMemory(previous.position);
          yield* sql`
          DELETE FROM silan_memories WHERE ${scoped(owner)} AND lineage_id = ${previous.lineageId}
        `.pipe(Effect.orDie);
          yield* unifiedStore.eraseLegacyLineage(owner, previous.lineageId, [
            ...affectedConversations,
          ]);
        }),
      () =>
        pragma?.secure_delete === 1
          ? Effect.void
          : (pragma?.secure_delete === 2
              ? sql`PRAGMA secure_delete = FAST`
              : sql`PRAGMA secure_delete = OFF`
            ).pipe(Effect.orDie),
    );
  });

  const resolveSpaceReference = Effect.fn("SilanMemory.resolveSpaceReference")(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId,
  ) {
    const [space] = yield* sql<{ readonly revision: number }>`
      SELECT revision FROM silan_spaces
      WHERE ${scoped(owner)} AND space_id = ${spaceId} AND status <> 'candidate'
      LIMIT 1
    `.pipe(Effect.orDie);
    if (!space) return yield* new SilanValidationError({ reason: "spaceNotFound" });
    return {
      kind: "space" as const,
      id: spaceId,
      revision: SilanRevision.make(space.revision),
    };
  });

  const resolveNextReference = Effect.fn("SilanMemory.resolveNextReference")(function* (
    owner: SilanOwner,
    change: Extract<SilanMutateMemoryInput["change"], { action: "record" | "revise" }>,
    previous: Row | undefined,
  ): Effect.fn.Return<SilanMemoryReference | null, SilanMemoryError | SilanValidationError> {
    if (change.reference !== undefined && change.spaceId !== undefined) {
      return yield* new SilanMemoryError({ reason: "invalidChange" });
    }
    if (change.spaceId !== undefined) {
      return change.spaceId === null ? null : yield* resolveSpaceReference(owner, change.spaceId);
    }
    if (change.reference !== undefined) {
      if (change.reference === null) return null;
      if (change.reference.kind === "space") {
        yield* resolveSpaceReference(owner, change.reference.id);
      }
      return change.reference;
    }
    return previous ? fromRow(previous).reference : null;
  });

  const mutate = Effect.fn("SilanMemory.mutate")(
    (
      authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
      input: SilanMutateMemoryInput,
      actor: "client" | "silan",
    ) =>
      store.commitMemory(
        authorize,
        input,
        actor,
        Effect.fn("SilanMemory.applyChange")(function* (owner, now) {
          const { change, conversationId } = input;
          const previous = "memoryId" in change ? yield* requireCurrent(owner, change) : undefined;
          if (
            change.action === "revise" &&
            (previous?.status === "candidate" ||
              (actor === "silan" &&
                (previous?.status !== "active" ||
                  change.reference !== undefined ||
                  change.spaceId !== undefined)))
          ) {
            return yield* new SilanMemoryError({ reason: "invalidChange" });
          }
          const revision = SilanRevision.make((previous?.revision ?? 0) + 1);
          const authorPrincipalId = actor === "silan" ? silanPrincipal : owner.principalId;

          if (change.action === "record" || change.action === "revise") {
            let source: SilanExperienceRef | null;
            let sourceConversationId: SilanConversationId | null;
            if (change.sourceMessageId !== undefined) {
              if (conversationId === undefined) {
                return yield* new SilanMemoryError({ reason: "sourceNotFound" });
              }
              const conversation = yield* store.readConversation(owner, conversationId);
              if (conversation.lifecycle !== "active") {
                return yield* new SilanValidationError({ reason: "conversationArchived" });
              }
              source = yield* experiences
                .captureMessage({ ...owner, conversationId }, change.sourceMessageId, now)
                .pipe(Effect.mapError(() => new SilanMemoryError({ reason: "sourceNotFound" })));
              sourceConversationId = conversationId;
            } else if (previous && actor === "client") {
              source = fromRow(previous).source;
              sourceConversationId = previous.conversationId;
            } else if (
              change.action === "record" &&
              actor === "client" &&
              change.origin === "userStated"
            ) {
              if (conversationId !== undefined) {
                const conversation = yield* store.readConversation(owner, conversationId);
                if (conversation.lifecycle !== "active") {
                  return yield* new SilanValidationError({ reason: "conversationArchived" });
                }
              }
              source = null;
              sourceConversationId = conversationId ?? null;
            } else {
              return yield* new SilanMemoryError({ reason: "sourceNotFound" });
            }
            const reference = yield* resolveNextReference(owner, change, previous);
            const origin = change.action === "record" ? change.origin : "userStated";
            const id = SilanMemoryId.make(yield* random.uuidV4());
            yield* insert(
              {
                id,
                environmentId: owner.environmentId,
                ownerScope: owner.ownerScope,
                authorPrincipalId,
                conversationId: sourceConversationId,
                revision,
                text: change.text,
                kind: change.kind,
                origin,
                status:
                  previous?.status === "paused"
                    ? "paused"
                    : origin === "userStated"
                      ? "active"
                      : "candidate",
                source,
                reference,
                supersededBy: null,
                createdAt: now,
                updatedAt: now,
              },
              previous?.lineageId ?? id,
              previous?.id,
            );
            if (previous) {
              yield* sql`
                UPDATE silan_memories SET status = 'superseded', superseded_by = ${id}, updated_at = ${now}
                WHERE position = ${previous.position}
              `.pipe(Effect.orDie);
              if (previous.status === "active") yield* index.removeMemory(previous.position);
            }
            return {
              memoryId: id,
              revision,
              deleted: false,
              scopeContextEpoch: previous
                ? yield* store.advanceEpoch(owner, now)
                : yield* store.readEpoch(owner),
            };
          }

          if (actor !== "client" || !previous) {
            return yield* new SilanMemoryError({ reason: "invalidChange" });
          }

          if (change.action === "forget") {
            yield* eraseLineage(owner, previous);
            return {
              memoryId: previous.id,
              revision,
              deleted: true,
              scopeContextEpoch: yield* store.advanceEpoch(owner, now),
            };
          }

          const from = { confirm: "candidate", pause: "active", resume: "paused" } as const;
          if (previous.status !== from[change.action]) {
            return yield* new SilanMemoryError({ reason: "invalidChange" });
          }
          const status = change.action === "pause" ? "paused" : "active";
          yield* sql`
            UPDATE silan_memories SET status = ${status}, revision = ${revision}, updated_at = ${now}
            WHERE position = ${previous.position}
          `.pipe(Effect.orDie);
          yield* unifiedStore.syncLegacyMemoryStatus(owner, previous.id, {
            status,
            revision,
            updatedAt: now,
          });
          if (status === "paused") yield* index.removeMemory(previous.position);
          else
            yield* index.addMemory(previous.position, {
              ...fromRow(previous),
              status,
              revision,
              updatedAt: now,
            });
          return {
            memoryId: previous.id,
            revision,
            deleted: false,
            scopeContextEpoch:
              status === "paused"
                ? yield* store.advanceEpoch(owner, now)
                : yield* store.readEpoch(owner),
          };
        }),
      ),
  );

  return { list, inspect, retrieve, mutate };
});

export class SilanMemoryStore extends Context.Service<
  SilanMemoryStore,
  Effect.Success<typeof make>
>()("t3/silan/memory/SilanMemory/SilanMemoryStore") {}

export const layer = Layer.effect(SilanMemoryStore, make);
