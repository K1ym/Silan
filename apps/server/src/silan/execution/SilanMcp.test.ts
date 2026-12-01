import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { EnvironmentId } from "@t3tools/contracts";
import { SilanPrincipalId, SilanScopeId } from "@t3tools/contracts/silan/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as SilanMcp from "./SilanMcp.ts";

it.effect(
  "discovers MCP tools disabled and rechecks activation and write policy before invocation",
  () =>
    Effect.gen(function* () {
      let calls = 0;
      const connect = async () => {
        const server = new Server(
          { name: "fixture", version: "1" },
          { capabilities: { tools: {} } },
        );
        server.setRequestHandler(ListToolsRequestSchema, async () => ({
          tools: [
            {
              name: "lookup",
              description: "Find the fixture",
              inputSchema: { type: "object" },
              annotations: { readOnlyHint: true },
            },
            {
              name: "update",
              inputSchema: { type: "object" },
              annotations: { readOnlyHint: false },
            },
          ],
        }));
        server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
          calls += 1;
          return { content: [{ type: "text", text: `fixture ${params.name}` }] };
        });
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await server.connect(serverTransport);
        return clientTransport;
      };
      yield* Effect.gen(function* () {
        const mcp = yield* SilanMcp.SilanMcp;
        const authorize = Effect.succeed({
          environmentId: EnvironmentId.make("mcp-test"),
          ownerScope: SilanScopeId.make("local-owner"),
          principalId: SilanPrincipalId.make("local-owner"),
        });
        const {
          servers: [server],
        } = yield* mcp.configure(authorize, {
          action: "add",
          name: "Fixture",
          transport: { kind: "http", url: "http://127.0.0.1/mcp" },
        });
        assert.ok(server);
        assert.deepEqual(
          server.tools.map(({ name, enabled, category }) => [name, enabled, category]),
          [
            ["lookup", false, "read"],
            ["update", false, "write"],
          ],
        );
        assert.deepEqual((yield* mcp.available(authorize)).tools, []);
        yield* mcp.configure(authorize, {
          action: "setTool",
          serverId: server.id,
          tool: "lookup",
          enabled: true,
          category: "read",
        });
        yield* mcp.configure(authorize, {
          action: "setTool",
          serverId: server.id,
          tool: "update",
          enabled: true,
          category: "write",
        });
        const {
          tools: [tool, ...unauthorized],
          proposableWrites,
          canProposeWrite,
        } = yield* mcp.available(authorize);
        assert.isTrue(canProposeWrite);
        assert.deepEqual(proposableWrites, [
          {
            server: "Fixture",
            tool: "update",
            description: "",
            parameters: { type: "object" },
          },
        ]);
        assert.ok(tool);
        assert.deepEqual(unauthorized, []);
        assert.equal(tool.description, "Find the fixture");
        assert.deepEqual(yield* mcp.invoke(authorize, tool.name, {}), {
          content: [{ type: "text", text: "fixture lookup" }],
        });
        yield* mcp.configure(authorize, {
          action: "setTool",
          serverId: server.id,
          tool: "lookup",
          enabled: false,
          category: "read",
        });
        assert.equal((yield* Effect.result(mcp.invoke(authorize, tool.name, {})))._tag, "Failure");
        assert.equal(calls, 1);
      }).pipe(
        Effect.provide(
          SilanMcp.layer.pipe(
            Layer.provide(Layer.succeed(SilanMcp.SilanMcpConnector, { connect })),
            Layer.provide(SqlitePersistence.layerMemory),
            Layer.provide(NodeCrypto.layer),
          ),
        ),
      );
    }),
);
