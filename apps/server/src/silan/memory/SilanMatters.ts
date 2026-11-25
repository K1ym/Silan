import {
  SilanMatter,
  SilanMatterId,
  SilanPrincipalId,
  SilanRevision,
  type SilanExperienceRef,
  type SilanMessageId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanMatterError,
  SilanValidationError,
  type SilanAccessDeniedError,
  type SilanListMattersInput,
  type SilanMutateMatterInput,
} from "@t3tools/contracts/silan/protocol";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  SilanRunStore,
  type SilanMatterAnchor,
  type SilanRunScope,
} from "../foundation/SilanRunStore.ts";
import { normalizeSpaceTitle } from "../foundation/SilanSpaces.ts";
import { SilanStore, type SilanOwner } from "../foundation/SilanStore.ts";
import { spaceEligibility } from "./SilanContextEligibility.ts";
import { SilanExperiences } from "./SilanExperiences.ts";
import { SilanMemoryIndex } from "./SilanMemoryIndex.ts";

export const normalizeMatterTitle = normalizeSpaceTitle;

const decode = Schema.decodeUnknownSync(SilanMatter);
type Row = Omit<SilanMatter, "source" | "adopted"> &
  SilanExperienceRef & {
    readonly position: number;
    readonly adopted: number;
  };

function fromRow({ position: _position, adopted, experienceId, experienceRevision, ...row }: Row) {
  return decode({ ...row, adopted: adopted === 1, source: { experienceId, experienceRevision } });
}

