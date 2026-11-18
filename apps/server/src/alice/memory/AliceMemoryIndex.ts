import type { AliceUnderstanding } from "@t3tools/contracts/alice/domain";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { AliceRunScope } from "../foundation/AliceRunStore.ts";

type Recall = Pick<
  AliceUnderstanding,
  "id" | "revision" | "text" | "scope" | "origin" | "source" | "confirmed"
>;

export interface MemoryRetriever<Entry> {
  readonly retrieve: (scope: AliceRunScope, query: string) => Effect.Effect<ReadonlyArray<Entry>>;
}

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const terms = (text: string) =>
  Array.from(segmenter.segment(text.normalize("NFC").toLowerCase())).flatMap(
    ({ segment, isWordLike }) => (isWordLike && segment !== "" ? [segment] : []),
  );

const encodeTerms = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const quoteFtsLiteral = (term: string) => `"${term.replaceAll('"', '""')}"`;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const add = Effect.fn("AliceMemoryIndex.add")(function* (
    position: number,
    entry: AliceUnderstanding,
  ) {
    if (entry.status !== "active") return;
    yield* sql`
      INSERT INTO alice_understanding_fts (
        rowid, tokens, environment_id, owner_scope, conversation_id,
        understanding_id, revision, text, scope, origin, confirmed, updated_at,
        experience_id, experience_revision
      ) VALUES (
        ${position}, ${terms(entry.text).join(" ")}, ${entry.environmentId}, ${entry.ownerScope},
        ${entry.conversationId}, ${entry.id}, ${entry.revision}, ${entry.text}, ${entry.scope},
        ${entry.origin}, ${Number(entry.confirmed)}, ${entry.updatedAt},
        ${entry.source.experienceId}, ${entry.source.experienceRevision}
      )
    `.pipe(Effect.orDie);
  });
  const remove = Effect.fn("AliceMemoryIndex.remove")(function* (position: number) {
    yield* sql`DELETE FROM alice_understanding_fts WHERE rowid = ${position}`.pipe(Effect.orDie);
  });

  const retrieve = Effect.fn("AliceMemoryIndex.retrieve")(function* (
    scope: AliceRunScope,
    query: string,
  ) {
    const queryTerms = [...new Set(terms(query))].slice(0, 32);
    if (queryTerms.length === 0) return [];
    const match = queryTerms.map(quoteFtsLiteral).join(" OR ");
    const rows = yield* sql<
      Omit<Recall, "source" | "confirmed"> & Recall["source"] & { confirmed: number }
    >`
      WITH visible_hits AS MATERIALIZED (
        SELECT fts.rowid AS position, q.value AS term
        FROM alice_understanding_fts fts
        JOIN json_each(${encodeTerms(queryTerms)}) q
          ON instr(' ' || fts.tokens || ' ', ' ' || q.value || ' ') > 0
        WHERE alice_understanding_fts MATCH ${match}
          AND fts.environment_id = ${scope.environmentId} AND fts.owner_scope = ${scope.ownerScope}
          AND (fts.scope = 'owner' OR fts.conversation_id = ${scope.conversationId})
      ),
      frequencies AS (SELECT term, count(*) AS documents FROM visible_hits GROUP BY term),
      ranked AS (
        SELECT position, sum(1.0 / documents) AS relevance FROM visible_hits
        JOIN frequencies USING (term) GROUP BY position
      )
      SELECT fts.understanding_id AS id, fts.revision, fts.text, fts.scope, fts.origin, fts.confirmed,
        fts.experience_id AS experienceId, fts.experience_revision AS experienceRevision
      FROM ranked JOIN alice_understanding_fts fts ON fts.rowid = ranked.position
      ORDER BY round(relevance, 12) DESC, (fts.scope = 'conversation') DESC,
        (fts.origin = 'userStated') DESC, fts.updated_at DESC, ranked.position DESC
      LIMIT 4
    `.pipe(Effect.orDie);
    return rows.map(({ experienceId, experienceRevision, confirmed, ...entry }): Recall => ({
      ...entry,
      confirmed: confirmed === 1,
      source: { experienceId, experienceRevision },
    }));
  });

  return { add, remove, retrieve } satisfies MemoryRetriever<Recall> & {
    add: typeof add;
    remove: typeof remove;
  };
});

export class AliceMemoryIndex extends Context.Service<
  AliceMemoryIndex,
  Effect.Success<typeof make>
>()("t3/alice/memory/AliceMemoryIndex") {}

export const layer = Layer.effect(AliceMemoryIndex, make);
