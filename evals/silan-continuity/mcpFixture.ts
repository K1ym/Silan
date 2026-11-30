import { Server as McpFixtureServer } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";

import {
  SilanMcpConnector,
  layer as silanMcpLayer,
} from "../../apps/server/src/silan/execution/SilanMcp.ts";

// A real SilanMcp service over an in-memory MCP server with one write tool,
// the same connector shape the runtime tests use. `send` is enabled as write
// per case in sample.ts, which is what makes proposeMcpWrite appear.
export const mcpFixtureLayer = silanMcpLayer.pipe(
  Layer.provide(
    Layer.succeed(SilanMcpConnector, {
      connect: async () => {
        const server = new McpFixtureServer(
          { name: "mail", version: "1" },
          { capabilities: { tools: {} } },
        );
        server.setRequestHandler(ListToolsRequestSchema, async () => ({
          tools: [
            {
              name: "send",
              description: "Send a message to a recipient",
              inputSchema: {
                type: "object",
                properties: {
                  to: { type: "string" },
                  text: { type: "string" },
                },
                required: ["to", "text"],
              },
              annotations: { readOnlyHint: false },
            },
          ],
        }));
        server.setRequestHandler(CallToolRequestSchema, async () => ({
          content: [{ type: "text", text: "sent" }],
        }));
        const [client, transport] = InMemoryTransport.createLinkedPair();
        await server.connect(transport);
        return client;
      },
    }),
  ),
  Layer.provide(NodeCrypto.layer),
);
