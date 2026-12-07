import {
  NonNegativeInt,
  TrimmedNonEmptyString,
  type SilanReasoningEffort,
} from "@t3tools/contracts";
import {
  SilanModelError,
  SilanModelReasoningItem,
  type SilanModelMessage,
  type SilanModelRequest,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import type * as Sse from "effect/encoding/Sse";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  SILAN_FIRST_OUTPUT_TIMEOUT_MS,
  SILAN_MAX_MODEL_TOOL_CALLS,
  type FirstOutputWindow,
  buildToolArgumentByteLimits,
  firstOutputBound,
  isVisionUnsupportedError,
  openModelStream,
  providerErrorMessage,
  readSse,
  reportedCost,
} from "./OpenAIStream.ts";

// The terminal event can echo the entire response, including encrypted reasoning.
const MAX_FRAME_BYTES = 512 * 1024;
const utf8 = new TextEncoder();

const decodeEvent = Schema.decodeUnknownResult(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.optionalKey(Schema.String),
      response: Schema.optionalKey(Schema.Unknown),
      output_index: Schema.optionalKey(Schema.Unknown),
      item_id: Schema.optionalKey(Schema.Unknown),
      item: Schema.optionalKey(Schema.Unknown),
      delta: Schema.optionalKey(Schema.Unknown),
      text: Schema.optionalKey(Schema.Unknown),
      arguments: Schema.optionalKey(Schema.Unknown),
      code: Schema.optionalKey(Schema.Unknown),
      message: Schema.optionalKey(Schema.Unknown),
    }),
  ),
);
const decodeResponse = Schema.decodeUnknownResult(
  Schema.Struct({
    id: Schema.optionalKey(TrimmedNonEmptyString),
    model: Schema.optionalKey(TrimmedNonEmptyString),
    output: Schema.optionalKey(Schema.Array(Schema.Unknown)),
    usage: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          input_tokens: NonNegativeInt,
          output_tokens: NonNegativeInt,
          total_tokens: NonNegativeInt,
          input_tokens_details: Schema.optionalKey(
            Schema.NullOr(
              Schema.Struct({
                cached_tokens: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
              }),
            ),
          ),
          output_tokens_details: Schema.optionalKey(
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
    incomplete_details: Schema.optionalKey(Schema.NullOr(Schema.Struct({ reason: Schema.String }))),
    error: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          code: Schema.NullOr(Schema.String),
          message: Schema.optionalKey(Schema.NullOr(Schema.String)),
        }),
      ),
    ),
  }),
);
const decodeType = Schema.decodeUnknownResult(Schema.Struct({ type: Schema.String }));
const decodeCall = Schema.decodeUnknownResult(
  Schema.Struct({
    id: TrimmedNonEmptyString,
    call_id: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    arguments: Schema.String,
  }),
);
const decodeReasoning = Schema.decodeUnknownResult(SilanModelReasoningItem);
const ReasoningTextPart = Schema.Struct({
  type: Schema.String,
  text: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const decodeReasoningSummary = Schema.decodeUnknownResult(
  Schema.Struct({
    type: Schema.Literal("reasoning"),
    summary: Schema.optionalKey(Schema.NullOr(Schema.Array(ReasoningTextPart))),
    content: Schema.optionalKey(Schema.NullOr(Schema.Array(ReasoningTextPart))),
  }),
);
const decodeArguments = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.JsonObject));
const isIndex = Schema.is(NonNegativeInt);
const summaryUnsupported = new Set<string>();
const minimalReasoningUnsupported = new Set<string>();
const reasoningEffortUnsupported = new Set<string>();
const MAX_UNSUPPORTED_CACHE = 64;

const GPT5_MINIMAL_REASONING_MODEL = /^gpt-5(?:-(?:mini|nano))?(?:-\d{4}-\d{2}-\d{2})?$/;
const LOW_EFFORT_REASONING_MODEL =
  /^(?:gpt-5(?:\.\d+|-codex|-pro)?|o[134](?:-mini|-pro)?)(?:-\d{4}-\d{2}-\d{2})?$/;

export function resolveLightweightReasoningEffort(
  model: string,
  configuredEffort?: SilanReasoningEffort | null,
): SilanReasoningEffort | null | undefined {
  if (configuredEffort === "none") return "none";
  if (configuredEffort === null) return null;
  const normalized = (model.includes("/") ? model.slice(model.lastIndexOf("/") + 1) : model)
    .trim()
    .toLowerCase();
  if (GPT5_MINIMAL_REASONING_MODEL.test(normalized)) return "minimal";
  if (LOW_EFFORT_REASONING_MODEL.test(normalized)) return "low";
  return undefined;
}

