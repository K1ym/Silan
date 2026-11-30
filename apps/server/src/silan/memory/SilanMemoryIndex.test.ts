import { assert, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  type SilanUnderstanding,
  type SilanUnderstandingScope,
  SilanUnderstandingId,
} from "@t3tools/contracts/silan/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as SilanMemoryIndex from "./SilanMemoryIndex.ts";

const scope = {
  environmentId: EnvironmentId.make("local"),
  ownerScope: SilanScopeId.make("owner"),
  conversationId: SilanConversationId.make("conversation"),
};

it.effect("matches literal word segments and ranks only visible active documents", () =>
  Effect.gen(function* () {
    const index = yield* SilanMemoryIndex.SilanMemoryIndex;
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-01-01T00:00:00.000Z";
    const add = (
      position: number,
      text: string,
      visibility = scope,
      applicable: SilanUnderstandingScope = "owner",
      status: SilanUnderstanding["status"] = "active",
    ) =>
      Effect.gen(function* () {
        const { environmentId, ownerScope, conversationId } = visibility;
        const sourceId = `source-${conversationId}`;
        yield* sql`
        INSERT OR IGNORE INTO silan_scope_states VALUES (${environmentId}, ${ownerScope}, 'owner', 0, 0, ${now}, ${now})
      `;
        yield* sql`
        INSERT OR IGNORE INTO silan_conversations (
          environment_id, conversation_id, owner_scope, created_by_principal_id, lifecycle,
          revision, message_count, created_sequence, created_at, updated_at
        ) VALUES (${environmentId}, ${conversationId}, ${ownerScope}, 'owner', 'active', 1, 0, 1, ${now}, ${now})
      `;
        yield* sql`
        INSERT OR IGNORE INTO silan_experiences VALUES (
          ${environmentId}, ${ownerScope}, ${sourceId}, 1, ${conversationId}, 'message', 1, 'owner', ${now}, ${now}, 'Source'
        )
      `;
        yield* sql`
        INSERT INTO silan_understandings (
          position, environment_id, owner_scope, understanding_id, conversation_id, author_principal_id,
          revision, text, scope, origin, status, confirmed, experience_id, experience_revision, created_at, updated_at
        ) VALUES (${position}, ${environmentId}, ${ownerScope}, ${String(position)}, ${conversationId}, 'owner',
          1, ${text}, ${applicable}, 'userStated', ${status}, 0, ${sourceId}, 1, ${now}, ${now})
      `;
        yield* index.add(position, {
          ...visibility,
          id: SilanUnderstandingId.make(String(position)),
          revision: SilanRevision.make(1),
          authorPrincipalId: SilanPrincipalId.make("owner"),
          text,
          scope: applicable,
          origin: "userStated",
          status,
          confirmed: false,
          supersededBy: null,
          source: {
            experienceId: SilanExperienceId.make(sourceId),
            experienceRevision: SilanRevision.make(1),
          },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });
      });
    const ids = (query: string) =>
      index.retrieve(scope, query).pipe(Effect.map((rows) => rows.map(({ id }) => String(id))));

    yield* add(1, "记忆 v2.10 alpha");
    yield* add(2, "v2 10 beta");
    yield* add(3, "beta");
    yield* add(4, "or");

    assert.deepEqual(yield* ids('"记忆"'), ["1"]);
    assert.deepEqual(yield* ids("v2.10"), ["1"]);
    assert.deepEqual(yield* ids("alpha OR beta"), ["4", "1", "3", "2"]);
    assert.deepEqual(yield* ids('."!?——'), []);

    yield* add(5, "alpha", { ...scope, environmentId: EnvironmentId.make("remote") });
    yield* add(6, "alpha", {
      ...scope,
      ownerScope: SilanScopeId.make("other-owner"),
      conversationId: SilanConversationId.make("other-owner-chat"),
    });
    yield* add(
      7,
      "alpha",
      { ...scope, conversationId: SilanConversationId.make("other-chat") },
      "conversation",
    );
    yield* add(8, "alpha");
    yield* add(9, "alpha");
    yield* index.remove(8);
    yield* index.remove(9);
    yield* add(10, "alpha", scope, "owner", "paused");
    yield* add(11, "alpha");
    yield* sql`UPDATE silan_understandings SET status = 'candidate' WHERE position = 11`;
    assert.deepEqual(yield* ids("alpha OR beta"), ["4", "1", "3", "2"]);
  }).pipe(
    Effect.provide(SilanMemoryIndex.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))),
  ),
);

