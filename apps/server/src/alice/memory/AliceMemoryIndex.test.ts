import { assert, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import {
  AliceConversationId,
  AliceExperienceId,
  AlicePrincipalId,
  AliceRevision,
  AliceScopeId,
  type AliceUnderstanding,
  type AliceUnderstandingScope,
  AliceUnderstandingId,
} from "@t3tools/contracts/alice/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as AliceMemoryIndex from "./AliceMemoryIndex.ts";

const scope = {
  environmentId: EnvironmentId.make("local"),
  ownerScope: AliceScopeId.make("owner"),
  conversationId: AliceConversationId.make("conversation"),
};

it.effect("matches literal word segments and ranks only visible active documents", () =>
  Effect.gen(function* () {
    const index = yield* AliceMemoryIndex.AliceMemoryIndex;
    const add = (
      position: number,
      text: string,
      visibility = scope,
      applicable: AliceUnderstandingScope = "owner",
      status: AliceUnderstanding["status"] = "active",
    ) =>
      index.add(position, {
        ...visibility,
        id: AliceUnderstandingId.make(String(position)),
        revision: AliceRevision.make(1),
        authorPrincipalId: AlicePrincipalId.make("owner"),
        text,
        scope: applicable,
        origin: "userStated",
        status,
        confirmed: false,
        supersededBy: null,
        source: {
          experienceId: AliceExperienceId.make("source"),
          experienceRevision: AliceRevision.make(1),
        },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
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
    yield* add(6, "alpha", { ...scope, ownerScope: AliceScopeId.make("other-owner") });
    yield* add(
      7,
      "alpha",
      { ...scope, conversationId: AliceConversationId.make("other-chat") },
      "conversation",
    );
    yield* add(8, "alpha");
    yield* add(9, "alpha");
    yield* index.remove(8);
    yield* index.remove(9);
    yield* add(10, "alpha", scope, "owner", "paused");
    assert.deepEqual(yield* ids("alpha OR beta"), ["4", "1", "3", "2"]);
  }).pipe(
    Effect.provide(AliceMemoryIndex.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
  ),
);
