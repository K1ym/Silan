import {
  SilanSpaceId,
  type SilanConversationId,
  type SilanMatter,
} from "@t3tools/contracts/silan/domain";
import type { SilanSpace } from "@t3tools/contracts/silan/spaces";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { silanFtsLiteralQuery, silanFtsTerms } from "../foundation/SilanFtsTerms.ts";
import type { SilanRunScope } from "../foundation/SilanRunStore.ts";
import { spaceEligibility } from "./SilanContextEligibility.ts";

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const copyForkMemories = Effect.fn("SilanMemoryIndex.copyForkMemories")(function* (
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
        SELECT m.memory_id, d.fork_ordinal FROM silan_memory_entries AS m
        JOIN silan_experiences AS e ON e.environment_id = m.environment_id AND e.owner_scope = m.owner_scope
          AND e.experience_id = m.source_id AND e.revision = m.source_revision
        JOIN dialogue AS d ON d.message_id = e.message_id AND d.revision = e.message_revision
        WHERE m.environment_id = ${scope.environmentId} AND m.owner_scope = ${scope.ownerScope}
          AND m.conversation_id = ${scope.conversationId} AND e.conversation_id = m.conversation_id
          AND m.source_kind = 'userMessage'
          AND m.scope_kind = 'conversation' AND m.status = 'active'
          AND (m.expires_at IS NULL OR m.expires_at > ${now})
        UNION
        SELECT f.memory_id, d.fork_ordinal FROM silan_fork_memories AS f
        JOIN dialogue AS d ON d.ordinal = f.source_ordinal
        JOIN silan_memory_entries AS m USING (environment_id, owner_scope, memory_id)
        WHERE f.environment_id = ${scope.environmentId} AND f.owner_scope = ${scope.ownerScope}
          AND f.conversation_id = ${scope.conversationId} AND m.status = 'active'
          AND (m.expires_at IS NULL OR m.expires_at > ${now})
      )
      INSERT OR IGNORE INTO silan_fork_memories (
        environment_id, owner_scope, conversation_id, memory_id, source_ordinal
      ) SELECT ${scope.environmentId}, ${scope.ownerScope}, ${forkId}, memory_id, fork_ordinal
      FROM references_at_fork
    `.pipe(Effect.orDie);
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

  return {
    copyForkMemories,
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