it.effect("keeps space-referenced memories inside their own space during recall", () =>
  Effect.gen(function* () {
    const index = yield* SilanMemoryIndex.SilanMemoryIndex;
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-01-01T00:00:00.000Z";
    const spaceA = SilanSpaceId.make("space-a");
    const spaceB = SilanSpaceId.make("space-b");
    const convA = SilanConversationId.make("conv-a");
    const convB = SilanConversationId.make("conv-b");
    const convLoose = SilanConversationId.make("conv-loose");

    yield* sql`INSERT OR IGNORE INTO silan_scope_states VALUES (${scope.environmentId}, ${scope.ownerScope}, 'owner', 0, 0, ${now}, ${now})`;
    const addSpace = (position: number, spaceId: SilanSpaceId) =>
      Effect.gen(function* () {
        yield* sql`
          INSERT INTO silan_spaces (
            environment_id, owner_scope, space_id, author_principal_id, revision,
            title, goal, origin, status, adopted, created_at, updated_at
          ) VALUES (${scope.environmentId}, ${scope.ownerScope}, ${spaceId}, 'owner', 1,
            ${spaceId}, 'goal', 'userStated', 'active', 1, ${now}, ${now})
        `;
        yield* index.addSpace(position, {
          id: spaceId,
          environmentId: scope.environmentId,
          ownerScope: scope.ownerScope,
          origin: "userStated",
          updatedAt: now,
          title: spaceId,
          goal: "goal",
          progressSummary: null,
          blocker: null,
          nextStep: null,
        });
      });
    yield* addSpace(1, spaceA);
    yield* addSpace(2, spaceB);

    const addConversation = (conversationId: SilanConversationId, spaceId: SilanSpaceId | null) =>
      sql`
        INSERT INTO silan_conversations (
          environment_id, conversation_id, owner_scope, created_by_principal_id, lifecycle,
          revision, message_count, created_sequence, created_at, updated_at, space_id
        ) VALUES (${scope.environmentId}, ${conversationId}, ${scope.ownerScope}, 'owner', 'active', 1, 0, 1, ${now}, ${now}, ${spaceId})
      `;
    yield* addConversation(convA, spaceA);
    yield* addConversation(convB, spaceB);
    yield* addConversation(convLoose, null);

    const addMemory = (
      position: number,
      text: string,
      reference: { kind: "space"; id: SilanSpaceId; revision: SilanRevision } | null,
    ) =>
      index.addMemory(position, {
        id: SilanMemoryId.make(`mem-${position}`),
        environmentId: scope.environmentId,
        ownerScope: scope.ownerScope,
        conversationId: null,
        authorPrincipalId: SilanPrincipalId.make("owner"),
        revision: SilanRevision.make(1),
        text,
        kind: "practical",
        origin: "userStated",
        status: "active",
        source: null,
        reference,
        supersededBy: null,
        createdAt: now,
        updatedAt: now,
      });
    yield* addMemory(1, "concise bullet points", {
      kind: "space",
      id: spaceA,
      revision: SilanRevision.make(1),
    });
    yield* addMemory(2, "concise bullet points", null);

    const positions = (conversationId: SilanConversationId) =>
      index
        .retrieveMemoryPositions({ ...scope, conversationId }, "concise bullet points")
        .pipe(Effect.map((rows) => [...rows].sort((a, b) => a - b)));

    // The space A memory surfaces inside space A alongside global memories.
    assert.deepEqual(yield* positions(convA), [1, 2]);
    // Space B and unspaced topics must not see space A's memory; only the global one.
    assert.deepEqual(yield* positions(convB), [2]);
    assert.deepEqual(yield* positions(convLoose), [2]);
  }).pipe(
    Effect.provide(SilanMemoryIndex.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))),
  ),
);
