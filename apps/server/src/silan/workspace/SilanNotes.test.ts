import { assert, expect, it } from "@effect/vitest";
import { CommandId, EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanNoteBlockId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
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
