import {
  SilanMatterId,
  SilanSpaceId,
  type SilanConversationId,
  type SilanMatter,
  type SilanMemory,
  type SilanMemoryReference,
  type SilanUnderstanding,
} from "@t3tools/contracts/silan/domain";
import type { SilanSpace } from "@t3tools/contracts/silan/spaces";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { silanFtsLiteralQuery, silanFtsTerms } from "../foundation/SilanFtsTerms.ts";
import type { SilanRunScope } from "../foundation/SilanRunStore.ts";
import {
  conversationSpaceEligibility,
  spaceEligibility,
  understandingEligibility,
} from "./SilanContextEligibility.ts";
import { compareRankedMemories, computeCompositeMemoryScore } from "./store/scoring.ts";

type UnderstandingRecall = Pick<
  SilanUnderstanding,
  "id" | "revision" | "text" | "scope" | "origin" | "source" | "confirmed" | "spaceId" | "matterId"
>;

type UnderstandingRecallRow = Omit<
  UnderstandingRecall,
  "source" | "confirmed" | "spaceId" | "matterId"
> &
  UnderstandingRecall["source"] & {
    confirmed: number;
    spaceId: string | null;
  };

function understandingRecall({
  experienceId,
  experienceRevision,
  confirmed,
  spaceId,
  ...entry
}: UnderstandingRecallRow): UnderstandingRecall {
  return {
    ...entry,
    confirmed: confirmed === 1,
    ...(spaceId === null
      ? {}
      : {
          spaceId: SilanSpaceId.make(spaceId),
          matterId: SilanMatterId.make(spaceId),
        }),
    source: { experienceId, experienceRevision },
  };
}

type RecallScope = SilanRunScope & {
  readonly reference?: SilanMemoryReference | undefined;
  readonly spaceId?: SilanSpaceId | null | undefined;
  readonly matterId?: SilanMatterId | null | undefined;
};

export interface MemoryRetriever<Entry> {
  readonly retrieve: (scope: RecallScope, query: string) => Effect.Effect<ReadonlyArray<Entry>>;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const add = Effect.fn("SilanMemoryIndex.add")(function* (
    position: number,
    entry: SilanUnderstanding,
  ) {
    if (entry.status !== "active" || entry.ruleValue !== undefined) return;
    yield* sql`
      INSERT INTO silan_understanding_fts (
        rowid, tokens, environment_id, owner_scope, conversation_id,
        understanding_id, revision, text, scope, origin, confirmed, updated_at,
        experience_id, experience_revision
      ) VALUES (
        ${position}, ${silanFtsTerms(entry.text).join(" ")}, ${entry.environmentId}, ${entry.ownerScope},
        ${entry.conversationId}, ${entry.id}, ${entry.revision}, ${entry.text}, ${entry.scope},
        ${entry.origin}, ${Number(entry.confirmed)}, ${entry.updatedAt},
        ${entry.source.experienceId}, ${entry.source.experienceRevision}
      )
    `;
    const targetSpaceId = entry.spaceId ?? entry.matterId;
    if (targetSpaceId) {
      yield* sql`
        INSERT INTO silan_understanding_space_links (position, space_id)
        VALUES (${position}, ${targetSpaceId})
      `;
    }
  }, Effect.orDie);

  const remove = Effect.fn("SilanMemoryIndex.remove")(function* (position: number) {
    yield* sql`DELETE FROM silan_understanding_space_links WHERE position = ${position}`;
    yield* sql`DELETE FROM silan_understanding_fts WHERE rowid = ${position}`;
  }, Effect.orDie);

