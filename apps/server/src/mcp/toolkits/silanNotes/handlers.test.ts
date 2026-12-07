import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { SilanRevision, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { SilanNoteBlockId } from "@t3tools/contracts/silan/notes";
import { SilanModelError } from "@t3tools/contracts/silan/protocol";
import type { ProviderAdapterV2 } from "@t3tools/provider-core/server/ProviderAdapter";
import { McpSchema, McpServer } from "effect/ai";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { AuthenticatedSession } from "../../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../../config.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import { layerFromAdapters } from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as AuthSessions from "../../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as Silan from "../../../silan/layer.ts";
import { SilanModelDriver } from "../../../silan/model/SilanModelDriver.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const environmentId = EnvironmentId.make("silan-mcp-notes-env");
const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("silan-mcp-notes-owner"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};
const mockAdapter: ProviderAdapterV2["Service"] = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.die("unused in test"),
  planSelectionTransition: () => Effect.die("unused in test"),
  openSession: () => Effect.die("unused in test"),
};
const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "notes-mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "notes-mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

function parseToolJson(result: McpSchema.CallToolResult): Record<string, unknown> {
  const first = result.content[0];
  if (!first || first.type !== "text") {
    return (result.structuredContent ?? {}) as Record<string, unknown>;
  }
  return decodeJson(first.text) as Record<string, unknown>;
}

