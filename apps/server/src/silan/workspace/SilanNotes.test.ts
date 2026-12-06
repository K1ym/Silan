import { assert, expect, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import {
  SilanBotId,
  SilanNoteBlockId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { MENTION_CHAR } from "@t3tools/notes/core/inline-content";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as SqlClient from "effect/sql/SqlClient";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import { runMigrations } from "../../persistence/Migrations.ts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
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

it.effect(
  "syncs note full-text index incrementally across all write paths and lifecycle transitions",
  () =>
    Effect.gen(function* () {
      const notes = yield* SilanNotes;
      const sql = yield* SqlClient.SqlClient;
      const pageA = SilanWorkObjectId.make("fts-page-a");
      const pageB = SilanWorkObjectId.make("fts-page-b");

      const ftsBlockIds = (id: SilanWorkObjectId) =>
        sql<{ readonly blockId: string }>`
          SELECT block_id AS blockId
          FROM silan_note_block_fts
          WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            AND object_id = ${id}
          ORDER BY block_id ASC
        `.pipe(Effect.map((rows) => rows.map((row) => row.blockId)));

      // 1. mutate(create) with initial blocks indexes immediately.
      yield* notes.mutate(
        authorize,
        {
          commandId: CommandId.make("fts-mutate-create"),
          mutations: [
            {
              action: "create",
              objectId: pageA,
              title: "十月沟通纪要",
              blocks: [
                {
                  action: "put",
                  block: {
                    id: SilanNoteBlockId.make("b-intro"),
                    parent_id: null,
                    order: 1,
                    kind: "text",
                    content: [{ text: "周一例会同步交付排期" }],
                  },
                },
                {
                  action: "put",
                  block: {
                    id: SilanNoteBlockId.make("b-quote"),
                    parent_id: null,
                    order: 2,
                    kind: "text",
                    content: [{ text: "华东印刷厂包装盒报价每套 18.5 元，起订量 500 套" }],
                  },
                },
              ],
            },
          ],
        },
        "client",
      );
      const hitQuote = yield* notes.findPages(authorize, { query: "报价" });
      assert.deepEqual(hitQuote.pages, [
        {
          objectId: pageA,
          revision: SilanRevision.make(1),
          title: "十月沟通纪要",
          match: {
            blockId: SilanNoteBlockId.make("b-quote"),
            snippet: "华东印刷厂包装盒报价每套 18.5 元，起订量 500 套",
          },
        },
      ]);

      // 2. createPage + createBlock + importMarkdown index new blocks.
      yield* notes.createPage(
        authorize,
        { commandId: CommandId.make("fts-create-b"), objectId: pageB, title: "采购备忘" },
        "client",
      );
      const addedBlock = yield* notes.createBlock(
        authorize,
        {
          commandId: CommandId.make("fts-append-b"),
          objectId: pageB,
          expectedRevision: SilanRevision.make(1),
          text: "海运集装箱运价更新",
        },
        "client",
      );
      const createdBlockId = addedBlock.result.createdBlockIds![0]!;
      const imported = yield* notes.importMarkdown(
        authorize,
        {
          commandId: CommandId.make("fts-import-b"),
          objectId: pageB,
          expectedRevision: SilanRevision.make(2),
          markdown: "## 备选厂家\n- 华南纸箱打样周期七天",
        },
        "client",
      );
      const importedIds = imported.result.createdBlockIds!;
      assert.equal(
        (yield* notes.findPages(authorize, { query: "海运" })).pages[0]?.match?.blockId,
        createdBlockId,
      );
      assert.equal(
        (yield* notes.findPages(authorize, { query: "打样" })).pages[0]?.objectId,
        pageB,
      );

      // 3. updateBlocks updates tokens in-place (reusing search row position); old term disappears.
      const [beforePos] = yield* sql<{ readonly position: number }>`
        SELECT position FROM silan_note_block_search
        WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
          AND object_id = ${pageB} AND block_id = ${createdBlockId}
      `;
      yield* notes.updateBlocks(
        authorize,
        {
          commandId: CommandId.make("fts-update-b"),
          objectId: pageB,
          expectedRevision: SilanRevision.make(3),
          blocks: [{ blockId: createdBlockId, text: "空运加急费用单" }],
        },
        "silan",
      );
      const [afterPos] = yield* sql<{ readonly position: number }>`
        SELECT position FROM silan_note_block_search
        WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
          AND object_id = ${pageB} AND block_id = ${createdBlockId}
      `;
      assert.equal(afterPos?.position, beforePos?.position);
      assert.equal((yield* notes.findPages(authorize, { query: "海运" })).pages.length, 0);
      assert.equal(
        (yield* notes.findPages(authorize, { query: "空运" })).pages[0]?.match?.blockId,
        createdBlockId,
      );

      // 4. moveBlocks without text change keeps the index intact without recreating rows.
      yield* notes.moveBlocks(
        authorize,
        {
          commandId: CommandId.make("fts-move-b"),
          objectId: pageB,
          expectedRevision: SilanRevision.make(4),
          blockIds: [createdBlockId],
          afterBlockId: importedIds.at(-1)!,
        },
        "client",
      );
      assert.equal(
        (yield* notes.findPages(authorize, { query: "空运" })).pages[0]?.match?.blockId,
        createdBlockId,
      );

      // 5. deleteBlocks removes deleted blocks from FTS.
      yield* notes.deleteBlocks(
        authorize,
        {
          commandId: CommandId.make("fts-delete-b"),
          objectId: pageB,
          expectedRevision: SilanRevision.make(5),
          blockIds: [createdBlockId],
        },
        "client",
      );
      assert.equal((yield* notes.findPages(authorize, { query: "空运" })).pages.length, 0);

      // 6. Clearing block text via mutate(edit) removes it from FTS.
      yield* notes.mutate(
        authorize,
        {
          commandId: CommandId.make("fts-clear-text"),
          mutations: [
            {
              action: "edit",
              objectId: pageA,
              expectedRevision: SilanRevision.make(1),
              blocks: [
                {
                  action: "put",
                  block: {
                    id: SilanNoteBlockId.make("b-intro"),
                    parent_id: null,
                    order: 1,
                    kind: "text",
                    content: [],
                  },
                },
              ],
            },
          ],
        },
        "client",
      );
      assert.equal((yield* notes.findPages(authorize, { query: "排期" })).pages.length, 0);
      assert.deepEqual(yield* ftsBlockIds(pageA), ["b-quote"]);

      // 7. Archive & trash drop from FTS; restore re-indexes live blocks.
      yield* notes.setPageLifecycle(
        authorize,
        {
          commandId: CommandId.make("fts-archive-a"),
          objectId: pageA,
          expectedRevision: SilanRevision.make(2),
          lifecycle: "archived",
        },
        "client",
      );
      assert.deepEqual(yield* ftsBlockIds(pageA), []);
      assert.equal((yield* notes.findPages(authorize, { query: "报价" })).pages.length, 0);

      yield* notes.setPageLifecycle(
        authorize,
        {
          commandId: CommandId.make("fts-restore-a"),
          objectId: pageA,
          expectedRevision: SilanRevision.make(3),
          lifecycle: "active",
        },
        "client",
      );
      assert.deepEqual(yield* ftsBlockIds(pageA), ["b-quote"]);
      assert.equal(
        (yield* notes.findPages(authorize, { query: "报价" })).pages[0]?.objectId,
        pageA,
      );

      yield* notes.setPageLifecycle(
        authorize,
        {
          commandId: CommandId.make("fts-trash-a"),
          objectId: pageA,
          expectedRevision: SilanRevision.make(4),
          lifecycle: "trashed",
        },
        "client",
      );
      assert.deepEqual(yield* ftsBlockIds(pageA), []);
      assert.equal((yield* notes.findPages(authorize, { query: "报价" })).pages.length, 0);

      // 8. permanentlyDelete removes both search sidecar and FTS rows cleanly.
      yield* notes.mutate(
        authorize,
        {
          commandId: CommandId.make("fts-perm-delete-b"),
          mutations: [
            {
              action: "permanentlyDelete",
              objectId: pageB,
              expectedRevision: SilanRevision.make(6),
            },
          ],
        },
        "client",
      );
      assert.deepEqual(yield* ftsBlockIds(pageB), []);
      const remainingB = yield* sql`
        SELECT position FROM silan_note_block_search
        WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
          AND object_id = ${pageB}
      `;
      assert.deepEqual(remainingB, []);
    }).pipe(Effect.provide(driver)),
);

it.effect(
  "ranks title matches ahead of bm25 body hits, bounds snippets, paginates, and isolates spaces",
  () =>
    Effect.gen(function* () {
      const notes = yield* SilanNotes;
      const sql = yield* SqlClient.SqlClient;
      const spaceA = SilanSpaceId.make("space-fts-a");
      const ts = "2026-12-04T00:00:00.000Z";
      yield* sql`
        INSERT INTO silan_scope_states VALUES (
          ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 1, 0, ${ts}, ${ts}
        )
      `;
      yield* sql`
        INSERT INTO silan_spaces (
          environment_id, owner_scope, space_id, author_principal_id, revision,
          title, goal, origin, status, adopted, created_at, updated_at
        ) VALUES (
          ${owner.environmentId}, ${owner.ownerScope}, ${spaceA}, ${owner.principalId}, 1,
          '供应链空间', '管理报价', 'userStated', 'active', 1, ${ts}, ${ts}
        )
      `;

      const titleMatchId = SilanWorkObjectId.make("z-title-hit");
      const strongBodyId = SilanWorkObjectId.make("a-body-strong");
      const weakBodyId = SilanWorkObjectId.make("b-body-weak");
      const otherSpaceId = SilanWorkObjectId.make("c-space-a");
      const longPrefix = "前期背景沟通纪要内容很长，主要讨论交付节点和物流安排。".repeat(8);
      const longSuffix = "后续还需要再核对打样色号与验收标准细节。".repeat(8);

      yield* notes.mutate(
        authorize,
        {
          commandId: CommandId.make("rank-seed"),
          mutations: [
            {
              action: "create",
              objectId: titleMatchId,
              title: "供应商报价汇总",
              blocks: [
                {
                  action: "put",
                  block: {
                    id: SilanNoteBlockId.make("t-1"),
                    parent_id: null,
                    order: 1,
                    kind: "text",
                    content: [{ text: "华南厂每套 22 元" }],
                  },
                },
              ],
            },
            {
              action: "create",
              objectId: strongBodyId,
              title: "十月会议记录",
              blocks: [
                {
                  action: "put",
                  block: {
                    id: SilanNoteBlockId.make("s-weak"),
                    parent_id: null,
                    order: 1,
                    kind: "text",
                    content: [{ text: "今天顺带提了一次报价，细节见下面段落" }],
                  },
                },
                {
                  action: "put",
                  block: {
                    id: SilanNoteBlockId.make("s-best"),
                    parent_id: null,
                    order: 2,
                    kind: "text",
                    content: [{ text: "包装盒报价与纸箱报价对比：核心报价 18.5 元" }],
                  },
                },
              ],
            },
            {
              action: "create",
              objectId: weakBodyId,
              title: "日常杂记",
              blocks: [
                {
                  action: "put",
                  block: {
                    id: SilanNoteBlockId.make("w-long"),
                    parent_id: null,
                    order: 1,
                    kind: "text",
                    content: [{ text: `${longPrefix}包装盒报价 19 元${longSuffix}` }],
                  },
                },
              ],
            },
            {
              action: "create",
              objectId: otherSpaceId,
              spaceId: spaceA,
              title: "空间内纪要",
              blocks: [
                {
                  action: "put",
                  block: {
                    id: SilanNoteBlockId.make("sp-1"),
                    parent_id: null,
                    order: 1,
                    kind: "text",
                    content: [{ text: "空间专属供应商报价 15 元" }],
                  },
                },
              ],
            },
          ],
        },
        "client",
      );

      // Standalone scope (spaceId: null): title match first, then body hits ranked by bm25.
      const standalone = yield* notes.findPages(authorize, { query: "报价", spaceId: null });
      assert.deepEqual(
        standalone.pages.map((page) => page.objectId),
        [titleMatchId, strongBodyId, weakBodyId],
      );
      assert.equal(standalone.pages[0]?.match, undefined);
      // Best-matching block is picked and page is deduplicated.
      assert.equal(standalone.pages[1]?.match?.blockId, "s-best");
      // Long block snippet is bounded and centered around the matched keyword.
      const longSnippet = standalone.pages[2]?.match?.snippet ?? "";
      assert.isAtMost(longSnippet.length, 160);
      assert.include(longSnippet, "报价");
      assert.isTrue(longSnippet.startsWith("…") && longSnippet.endsWith("…"));

      // Pagination preserves ranked order across title -> body tiers without duplicates.
      const page1 = yield* notes.findPages(authorize, { query: "报价", spaceId: null, limit: 2 });
      assert.deepEqual(
        page1.pages.map((page) => page.objectId),
        [titleMatchId, strongBodyId],
      );
      assert.equal(page1.nextCursor, strongBodyId);
      const page2 = yield* notes.findPages(authorize, {
        query: "报价",
        spaceId: null,
        limit: 2,
        after: page1.nextCursor!,
      });
      assert.deepEqual(
        page2.pages.map((page) => page.objectId),
        [weakBodyId],
      );
      assert.equal(page2.nextCursor, null);

      // Space scope isolation applies to body matches too.
      const inSpaceA = yield* notes.findPages(authorize, { query: "报价", spaceId: spaceA });
      assert.deepEqual(
        inSpaceA.pages.map((page) => page.objectId),
        [otherSpaceId],
      );
      assert.equal(inSpaceA.pages[0]?.match?.blockId, "sp-1");
    }).pipe(Effect.provide(driver)),
);

it.effect("records revision conflict attributes on the note commit span", () =>
  Effect.gen(function* () {
    const notes = yield* SilanNotes;
    const recorded: Array<{ readonly name: string; readonly attributes: Record<string, unknown> }> =
      [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        const end = span.end.bind(span);
        span.end = (endTime, exit) => {
          end(endTime, exit);
          recorded.push({ name: span.name, attributes: Object.fromEntries(span.attributes) });
        };
        return span;
      },
    });
    const commitSpans = () => recorded.filter((span) => span.name === "SilanNotes.commitNotes");

    yield* Effect.gen(function* () {
      yield* notes.createPage(
        authorize,
        { commandId: CommandId.make("span-create"), objectId, title: "页" },
        "client",
      );
      const appended = yield* notes.createBlock(
        authorize,
        {
          commandId: CommandId.make("span-append"),
          objectId,
          expectedRevision: SilanRevision.make(1),
          text: "原文",
        },
        "client",
      );
      const blockId = appended.result.createdBlockIds![0]!;
      const stale = yield* Effect.exit(
        notes.updateBlocks(
          authorize,
          {
            commandId: CommandId.make("span-update-stale"),
            objectId,
            expectedRevision: SilanRevision.make(1),
            blocks: [{ blockId, text: "过期写入" }],
          },
          "silan",
        ),
      );
      assert.isTrue(Exit.isFailure(stale));
      const spans = commitSpans();
      for (const span of spans.slice(0, -1)) {
        expect(span.attributes).not.toHaveProperty("silan.notes.revision_conflict");
      }
      expect(spans.at(-1)?.attributes).toMatchObject({
        "silan.notes.revision_conflict": true,
        "silan.notes.expected_revision": 1,
        "silan.notes.actual_revision": 2,
      });
    }).pipe(Effect.withTracer(tracer));
  }).pipe(Effect.provide(driver)),
);

