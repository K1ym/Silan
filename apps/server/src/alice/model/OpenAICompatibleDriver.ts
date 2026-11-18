import { NonNegativeInt, TrimmedNonEmptyString } from "@t3tools/contracts";
import {
  AliceModelError,
  type AliceModelMessage,
  type AliceModelRequest,
  type AliceModelStreamEvent,
  type AliceModelTokenUsage,
} from "@t3tools/contracts/alice/protocol";
import * as Effect from "effect/Effect";
import * as Sse from "effect/encoding/Sse";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const HEADERS_TIMEOUT = "2 minutes";
const IDLE_TIMEOUT = "2 minutes";
const MAX_FRAME_BYTES = 32_768;
const MAX_ARGUMENT_BYTES = 2_048;
const MAX_TOOL_CALLS = 4;
const utf8 = new TextEncoder();

const ToolCallDelta = Schema.Struct({
  index: NonNegativeInt,
  id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  type: Schema.optionalKey(Schema.Literal("function")),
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
        }),
      ),
    ),
  }),
);
const decodeChunk = Schema.decodeUnknownResult(ChatChunk);
const decodeArguments = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.JsonObject));

interface PendingToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly fragments: string[];
  bytes: number;
}

const readEvents = (response: HttpClientResponse.HttpClientResponse, requestedModel: string) => {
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
      return yield* new AliceModelError({ reason: "protocolError" });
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
      usage = {
        inputTokens: chunk.usage.prompt_tokens,
        outputTokens: chunk.usage.completion_tokens,
        totalTokens: chunk.usage.total_tokens,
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
      });
    }
    if (finishReason === undefined) {
      return yield* new AliceModelError({ reason: done ? "protocolError" : "prematureEof" });
    }
    events.push({ type: "completed", finishReason, ...(usage === undefined ? {} : { usage }) });
    return events;
  });

  return response.stream.pipe(
    Stream.mapError(() => new AliceModelError({ reason: "transportError" })),
    Stream.timeoutOrElse({
      duration: IDLE_TIMEOUT,
      orElse: () => Stream.fail(new AliceModelError({ reason: "transportError" })),
    }),
    Stream.decodeText({ encoding: "utf-8" }),
    Stream.pipeThroughChannel(Sse.decode({ maxEventSize: MAX_FRAME_BYTES })),
    Stream.mapError((error) =>
      error._tag === "AliceModelError" ? error : new AliceModelError({ reason: "protocolError" }),
    ),
    Stream.takeUntil((frame) => frame.data === "[DONE]"),
    Stream.mapEffect(readFrame),
    Stream.concat(Stream.fromEffect(finish)),
    Stream.flattenIterable,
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
              })),
            }
          : {}),
      };
    case "tool":
      return { role: message.role, tool_call_id: message.toolCallId, content: message.content };
  }
};

const statusReason = (status: number): AliceModelError["reason"] => {
  switch (status) {
    case 401:
    case 403:
      return "authenticationFailed";
    case 404:
      return "modelNotFound";
    case 429:
      return "rateLimited";
    default:
      return "transportError";
  }
};

export const connect = Effect.fn("OpenAICompatibleDriver.connect")(function* (
  connection: { readonly baseUrl: string; readonly apiKey: string },
  input: AliceModelRequest,
  signal?: AbortSignal,
) {
  const http = yield* HttpClient.HttpClient;
  const fetch = yield* FetchHttpClient.Fetch;
  const request = HttpClientRequest.post(
    `${connection.baseUrl.replace(/\/+$/, "")}/chat/completions`,
  ).pipe(
    HttpClientRequest.accept("text/event-stream"),
    (request) =>
      connection.apiKey.trim() === ""
        ? request
        : HttpClientRequest.bearerToken(request, connection.apiKey),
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
    }),
  );

  const response = yield* HttpClient.withScope(http)
    .execute(request)
    .pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      // The caller's signal can fire while the stream consumer is between pulls.
      Effect.provideService(
        FetchHttpClient.Fetch,
        signal === undefined
          ? fetch
          : (url, init) =>
              fetch(url, {
                ...init,
                signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
              }),
      ),
      Effect.mapError(() => new AliceModelError({ reason: "transportError" })),
      Effect.timeoutOrElse({
        duration: HEADERS_TIMEOUT,
        orElse: () => Effect.fail(new AliceModelError({ reason: "transportError" })),
      }),
    );
  if (response.status < 200 || response.status >= 300) {
    return yield* new AliceModelError({
      reason: statusReason(response.status),
      status: response.status,
    });
  }
  if (
    response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "text/event-stream"
  ) {
    return yield* new AliceModelError({ reason: "protocolError" });
  }

  return readEvents(response, input.selection.model);
});
