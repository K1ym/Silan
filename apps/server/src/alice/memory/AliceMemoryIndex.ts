import type {
  AliceMatter,
  AliceMatterId,
  AliceMemory,
  AliceMemoryReference,
  AliceUnderstanding,
} from "@t3tools/contracts/alice/domain";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";
import type { AliceRunScope } from "../foundation/AliceRunStore.ts";

type UnderstandingRecall = Pick<
  AliceUnderstanding,
  "id" | "revision" | "text" | "scope" | "origin" | "source" | "confirmed" | "matterId"
>;

type UnderstandingRecallRow = Omit<UnderstandingRecall, "source" | "confirmed" | "matterId"> &
  UnderstandingRecall["source"] & { confirmed: number; matterId: AliceMatterId | null };

function understandingRecall({
  experienceId,
  experienceRevision,
  confirmed,
  matterId,
  ...entry
}: UnderstandingRecallRow): UnderstandingRecall {
  return {
    ...entry,
    confirmed: confirmed === 1,
    ...(matterId === null ? {} : { matterId }),
    source: { experienceId, experienceRevision },
  };
}

type RecallScope = AliceRunScope & {
  readonly reference?: AliceMemoryReference;
  readonly matterId?: AliceMatterId;
};

export interface MemoryRetriever<Entry> {
  readonly retrieve: (scope: RecallScope, query: string) => Effect.Effect<ReadonlyArray<Entry>>;
}

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const terms = (text: string) =>
  Array.from(segmenter.segment(text.normalize("NFC").toLowerCase())).flatMap(
    ({ segment, isWordLike }) => (isWordLike && segment !== "" ? [segment] : []),
  );

const encodeTerms = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const quoteFtsLiteral = (term: string) => `"${term.replaceAll('"', '""')}"`;