it.effect(
  "migration 137 backfills active page mentions and skips self-links and archived notes",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 136 });
      const ts = "2026-12-05T10:00:00.000Z";
      const targetId = "note-target-137";
      const activeSourceId = "note-active-137";
      const archivedSourceId = "note-archived-137";

      const insertObj = (id: string, lifecycle: "active" | "archived", title: string) =>
        Effect.gen(function* () {
          yield* sql`
          INSERT INTO silan_work_objects (
            environment_id, owner_scope, object_id, kind, space_id, revision, lifecycle,
            read_only, created_at, updated_at, created_actor, updated_actor, has_other_actor
          ) VALUES (
            ${owner.environmentId}, ${owner.ownerScope}, ${id}, 'note', NULL, 1, ${lifecycle},
            0, ${ts}, ${ts}, 'client', 'client', 0
          )
        `;
          yield* sql`
          INSERT INTO silan_note_pages (environment_id, owner_scope, object_id, page_json)
          VALUES (
            ${owner.environmentId}, ${owner.ownerScope}, ${id},
            ${JSON.stringify({ id, kind: "document", parent_id: null, title, created_at: ts, updated_at: ts })}
          )
        `;
        });

      yield* sql`
        INSERT INTO silan_scope_states (
          environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence,
          created_at, updated_at
        ) VALUES (
          ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 0, 0, ${ts}, ${ts}
        )
      `;

      yield* insertObj(targetId, "active", "青禾咖啡秋季方案");
      yield* insertObj(activeSourceId, "active", "烘焙供应商评估纪要");
      yield* insertObj(archivedSourceId, "archived", "旧方案草稿");

      const longLead =
        "华东两家烘焙厂试样结果已汇总，详细指标与批次检验标准将直接影响最终定档，".repeat(6);
      const activeBlock = {
        id: "blk-ref-1",
        parent_id: null,
        order: 1,
        kind: "text",
        content: [
          { text: `${longLead}参考 ` },
          { text: MENTION_CHAR, mention: { kind: "page", page_id: targetId } },
          { text: " 的拼配定价。" },
        ],
      };
      const selfBlock = {
        id: "blk-self-1",
        parent_id: null,
        order: 1,
        kind: "text",
        content: [
          { text: "自引用 " },
          { text: MENTION_CHAR, mention: { kind: "page", page_id: targetId } },
        ],
      };
      const archivedBlock = {
        id: "blk-arch-1",
        parent_id: null,
        order: 1,
        kind: "text",
        content: [
          { text: "已归档引用 " },
          { text: MENTION_CHAR, mention: { kind: "page", page_id: targetId } },
        ],
      };

      yield* sql`
      INSERT INTO silan_note_blocks (
        environment_id, owner_scope, object_id, block_id, revision, parent_id, block_json, created_actor, updated_actor
      ) VALUES
        (${owner.environmentId}, ${owner.ownerScope}, ${activeSourceId}, 'blk-ref-1', 1, NULL, ${JSON.stringify(activeBlock)}, 'client', 'client'),
        (${owner.environmentId}, ${owner.ownerScope}, ${targetId}, 'blk-self-1', 1, NULL, ${JSON.stringify(selfBlock)}, 'client', 'client'),
        (${owner.environmentId}, ${owner.ownerScope}, ${archivedSourceId}, 'blk-arch-1', 1, NULL, ${JSON.stringify(archivedBlock)}, 'client', 'client')
    `;

      yield* runMigrations({ silanToMigrationInclusive: 137 });

      const backfilled = yield* sql<{
        readonly sourceObjectId: string;
        readonly sourceBlockId: string;
        readonly targetObjectId: string;
        readonly excerpt: string;
      }>`
      SELECT
        source_object_id AS sourceObjectId,
        source_block_id AS sourceBlockId,
        target_object_id AS targetObjectId,
        excerpt
      FROM silan_note_links
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
    `;
      expect(backfilled).toHaveLength(1);
      expect(backfilled[0]?.sourceObjectId).toBe(activeSourceId);
      expect(backfilled[0]?.sourceBlockId).toBe("blk-ref-1");
      expect(backfilled[0]?.targetObjectId).toBe(targetId);
      expect(backfilled[0]?.excerpt.length).toBeLessThanOrEqual(160);
      expect(backfilled[0]?.excerpt.endsWith("…")).toBe(true);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "syncs note backlinks live, resolves agent [[wikilinks]], and enforces strict space isolation",
  () =>
    Effect.gen(function* () {
      const notes = yield* SilanNotes;
      const store = yield* SilanStore.SilanStore;
      const sessions = yield* AuthSessions.AuthSessionRepository;
      const sql = yield* SqlClient.SqlClient;

      const caller: AuthenticatedSession = {
        sessionId: AuthSessionId.make("backlinks-owner-session"),
        subject: "one-time-token",
        method: "bearer-access-token",
        scopes: AuthStandardClientScopes,
      };
      const issuedAt = yield* DateTime.now;
      yield* sessions.create({
        ...caller,
        scopes: [...caller.scopes],
        issuedAt,
        expiresAt: DateTime.add(issuedAt, { days: 7 }),
        client: {
          label: null,
          ipAddress: null,
          userAgent: null,
          deviceType: "desktop",
          os: null,
          browser: null,
        },
      });
      const resolvedOwner = yield* store.resolveOwnerPrincipal(caller);
      const auth = Effect.succeed(resolvedOwner);

      const spaceA = SilanSpaceId.make("space-qinghe");
      const spaceB = SilanSpaceId.make("space-chaxi");
      const ts = "2026-12-05T10:00:00.000Z";
      yield* sql`
        INSERT OR IGNORE INTO silan_scope_states (
          environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence,
          created_at, updated_at
        ) VALUES (
          ${resolvedOwner.environmentId}, ${resolvedOwner.ownerScope}, ${resolvedOwner.principalId},
          0, 0, ${ts}, ${ts}
        )
      `;
      yield* sql`
        INSERT INTO silan_spaces (
          environment_id, owner_scope, space_id, author_principal_id, revision,
          title, goal, origin, status, adopted, created_at, updated_at
        ) VALUES
          (${resolvedOwner.environmentId}, ${resolvedOwner.ownerScope}, ${spaceA}, ${resolvedOwner.principalId}, 1,
            '青禾品牌', '秋季方案', 'userStated', 'active', 1, ${ts}, ${ts}),
          (${resolvedOwner.environmentId}, ${resolvedOwner.ownerScope}, ${spaceB}, ${resolvedOwner.principalId}, 1,
            '茶席企划', '茶席私密空间', 'userStated', 'active', 1, ${ts}, ${ts})
      `;

      const targetA = SilanWorkObjectId.make("note-target-a");
      const sourceA = SilanWorkObjectId.make("note-source-a");
      const sourceGlobal = SilanWorkObjectId.make("note-source-global");
      const sourceB = SilanWorkObjectId.make("note-source-b");
      const targetGlobal = SilanWorkObjectId.make("note-target-global");
      const sharedTitleInA = SilanWorkObjectId.make("note-shared-a");
      const sharedTitleGlobal = SilanWorkObjectId.make("note-shared-global");

      yield* notes.createPage(
        auth,
        {
          commandId: CommandId.make("bl-c-target-a"),
          objectId: targetA,
          spaceId: spaceA,
          title: "青禾咖啡秋季方案",
        },
        "client",
      );
      yield* notes.createPage(
        auth,
        {
          commandId: CommandId.make("bl-c-source-a"),
          objectId: sourceA,
          spaceId: spaceA,
          title: "烘焙供应商评估纪要",
        },
        "client",
      );
      yield* notes.createPage(
        auth,
        {
          commandId: CommandId.make("bl-c-source-g"),
          objectId: sourceGlobal,
          spaceId: null,
          title: "随手记",
        },
        "client",
      );
      yield* notes.createPage(
        auth,
        {
          commandId: CommandId.make("bl-c-source-b"),
          objectId: sourceB,
          spaceId: spaceB,
          title: "客户 B 机密方案",
        },
        "client",
      );
      yield* notes.createPage(
        auth,
        {
          commandId: CommandId.make("bl-c-target-g"),
          objectId: targetGlobal,
          spaceId: null,
          title: "公共备忘",
        },
        "client",
      );
      yield* notes.createPage(
        auth,
        {
          commandId: CommandId.make("bl-c-shared-g"),
          objectId: sharedTitleGlobal,
          spaceId: null,
          title: "同名清单",
        },
        "client",
      );
      yield* notes.createPage(
        auth,
        {
          commandId: CommandId.make("bl-c-shared-a"),
          objectId: sharedTitleInA,
          spaceId: spaceA,
          title: "同名清单",
        },
        "client",
      );

      // Agent Markdown resolves visible [[Title]] (same-space over unfiled) and keeps cross-space/missing literal.
      const imported = yield* notes.importMarkdown(
        auth,
        {
          commandId: CommandId.make("bl-import-a"),
          objectId: sourceA,
          expectedRevision: SilanRevision.make(1),
          markdown:
            "华东试样将决定 [[青禾咖啡秋季方案]] 的定价，参考 [[同名清单]]，不解析 [[客户 B 机密方案]] 和 [[不存在的笔记]]。",
        },
        "silan",
      );
      const importedBlockId = imported.result.createdBlockIds![0]!;
      const sourceADoc = yield* notes.get(caller, { objectId: sourceA });
      const importedBlock = sourceADoc.blocks.find((b) => b.id === importedBlockId);
      expect(importedBlock && importedBlock.data !== null).toBe(true);
      const mentions = (
        importedBlock!.data!.content as Array<{
          mention?: { kind?: string; page_id?: string };
          text?: string;
        }>
      ).filter((run) => run.mention?.kind === "page");
      expect(mentions.map((run) => run.mention?.page_id)).toEqual([targetA, sharedTitleInA]);
      const fullText = (importedBlock!.data!.content as Array<{ text?: string }>)
        .map((run) => run.text ?? "")
        .join("");
      expect(fullText).toContain("[[客户 B 机密方案]]");
      expect(fullText).toContain("[[不存在的笔记]]");

      // Code blocks must NOT resolve [[Title]].
      const codeBlockRes = yield* notes.createBlock(
        auth,
        {
          commandId: CommandId.make("bl-code-a"),
          objectId: sourceA,
          expectedRevision: SilanRevision.make(2),
          kind: "code",
          text: "const ref = '[[青禾咖啡秋季方案]]';",
        },
        "silan",
      );
      const codeBlockId = codeBlockRes.result.createdBlockIds![0]!;

      // Direct mentions across spaces and a self-link verify strict space isolation and self-exclusion.
      yield* notes.mutate(
        auth,
        {
          commandId: CommandId.make("bl-direct-links"),
          mutations: [
            {
              action: "edit",
              objectId: sourceGlobal,
              expectedRevision: SilanRevision.make(1),
              blocks: [
                {
                  action: "put",
                  block: {
                    id: SilanNoteBlockId.make("sg-1"),
                    parent_id: null,
                    order: 1,
                    kind: "text",
                    content: [
                      { text: "全局笔记提及 " },
                      { text: MENTION_CHAR, mention: { kind: "page", page_id: targetA } },
                      { text: " 与 " },
                      { text: MENTION_CHAR, mention: { kind: "page", page_id: targetGlobal } },
                    ],
                  },
                },
              ],
            },
            {
              action: "edit",
              objectId: sourceB,
              expectedRevision: SilanRevision.make(1),
              blocks: [
                {
                  action: "put",
                  block: {
                    id: SilanNoteBlockId.make("sb-1"),
                    parent_id: null,
                    order: 1,
                    kind: "text",
                    content: [
                      { text: "客户 B 机密摘录 " },
                      { text: MENTION_CHAR, mention: { kind: "page", page_id: targetA } },
                    ],
                  },
                },
              ],
            },
            {
              action: "edit",
              objectId: targetA,
              expectedRevision: SilanRevision.make(1),
              blocks: [
                {
                  action: "put",
                  block: {
                    id: SilanNoteBlockId.make("ta-self"),
                    parent_id: null,
                    order: 1,
                    kind: "text",
                    content: [
                      { text: "自己引用 " },
                      { text: MENTION_CHAR, mention: { kind: "page", page_id: targetA } },
                    ],
                  },
                },
              ],
            },
          ],
        },
        "client",
      );

      // Source in Space A links to unfiled targetGlobal via updateBlocks [[公共备忘]].
      yield* notes.updateBlocks(
        auth,
        {
          commandId: CommandId.make("bl-upd-a-to-global"),
          objectId: sourceA,
          expectedRevision: SilanRevision.make(3),
          blocks: [{ blockId: codeBlockId, kind: "text", text: "空间内引用 [[公共备忘]]" }],
        },
        "silan",
      );

      // Space isolation check 1: targetA (Space A) sees sourceA (Space A, first) + sourceGlobal (unfiled),
      // NEVER sourceB (Space B) and NEVER self (targetA).
      const targetABacklinks = yield* notes.listBacklinks(caller, { objectId: targetA });
      expect(targetABacklinks.backlinks.map((item) => item.sourceObjectId)).toEqual([
        sourceA,
        sourceGlobal,
      ]);
      expect(targetABacklinks.backlinks[0]).toMatchObject({
        sourceObjectId: sourceA,
        sourceTitle: "烘焙供应商评估纪要",
        sourceSpaceId: spaceA,
        sourceBlockId: importedBlockId,
      });
      expect(targetABacklinks.backlinks[0]?.excerpt).toContain("青禾咖啡秋季方案");
      expect(targetABacklinks.backlinks[1]?.sourceSpaceId).toBeNull();

      // Space isolation check 2: targetGlobal (unfiled) sees ONLY sourceGlobal (unfiled),
      // NEVER sourceA (Space A private note)!
      const globalBacklinks = yield* notes.listBacklinks(caller, { objectId: targetGlobal });
      expect(globalBacklinks.backlinks.map((item) => item.sourceObjectId)).toEqual([sourceGlobal]);

      // 3. Target rename refreshes incoming backlink excerpts.
      yield* notes.updatePage(
        auth,
        {
          commandId: CommandId.make("bl-rename-target"),
          objectId: targetA,
          expectedRevision: SilanRevision.make(2),
          title: "青禾咖啡冬秋联合方案",
        },
        "client",
      );
      const afterRename = yield* notes.listBacklinks(caller, { objectId: targetA });
      expect(afterRename.backlinks[0]?.excerpt).toContain("青禾咖啡冬秋联合方案");

      // 4. Archiving sourceA removes it from backlinks; restoring brings it back.
      yield* notes.setPageLifecycle(
        auth,
        {
          commandId: CommandId.make("bl-archive-source-a"),
          objectId: sourceA,
          expectedRevision: SilanRevision.make(4),
          lifecycle: "archived",
        },
        "client",
      );
      const afterArchive = yield* notes.listBacklinks(caller, { objectId: targetA });
      expect(afterArchive.backlinks.map((item) => item.sourceObjectId)).toEqual([sourceGlobal]);

      yield* notes.setPageLifecycle(
        auth,
        {
          commandId: CommandId.make("bl-restore-source-a"),
          objectId: sourceA,
          expectedRevision: SilanRevision.make(5),
          lifecycle: "active",
        },
        "client",
      );
      const afterRestore = yield* notes.listBacklinks(caller, { objectId: targetA });
      expect(afterRestore.backlinks.map((item) => item.sourceObjectId)).toEqual([
        sourceA,
        sourceGlobal,
      ]);

      // 5. Deleting the mentioning block removes the backlink immediately.
      yield* notes.deleteBlocks(
        auth,
        {
          commandId: CommandId.make("bl-del-block"),
          objectId: sourceA,
          expectedRevision: SilanRevision.make(6),
          blockIds: [importedBlockId],
        },
        "client",
      );
      const afterBlockDelete = yield* notes.listBacklinks(caller, { objectId: targetA });
      expect(afterBlockDelete.backlinks.map((item) => item.sourceObjectId)).toEqual([sourceGlobal]);
    }).pipe(Effect.provide(driver)),
);

