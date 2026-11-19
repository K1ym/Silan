import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "../baseSchemas.ts";
import type { AliceAccessDeniedError } from "./protocol.ts";

const text = (limit: number) => TrimmedNonEmptyString.check(Schema.isMaxLength(limit));
const serverId = Schema.String.check(Schema.isPattern(/^[a-f0-9]{16}$/u));
const toolName = text(128);
const modelName = Schema.String.check(Schema.isPattern(/^mcp_[a-f0-9]{16}_[a-f0-9]{24}$/u));
export const AliceMcpCategory = Schema.Literals(["read", "write"]);
export type AliceMcpCategory = typeof AliceMcpCategory.Type;

export const AliceMcpTransportConfig = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("stdio"),
    command: text(512),
    args: Schema.Array(Schema.String.check(Schema.isMaxLength(1024))).check(Schema.isMaxLength(24)),
    secretEnv: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u)),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("http"), url: text(2048) }),
]);
export type AliceMcpTransportConfig = typeof AliceMcpTransportConfig.Type;

export const AliceMcpOperation = Schema.Struct({
  tool: modelName,
  label: text(220),
  arguments: Schema.JsonObject,
});
export type AliceMcpOperation = typeof AliceMcpOperation.Type;

export const AliceConfigureMcpInput = Schema.Union([
  Schema.Struct({ action: Schema.Literal("list") }),
  Schema.Struct({
    action: Schema.Literal("add"),
    name: text(80),
    transport: AliceMcpTransportConfig,
    secret: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
    ),
  }),
  Schema.Struct({ action: Schema.Literal("remove"), serverId }),
  Schema.Struct({ action: Schema.Literal("refresh"), serverId }),
  Schema.Struct({
    action: Schema.Literal("setTool"),
    serverId,
    tool: toolName,
    enabled: Schema.Boolean,
    category: AliceMcpCategory,
  }),
]);
export type AliceConfigureMcpInput = typeof AliceConfigureMcpInput.Type;

const AliceMcpTool = Schema.Struct({
  name: toolName,
  enabled: Schema.Boolean,
  category: AliceMcpCategory,
  requiresWrite: Schema.Boolean,
});
const AliceMcpServer = Schema.Struct({
  id: serverId,
  name: text(80),
  transport: Schema.Literals(["stdio", "http"]),
  status: Schema.Literals(["ready", "unavailable"]),
  tools: Schema.Array(AliceMcpTool),
});
export const AliceConfigureMcpResult = Schema.Struct({ servers: Schema.Array(AliceMcpServer) });
export type AliceConfigureMcpResult = typeof AliceConfigureMcpResult.Type;

export class AliceMcpError extends Schema.TaggedError<AliceMcpError>()("AliceMcpError", {
  reason: Schema.Literals([
    "unavailable",
    "invalidConfig",
    "notFound",
    "limit",
    "denied",
    "failed",
  ]),
}) {
  override get message() {
    return "Alice could not complete the MCP operation.";
  }
}

export type AliceConfigureMcpError = AliceMcpError | AliceAccessDeniedError;