  const retrieve = Effect.fn("SilanMemoryIndex.retrieve")(function* (
    scope: RecallScope,
    query: string,
  ) {
    const literal = silanFtsLiteralQuery(query);
    if (!literal) return [];
    const current = yield* DateTime.now;
    const now = DateTime.formatIso(current);
    const nowMs = DateTime.toEpochMillis(current);
    const activeSpace =
      scope.spaceId ?? (scope.matterId ? SilanSpaceId.make(scope.matterId) : null);
    const rows = yield* sql<
      UnderstandingRecallRow & {
        readonly position: number;
        readonly relevance: number;
        readonly updatedAt: string;
        readonly conversationId: string;
      }
    >`
      WITH visible_hits AS MATERIALIZED (
        SELECT fts.rowid AS position, q.value AS term
        FROM silan_understanding_fts fts
        JOIN silan_understandings u ON u.position = fts.rowid
        JOIN json_each(${literal.encoded}) q
          ON instr(' ' || fts.tokens || ' ', ' ' || q.value || ' ') > 0
        WHERE silan_understanding_fts MATCH ${literal.match}
          AND ${understandingEligibility(sql, scope, now, "context")}
      ),
      frequencies AS (SELECT term, count(*) AS documents FROM visible_hits GROUP BY term),
      ranked AS (
        SELECT position, sum(1.0 / documents) AS relevance FROM visible_hits
        JOIN frequencies USING (term) GROUP BY position
      )
      SELECT ranked.position, ranked.relevance, fts.updated_at AS updatedAt,
        fts.conversation_id AS conversationId,
        fts.understanding_id AS id, fts.revision, fts.text, fts.scope, fts.origin, fts.confirmed,
        fts.experience_id AS experienceId, fts.experience_revision AS experienceRevision,
        link.space_id AS spaceId
      FROM ranked JOIN silan_understanding_fts fts ON fts.rowid = ranked.position
      LEFT JOIN silan_understanding_space_links link ON link.position = ranked.position
      ORDER BY round(relevance, 12) DESC, fts.updated_at DESC, ranked.position DESC
      LIMIT 32
    `.pipe(Effect.orDie);
    const maxRelevance = rows.reduce((max, row) => Math.max(max, row.relevance), 0);
    const ranked = rows
      .map((row) => ({
        row,
        updatedAt: row.updatedAt,
        position: row.position,
        score: computeCompositeMemoryScore(
          {
            scopeKind:
              row.scope === "conversation"
                ? "conversation"
                : row.spaceId !== null
                  ? "space"
                  : "global",
            spaceId: row.spaceId,
            conversationId: row.conversationId,
            kind: "preference",
            origin: row.origin,
            confirmed: row.confirmed === 1,
            hitCount: 0,
            lastUsedAt: null,
            updatedAt: row.updatedAt,
            normBm25: maxRelevance > 0 ? row.relevance / maxRelevance : 1,
          },
          {
            nowMs,
            spaceId: activeSpace,
            conversationId: scope.conversationId,
          },
        ),
      }))
      .toSorted(compareRankedMemories)
      .slice(0, 4);
    return ranked.map(({ row }) => understandingRecall(row));
  });