it.effect(
  "supports 64-block updates, callout creation with icon/color, blank-root replacement on importMarkdown, rich exportMarkdown blocks, and atomic replaceMarkdown",
  () =>
    Effect.gen(function* () {
      const notes = yield* SilanNotes;
      const store = yield* SilanStore.SilanStore;
      const sessions = yield* AuthSessions.AuthSessionRepository;
      const caller: AuthenticatedSession = {
        sessionId: AuthSessionId.make("wave05-owner-session"),
        subject: "one-time-token",
        method: "bearer-access-token",
        scopes: AuthStandardClientScopes,
      };
      const issuedAt = yield* DateTime.now;
      yield* sessions.create({
        ...caller,
        scopes: [...caller.scopes],
        issuedAt,
        expiresAt: DateTime.add(issuedAt, { days: 7 }),
        client: {
          label: null,
          ipAddress: null,
          userAgent: null,
          deviceType: "desktop",
          os: null,
          browser: null,
        },
      });
      const auth = store.resolveOwnerPrincipal(caller);
      const pageId = SilanWorkObjectId.make("note-wave05-main");
      const targetId = SilanWorkObjectId.make("note-wave05-target");
      const dbId = SilanWorkObjectId.make("note-wave05-db");

      yield* notes.createPage(
        auth,
        { commandId: CommandId.make("w05-create-target"), objectId: targetId, title: "目标规格书" },
        "client",
      );
      yield* notes.createPage(
        auth,
        { commandId: CommandId.make("w05-create-main"), objectId: pageId, title: "Wave 0.5 笔记" },
        "client",
      );
      const initialBlank = yield* notes.get(caller, { objectId: pageId });
      expect(initialBlank.blocks).toHaveLength(1);
      const blankRootId = initialBlank.blocks[0]!.id;

      // 1. importMarkdown on a brand-new empty page replaces the blank root paragraph cleanly.
      yield* notes.importMarkdown(
        auth,
        {
          commandId: CommandId.make("w05-import-empty"),
          objectId: pageId,
          expectedRevision: SilanRevision.make(1),
          markdown: [
            "# 章节一",
            "第一段正文",
            "| 项目 | 状态 |",
            "| --- | --- |",
            "| 接口 | 完成 |",
          ].join("\n"),
        },
        "silan",
      );
      const afterFirstImport = yield* notes.get(caller, { objectId: pageId });
      expect(afterFirstImport.blocks.some((block) => block.id === blankRootId)).toBe(false);
      expect(
        afterFirstImport.blocks
          .toSorted((a, b) => (a.data?.order ?? 0) - (b.data?.order ?? 0))
          .map((block) => block.data?.kind),
      ).toEqual(["heading1", "text", "table"]);

      // 2. importMarkdown on a non-empty page appends at the end without removing existing blocks.
      yield* notes.importMarkdown(
        auth,
        {
          commandId: CommandId.make("w05-import-append"),
          objectId: pageId,
          expectedRevision: SilanRevision.make(2),
          markdown: "- 父清单\n  - [x] 已完成子项\n```ts\nconst ok = true;\n```",
        },
        "silan",
      );
      const afterSecondImport = yield* notes.get(caller, { objectId: pageId });
      expect(afterSecondImport.blocks).toHaveLength(6);

      // 3. createBlock supports callout with icon & color.
      const calloutRes = yield* notes.createBlock(
        auth,
        {
          commandId: CommandId.make("w05-callout"),
          objectId: pageId,
          expectedRevision: SilanRevision.make(3),
          kind: "callout",
          text: "重要提醒",
          icon: "💡",
          color: "yellow_background",
        },
        "silan",
      );
      const calloutId = calloutRes.result.createdBlockIds![0]!;

      // 4. exportMarkdown exposes optional visual/structural fields only when non-default, and table text is non-empty.
      const exported = yield* notes.exportMarkdown(auth, { objectId: pageId });
      const exportedBlocks = exported.blocks ?? [];
      const plainParagraph = exportedBlocks.find((b) => b.kind === "text");
      expect(plainParagraph).toBeDefined();
      expect(Object.keys(plainParagraph!).sort()).toEqual(["id", "kind", "text"]);
      const exportedCallout = exportedBlocks.find((b) => b.id === calloutId);
      expect(exportedCallout).toEqual({
        id: calloutId,
        kind: "callout",
        text: "重要提醒",
        color: "yellow_background",
        icon: "💡",
      });
      const exportedTodo = exportedBlocks.find((b) => b.kind === "todo");
      expect(exportedTodo?.checked).toBe(true);
      expect(exportedTodo?.parentBlockId).toBe(exportedBlocks.find((b) => b.kind === "bullet")?.id);
      const exportedCode = exportedBlocks.find((b) => b.kind === "code");
      expect(exportedCode?.language).toBe("ts");
      const exportedTable = exportedBlocks.find((b) => b.kind === "table");
      expect(exportedTable?.text).toContain("项目");
      expect(exportedTable?.text).toContain("完成");

      // 5. replaceMarkdown section replacement preserves anchor position, deletes targets + descendants, and resolves [[Title]].
      const bulletBlock = exportedBlocks.find((b) => b.kind === "bullet")!;
      const sectionReplaced = yield* notes.replaceMarkdown(
        auth,
        {
          commandId: CommandId.make("w05-replace-section"),
          objectId: pageId,
          expectedRevision: SilanRevision.make(4),
          targetBlockIds: [bulletBlock.id],
          markdown: "参考 [[目标规格书]] 更新本节\n- 新子项",
        },
        "silan",
      );
      expect(sectionReplaced.result.changes[0]?.revision).toBe(5);
      const afterSection = yield* notes.exportMarkdown(auth, { objectId: pageId });
      const sectionKinds = (afterSection.blocks ?? []).map((b) => b.kind);
      // heading1, text, table, replaced(text, bullet), code, callout (old bullet & its nested todo deleted).
      expect(sectionKinds).toEqual([
        "heading1",
        "text",
        "table",
        "text",
        "bullet",
        "code",
        "callout",
      ]);
      expect(afterSection.markdown).toContain(`[[page:${targetId}`);
      const backlinksAfterSection = yield* notes.listBacklinks(caller, { objectId: targetId });
      expect(backlinksAfterSection.backlinks.map((b) => b.sourceObjectId)).toEqual([pageId]);
      expect(backlinksAfterSection.backlinks[0]?.excerpt).toContain("目标规格书");

      // 6. replaceMarkdown rejects unknown targetBlockId with blockNotFound, stale revision with SilanRevisionConflictError, and database pages.
      const missingTarget = yield* notes
        .replaceMarkdown(
          auth,
          {
            commandId: CommandId.make("w05-replace-missing"),
            objectId: pageId,
            expectedRevision: SilanRevision.make(5),
            targetBlockIds: [SilanNoteBlockId.make("nonexistent-block")],
            markdown: "nope",
          },
          "silan",
        )
        .pipe(Effect.flip);
      expect(missingTarget).toMatchObject({ _tag: "SilanNoteError", reason: "blockNotFound" });

      const staleReplace = yield* notes
        .replaceMarkdown(
          auth,
          {
            commandId: CommandId.make("w05-replace-stale"),
            objectId: pageId,
            expectedRevision: SilanRevision.make(4),
            markdown: "stale",
          },
          "silan",
        )
        .pipe(Effect.flip);
      expect(staleReplace).toMatchObject({
        _tag: "SilanRevisionConflictError",
        expectedRevision: 4,
        actualRevision: 5,
      });

      yield* notes.mutate(
        auth,
        {
          commandId: CommandId.make("w05-create-db"),
          mutations: [
            {
              action: "create",
              objectId: dbId,
              title: "数据库页",
              fields: { kind: "database" },
            },
          ],
        },
        "client",
      );
      const dbReplace = yield* notes
        .replaceMarkdown(
          auth,
          {
            commandId: CommandId.make("w05-replace-db"),
            objectId: dbId,
            expectedRevision: SilanRevision.make(1),
            markdown: "cannot replace db",
          },
          "silan",
        )
        .pipe(Effect.flip);
      expect(dbReplace).toMatchObject({ _tag: "SilanNoteError", reason: "invalidChange" });

      // 7. replaceMarkdown whole-page rewrite replaces all blocks in one revision and syncs FTS5 + backlinks + history.
      const fortyLines = Array.from({ length: 40 }, (_, i) => `段落第 ${i + 1} 行`).join("\n");
      const fullReplaced = yield* notes.replaceMarkdown(
        auth,
        {
          commandId: CommandId.make("w05-replace-full"),
          objectId: pageId,
          expectedRevision: SilanRevision.make(5),
          markdown: fortyLines,
        },
        "silan",
      );
      expect(fullReplaced.result.changes[0]?.revision).toBe(6);
      expect(fullReplaced.result.createdBlockIds).toHaveLength(40);
      const afterFull = yield* notes.exportMarkdown(auth, { objectId: pageId, limitBytes: 8192 });
      expect(afterFull.blocks).toHaveLength(40);
      expect((yield* notes.listBacklinks(caller, { objectId: targetId })).backlinks).toEqual([]);
      const ftsHits = yield* notes.findPages(auth, { query: "段落第 40 行" });
      expect(ftsHits.pages.map((p) => p.objectId)).toContain(pageId);
      const history = yield* notes.listHistory(caller, { objectId: pageId });
      expect(history.entries[0]?.revision).toBe(6);

      // 8. updateBlocks supports up to 64 blocks in one batch (40 > old limit 32).
      const fortyIds = fullReplaced.result.createdBlockIds!;
      const [firstPatch, ...restPatches] = fortyIds.map((blockId, index) => ({
        blockId,
        text: `更新后第 ${index + 1} 行`,
        color: "blue" as const,
      }));
      const batchUpdated = yield* notes.updateBlocks(
        auth,
        {
          commandId: CommandId.make("w05-update-40"),
          objectId: pageId,
          expectedRevision: SilanRevision.make(6),
          blocks: [firstPatch!, ...restPatches],
        },
        "silan",
      );
      expect(batchUpdated.result.changes[0]?.revision).toBe(7);
      const afterBatch = yield* notes.exportMarkdown(auth, { objectId: pageId, limitBytes: 8192 });
      expect(afterBatch.blocks?.[39]).toMatchObject({
        id: fortyIds[39],
        text: "更新后第 40 行",
        color: "blue",
      });
    }).pipe(Effect.provide(driver)),
);
