import {
  AliceMemory,
  AliceMemoryId,
  AlicePrincipalId,
  AliceRevision,
  type AliceExperienceRef,
} from "@t3tools/contracts/alice/domain";
import {
  AliceMemoryError,
  AliceValidationError,
  type AliceAccessDeniedError,
  type AliceInspectMemoryInput,
  type AliceListMemoriesInput,
  type AliceMutateMemoryInput,
} from "@t3tools/contracts/alice/protocol";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { AliceRunStore } from "../foundation/AliceRunStore.ts";
import { AliceStore, type AliceOwner } from "../foundation/AliceStore.ts";
import { AliceExperiences } from "./AliceExperiences.ts";
import { AliceMemoryIndex, type MemoryRetriever } from "./AliceMemoryIndex.ts";

const decodeMemory = Schema.decodeUnknownSync(AliceMemory);
const alicePrincipal = AlicePrincipalId.make("alice");
const PAGE_SIZE = 20;

type Row = Omit<AliceMemory, "source" | "reference"> &
  AliceExperienceRef & {
    readonly position: number;
    readonly lineageId: AliceMemoryId;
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
}: Row): AliceMemory {
  return decodeMemory({
    ...row,
    source: { experienceId, experienceRevision },
    reference:
      referenceKind === null
        ? null
        : { kind: referenceKind, id: referenceId, revision: referenceRevision },
  });
}

type Recall = Pick<
  AliceMemory,
  "id" | "revision" | "text" | "kind" | "origin" | "source" | "reference"
