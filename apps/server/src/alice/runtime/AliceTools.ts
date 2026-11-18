import type {
  AliceModelToolCall,
  AliceModelToolDefinition,
} from "@t3tools/contracts/alice/protocol";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { bytes, utf8Prefix } from "../context/AliceContext.ts";
import type { AliceMaterial } from "../foundation/AliceRunStore.ts";

const MAX_PAGE_BYTES = 512;
export const ALICE_TOOLS = [
  {
    name: "inspectMaterial",
    description:
      "Read a saved text attachment from the current input. Use only a listed materialId. Omit limit for metadata. Supply limit and optional offset for a UTF-8 byte page. Continue from nextOffset until it is null.",
    parameters: {
      type: "object",
      properties: {
        materialId: { type: "string" },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 4, maximum: MAX_PAGE_BYTES },
      },
      required: ["materialId"],
      additionalProperties: false,
    },
  },
] as const satisfies ReadonlyArray<AliceModelToolDefinition>;

const Arguments = Schema.Struct({
  materialId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  offset: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 32_768 }))),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 4, maximum: MAX_PAGE_BYTES })),
  ),
});
const decode = Schema.decodeUnknownResult(Arguments, { onExcessProperty: "error" });
const encodeText = Schema.encodeSync(Schema.fromJsonString(Schema.String));
const encodeToolResult = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export function materialMetadata({ materialId, name, revision, digest, text }: AliceMaterial) {
  return { materialId, name, revision, digest, sizeBytes: bytes(text) };
}

export const executeAliceTool = Effect.fn("AliceTools.execute")(function* (
  call: AliceModelToolCall,
  loadMaterial: (id: string) => Effect.Effect<AliceMaterial | undefined, "denied" | "failed">,
) {
  const respond = (body: Record<string, unknown>) => ({
    role: "tool" as const,
    toolCallId: call.toolCallId,
    content: encodeToolResult(body),
  });
  if (call.toolName !== ALICE_TOOLS[0].name) return respond({ error: "unknownTool" });
  const decoded = decode(call.arguments);
  if (Result.isFailure(decoded)) return respond({ error: "invalidArguments" });
  const { materialId, offset = 0, limit } = decoded.success;
  const loaded = yield* Effect.result(loadMaterial(materialId));
  if (Result.isFailure(loaded)) return respond({ error: loaded.failure });
  const material = loaded.success;
  if (!material) return respond({ error: "materialNotFound" });
  const metadata = materialMetadata(material);
  if (limit === undefined) return respond(metadata);

  const data = new TextEncoder().encode(material.text);
  if (offset > data.length || ((data[offset] ?? 0) & 0xc0) === 0x80) {
    return respond({ error: "invalidOffset" });
  }
  let end = Math.min(offset + limit, data.length);
  while (((data[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(data.subarray(offset, end));
  // JSON escapes can use more bytes than the original UTF-8 page.
  let bounded = text;
  while (bytes(encodeText(bounded)) > 700) bounded = utf8Prefix(bounded, bytes(bounded) >> 1);
  const next = offset + bytes(bounded);
  return respond({
    ...metadata,
    offset,
    text: bounded,
    nextOffset: next < data.length ? next : null,
  });
});