it.effect("exposes t3_notes_replace_markdown and rich export blocks over MCP", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "silan-mcp-notes-" });

    const silanLayer = Silan.layerServices.pipe(
      Layer.provide(
        Layer.succeed(SilanModelDriver, {
          binding: Effect.fail(new SilanModelError({ reason: "unconfigured" })),
        }),
      ),
      Layer.provide(
        Layer.mergeAll(
          layerFromAdapters([mockAdapter]),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
          }),
        ),
      ),
      Layer.provide(
        Layer.merge(
          Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
            getEnvironmentId: Effect.succeed(environmentId),
          }),
          NodeCrypto.layer,
        ),
      ),
      Layer.provideMerge(SqlitePersistence.layerFromPath(path.join(homeDir, "silan.sqlite"))),
      Layer.provide(ServerConfig.layerTest(homeDir, homeDir)),
    );

    const testLayer = McpHttpServer.layerSilanNotesToolkit.pipe(
      Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
      Layer.provideMerge(silanLayer),
      Layer.provideMerge(NodeServices.layer),
    );

    yield* Effect.gen(function* () {
      const sessions = yield* AuthSessions.AuthSessionRepository;
      const issuedAt = yield* DateTime.now;
      yield* sessions.create({
        ...owner,
        scopes: [...owner.scopes],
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

      const mcpServer = yield* McpServer.McpServer;
      const scope: McpInvocationContext.McpInvocationContext["Service"] = {
        environmentId,
        requestNamespace: "notes-mcp-test",
        thread: undefined,
        client: { sessionId: "external-cli", label: "External CLI", access: "full-access" },
        capabilities: new Set(["orchestration"] as const),
        issuedAt: 1,
        silanOwner: owner,
      };
      const callTool = (name: string, args: Record<string, unknown>) =>
        mcpServer
          .callTool({ name, arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(McpSchema.McpServerClient, mcpClient),
            Effect.map(parseToolJson),
          );

      const objectId = SilanWorkObjectId.make("mcp-note-replace-1");
      const created = yield* callTool("t3_notes_create_page", {
        commandId: CommandId.make("mcp-c-1"),
        objectId,
        title: "MCP 测试页",
      });
      expect(created.changes).toBeDefined();

      const replaced = yield* callTool("t3_notes_replace_markdown", {
        commandId: CommandId.make("mcp-r-1"),
        objectId,
        expectedRevision: SilanRevision.make(1),
        markdown: "# 标题\n| 键 | 值 |\n| --- | --- |\n| k1 | v1 |\n- [x] 已完成",
      });
      expect((replaced.changes as Array<{ revision: number }>)[0]?.revision).toBe(2);

      const exported = yield* callTool("t3_notes_export_markdown", { objectId });
      const blocks = exported.blocks as Array<Record<string, unknown>>;
      expect(blocks.map((b) => b.kind)).toEqual(["heading1", "table", "todo"]);
      expect(blocks[1]?.text).toContain("k1");
      expect(blocks[2]?.checked).toBe(true);

      const missing = yield* callTool("t3_notes_replace_markdown", {
        commandId: CommandId.make("mcp-r-missing"),
        objectId,
        expectedRevision: SilanRevision.make(2),
        targetBlockIds: [SilanNoteBlockId.make("does-not-exist")],
        markdown: "updated",
      });
      expect(missing).toMatchObject({ _tag: "SilanNoteError", reason: "blockNotFound" });

      // Visual fields + SVG media + inline database + database rows + database export over MCP.
      const styledId = SilanWorkObjectId.make("mcp-note-styled-1");
      const styledCreated = yield* callTool("t3_notes_create_page", {
        commandId: CommandId.make("mcp-styled-c-1"),
        objectId: styledId,
        title: "视觉策划书",
        icon: "🎨",
        cover: "tide",
        font: "serif",
        fullWidth: true,
      });
      expect((styledCreated.changes as Array<{ revision: number }>)[0]?.revision).toBe(1);

      const unsafeSvg = yield* callTool("t3_notes_insert_media", {
        commandId: CommandId.make("mcp-svg-bad-1"),
        objectId: styledId,
        expectedRevision: SilanRevision.make(1),
        svg: '<svg viewBox="0 0 100 100"><script>alert(1)</script></svg>',
      });
      expect(unsafeSvg).toMatchObject({ _tag: "SilanNoteError", reason: "invalidChange" });

      const svgAdded = yield* callTool("t3_notes_insert_media", {
        commandId: CommandId.make("mcp-svg-ok-1"),
        objectId: styledId,
        expectedRevision: SilanRevision.make(1),
        svg: '<svg viewBox="0 0 400 100"><rect width="400" height="100" fill="#4facfe"/></svg>',
        caption: "架构简图",
      });
      expect((svgAdded.changes as Array<{ revision: number }>)[0]?.revision).toBe(2);
      expect((svgAdded.createdBlockIds as Array<string>)?.length).toBe(1);

      const updatedStyle = yield* callTool("t3_notes_update_page", {
        commandId: CommandId.make("mcp-styled-u-1"),
        objectId: styledId,
        expectedRevision: SilanRevision.make(2),
        cover: null,
        font: "mono",
        fullWidth: false,
      });
      expect((updatedStyle.changes as Array<{ revision: number }>)[0]?.revision).toBe(3);

      const dbId = SilanWorkObjectId.make("mcp-db-1");
      const dbCreated = yield* callTool("t3_notes_create_database", {
        commandId: CommandId.make("mcp-db-c-1"),
        objectId: dbId,
        inlineInObjectId: styledId,
        expectedRevision: SilanRevision.make(3),
        title: "任务板",
        icon: "📋",
        properties: [
          {
            id: "status",
            name: "状态",
            type: "status",
            options: [
              { id: "todo", name: "待办", color: "gray", group: "todo" },
              { id: "done", name: "完成", color: "green", group: "complete" },
            ],
          },
          { name: "分值", type: "number" },
        ],
        views: [
          { name: "看板", kind: "board", groupBy: "状态" },
          { name: "表格", kind: "table" },
        ],
      });
      expect((dbCreated.changes as Array<{ objectId: string }>).map((c) => c.objectId)).toEqual([
        dbId,
        styledId,
      ]);

      const rowsUpserted = yield* callTool("t3_notes_upsert_database_rows", {
        commandId: CommandId.make("mcp-db-rows-1"),
        databaseObjectId: dbId,
        rows: [
          { title: "实现 SVG 清洗", icon: "🛡️", properties: { 状态: "done", 分值: 10 } },
          { title: "补齐看板测试", properties: { 状态: "todo", 分值: 5 } },
        ],
      });
      expect((rowsUpserted.changes as Array<unknown>).length).toBe(2);

      const dbExported = yield* callTool("t3_notes_export_markdown", { objectId: dbId });
      expect(dbExported.kind).toBe("database");
      const dbMeta = dbExported.database as {
        properties: Array<{ name: string }>;
        views: Array<{ kind: string; groupBy?: string }>;
        rows: Array<{ title: string; properties: Record<string, unknown> }>;
        totalRowCount: number;
      };
      expect(dbMeta.properties.map((p) => p.name)).toEqual(["状态", "分值"]);
      expect(dbMeta.views[0]).toMatchObject({ kind: "board", groupBy: "status" });
      expect(dbMeta.totalRowCount).toBe(2);
      expect(dbMeta.rows[0]).toMatchObject({
        title: "实现 SVG 清洗",
        properties: { 状态: "完成", 分值: "10" },
      });
    }).pipe(Effect.provide(testLayer));
  }).pipe(Effect.provide(NodeServices.layer)),
);
