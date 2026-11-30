import { assert, expect, it } from "@effect/vitest";
import { CommandId, EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import {
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanWorkObjectId,
  SilanBotId,
} from "@t3tools/contracts/silan/domain";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";
import * as Silan from "../layer.ts";
import { SilanNotes } from "./SilanNotes.ts";

const environmentId = EnvironmentId.make("silan-notes-test");
const owner: SilanOwner = {
  environmentId,
  principalId: SilanPrincipalId.make("notes-owner"),
  ownerScope: SilanScopeId.make("notes-scope"),
};
const authorize = Effect.succeed(owner);
const objectId = SilanWorkObjectId.make("notes-page");
const parentId = SilanWorkObjectId.make("notes-parent");
const childId = SilanWorkObjectId.make("notes-child");

const identity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});
const modelLayer = Layer.succeed(SilanModelDriver, {
  binding: Effect.succeed({
    selection: { instanceId: ProviderInstanceId.make("notes-test"), model: "test-model" },
    stream: () => Stream.empty,
  }),
});
const driver = Silan.layerServices.pipe(
  Layer.provide(modelLayer),
  Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

type BlockRow = {
  blockId: string;
  blockJson: string | null;
  createdActor: string;
  updatedActor: string;
};

it.effect("stamps in-place block edits with their author and bumps the revision", () =>
  Effect.gen(function* () {
    const notes = yield* SilanNotes;
    const sql = yield* SqlClient.SqlClient;
    yield* notes.createPage(
      authorize,
      { commandId: CommandId.make("create"), objectId, title: "页" },
      "client",
    );
    const appended = yield* notes.createBlock(
      authorize,
      {
        commandId: CommandId.make("append"),
        objectId,
        expectedRevision: SilanRevision.make(1),
        text: "原文",
      },
      "client",
    );
    assert.equal(appended.result.changes[0]?.revision, 2);
    const blockId = appended.result.createdBlockIds![0]!;

    const edited = yield* notes.updateBlocks(
      authorize,
      {
        commandId: CommandId.make("edit-blocks"),
        objectId,
        expectedRevision: SilanRevision.make(2),
        blocks: [{ blockId, text: "改写" }],
      },
      "silan",
    );
    assert.equal(edited.result.changes[0]?.revision, 3);
    const [row] = yield* sql<BlockRow>`
      SELECT block_id AS blockId, block_json AS blockJson, created_actor AS createdActor,
        updated_actor AS updatedActor
      FROM silan_note_blocks
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND object_id = ${objectId} AND block_id = ${blockId}
    `;
    assert.equal(row?.createdActor, "client");
    assert.equal(row?.updatedActor, "silan");
    assert.match(row?.blockJson ?? "", /改写/);

    yield* sql`
      INSERT INTO silan_bots (
        environment_id, owner_scope, bot_id, revision, lifecycle, tenancy,
        sort_order, bot_json, created_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, 'bot-1', 1, 'active', 'permanent',
        0, '{}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      )
    `;
    yield* notes.updateBlocks(
      authorize,
      {
        commandId: CommandId.make("bot-edit"),
        objectId,
        expectedRevision: SilanRevision.make(3),
        blocks: [{ blockId, text: "bot 改写" }],
      },
      "silan",
      { botId: SilanBotId.make("bot-1"), sourceThreadId: "thread-1" },
    );
    const [author] = yield* sql<{ botId: string }>`
      SELECT bot_id AS botId FROM silan_note_block_authors
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND object_id = ${objectId} AND block_id = ${blockId}
    `;
    assert.equal(author?.botId, "bot-1");

    const stale = yield* Effect.exit(
      notes.updateBlocks(
        authorize,
        {
          commandId: CommandId.make("stale-edit"),
          objectId,
          expectedRevision: SilanRevision.make(2),
          blocks: [{ blockId, text: "覆盖" }],
        },
        "silan",
      ),
    );
    assert.isTrue(Exit.isFailure(stale));
    expect(stale).toMatchObject({
      cause: {
        reasons: [
          {
            error: {
              _tag: "SilanRevisionConflictError",
              objectId,
              expectedRevision: 2,
              actualRevision: 4,
            },
          },
        ],
      },
    });
    const [preserved] = yield* sql<BlockRow>`
      SELECT block_json AS blockJson FROM silan_note_blocks
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND object_id = ${objectId} AND block_id = ${blockId}
    `;
    assert.match(preserved?.blockJson ?? "", /bot 改写/);
  }).pipe(Effect.provide(driver)),
);

it.effect("refuses cyclic page moves, and archives then restores a page", () =>
  Effect.gen(function* () {
    const notes = yield* SilanNotes;
    const sql = yield* SqlClient.SqlClient;
    const lifecycleOf = (id: SilanWorkObjectId) =>
      sql<{ lifecycle: string }>`
        SELECT lifecycle FROM silan_work_objects
        WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
          AND object_id = ${id}
      `.pipe(Effect.map(([row]) => row?.lifecycle));
    yield* notes.createPage(
      authorize,
      { commandId: CommandId.make("create-parent"), objectId: parentId, title: "父页" },
      "client",
    );
    yield* notes.createPage(
      authorize,
      {
        commandId: CommandId.make("create-child"),
        objectId: childId,
        title: "子页",
      },
      "client",
    );
    const nested = yield* notes.movePage(
      authorize,
      {
        commandId: CommandId.make("nest"),
        objectId: childId,
        expectedRevision: SilanRevision.make(1),
        parentId,
      },
      "client",
    );
    assert.equal(nested.result.changes[0]?.revision, 2);

    const cyclic = yield* Effect.exit(
      notes.movePage(
        authorize,
        {
          commandId: CommandId.make("cycle"),
          objectId: parentId,
          expectedRevision: SilanRevision.make(1),
          parentId: childId,
        },
        "client",
      ),
    );
    assert.isTrue(Exit.isFailure(cyclic));
    expect(cyclic).toMatchObject({
      cause: {
        reasons: [
          { error: { _tag: "SilanNoteError", objectId: parentId, reason: "invalidChange" } },
        ],
      },
    });

    const archived = yield* notes.setPageLifecycle(
      authorize,
      {
        commandId: CommandId.make("archive"),
        objectId: parentId,
        expectedRevision: SilanRevision.make(1),
        lifecycle: "archived",
      },
      "client",
    );
    assert.equal(archived.result.changes[0]?.revision, 2);
    assert.equal(yield* lifecycleOf(parentId), "archived");

    const restored = yield* notes.setPageLifecycle(
      authorize,
      {
        commandId: CommandId.make("restore"),
        objectId: parentId,
        expectedRevision: SilanRevision.make(2),
        lifecycle: "active",
      },
      "client",
    );
    assert.equal(restored.result.changes[0]?.revision, 3);
    assert.equal(yield* lifecycleOf(parentId), "active");
  }).pipe(Effect.provide(driver)),
);

it.effect("replays a repeated commandId without writing twice", () =>
  Effect.gen(function* () {
    const notes = yield* SilanNotes;
    const sql = yield* SqlClient.SqlClient;
    yield* notes.createPage(
      authorize,
      { commandId: CommandId.make("create"), objectId, title: "页" },
      "client",
    );
    const input = {
      commandId: CommandId.make("retitle"),
      objectId,
      expectedRevision: SilanRevision.make(1),
      title: "新名",
    } as const;
    const first = yield* notes.updatePage(authorize, input, "client");
    const replay = yield* notes.updatePage(authorize, input, "client");
    assert.isFalse(first.replayed);
    assert.isTrue(replay.replayed);
    assert.equal(replay.result.changes[0]?.revision, first.result.changes[0]?.revision);
    const [receipts] = yield* sql<{ count: number }>`
      SELECT count(*) AS count FROM silan_command_receipts
      WHERE environment_id = ${owner.environmentId} AND target_scope = ${owner.ownerScope}
        AND principal_id = ${owner.principalId} AND command_id = ${input.commandId}
    `;
    assert.equal(receipts?.count, 1);
    const [page] = yield* sql<{ revision: number }>`
      SELECT revision FROM silan_work_objects
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND object_id = ${objectId}
    `;
    assert.equal(page?.revision, 2);
  }).pipe(Effect.provide(driver)),
);
