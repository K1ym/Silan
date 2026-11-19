import {
  AliceMatter,
  AliceMatterId,
  AlicePrincipalId,
  AliceRevision,
  type AliceExperienceRef,
} from "@t3tools/contracts/alice/domain";
import {
  AliceMatterError,
  AliceValidationError,
  type AliceAccessDeniedError,
  type AliceListMattersInput,
  type AliceMutateMatterInput,
} from "@t3tools/contracts/alice/protocol";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  AliceRunStore,
  type AliceMatterAnchor,
  type AliceRunScope,
} from "../foundation/AliceRunStore.ts";
import { AliceStore, type AliceOwner } from "../foundation/AliceStore.ts";
import { matterEligibility } from "./AliceContextEligibility.ts";
import { AliceExperiences } from "./AliceExperiences.ts";
import { AliceMemoryIndex } from "./AliceMemoryIndex.ts";

const alice = AlicePrincipalId.make("alice");
const decode = Schema.decodeUnknownSync(AliceMatter);
type Row = Omit<AliceMatter, "source" | "adopted"> &
  AliceExperienceRef & { readonly position: number; readonly adopted: number };

function fromRow({ experienceId, experienceRevision, adopted, ...row }: Row) {
  return decode({ ...row, adopted: adopted === 1, source: { experienceId, experienceRevision } });
}