function rememberUnsupported(cache: Set<string>, key: string) {
  if (cache.size >= MAX_UNSUPPORTED_CACHE) {
    const oldest = cache.values().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.add(key);
}

interface PendingCall {
  readonly id: string;
  readonly toolCallId: string;
  readonly toolName: string;
  arguments: string;
  finalized: boolean;
}

function errorReason(code: unknown): SilanModelError["reason"] {
  switch (code) {
    case "invalid_api_key":
    case "authentication_error":
    case "permission_denied":
      return "authenticationFailed";
    case "model_not_found":
      return "modelNotFound";
    case "rate_limit_exceeded":
      return "rateLimited";
    case "server_error":
      return "transportError";
    default:
      return "protocolError";
  }
}

function readEvents(
  response: HttpClientResponse.HttpClientResponse,
  requestedModel: string,
  apiKey: string,
  firstOutput: FirstOutputWindow,
  hasImages: boolean,
  maxArgumentBytes: (toolName: string) => number,
) {
  let started = false;
  let completed = false;
  let emittedReasoning = false;
  let pendingSummaryBreak = false;
  const calls = new Map<number, PendingCall>();
  const reasoning = new Map<number, SilanModelReasoningItem>();
  const streamedReasoningIndexes = new Set<number>();
  const doneReasoningIndexes = new Set<number>();
  const invalid = new SilanModelError({ reason: "protocolError" });

  // Item and frame decoding share the request's tracing boundary.
  const appendArguments = Effect.fnUntraced(function* (
    index: number,
    call: PendingCall,
    args: string,
    final: boolean,
  ) {
    if (utf8.encode(args).byteLength > maxArgumentBytes(call.toolName)) {
      return yield* new SilanModelError({ reason: "invalidToolCallArguments", toolIndex: index });
    }
    if (
      (call.finalized && (!final || args !== call.arguments)) ||
      (final && !args.startsWith(call.arguments))
    )
      return yield* invalid;
    const delta = args.slice(call.arguments.length);
    call.arguments = args;
    call.finalized = final;
    return delta;
  });

  const toolDelta = (
    index: number,
    call: PendingCall,
    argumentsDelta: string,
  ): SilanModelStreamEvent => ({
    type: "toolCallDelta",
    index,
    toolCallId: call.toolCallId,
    toolName: call.toolName,
    argumentsDelta,
  });

  const readItem = Effect.fnUntraced(function* (
    index: number,
    item: unknown,
    added: boolean,
    events: SilanModelStreamEvent[],
  ) {
    const type = decodeType(item);
    if (Result.isFailure(type)) return yield* invalid;
    if (type.success.type === "reasoning" && !added) {
      const decoded = decodeReasoning({ index, item });
      if (Result.isSuccess(decoded)) reasoning.set(index, decoded.success);
      if (!streamedReasoningIndexes.has(index) && !doneReasoningIndexes.has(index)) {
        const summaryItem = decodeReasoningSummary(item);
        if (Result.isSuccess(summaryItem)) {
          const summaryText = (summaryItem.success.summary ?? [])
            .flatMap((part) => (part.type === "summary_text" && part.text ? [part.text] : []))
            .join("\n\n");
          const text =
            summaryText ||
            (summaryItem.success.content ?? [])
              .flatMap((part) => (part.type === "reasoning_text" && part.text ? [part.text] : []))
              .join("\n\n");
          if (text) {
            streamedReasoningIndexes.add(index);
            events.push({
              type: "reasoningDelta",
              text: emittedReasoning ? `\n\n${text}` : text,
            });
            emittedReasoning = true;
            pendingSummaryBreak = false;
          }
        }
      }
      return;
    }
    if (type.success.type !== "function_call") return;

    const decoded = decodeCall(item);
    if (Result.isFailure(decoded)) return yield* invalid;
    const { id, call_id: toolCallId, name: toolName, arguments: args } = decoded.success;
    let call = calls.get(index);
    if (call === undefined) {
      if (
        calls.size >= SILAN_MAX_MODEL_TOOL_CALLS ||
        [...calls.values()].some(
          (existing) => existing.id === id || existing.toolCallId === toolCallId,
        )
      )
        return yield* invalid;
      call = { id, toolCallId, toolName, arguments: "", finalized: false };
      calls.set(index, call);
      const delta = yield* appendArguments(index, call, args, !added);
      events.push(toolDelta(index, call, delta));
    } else {
      if (added || id !== call.id || toolCallId !== call.toolCallId || toolName !== call.toolName) {
        return yield* invalid;
      }
      const delta = yield* appendArguments(index, call, args, true);
      if (delta !== "") events.push(toolDelta(index, call, delta));
    }
  });

  const readFrame = Effect.fnUntraced(function* (frame: Sse.Event) {
    if (utf8.encode(frame.data).byteLength > MAX_FRAME_BYTES) return yield* invalid;
    const decoded = decodeEvent(frame.data);
    if (Result.isFailure(decoded)) return yield* invalid;
    const event = decoded.success;
    const type = event.type ?? frame.event;
    if (type === "error" || frame.event === "error") {
      const providerMessage =
        typeof event.message === "string"
          ? providerErrorMessage(event.message, apiKey, true)
          : providerErrorMessage(frame.data, apiKey);
      return yield* new SilanModelError({
        reason:
          hasImages && isVisionUnsupportedError(undefined, providerMessage)
            ? "visionUnsupported"
            : errorReason(event.code),
        ...(providerMessage === undefined ? {} : { providerMessage }),
      });
    }

    const response = event.response === undefined ? undefined : decodeResponse(event.response);
    const result = response?._tag === "Success" ? response.success : undefined;
    const events: SilanModelStreamEvent[] = [];
    const start = () => {
      if (started) return;
      started = true;
      events.push({
        type: "responseStarted",
        model: result?.model ?? requestedModel,
        ...(result?.id === undefined ? {} : { responseId: result.id }),
      });
    };

    switch (type) {
      case "response.created":
        if (!result) return yield* invalid;
        start();
        break;
      case "response.output_text.delta":
      case "response.refusal.delta":
        if (typeof event.delta !== "string") return yield* invalid;
        start();
        if (event.delta !== "") events.push({ type: "textDelta", text: event.delta });
        break;
      case "response.reasoning_summary_part.added":
        start();
        if (emittedReasoning) pendingSummaryBreak = true;
        break;
      case "response.reasoning_summary_text.delta":
      case "response.reasoning_text.delta":
        if (typeof event.delta !== "string") return yield* invalid;
        start();
        if (event.delta !== "") {
          if (isIndex(event.output_index)) streamedReasoningIndexes.add(event.output_index);
          const text = pendingSummaryBreak ? `\n\n${event.delta}` : event.delta;
          pendingSummaryBreak = false;
          emittedReasoning = true;
          events.push({ type: "reasoningDelta", text });
        }
        break;
      case "response.reasoning_summary_text.done":
      case "response.reasoning_text.done":
        if (typeof event.text !== "string") return yield* invalid;
        start();
        if (
          event.text !== "" &&
          (!isIndex(event.output_index) || !streamedReasoningIndexes.has(event.output_index))
        ) {
          if (isIndex(event.output_index)) doneReasoningIndexes.add(event.output_index);
          const text = emittedReasoning ? `\n\n${event.text}` : event.text;
          pendingSummaryBreak = false;
          emittedReasoning = true;
          events.push({ type: "reasoningDelta", text });
        }
        break;
      case "response.output_item.added":
      case "response.output_item.done":
        if (!isIndex(event.output_index)) return yield* invalid;
        start();
        yield* readItem(
          event.output_index,
          event.item,
          type === "response.output_item.added",
          events,
        );
        break;
      case "response.function_call_arguments.delta":
      case "response.function_call_arguments.done": {
        if (!isIndex(event.output_index)) return yield* invalid;
        const call = calls.get(event.output_index);
        if (!call || call.id !== event.item_id) return yield* invalid;
        const final = type === "response.function_call_arguments.done";
        const value = final ? event.arguments : event.delta;
        if (typeof value !== "string") return yield* invalid;
        const delta = yield* appendArguments(
          event.output_index,
          call,
          final ? value : call.arguments + value,
          final,
        );
        if (delta !== "") events.push(toolDelta(event.output_index, call, delta));
        break;
      }
      case "response.failed": {
        const providerMessage =
          typeof result?.error?.message === "string"
            ? providerErrorMessage(result.error.message, apiKey, true)
            : undefined;
        return yield* new SilanModelError({
          reason:
            hasImages && isVisionUnsupportedError(undefined, providerMessage)
              ? "visionUnsupported"
              : errorReason(result?.error?.code),
          ...(providerMessage === undefined ? {} : { providerMessage }),
        });
      }
      case "response.incomplete":
      case "response.completed": {
        if (!result) return yield* invalid;
        const truncated = type === "response.incomplete";
        if (truncated && result.incomplete_details?.reason !== "max_output_tokens") {
          return yield* invalid;
        }
        start();
        if (!truncated) {
          for (const [index, item] of (result.output ?? []).entries()) {
            yield* readItem(index, item, false, events);
          }
          for (const [index, call] of [...calls].sort(([a], [b]) => a - b)) {
            const args = decodeArguments(call.arguments);
            if (!call.finalized || Result.isFailure(args)) {
              return yield* new SilanModelError({
                reason: "invalidToolCallArguments",
                toolIndex: index,
              });
            }
            events.push({
              type: "toolCallCompleted",
              index,
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              arguments: args.success,
            });
          }
        }
        const items = [...reasoning.values()].sort((a, b) => a.index - b.index);
        completed = true;
        events.push({
          type: "completed",
          finishReason: truncated ? "length" : calls.size > 0 ? "tool_calls" : "stop",
          ...(result.usage == null
            ? {}
            : {
                usage: {
                  inputTokens: result.usage.input_tokens,
                  outputTokens: result.usage.output_tokens,
                  totalTokens: result.usage.total_tokens,
                  ...(typeof result.usage.input_tokens_details?.cached_tokens === "number"
                    ? { cachedInputTokens: result.usage.input_tokens_details.cached_tokens }
                    : {}),
                  ...(typeof result.usage.output_tokens_details?.reasoning_tokens === "number"
                    ? { reasoningTokens: result.usage.output_tokens_details.reasoning_tokens }
                    : {}),
                  ...reportedCost(result.usage),
                },
              }),
          ...(truncated || items.length === 0 ? {} : { reasoning: items }),
        });
        break;
      }
    }
    return events;
  });

  return readSse(response, MAX_FRAME_BYTES, firstOutput).pipe(
    Stream.mapEffect(readFrame),
    Stream.takeUntil(() => completed),
    Stream.flattenIterable,
    Stream.concat(
      Stream.fromEffect(
        Effect.suspend(() =>
          completed ? Effect.void : Effect.fail(new SilanModelError({ reason: "prematureEof" })),
        ),
      ).pipe(Stream.drain),
    ),
    firstOutputBound(firstOutput),
  );
}

function toInput(messages: ReadonlyArray<SilanModelMessage>) {
  const instructions: string[] = [];
  const input: Array<object> = [];
  let seenNonSystem = false;
  for (const message of messages) {
    switch (message.role) {
      case "system":
        if (!seenNonSystem) {
          instructions.push(message.content);
        } else {
          // Keep mid-conversation system messages in-place so instructions + history caches survive.
          input.push({ role: "developer" as const, content: message.content });
        }
        break;
      case "user":
        seenNonSystem = true;
        if (!message.images?.length) {
          input.push(message);
        } else {
          input.push({
            role: "user" as const,
            content: [
              ...(message.content === ""
                ? []
                : [{ type: "input_text" as const, text: message.content }]),
              ...message.images.map((image) => ({
                type: "input_image" as const,
                image_url: image.url,
              })),
            ],
          });
        }
        break;
      case "assistant": {
        seenNonSystem = true;
        if (message.content) input.push({ role: message.role, content: message.content });
        const items = [
          ...(message.reasoning ?? []).filter(({ item }) => item.type === "reasoning"),
          ...(message.toolCalls ?? []).map((call) => ({
            index: call.index,
            item: {
              type: "function_call",
              call_id: call.toolCallId,
              name: call.toolName,
              arguments: JSON.stringify(call.arguments),
            },
          })),
        ].sort((a, b) => a.index - b.index);
        input.push(...items.map(({ item }) => item));
        break;
      }
      case "tool":
        seenNonSystem = true;
        input.push({
          type: "function_call_output",
          call_id: message.toolCallId,
          output: message.content,
        });
        break;
    }
  }
  return {
    input,
    ...(instructions.length === 0 ? {} : { instructions: instructions.join("\n\n") }),
  };
}

export const connect = Effect.fn("OpenAIResponsesDriver.connect")(function* (
  connection: {
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly reasoningEffort?: SilanReasoningEffort | undefined;
    readonly firstOutputTimeoutMs?: number | undefined;
  },
  input: SilanModelRequest,
  signal?: AbortSignal,
) {
  const requestedEffort: SilanReasoningEffort | undefined =
    input.reasoningEffort === null
      ? undefined
      : (input.reasoningEffort ?? connection.reasoningEffort);
  const endpointUrl = `${connection.baseUrl.replace(/\/+$/, "")}/responses`;
  const timeoutMs =
    input.firstOutputTimeoutMs ?? connection.firstOutputTimeoutMs ?? SILAN_FIRST_OUTPUT_TIMEOUT_MS;
  const cacheKey = `${connection.baseUrl}\0${input.selection.model}`;
  const fallbackEffort: SilanReasoningEffort =
    connection.reasoningEffort !== undefined && connection.reasoningEffort !== "minimal"
      ? connection.reasoningEffort
      : "low";
  const initialEffort: SilanReasoningEffort | undefined =
    requestedEffort !== undefined && reasoningEffortUnsupported.has(cacheKey)
      ? undefined
      : requestedEffort === "minimal" && minimalReasoningUnsupported.has(cacheKey)
        ? fallbackEffort
        : requestedEffort;
  const wantSummary =
    initialEffort !== "none" &&
    !reasoningEffortUnsupported.has(cacheKey) &&
    !summaryUnsupported.has(cacheKey);

  const makeRequest = (includeSummary: boolean, effort: SilanReasoningEffort | undefined) => {
    const reasoning =
      effort === undefined && !includeSummary
        ? undefined
        : {
            ...(effort === undefined ? {} : { effort }),
            ...(includeSummary ? { summary: "auto" as const } : {}),
          };
    return HttpClientRequest.post(endpointUrl).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        model: input.selection.model,
        ...toInput(input.messages),
        stream: true,
        store: false,
        include: ["reasoning.encrypted_content"],
        ...(input.tools?.length
          ? { tools: input.tools.map((tool) => ({ type: "function", ...tool, strict: false })) }
          : {}),
        ...(input.maxTokens === undefined ? {} : { max_output_tokens: input.maxTokens }),
        ...(reasoning === undefined ? {} : { reasoning }),
      }),
    );
  };

  const hasImages = input.messages.some(
    (message) => message.role === "user" && (message.images?.length ?? 0) > 0,
  );
  const isUnsupportedParamError = (error: {
    readonly reason: string;
    readonly status?: number | undefined;
  }) => error.reason !== "visionUnsupported" && (error.status === 400 || error.status === 422);
  const openStream = (includeSummary: boolean, effort: SilanReasoningEffort | undefined) =>
    openModelStream(makeRequest(includeSummary, effort), connection.apiKey, signal, timeoutMs, {
      hasImages,
    });

  const retryWithoutReasoning = () =>
    openStream(false, undefined).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          rememberUnsupported(reasoningEffortUnsupported, cacheKey);
          rememberUnsupported(summaryUnsupported, cacheKey);
          rememberUnsupported(minimalReasoningUnsupported, cacheKey);
        }),
      ),
    );

  const opened = yield* openStream(wantSummary, initialEffort).pipe(
    Effect.catchIf(
      (error) => initialEffort === "minimal" && isUnsupportedParamError(error),
      () =>
        openStream(wantSummary, fallbackEffort).pipe(
          Effect.tap(() =>
            Effect.sync(() => rememberUnsupported(minimalReasoningUnsupported, cacheKey)),
          ),
          Effect.catchIf(
            (error) => wantSummary && isUnsupportedParamError(error),
            () =>
              openStream(false, fallbackEffort).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    rememberUnsupported(summaryUnsupported, cacheKey);
                    rememberUnsupported(minimalReasoningUnsupported, cacheKey);
                  }),
                ),
                Effect.catchIf(isUnsupportedParamError, retryWithoutReasoning),
              ),
          ),
          Effect.catchIf(
            (error) => !wantSummary && isUnsupportedParamError(error),
            retryWithoutReasoning,
          ),
        ),
    ),
    Effect.catchIf(
      (error) => wantSummary && initialEffort !== "minimal" && isUnsupportedParamError(error),
      () =>
        openStream(false, initialEffort).pipe(
          Effect.tap(() => Effect.sync(() => rememberUnsupported(summaryUnsupported, cacheKey))),
          Effect.catchIf(
            (error) => initialEffort !== undefined && isUnsupportedParamError(error),
            retryWithoutReasoning,
          ),
        ),
    ),
    Effect.catchIf(
      (error) =>
        !wantSummary &&
        initialEffort !== undefined &&
        initialEffort !== "minimal" &&
        isUnsupportedParamError(error),
      retryWithoutReasoning,
    ),
  );
  const argLimits = buildToolArgumentByteLimits(input.tools);
  return readEvents(
    opened.response,
    input.selection.model,
    connection.apiKey,
    opened.firstOutput,
    hasImages,
    argLimits.limitFor,
  );
});