>;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* AliceStore;
  const runs = yield* AliceRunStore;
  const experiences = yield* AliceExperiences;
  const index = yield* AliceMemoryIndex;
  const random = yield* SecureRandom.SecureRandom;

  const columns = sql`
    position, memory_id AS id, lineage_id AS lineageId, environment_id AS environmentId,
    owner_scope AS ownerScope, conversation_id AS conversationId, author_principal_id AS authorPrincipalId,
    revision, text, kind, origin, status, experience_id AS experienceId, experience_revision AS experienceRevision,
    reference_kind AS referenceKind, reference_id AS referenceId, reference_revision AS referenceRevision,
    superseded_by AS supersededBy, created_at AS createdAt, updated_at AS updatedAt
  `;
  const scoped = (owner: Pick<AliceOwner, "environmentId" | "ownerScope">) => sql`
    environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
  `;

  const list = Effect.fn("AliceMemory.list")(function* (
    owner: AliceOwner,
    { before }: AliceListMemoriesInput,
  ) {
    const rows = yield* sql<Row>`
      SELECT ${columns} FROM alice_memories WHERE ${scoped(owner)}
        ${before === undefined ? sql`` : sql`AND position < ${before}`}
      ORDER BY position DESC LIMIT ${PAGE_SIZE + 1}
    `.pipe(Effect.orDie);
    const page = rows.slice(0, PAGE_SIZE);
    return {
      entries: page.map(fromRow),
      nextCursor: rows.length > PAGE_SIZE ? (page.at(-1)?.position ?? null) : null,
    };
  });

  const requireCurrent = Effect.fn("AliceMemory.requireCurrent")(function* (
    owner: AliceOwner,
    { memoryId, expectedRevision }: AliceInspectMemoryInput,
  ) {
    const [row] = yield* sql<Row>`
      SELECT ${columns} FROM alice_memories WHERE ${scoped(owner)} AND memory_id = ${memoryId}
    `.pipe(Effect.orDie);
    if (!row) return yield* new AliceMemoryError({ reason: "notFound" });
    if (row.revision !== expectedRevision || row.status === "superseded") {
      return yield* new AliceMemoryError({ reason: "revisionConflict" });
    }
    return row;
  });

  const inspect = Effect.fn("AliceMemory.inspect")(
    function* (owner: AliceOwner, input: AliceInspectMemoryInput) {
      const current = yield* requireCurrent(owner, input);
      const rows = yield* sql<Row>`
        SELECT ${columns} FROM alice_memories WHERE ${scoped(owner)} AND lineage_id = ${current.lineageId}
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

  const retrieve: MemoryRetriever<Recall>["retrieve"] = Effect.fn("AliceMemory.retrieve")(
    function* (scope, query) {
      const positions = yield* index.retrieveMemoryPositions(scope, query);
      if (positions.length === 0) return [];
      const rows = yield* sql<Row>`
        SELECT ${columns} FROM alice_memories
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

  const insert = Effect.fn("AliceMemory.insert")(function* (
    entry: AliceMemory,
    lineageId: AliceMemoryId,
  ) {
    const [row] = yield* sql<{ position: number }>`
      INSERT INTO alice_memories (
        environment_id, owner_scope, memory_id, lineage_id, conversation_id, author_principal_id,
        revision, text, kind, origin, status, experience_id, experience_revision,
        reference_kind, reference_id, reference_revision, created_at, updated_at
      ) VALUES (
        ${entry.environmentId}, ${entry.ownerScope}, ${entry.id}, ${lineageId},
        ${entry.conversationId}, ${entry.authorPrincipalId}, ${entry.revision}, ${entry.text},
        ${entry.kind}, ${entry.origin}, ${entry.status}, ${entry.source.experienceId},
        ${entry.source.experienceRevision}, ${entry.reference?.kind ?? null},
        ${entry.reference?.id ?? null}, ${entry.reference?.revision ?? null}, ${entry.createdAt}, ${entry.updatedAt}
      ) RETURNING position
    `.pipe(Effect.orDie);
    if (!row) return yield* Effect.die("Alice memory insert returned no position.");
    yield* index.addMemory(row.position, entry);
  });

  const eraseLineage = Effect.fn("AliceMemory.eraseLineage")(function* (
    owner: AliceOwner,
    previous: Row,
  ) {
    // The enclosing write transaction pins the connection while secure_delete is enabled.
    const [pragma] = yield* sql<{ secure_delete: number }>`PRAGMA secure_delete`.pipe(Effect.orDie);
    yield* Effect.acquireUseRelease(
      sql`PRAGMA secure_delete = ON`.pipe(Effect.orDie),
      () =>
        Effect.gen(function* () {
          if (previous.status === "active") yield* index.removeMemory(previous.position);
          yield* sql`
          DELETE FROM alice_memories WHERE ${scoped(owner)} AND lineage_id = ${previous.lineageId}
        `.pipe(Effect.orDie);
          yield* runs.clearScopeCheckpoints(owner);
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

  const mutate = Effect.fn("AliceMemory.mutate")(
    (
      authorize: Effect.Effect<AliceOwner, AliceAccessDeniedError>,
      input: AliceMutateMemoryInput,
      actor: "client" | "alice",
    ) =>
      store.commitMemory(
        authorize,
        input,
        actor,
        Effect.fn("AliceMemory.applyChange")(function* (owner, now) {
          const { change, conversationId } = input;
          const previous = "memoryId" in change ? yield* requireCurrent(owner, change) : undefined;
          if (
            change.action === "revise" &&
            (previous?.status === "candidate" ||
              (actor === "alice" && previous?.status !== "active"))
          ) {
            return yield* new AliceMemoryError({ reason: "invalidChange" });
          }
          const revision = AliceRevision.make((previous?.revision ?? 0) + 1);
          const authorPrincipalId = actor === "alice" ? alicePrincipal : owner.principalId;

          if (change.action === "record" || change.action === "revise") {
            let source: AliceExperienceRef;
            let sourceConversationId: typeof conversationId;
            if (change.sourceMessageId !== undefined) {
              const conversation = yield* store.readConversation(owner, conversationId);
              if (conversation.lifecycle !== "active") {
                return yield* new AliceValidationError({ reason: "conversationArchived" });
              }
              source = yield* experiences
                .captureMessage({ ...owner, conversationId }, change.sourceMessageId, now)
                .pipe(Effect.mapError(() => new AliceMemoryError({ reason: "sourceNotFound" })));
              sourceConversationId = conversationId;
            } else if (previous && actor === "client") {
              source = fromRow(previous).source;
              sourceConversationId = previous.conversationId;
            } else {
              return yield* new AliceMemoryError({ reason: "sourceNotFound" });
            }
            const origin = change.action === "record" ? change.origin : "userStated";
            const id = AliceMemoryId.make(yield* random.uuidV4());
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
                reference: previous
                  ? fromRow(previous).reference
                  : "reference" in change
                    ? (change.reference ?? null)
                    : null,
                supersededBy: null,
                createdAt: now,
                updatedAt: now,
              },
              previous?.lineageId ?? id,
            );
            if (previous) {
              yield* sql`
                UPDATE alice_memories SET status = 'superseded', superseded_by = ${id}, updated_at = ${now}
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
            return yield* new AliceMemoryError({ reason: "invalidChange" });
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
            return yield* new AliceMemoryError({ reason: "invalidChange" });
          }
          const status = change.action === "pause" ? "paused" : "active";
          yield* sql`
            UPDATE alice_memories SET status = ${status}, revision = ${revision}, updated_at = ${now}
            WHERE position = ${previous.position}
          `.pipe(Effect.orDie);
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

export class AliceMemoryStore extends Context.Service<
  AliceMemoryStore,
  Effect.Success<typeof make>
>()("t3/alice/memory/AliceMemory/AliceMemoryStore") {}

export const layer = Layer.effect(AliceMemoryStore, make);
