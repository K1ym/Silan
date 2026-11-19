import { NonNegativeInt, TrimmedNonEmptyString } from "@t3tools/contracts";
import type { AliceReasoningEffort } from "@t3tools/contracts";
import {
  AliceModelError,
  type AliceModelMessage,
  type AliceModelRequest,
  type AliceModelStreamEvent,
  type AliceModelTokenUsage,
} from "@t3tools/contracts/alice/protocol";
import * as Effect from "effect/Effect";
import type * as Sse from "effect/encoding/Sse";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  ALICE_FIRST_OUTPUT_TIMEOUT_MS,
  type FirstOutputWindow,
  firstOutputBound,
  openModelStream,
  providerErrorMessage,
  readSse,
  reportedCost,
} from "./OpenAIStream.ts";

const MAX_FRAME_BYTES = 32_768;
const MAX_ARGUMENT_BYTES = 2_048;
const MAX_TOOL_CALLS = 4;
const utf8 = new TextEncoder();

const ToolCallDelta = Schema.Struct({
  index: NonNegativeInt,
  id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  type: Schema.optionalKey(Schema.Literal("function")),
  extra_content: Schema.optionalKey(Schema.Unknown),
  function: Schema.optionalKey(
    Schema.Struct({
      name: Schema.optionalKey(Schema.NullOr(Schema.String)),
      arguments: Schema.optionalKey(Schema.String),
    }),
  ),
});

const ChatChunk = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optionalKey(TrimmedNonEmptyString),
    model: Schema.optionalKey(TrimmedNonEmptyString),
    choices: Schema.Array(
      Schema.Struct({
        index: Schema.Literal(0),
        delta: Schema.optionalKey(
          Schema.Struct({
            content: Schema.optionalKey(Schema.NullOr(Schema.String)),
            tool_calls: Schema.optionalKey(Schema.Array(ToolCallDelta)),
          }),
        ),
        finish_reason: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
      }),
    ).check(Schema.isMaxLength(1)),
    usage: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          prompt_tokens: NonNegativeInt,
          completion_tokens: NonNegativeInt,
          total_tokens: NonNegativeInt,
          prompt_tokens_details: Schema.optionalKey(
            Schema.NullOr(
              Schema.Struct({
                cached_tokens: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
              }),
            ),
          ),
          completion_tokens_details: Schema.optionalKey(
            Schema.NullOr(
              Schema.Struct({
                reasoning_tokens: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
              }),
            ),
          ),
          cost: Schema.optionalKey(Schema.Unknown),
        }),
      ),
    ),
  }),
);
const decodeChunk = Schema.decodeUnknownResult(ChatChunk);
const decodeArguments = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.JsonObject));
const isJsonObject = Schema.is(Schema.JsonObject);

interface PendingToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly fragments: string[];
  bytes: number;
  extraContent?: Schema.JsonObject;
}