const silan = SilanPrincipalId.make("silan");
const PAGE_SIZE = 20;
const ACTIVE_LIMIT = 3;
const transitions = {
  confirm: { from: ["candidate"], to: "active" },
  pause: { from: ["active"], to: "paused" },
  complete: { from: ["active", "paused"], to: "completed" },
  abandon: { from: ["candidate", "active", "paused", "completed"], to: "abandoned" },
  reopen: { from: ["paused", "completed", "abandoned"], to: "active" },
} satisfies Record<string, { from: SilanMatter["status"][]; to: SilanMatter["status"] }>;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* SilanStore;
  const runs = yield* SilanRunStore;
  const experiences = yield* SilanExperiences;
  const index = yield* SilanMemoryIndex;
  const random = yield* SecureRandom.SecureRandom;

  // Backed directly by silan_spaces (goal -> summary, next_step -> openQuestion) while
  // legacy callers (MattersPanel / SilanContext / SilanTools) bridge through Slice A.
  const columns = sql`
    m.position, m.space_id AS id, m.environment_id AS environmentId, m.owner_scope AS ownerScope,
    m.author_principal_id AS authorPrincipalId, m.origin_conversation_id AS conversationId,
    m.revision, m.title, m.goal AS summary, m.next_step AS openQuestion,
    m.origin, m.status, m.adopted,
    m.origin_experience_id AS experienceId, m.origin_experience_revision AS experienceRevision,
    m.created_at AS createdAt, m.updated_at AS updatedAt
  `;
  const scoped = (owner: Pick<SilanOwner, "environmentId" | "ownerScope">) => sql`
    m.environment_id = ${owner.environmentId} AND m.owner_scope = ${owner.ownerScope}
  `;

  const list = Effect.fn("SilanMatters.list")(function* (
    owner: SilanOwner,
    { before }: SilanListMattersInput,
    modelOnly = false,
  ) {
    const limit = modelOnly ? 10 : PAGE_SIZE;
    const rows = yield* sql<Row>`
      SELECT ${columns} FROM silan_spaces m WHERE ${scoped(owner)}
        AND m.origin_experience_id IS NOT NULL
        ${modelOnly ? sql`AND ${spaceEligibility(sql, "list")}` : sql``}
        ${before === undefined ? sql`` : sql`AND m.position < ${before}`}
      ORDER BY m.position DESC LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const page = rows.slice(0, limit);
    return {
      entries: page.map(fromRow),
      nextCursor: rows.length > limit ? (page.at(-1)?.position ?? null) : null,
    };
  });

  const isActive = Effect.fn("SilanMatters.isActive")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    matterId: SilanMatterId,
  ) {
    const [row] = yield* sql<{ present: number }>`
      SELECT 1 AS present FROM silan_spaces m WHERE ${scoped(owner)}
        AND m.space_id = ${matterId} AND ${spaceEligibility(sql, "context")}
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const forContext = Effect.fn("SilanMatters.forContext")(
    function* (
      scope: SilanRunScope,
      query: string,
      anchors: ReadonlyArray<SilanMatterAnchor> = [],
    ) {
      const active = yield* sql<Row>`
        SELECT ${columns} FROM silan_spaces m
        WHERE m.origin_experience_id IS NOT NULL AND m.position IN (
          SELECT position FROM (
            SELECT m.position FROM silan_spaces m WHERE ${scoped(scope)} AND ${spaceEligibility(sql, "context")}
              AND m.origin_experience_id IS NOT NULL AND m.origin_conversation_id = ${scope.conversationId}
            ORDER BY m.updated_at DESC, m.position DESC LIMIT ${ACTIVE_LIMIT}
          )
          UNION
          SELECT m.position FROM silan_spaces m WHERE ${scoped(scope)} AND ${spaceEligibility(sql, "context")}
            AND m.origin_experience_id IS NOT NULL
            AND ${
              anchors.length === 0
                ? sql`0`
                : sql.or(
                    anchors.map(
                      ({ matterId, revision }) =>
                        sql`(m.space_id = ${matterId} AND m.revision = ${revision})`,
                    ),
                  )
            }
        )
        ORDER BY (m.origin_conversation_id = ${scope.conversationId}) DESC, m.updated_at DESC, m.position DESC
        LIMIT ${ACTIVE_LIMIT}
      `;
      const positions = yield* index.retrieveSpacePositions(scope, query);
      const recalled =
        positions.length === 0
          ? []
          : yield* sql<Row>`
              SELECT ${columns} FROM silan_spaces m WHERE ${scoped(scope)} AND ${spaceEligibility(sql, "context")}
                AND m.origin_experience_id IS NOT NULL AND m.position IN ${sql.in(positions)}
            `;
      const byPosition = new Map(recalled.map((row) => [row.position, row]));
      const seen = new Set<SilanMatterId>();
      return [
        ...active,
        ...positions.flatMap((position) =>
          byPosition.has(position) ? [byPosition.get(position)!] : [],
        ),
      ].flatMap((row) => {
        if (seen.has(row.id) || seen.size >= ACTIVE_LIMIT) return [];
        seen.add(row.id);
        return [fromRow(row)];
      });
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.orDie),
  );

  const activeForContext = Effect.fn("SilanMatters.activeForContext")(function* (
    scope: SilanRunScope,
    limit: number,
  ) {
    const rows = yield* sql<Row>`
      SELECT ${columns} FROM silan_spaces m WHERE ${scoped(scope)} AND ${spaceEligibility(sql, "context")}
        AND m.origin_experience_id IS NOT NULL
      ORDER BY m.updated_at DESC, m.position DESC LIMIT ${limit}
    `.pipe(Effect.orDie);
    return rows.map(fromRow);
  });

  const capture = Effect.fn("SilanMatters.capture")(function* (
    owner: SilanOwner,
    { conversationId }: SilanMutateMatterInput,
    sourceMessageId: SilanMessageId,
    now: string,
  ) {
    if (!conversationId) return yield* new SilanMatterError({ reason: "sourceNotFound" });
    const conversation = yield* store.readConversation(owner, conversationId);
    if (conversation.lifecycle !== "active") {
      return yield* new SilanValidationError({ reason: "conversationArchived" });
    }
    return yield* experiences
      .captureMessage({ ...owner, conversationId }, sourceMessageId, now)
      .pipe(Effect.mapError(() => new SilanMatterError({ reason: "sourceNotFound" })));
  });

  const mutate = Effect.fn("SilanMatters.mutate")(
    (
      authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
      input: SilanMutateMatterInput,
      actor: "client" | "silan",
    ) =>
      store.commitMatter(
        authorize,
        input,
        actor,
        Effect.fn("SilanMatters.applyChange")(function* (owner, now) {
          const { change } = input;
          if (change.action === "create") {
            const source = yield* capture(owner, input, change.sourceMessageId, now);
            if (change.origin === "silanInferred") {
              const candidates = yield* sql<Row>`
                SELECT ${columns} FROM silan_spaces m WHERE ${scoped(owner)}
                  AND m.origin = 'silanInferred' AND m.status = 'candidate'
                  AND m.origin_experience_id = ${source.experienceId}
                  AND m.origin_experience_revision = ${source.experienceRevision}
                ORDER BY m.position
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
            const matter: SilanMatter = {
              id: SilanMatterId.make(yield* random.uuidV4()),
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              authorPrincipalId: actor === "silan" ? silan : owner.principalId,
              conversationId:
                change.linkConversation === false ? null : (input.conversationId ?? null),
              revision: SilanRevision.make(1),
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
              INSERT INTO silan_spaces (
                environment_id, owner_scope, space_id, author_principal_id, origin_conversation_id,
                revision, title, goal, next_step, origin, status, origin_experience_id,
                origin_experience_revision, created_at, updated_at, adopted
              ) VALUES (
                ${matter.environmentId}, ${matter.ownerScope}, ${matter.id}, ${matter.authorPrincipalId},
                ${matter.conversationId}, ${matter.revision}, ${matter.title}, ${matter.summary},
                ${matter.openQuestion}, ${matter.origin}, ${matter.status}, ${source.experienceId},
                ${source.experienceRevision}, ${now}, ${now}, ${Number(matter.status === "active")}
              ) RETURNING position
            `.pipe(Effect.orDie);
            if (!row) return yield* Effect.die("Silan space insert returned no position.");
            if (matter.status === "active") yield* index.addMatter(row.position, matter);
            return { matter, scopeContextEpoch: yield* store.readEpoch(owner) };
          }

          const [row] = yield* sql<Row>`
            SELECT ${columns} FROM silan_spaces m
            WHERE ${scoped(owner)} AND m.space_id = ${change.matterId}
              AND m.origin_experience_id IS NOT NULL
          `.pipe(Effect.orDie);
          if (!row || (actor === "silan" && !row.adopted)) {
            return yield* new SilanMatterError({ reason: "notFound" });
          }
          if (
            (change.action === "confirm" && (actor !== "client" || row.adopted === 1)) ||
            (change.action === "reopen" && !row.adopted)
          ) {
            return yield* new SilanMatterError({ reason: "invalidChange" });
          }
          if (row.revision !== change.expectedRevision) {
            return yield* new SilanMatterError({ reason: "revisionConflict" });
          }
          const previous = fromRow(row);
          let matter: SilanMatter = {
            ...previous,
            revision: SilanRevision.make(previous.revision + 1),
            updatedAt: now,
          };
          if (change.action === "revise") {
            if (row.status === "abandoned" || row.status === "completed") {
              return yield* new SilanMatterError({ reason: "invalidChange" });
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
            if (!(from as ReadonlyArray<SilanMatter["status"]>).includes(row.status)) {
              return yield* new SilanMatterError({ reason: "invalidChange" });
            }
            matter = {
              ...matter,
              status: to,
              adopted: row.adopted === 1 || change.action === "confirm",
            };
          }
          yield* sql`
            UPDATE silan_spaces SET revision = ${matter.revision}, title = ${matter.title},
              goal = ${matter.summary}, next_step = ${matter.openQuestion}, status = ${matter.status},
              origin_experience_id = ${matter.source.experienceId},
              origin_experience_revision = ${matter.source.experienceRevision},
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

export class SilanMatters extends Context.Service<SilanMatters, Effect.Success<typeof make>>()(
  "t3/silan/memory/SilanMatters",
) {}

export const layer = Layer.effect(SilanMatters, make);