function literalQuery(query: string) {
  const tokens = [...new Set(terms(query))].slice(0, 32);
  return tokens.length === 0
    ? undefined
    : { match: tokens.map(quoteFtsLiteral).join(" OR "), encoded: encodeTerms(tokens) };
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const activeMatterLink = (scope: AliceRunScope, matterId: Fragment) => sql`
    EXISTS (
      SELECT 1 FROM alice_matter_recall_links
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND matter_id = ${matterId}
    )
  `;

  const activeMatterIds = Effect.fn("AliceMemoryIndex.activeMatterIds")(function* (
    scope: AliceRunScope,
    ids: ReadonlyArray<AliceMatterId>,
  ) {
    if (!ids.length) return new Set<AliceMatterId>();
    const rows = yield* sql<{ matterId: AliceMatterId }>`
      SELECT matter_id AS matterId FROM alice_matter_recall_links
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND matter_id IN ${sql.in(ids)}
    `;
    return new Set(rows.map(({ matterId }) => matterId));
  }, Effect.orDie);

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
    `;
    if (entry.matterId) {
      yield* sql`
        INSERT INTO alice_understanding_recall_links (position, matter_id)
        VALUES (${position}, ${entry.matterId})
      `;
    }
  }, Effect.orDie);
  const remove = Effect.fn("AliceMemoryIndex.remove")(function* (position: number) {
    yield* sql`DELETE FROM alice_understanding_recall_links WHERE position = ${position}`;
    yield* sql`DELETE FROM alice_understanding_fts WHERE rowid = ${position}`;
  }, Effect.orDie);

  const retrieve = Effect.fn("AliceMemoryIndex.retrieve")(function* (
    scope: RecallScope,
    query: string,
  ) {
    const literal = literalQuery(query);
    if (!literal) return [];
    const rows = yield* sql<UnderstandingRecallRow>`
      WITH visible_hits AS MATERIALIZED (
        SELECT fts.rowid AS position, q.value AS term
        FROM alice_understanding_fts fts
        LEFT JOIN alice_understanding_recall_links link ON link.position = fts.rowid
        JOIN json_each(${literal.encoded}) q
          ON instr(' ' || fts.tokens || ' ', ' ' || q.value || ' ') > 0
        WHERE alice_understanding_fts MATCH ${literal.match}
          AND fts.environment_id = ${scope.environmentId} AND fts.owner_scope = ${scope.ownerScope}
          AND (fts.scope = 'owner' OR fts.conversation_id = ${scope.conversationId})
          AND (link.matter_id IS NULL OR ${activeMatterLink(scope, sql`link.matter_id`)})
      ),
      frequencies AS (SELECT term, count(*) AS documents FROM visible_hits GROUP BY term),
      ranked AS (
        SELECT position, sum(1.0 / documents) AS relevance FROM visible_hits
        JOIN frequencies USING (term) GROUP BY position
      )
      SELECT fts.understanding_id AS id, fts.revision, fts.text, fts.scope, fts.origin, fts.confirmed,
        fts.experience_id AS experienceId, fts.experience_revision AS experienceRevision,
        link.matter_id AS matterId
      FROM ranked JOIN alice_understanding_fts fts ON fts.rowid = ranked.position
      LEFT JOIN alice_understanding_recall_links link ON link.position = ranked.position
      ORDER BY round(relevance, 12) DESC, (link.matter_id IS ${scope.matterId ?? null} AND link.matter_id IS NOT NULL) DESC,
        (fts.scope = 'conversation') DESC,
        (fts.origin = 'userStated') DESC, fts.updated_at DESC, ranked.position DESC
      LIMIT 4
    `.pipe(Effect.orDie);
    return rows.map(understandingRecall);
  });

  const activeOwnerUnderstanding = Effect.fn("AliceMemoryIndex.activeOwnerUnderstanding")(
    function* (scope: AliceRunScope, limit: number) {
      const rows = yield* sql<UnderstandingRecallRow>`
        SELECT understanding_id AS id, revision, text, scope, origin, confirmed,
          experience_id AS experienceId, experience_revision AS experienceRevision, matter_id AS matterId
        FROM alice_understandings u
        WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
          AND scope = 'owner' AND status = 'active'
          AND (matter_id IS NULL OR ${activeMatterLink(scope, sql`u.matter_id`)})
        ORDER BY updated_at DESC, position DESC LIMIT ${limit}
      `.pipe(Effect.orDie);
      return rows.map(understandingRecall);
    },
  );

  const addMemory = Effect.fn("AliceMemoryIndex.addMemory")(function* (
    position: number,
    entry: AliceMemory,
  ) {
    if (entry.status !== "active") return;
    yield* sql`
      INSERT INTO alice_memory_fts (
        rowid, tokens, environment_id, owner_scope, conversation_id, reference_kind, reference_id,
        origin, updated_at
      ) VALUES (
        ${position}, ${terms(entry.text).join(" ")}, ${entry.environmentId}, ${entry.ownerScope},
        ${entry.conversationId}, ${entry.reference?.kind ?? null}, ${entry.reference?.id ?? null},
        ${entry.origin}, ${entry.updatedAt}
      )
    `.pipe(Effect.orDie);
  });

  const removeMemory = Effect.fn("AliceMemoryIndex.removeMemory")((position: number) =>
    sql`DELETE FROM alice_memory_fts WHERE rowid = ${position}`.pipe(Effect.orDie),
  );

  const retrieveMemoryPositions = Effect.fn("AliceMemoryIndex.retrieveMemoryPositions")(function* (
    scope: RecallScope,
    query: string,
  ) {
    const literal = literalQuery(query);
    if (!literal) return [];
    const rows = yield* sql<{ position: number }>`
      WITH visible_hits AS MATERIALIZED (
        SELECT fts.rowid AS position, q.value AS term
        FROM alice_memory_fts fts
        JOIN json_each(${literal.encoded}) q
          ON instr(' ' || fts.tokens || ' ', ' ' || q.value || ' ') > 0
        WHERE alice_memory_fts MATCH ${literal.match}
          AND fts.environment_id = ${scope.environmentId} AND fts.owner_scope = ${scope.ownerScope}
          AND (fts.reference_kind IS NOT 'matter' OR ${activeMatterLink(scope, sql`fts.reference_id`)})
      ),
      frequencies AS (SELECT term, count(*) AS documents FROM visible_hits GROUP BY term),
      ranked AS (
        SELECT position, sum(1.0 / documents) AS relevance FROM visible_hits
        JOIN frequencies USING (term) GROUP BY position
      )
      SELECT ranked.position FROM ranked JOIN alice_memory_fts fts ON fts.rowid = ranked.position
      ORDER BY round(relevance, 12) DESC,
        coalesce(fts.reference_kind = ${scope.matterId ? "matter" : (scope.reference?.kind ?? null)}
          AND fts.reference_id = ${scope.matterId ?? scope.reference?.id ?? null}, 0) DESC,
        (fts.conversation_id = ${scope.conversationId}) DESC,
        (fts.origin = 'userStated') DESC, fts.updated_at DESC, ranked.position DESC
      LIMIT 4
    `.pipe(Effect.orDie);
    return rows.map(({ position }) => position);
  });

  const addMatter = Effect.fn("AliceMemoryIndex.addMatter")(function* (
    position: number,
    entry: AliceMatter,
  ) {
    const tokens = terms([entry.title, entry.summary, entry.openQuestion].join(" ")).join(" ");
    yield* sql`
      INSERT INTO alice_matter_fts (rowid, tokens, environment_id, owner_scope, origin, updated_at)
      VALUES (${position}, ${tokens}, ${entry.environmentId}, ${entry.ownerScope}, ${entry.origin}, ${entry.updatedAt})
    `;
    yield* sql`
      INSERT INTO alice_matter_recall_links (environment_id, owner_scope, matter_id)
      VALUES (${entry.environmentId}, ${entry.ownerScope}, ${entry.id})
    `;
  }, Effect.orDie);

  const removeMatter = Effect.fn("AliceMemoryIndex.removeMatter")(function* (
    position: number,
    entry: AliceMatter,
  ) {
    yield* sql`DELETE FROM alice_matter_fts WHERE rowid = ${position}`;
    yield* sql`
      DELETE FROM alice_matter_recall_links
      WHERE environment_id = ${entry.environmentId} AND owner_scope = ${entry.ownerScope} AND matter_id = ${entry.id}
    `;
  }, Effect.orDie);

  const retrieveMatterPositions = Effect.fn("AliceMemoryIndex.retrieveMatterPositions")(function* (
    scope: AliceRunScope,
    query: string,
  ) {
    const literal = literalQuery(query);
    if (!literal) return [];
    const rows = yield* sql<{ position: number }>`
      WITH visible_hits AS MATERIALIZED (
        SELECT fts.rowid AS position, q.value AS term
        FROM alice_matter_fts fts
        JOIN json_each(${literal.encoded}) q
          ON instr(' ' || fts.tokens || ' ', ' ' || q.value || ' ') > 0
        WHERE alice_matter_fts MATCH ${literal.match}
          AND fts.environment_id = ${scope.environmentId} AND fts.owner_scope = ${scope.ownerScope}
      ),
      frequencies AS (SELECT term, count(*) AS documents FROM visible_hits GROUP BY term),
      ranked AS (
        SELECT position, sum(1.0 / documents) AS relevance FROM visible_hits
        JOIN frequencies USING (term) GROUP BY position
      )
      SELECT ranked.position FROM ranked JOIN alice_matter_fts fts ON fts.rowid = ranked.position
      ORDER BY round(relevance, 12) DESC, (fts.origin = 'userStated') DESC,
        fts.updated_at DESC, ranked.position DESC
      LIMIT 4
    `.pipe(Effect.orDie);
    return rows.map(({ position }) => position);
  });

  const retrieveUnderstanding: MemoryRetriever<UnderstandingRecall>["retrieve"] = retrieve;
  return {
    add,
    remove,
    retrieve: retrieveUnderstanding,
    activeOwnerUnderstanding,
    addMemory,
    removeMemory,
    retrieveMemoryPositions,
    addMatter,
    removeMatter,
    retrieveMatterPositions,
    activeMatterIds,
  };
});

export class AliceMemoryIndex extends Context.Service<
  AliceMemoryIndex,
  Effect.Success<typeof make>
>()("t3/alice/memory/AliceMemoryIndex") {}

export const layer = Layer.effect(AliceMemoryIndex, make);