export function normalizeMatterTitle(title: string) {
  return title.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

const transitions = {
  confirm: { from: ["candidate", "abandoned"], to: "active" },
  pause: { from: ["active"], to: "paused" },
  complete: { from: ["active", "paused"], to: "completed" },
  abandon: { from: ["candidate", "active", "paused", "completed"], to: "abandoned" },
  reopen: { from: ["paused", "completed", "abandoned"], to: "active" },
} satisfies Record<string, { from: AliceMatter["status"][]; to: AliceMatter["status"] }>;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const store = yield* AliceStore;
  const runs = yield* AliceRunStore;
  const experiences = yield* AliceExperiences;
  const index = yield* AliceMemoryIndex;
  const columns = sql`
    position, adopted, matter_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
    author_principal_id AS authorPrincipalId, conversation_id AS conversationId, revision,
    title, summary, open_question AS openQuestion, origin, status,
    experience_id AS experienceId, experience_revision AS experienceRevision,
    created_at AS createdAt, updated_at AS updatedAt
  `;
  const scoped = (owner: Pick<AliceOwner, "environmentId" | "ownerScope">) => sql`
    environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
  `;

  const list = Effect.fn("AliceMatters.list")(function* (
    owner: AliceOwner,
    { before }: AliceListMattersInput,
    modelOnly = false,
  ) {
    const limit = modelOnly ? 4 : 20;
    const rows = yield* sql<Row>`
      SELECT ${columns} FROM alice_matters m WHERE ${scoped(owner)}
        ${modelOnly ? sql`AND ${matterEligibility(sql, "list")}` : sql``}
        ${before === undefined ? sql`` : sql`AND position < ${before}`}
      ORDER BY position DESC LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const page = rows.slice(0, limit);
    return {
      entries: page.map(fromRow),
      nextCursor: rows.length > limit ? (page.at(-1)?.position ?? null) : null,
    };
  });

  const isActive = Effect.fn("AliceMatters.isActive")(function* (
    owner: AliceOwner,
    matterId: AliceMatterId,
  ) {
    const [row] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM alice_matters m WHERE ${scoped(owner)}
        AND matter_id = ${matterId} AND ${matterEligibility(sql, "context")}
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const forContext = Effect.fn("AliceMatters.forContext")(
    function* (
      scope: AliceRunScope,
      query: string,
      anchors: ReadonlyArray<AliceMatterAnchor> = [],
    ) {
      const positions = yield* index.retrieveMatterPositions(scope, query);
      const revisions = new Map(anchors.map(({ matterId, revision }) => [matterId, revision]));
      const rows = yield* sql<Row>`
        SELECT ${columns} FROM alice_matters m
        WHERE ${scoped(scope)} AND ${matterEligibility(sql, "context")} AND (
          position IN (
            SELECT position FROM alice_matters m WHERE ${scoped(scope)} AND ${matterEligibility(sql, "context")}
              AND conversation_id = ${scope.conversationId}
            ORDER BY updated_at DESC, position DESC LIMIT 3
          )
          ${positions.length ? sql`OR position IN ${sql.in(positions)}` : sql``}
          ${anchors.length ? sql`OR matter_id IN ${sql.in([...revisions.keys()])}` : sql``}
        )
        ORDER BY updated_at DESC, position DESC
      `;
      const byPosition = new Map(rows.map((row) => [row.position, row]));
      const related = positions.flatMap((position) => {
        const row = byPosition.get(position);
        return row ? [row] : [];
      });
      const carried = rows.filter((row) => revisions.get(row.id) === row.revision);
      const local = rows.filter((row) => row.conversationId === scope.conversationId);
      return [...new Set([...related, ...carried, ...local])].slice(0, 4).map(fromRow);
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.orDie),
  );

  const activeForContext = Effect.fn("AliceMatters.activeForContext")(function* (
    scope: AliceRunScope,
    limit: number,
  ) {
    const rows = yield* sql<Row>`
      SELECT ${columns} FROM alice_matters m WHERE ${scoped(scope)} AND ${matterEligibility(sql, "context")}
      ORDER BY updated_at DESC, position DESC LIMIT ${limit}
    `.pipe(Effect.orDie);
    return rows.map(fromRow);
  });

  const capture = Effect.fn("AliceMatters.capture")(function* (
    owner: AliceOwner,
    { conversationId }: AliceMutateMatterInput,
    sourceMessageId: Parameters<typeof experiences.captureMessage>[1],
    now: string,
  ) {
    if (!conversationId) return yield* new AliceMatterError({ reason: "sourceNotFound" });
    const conversation = yield* store.readConversation(owner, conversationId);
    if (conversation.lifecycle !== "active") {
      return yield* new AliceValidationError({ reason: "conversationArchived" });
    }
    return yield* experiences
      .captureMessage({ ...owner, conversationId }, sourceMessageId, now)
      .pipe(Effect.mapError(() => new AliceMatterError({ reason: "sourceNotFound" })));
  });

  const mutate = Effect.fn("AliceMatters.mutate")(
    (
      authorize: Effect.Effect<AliceOwner, AliceAccessDeniedError>,
      input: AliceMutateMatterInput,
      actor: "client" | "alice",
    ) =>
      store.commitMatter(
        authorize,
        input,
        actor,
        Effect.fn("AliceMatters.applyChange")(function* (owner, now) {
          const { change } = input;
          if (change.action === "create") {
            const source = yield* capture(owner, input, change.sourceMessageId, now);
            if (change.origin === "aliceInferred") {
              const candidates = yield* sql<Row>`
                SELECT ${columns} FROM alice_matters WHERE ${scoped(owner)}
                  AND origin = 'aliceInferred' AND status = 'candidate'
                  AND experience_id = ${source.experienceId}
                  AND experience_revision = ${source.experienceRevision}
                ORDER BY position
              `.pipe(Effect.orDie);
              const title = normalizeMatterTitle(change.title);
              const existing = candidates.find((row) => normalizeMatterTitle(row.title) === title);
              if (existing) {
                return {
                  matter: fromRow(existing),
                  scopeContextEpoch: yield* store.readEpoch(owner),
                  unchanged: true as const,
                };
              }
            }
            const matter: AliceMatter = {
              id: AliceMatterId.make(yield* random.uuidV4()),
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              authorPrincipalId: actor === "alice" ? alice : owner.principalId,
              conversationId:
                change.linkConversation === false ? null : (input.conversationId ?? null),
              revision: AliceRevision.make(1),
              title: change.title,
              summary: change.summary,
              openQuestion: change.openQuestion ?? null,
              origin: change.origin,
              status: change.origin === "userStated" ? "active" : "candidate",
              adopted: change.origin === "userStated",
              source,
              createdAt: now,
              updatedAt: now,
            };
            const [row] = yield* sql<{ position: number }>`
              INSERT INTO alice_matters (
                environment_id, owner_scope, matter_id, author_principal_id, conversation_id,
                revision, title, summary, open_question, origin, status, experience_id,
                experience_revision, created_at, updated_at, adopted
              ) VALUES (
                ${matter.environmentId}, ${matter.ownerScope}, ${matter.id}, ${matter.authorPrincipalId},
                ${matter.conversationId}, ${matter.revision}, ${matter.title}, ${matter.summary},
                ${matter.openQuestion}, ${matter.origin}, ${matter.status}, ${source.experienceId},
                ${source.experienceRevision}, ${now}, ${now}, ${Number(matter.status === "active")}
              ) RETURNING position
            `.pipe(Effect.orDie);
            if (!row) return yield* Effect.die("Alice matter insert returned no position.");
            if (matter.status === "active") yield* index.addMatter(row.position, matter);
            return { matter, scopeContextEpoch: yield* store.readEpoch(owner) };
          }

          const [row] = yield* sql<Row>`
            SELECT ${columns} FROM alice_matters
            WHERE ${scoped(owner)} AND matter_id = ${change.matterId}
          `.pipe(Effect.orDie);
          if (!row || (actor === "alice" && !row.adopted)) {
            return yield* new AliceMatterError({ reason: "notFound" });
          }
          if (
            (change.action === "confirm" && (actor !== "client" || row.adopted === 1)) ||
            (change.action === "reopen" && !row.adopted)
          ) {
            return yield* new AliceMatterError({ reason: "invalidChange" });
          }
          if (row.revision !== change.expectedRevision) {
            return yield* new AliceMatterError({ reason: "revisionConflict" });
          }
          const previous = fromRow(row);
          let matter: AliceMatter = {
            ...previous,
            revision: AliceRevision.make(previous.revision + 1),
            updatedAt: now,
          };
          if (change.action === "revise") {
            if (row.status === "abandoned" || row.status === "completed") {
              return yield* new AliceMatterError({ reason: "invalidChange" });
            }
            matter = {
              ...matter,
              title: change.title,
              summary: change.summary,
              openQuestion: change.openQuestion ?? null,
              source: change.sourceMessageId
                ? yield* capture(owner, input, change.sourceMessageId, now)
                : previous.source,
            };
          } else {
            const { from, to } = transitions[change.action];
            if (!(from as ReadonlyArray<AliceMatter["status"]>).includes(row.status)) {
              return yield* new AliceMatterError({ reason: "invalidChange" });
            }
            matter = {
              ...matter,
              status: to,
              adopted: row.adopted === 1 || change.action === "confirm",
            };
          }
          yield* sql`
            UPDATE alice_matters SET revision = ${matter.revision}, title = ${matter.title},
              summary = ${matter.summary}, open_question = ${matter.openQuestion}, status = ${matter.status},
              experience_id = ${matter.source.experienceId}, experience_revision = ${matter.source.experienceRevision},
              updated_at = ${now}, adopted = ${Number(row.adopted === 1 || change.action === "confirm")}
            WHERE position = ${row.position}
          `.pipe(Effect.orDie);

          if (previous.status === "active") yield* index.removeMatter(row.position, previous);
          if (matter.status === "active") yield* index.addMatter(row.position, matter);
          if (matter.status === "abandoned") yield* runs.clearScopeCheckpoints(owner);
          const scopeContextEpoch =
            previous.status === "active" || matter.status === "abandoned"
              ? yield* store.advanceEpoch(owner, now)
              : yield* store.readEpoch(owner);
          return { matter, scopeContextEpoch };
        }),
      ),
  );

  return { list, isActive, forContext, activeForContext, mutate };
});

export class AliceMatters extends Context.Service<AliceMatters, Effect.Success<typeof make>>()(
  "t3/alice/memory/AliceMatters",
) {}

export const layer = Layer.effect(AliceMatters, make);