  const activeOwnerUnderstanding = Effect.fn("SilanMemoryIndex.activeOwnerUnderstanding")(
    function* (scope: SilanRunScope, limit: number) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const rows = yield* sql<UnderstandingRecallRow>`
        SELECT understanding_id AS id, revision, text, scope, origin, confirmed,
          experience_id AS experienceId, experience_revision AS experienceRevision,
          coalesce(space_id, matter_id) AS spaceId
        FROM silan_understandings u
        WHERE (u.scope = 'owner' OR u.confirmed = 1) AND ${understandingEligibility(sql, scope, now, "context")}
        ORDER BY updated_at DESC, position DESC LIMIT ${limit}
      `.pipe(Effect.orDie);
      return rows.map(understandingRecall);
    },
  );

  const copyForkUnderstanding = Effect.fn("SilanMemoryIndex.copyForkUnderstanding")(function* (
    scope: SilanRunScope,
    forkId: SilanConversationId,
    ordinal: number,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      WITH dialogue AS (
        SELECT message_id, ordinal, revision, row_number() OVER (ORDER BY ordinal) AS fork_ordinal
        FROM silan_conversation_messages WHERE environment_id = ${scope.environmentId}
          AND owner_scope = ${scope.ownerScope} AND conversation_id = ${scope.conversationId}
          AND lifecycle = 'active' AND ordinal <= ${ordinal}
      ), references_at_fork AS (
        SELECT u.understanding_id, d.fork_ordinal FROM silan_understandings AS u
        JOIN silan_experiences AS e ON e.environment_id = u.environment_id AND e.owner_scope = u.owner_scope
          AND e.experience_id = u.experience_id AND e.revision = u.experience_revision
        JOIN dialogue AS d ON d.message_id = e.message_id AND d.revision = e.message_revision
        WHERE u.environment_id = ${scope.environmentId} AND u.owner_scope = ${scope.ownerScope}
          AND u.conversation_id = ${scope.conversationId} AND e.conversation_id = u.conversation_id
          AND u.scope = 'conversation' AND u.status = 'active'
          AND (u.expires_at IS NULL OR u.expires_at > ${now})
        UNION
        SELECT f.understanding_id, d.fork_ordinal FROM silan_fork_understandings AS f
        JOIN dialogue AS d ON d.ordinal = f.source_ordinal
        JOIN silan_understandings AS u USING (environment_id, owner_scope, understanding_id)
        WHERE f.environment_id = ${scope.environmentId} AND f.owner_scope = ${scope.ownerScope}
          AND f.conversation_id = ${scope.conversationId} AND u.status = 'active'
          AND (u.expires_at IS NULL OR u.expires_at > ${now})
      )
      INSERT INTO silan_fork_understandings (
        environment_id, owner_scope, conversation_id, understanding_id, source_ordinal
      ) SELECT ${scope.environmentId}, ${scope.ownerScope}, ${forkId}, understanding_id, fork_ordinal
      FROM references_at_fork
    `.pipe(Effect.orDie);
    yield* sql`
      INSERT OR IGNORE INTO silan_fork_memories (
        environment_id, owner_scope, conversation_id, memory_id, source_ordinal
      )
      SELECT environment_id, owner_scope, conversation_id, 'u:' || understanding_id, source_ordinal
      FROM silan_fork_understandings
      WHERE environment_id = ${scope.environmentId}
        AND owner_scope = ${scope.ownerScope}
        AND conversation_id = ${forkId}
    `.pipe(Effect.orDie);
  });

  const addMemory = Effect.fn("SilanMemoryIndex.addMemory")(function* (
    position: number,
    entry: SilanMemory,
  ) {
    if (entry.status !== "active") return;
    yield* sql`
      INSERT INTO silan_memory_fts (
        rowid, tokens, environment_id, owner_scope, conversation_id, reference_kind, reference_id,
        origin, updated_at
      ) VALUES (
        ${position}, ${silanFtsTerms(entry.text).join(" ")}, ${entry.environmentId}, ${entry.ownerScope},
        ${entry.conversationId}, ${entry.reference?.kind ?? null}, ${entry.reference?.id ?? null},
        ${entry.origin}, ${entry.updatedAt}
      )
    `.pipe(Effect.orDie);
  });

  const removeMemory = Effect.fn("SilanMemoryIndex.removeMemory")((position: number) =>
    sql`DELETE FROM silan_memory_fts WHERE rowid = ${position}`.pipe(Effect.orDie),
  );

  const retrieveMemoryPositions = Effect.fn("SilanMemoryIndex.retrieveMemoryPositions")(function* (
    scope: RecallScope,
    query: string,
  ) {
    const literal = silanFtsLiteralQuery(query);
    if (!literal) return [];
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const activeSpaceId =
      scope.spaceId ?? (scope.matterId ? SilanSpaceId.make(scope.matterId) : null);
    const rows = yield* sql<{
      readonly position: number;
      readonly relevance: number;
      readonly conversationId: string | null;
      readonly referenceKind: string | null;
      readonly referenceId: string | null;
      readonly origin: "userStated" | "silanInferred";
      readonly kind: "practical" | "commemorative" | "witness" | null;
      readonly updatedAt: string;
    }>`
      WITH visible_hits AS MATERIALIZED (
        SELECT fts.rowid AS position, q.value AS term
        FROM silan_memory_fts fts
        JOIN json_each(${literal.encoded}) q
          ON instr(' ' || fts.tokens || ' ', ' ' || q.value || ' ') > 0
        WHERE silan_memory_fts MATCH ${literal.match}
          AND fts.environment_id = ${scope.environmentId} AND fts.owner_scope = ${scope.ownerScope}
          AND (fts.reference_kind NOT IN ('space', 'matter') OR fts.reference_kind IS NULL
            OR ${conversationSpaceEligibility(sql, scope, sql`fts.reference_id`)})
      ),
      frequencies AS (SELECT term, count(*) AS documents FROM visible_hits GROUP BY term),
      ranked AS (
        SELECT position, sum(1.0 / documents) AS relevance FROM visible_hits
        JOIN frequencies USING (term) GROUP BY position
      )
      SELECT ranked.position, ranked.relevance,
        fts.conversation_id AS conversationId,
        fts.reference_kind AS referenceKind,
        fts.reference_id AS referenceId,
        fts.origin,
        m.kind,
        fts.updated_at AS updatedAt
      FROM ranked
      JOIN silan_memory_fts fts ON fts.rowid = ranked.position
      LEFT JOIN silan_memories m ON m.position = ranked.position
      ORDER BY round(relevance, 12) DESC, fts.updated_at DESC, ranked.position DESC
      LIMIT 32
    `.pipe(Effect.orDie);
    const maxRelevance = rows.reduce((max, row) => Math.max(max, row.relevance), 0);
    return rows
      .map((row) => {
        const isSpaceRef =
          (row.referenceKind === "space" || row.referenceKind === "matter") &&
          row.referenceId !== null;
        return {
          position: row.position,
          updatedAt: row.updatedAt,
          score: computeCompositeMemoryScore(
            {
              scopeKind: isSpaceRef ? "space" : "global",
              spaceId: isSpaceRef ? row.referenceId : null,
              conversationId: row.conversationId,
              kind: row.kind === "commemorative" || row.kind === "witness" ? row.kind : "fact",
              origin: row.origin,
              confirmed: row.origin === "userStated",
              hitCount: 0,
              lastUsedAt: null,
              updatedAt: row.updatedAt,
              normBm25: maxRelevance > 0 ? row.relevance / maxRelevance : 1,
            },
            {
              nowMs,
              spaceId: activeSpaceId,
              conversationId: scope.conversationId,
            },
          ),
        };
      })
      .toSorted(compareRankedMemories)
      .slice(0, 4)
      .map(({ position }) => position);
  });

  const addSpace = Effect.fn("SilanMemoryIndex.addSpace")(function* (
    position: number,
    entry: Pick<
      SilanSpace,
      | "id"
      | "environmentId"
      | "ownerScope"
      | "origin"
      | "updatedAt"
      | "title"
      | "goal"
      | "progressSummary"
      | "blocker"
      | "nextStep"
    >,
  ) {
    const tokens = silanFtsTerms(
      [entry.title, entry.goal, entry.progressSummary, entry.blocker, entry.nextStep]
        .filter((part): part is string => part !== null && part !== undefined && part.length > 0)
        .join(" "),
    ).join(" ");
    yield* sql`
      INSERT INTO silan_space_fts (rowid, tokens, environment_id, owner_scope, origin, updated_at)
      VALUES (${position}, ${tokens}, ${entry.environmentId}, ${entry.ownerScope}, ${entry.origin}, ${entry.updatedAt})
    `;
    yield* sql`
      INSERT OR REPLACE INTO silan_space_recall_links (environment_id, owner_scope, space_id)
      VALUES (${entry.environmentId}, ${entry.ownerScope}, ${entry.id})
    `;
  }, Effect.orDie);

  const removeSpace = Effect.fn("SilanMemoryIndex.removeSpace")(function* (
    position: number,
    entry: { readonly id: string; readonly environmentId: string; readonly ownerScope: string },
  ) {
    yield* sql`DELETE FROM silan_space_fts WHERE rowid = ${position}`;
    yield* sql`
      DELETE FROM silan_space_recall_links
      WHERE environment_id = ${entry.environmentId} AND owner_scope = ${entry.ownerScope} AND space_id = ${entry.id}
    `;
  }, Effect.orDie);

  const addMatter = Effect.fn("SilanMemoryIndex.addMatter")(function* (
    position: number,
    entry: SilanMatter,
  ) {
    yield* addSpace(position, {
      id: SilanSpaceId.make(entry.id),
      environmentId: entry.environmentId,
      ownerScope: entry.ownerScope,
      origin: entry.origin,
      updatedAt: entry.updatedAt,
      title: entry.title,
      goal: entry.summary,
      progressSummary: null,
      blocker: null,
      nextStep: entry.openQuestion,
    });
  });

  const removeMatter = Effect.fn("SilanMemoryIndex.removeMatter")(function* (
    position: number,
    entry: SilanMatter,
  ) {
    yield* removeSpace(position, entry);
  });

  const retrieveSpacePositions = Effect.fn("SilanMemoryIndex.retrieveSpacePositions")(function* (
    scope: SilanRunScope,
    query: string,
  ) {
    const literal = silanFtsLiteralQuery(query);
    if (!literal) return [];
    const rows = yield* sql<{ position: number }>`
      WITH visible_hits AS MATERIALIZED (
        SELECT fts.rowid AS position, q.value AS term
        FROM silan_space_fts fts
        JOIN silan_spaces m ON m.position = fts.rowid
        JOIN json_each(${literal.encoded}) q
          ON instr(' ' || fts.tokens || ' ', ' ' || q.value || ' ') > 0
        WHERE silan_space_fts MATCH ${literal.match} AND ${spaceEligibility(sql, "context")}
          AND fts.environment_id = ${scope.environmentId} AND fts.owner_scope = ${scope.ownerScope}
      ),
      frequencies AS (SELECT term, count(*) AS documents FROM visible_hits GROUP BY term),
      ranked AS (
        SELECT position, sum(1.0 / documents) AS relevance FROM visible_hits
        JOIN frequencies USING (term) GROUP BY position
      )
      SELECT ranked.position FROM ranked JOIN silan_space_fts fts ON fts.rowid = ranked.position
      ORDER BY round(relevance, 12) DESC, (fts.origin = 'userStated') DESC,
        fts.updated_at DESC, ranked.position DESC
      LIMIT 4
    `.pipe(Effect.orDie);
    return rows.map(({ position }) => position);
  });

  const retrieveUnderstanding: MemoryRetriever<UnderstandingRecall>["retrieve"] = retrieve;
  return {
    copyForkUnderstanding,
    add,
    remove,
    retrieve: retrieveUnderstanding,
    activeOwnerUnderstanding,
    addMemory,
    removeMemory,
    retrieveMemoryPositions,
    addSpace,
    removeSpace,
    retrieveSpacePositions,
    addMatter,
    removeMatter,
    retrieveMatterPositions: retrieveSpacePositions,
  };
});

export class SilanMemoryIndex extends Context.Service<
  SilanMemoryIndex,
  Effect.Success<typeof make>
>()("t3/silan/memory/SilanMemoryIndex") {}

export const layer = Layer.effect(SilanMemoryIndex, make);
