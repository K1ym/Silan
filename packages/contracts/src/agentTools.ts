import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

const MCP_SERVER_NAME_PATTERN = /^[a-z][a-z0-9_-]*$/;
const MCP_SERVER_NAME_MAX_CHARS = 48;
const T3_MCP_SERVER_NAME = "t3-code";
const RESERVED_MCP_SERVER_NAMES: ReadonlySet<string> = new Set([
  T3_MCP_SERVER_NAME,
  "t3-code-direct",
]);

const McpServerName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(MCP_SERVER_NAME_MAX_CHARS),
  Schema.isPattern(MCP_SERVER_NAME_PATTERN),
  Schema.makeFilter((name: string) =>
    RESERVED_MCP_SERVER_NAMES.has(name) ? `"${name}" is reserved for T3 Code.` : true,
  ),
);
type McpServerName = typeof McpServerName.Type;

const McpServerVariable = Schema.Struct({
  name: TrimmedNonEmptyString,
  value: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  sensitive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  valueRedacted: Schema.optionalKey(Schema.Boolean),
  storedAs: Schema.optionalKey(
    Schema.Struct({ server: TrimmedNonEmptyString, variable: TrimmedNonEmptyString }),
  ),
});
type McpServerVariable = typeof McpServerVariable.Type;

const McpStdioTransport = Schema.Struct({
  type: Schema.Literal("stdio"),
  command: TrimmedNonEmptyString,
  args: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  env: Schema.Array(McpServerVariable).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});

const McpServerOAuth = Schema.Struct({
  clientId: TrimmedNonEmptyString,
  clientSecret: Schema.optionalKey(
    Schema.Struct({
      value: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
      sensitive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
      valueRedacted: Schema.optionalKey(Schema.Boolean),
      storedAs: Schema.optionalKey(Schema.Struct({ server: TrimmedNonEmptyString })),
    }),
  ),
});

const McpHttpTransport = Schema.Struct({
  type: Schema.Literal("http"),
  url: TrimmedNonEmptyString,
  headers: Schema.Array(McpServerVariable).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  oauth: Schema.optionalKey(McpServerOAuth),
});

const McpServerTransport = Schema.Union([McpStdioTransport, McpHttpTransport]);
type McpServerTransport = typeof McpServerTransport.Type;

/** An MCP server as a provider session receives it: secrets materialized, enabled only. */
export interface ResolvedMcpServer {
  readonly name: McpServerName;
  readonly transport: McpServerTransport;
}

/** Variables as a provider needs them; a redacted value that never materialized is dropped. */
export function mcpServerVariableRecord(
  variables: ReadonlyArray<McpServerVariable>,
): Record<string, string> {
  const record: Record<string, string> = {};
  for (const variable of variables) {
    if (variable.valueRedacted === true && variable.value.length === 0) continue;
    record[variable.name] = variable.value;
  }
  return record;
}