const readEvents = (
  response: HttpClientResponse.HttpClientResponse,
  requestedModel: string,
  apiKey: string,
  firstOutput: FirstOutputWindow,
) => {
  let started = false;
  let done = false;
  let finishReason: string | undefined;
  let usage: AliceModelTokenUsage | undefined;
  const calls = new Map<number, PendingToolCall>();
  const callIds = new Set<string>();

  // Frame decoding shares the request's tracing boundary.
  const readFrame = Effect.fnUntraced(function* (frame: Sse.Event) {
    const events: AliceModelStreamEvent[] = [];
    if (frame.data === "[DONE]") {
      done = true;
      return events;
    }

    if (utf8.encode(frame.data).byteLength > MAX_FRAME_BYTES) {
      return yield* new AliceModelError({ reason: "protocolError" });
    }
    const decoded = decodeChunk(frame.data);
    if (frame.event === "error" || Result.isFailure(decoded)) {
      const providerMessage = providerErrorMessage(frame.data, apiKey);
      return yield* new AliceModelError({
        reason: "protocolError",
        ...(providerMessage === undefined ? {} : { providerMessage }),
      });
    }
    const chunk = decoded.success;
    if (!started) {
      started = true;
      events.push({
        type: "responseStarted",
        model: chunk.model ?? requestedModel,
        ...(chunk.id === undefined ? {} : { responseId: chunk.id }),
      });
    }
    if (chunk.usage != null) {
      const cached = chunk.usage.prompt_tokens_details?.cached_tokens;
      const reasoning = chunk.usage.completion_tokens_details?.reasoning_tokens;
      usage = {
        inputTokens: chunk.usage.prompt_tokens,
        outputTokens: chunk.usage.completion_tokens,
        totalTokens: chunk.usage.total_tokens,
        ...(typeof cached === "number" ? { cachedInputTokens: cached } : {}),
        ...(typeof reasoning === "number" ? { reasoningTokens: reasoning } : {}),
        ...reportedCost(chunk.usage),
      };
    }

    const choice = chunk.choices[0];
    if (choice === undefined) return events;
    if (finishReason !== undefined) {
      if (
        choice.finish_reason != null ||
        choice.delta?.content ||
        choice.delta?.tool_calls?.length
      ) {
        return yield* new AliceModelError({ reason: "protocolError" });
      }
      return events;
    }
    finishReason = choice.finish_reason ?? undefined;

    const text = choice.delta?.content;
    if (text) events.push({ type: "textDelta", text });
    for (const delta of choice.delta?.tool_calls ?? []) {
      const { index } = delta;
      const id = delta.id?.trim() || undefined;
      const name = delta.function?.name?.trim() || undefined;
      let call = calls.get(index);
      if (call === undefined) {
        if (
          id === undefined ||
          name === undefined ||
          id.length > 128 ||
          name.length > 128 ||
          callIds.has(id) ||
          calls.size >= MAX_TOOL_CALLS
        ) {
          return yield* new AliceModelError({ reason: "protocolError", toolIndex: index });
        }
        call = { toolCallId: id, toolName: name, fragments: [], bytes: 0 };
        calls.set(index, call);
        callIds.add(id);
      } else if (
        (id !== undefined && id !== call.toolCallId) ||
        (name !== undefined && name !== call.toolName)
      ) {
        return yield* new AliceModelError({ reason: "protocolError", toolIndex: index });
      }

      const argumentsDelta = delta.function?.arguments ?? "";
      call.bytes += utf8.encode(argumentsDelta).byteLength;
      if (call.bytes > MAX_ARGUMENT_BYTES) {
        return yield* new AliceModelError({ reason: "invalidToolCallArguments", toolIndex: index });
      }
      if (argumentsDelta !== "") call.fragments.push(argumentsDelta);
      if (isJsonObject(delta.extra_content)) call.extraContent = delta.extra_content;
      events.push({
        type: "toolCallDelta",
        index,
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        argumentsDelta,
      });
    }
    return events;
  });

  const finish = Effect.gen(function* () {
    // A JSON object prefix can still be followed by more bytes before the stream terminates.
    const events: AliceModelStreamEvent[] = [];
    for (const [index, call] of finishReason === "length"
      ? []
      : [...calls].sort(([a], [b]) => a - b)) {
      const args = decodeArguments(call.fragments.join(""));
      if (Result.isFailure(args)) {
        return yield* new AliceModelError({ reason: "invalidToolCallArguments", toolIndex: index });
      }
      events.push({
        type: "toolCallCompleted",
        index,
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        arguments: args.success,
        ...(call.extraContent === undefined ? {} : { extraContent: call.extraContent }),
      });
    }
    if (finishReason === undefined) {
      return yield* new AliceModelError({ reason: done ? "protocolError" : "prematureEof" });
    }
    events.push({ type: "completed", finishReason, ...(usage === undefined ? {} : { usage }) });
    return events;
  });

  return readSse(response, MAX_FRAME_BYTES, firstOutput).pipe(
    Stream.takeUntil((frame) => frame.data === "[DONE]"),
    Stream.mapEffect(readFrame),
    Stream.concat(Stream.fromEffect(finish)),
    Stream.flattenIterable,
    firstOutputBound(firstOutput),
    Stream.mapError((error) => new AliceModelError({ ...error, status: response.status })),
  );
};

const toChatMessage = (message: AliceModelMessage) => {
  switch (message.role) {
    case "system":
    case "user":
      return message;
    case "assistant":
      return {
        role: message.role,
        content: message.content,
        ...(message.toolCalls?.length
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.toolCallId,
                type: "function",
                function: { name: call.toolName, arguments: JSON.stringify(call.arguments) },
                ...(call.extraContent === undefined ? {} : { extra_content: call.extraContent }),
              })),
            }
          : {}),
      };
    case "tool":
      return { role: message.role, tool_call_id: message.toolCallId, content: message.content };
  }
};

export const connect = Effect.fn("OpenAICompatibleDriver.connect")(function* (
  connection: {
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly reasoningEffort?: AliceReasoningEffort | undefined;
    readonly firstOutputTimeoutMs?: number | undefined;
  },
  input: AliceModelRequest,
  signal?: AbortSignal,
) {
  const effort = input.reasoningEffort ?? connection.reasoningEffort;
  const request = HttpClientRequest.post(
    `${connection.baseUrl.replace(/\/+$/, "")}/chat/completions`,
  ).pipe(
    HttpClientRequest.bodyJsonUnsafe({
      model: input.selection.model,
      messages: input.messages.map(toChatMessage),
      stream: true,
      stream_options: { include_usage: true },
      ...(input.tools?.length
        ? { tools: input.tools.map((tool) => ({ type: "function", function: tool })) }
        : {}),
      ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
      ...(input.maxTokens === undefined ? {} : { max_tokens: input.maxTokens }),
      ...(effort === undefined ? {} : { reasoning_effort: effort }),
    }),
  );

  const { response, firstOutput } = yield* openModelStream(
    request,
    connection.apiKey,
    signal,
    input.firstOutputTimeoutMs ?? connection.firstOutputTimeoutMs ?? ALICE_FIRST_OUTPUT_TIMEOUT_MS,
  );
  return readEvents(response, input.selection.model, connection.apiKey, firstOutput);
});
