import {
  NonNegativeInt,
  TrimmedNonEmptyString,
  type SilanReasoningEffort,
} from "@t3tools/contracts";
import {
  estimateSilanModelCostUsd,
  SilanModelError,
  type SilanModelReasoningItem,
  type SilanModelRequest,
  type SilanModelStreamEvent,
  type SilanModelTokenUsage,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import type * as Sse from "effect/encoding/Sse";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  ANTHROPIC_INTERLEAVED_THINKING_BETA,
  ANTHROPIC_VERSION,
  buildAnthropicRequestPayload,
  buildAnthropicTools,
  isInterleavedThinkingModel,
  normalizeAnthropicBaseUrl,
  resolveAnthropicThinkingConfig,
} from "./AnthropicWire.ts";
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

const MAX_FRAME_BYTES = 512 * 1024;
const MAX_UNSUPPORTED_CACHE = 64;
const utf8 = new TextEncoder();

const thinkingUnsupported = new Set<string>();

function rememberUnsupported(cache: Set<string>, key: string) {
  if (cache.size >= MAX_UNSUPPORTED_CACHE) {
    const oldest = cache.values().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.add(key);
}

const AnthropicUsagePatch = Schema.Struct({
  input_tokens: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  output_tokens: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  cache_creation_input_tokens: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  cache_read_input_tokens: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  cost: Schema.optionalKey(Schema.Unknown),
});

const decodeEvent = Schema.decodeUnknownResult(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.optionalKey(Schema.String),
      index: Schema.optionalKey(Schema.Unknown),
      message: Schema.optionalKey(
        Schema.Struct({
          id: Schema.optionalKey(TrimmedNonEmptyString),
          model: Schema.optionalKey(TrimmedNonEmptyString),
          usage: Schema.optionalKey(Schema.NullOr(AnthropicUsagePatch)),
        }),
      ),
      content_block: Schema.optionalKey(Schema.Unknown),
      delta: Schema.optionalKey(Schema.Unknown),
      usage: Schema.optionalKey(Schema.NullOr(AnthropicUsagePatch)),
      error: Schema.optionalKey(
        Schema.Struct({
          type: Schema.optionalKey(Schema.String),
          message: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
);

const decodeBlockStart = Schema.decodeUnknownResult(
  Schema.Struct({
    type: Schema.String,
    text: Schema.optionalKey(Schema.String),
    thinking: Schema.optionalKey(Schema.String),
    signature: Schema.optionalKey(Schema.String),
    data: Schema.optionalKey(Schema.String),
    id: Schema.optionalKey(TrimmedNonEmptyString),
    name: Schema.optionalKey(TrimmedNonEmptyString),
    input: Schema.optionalKey(Schema.Unknown),
  }),
);

const decodeBlockDelta = Schema.decodeUnknownResult(
  Schema.Struct({
    type: Schema.String,
    text: Schema.optionalKey(Schema.String),
    thinking: Schema.optionalKey(Schema.String),
    signature: Schema.optionalKey(Schema.String),
    partial_json: Schema.optionalKey(Schema.String),
  }),
);

const decodeMessageDelta = Schema.decodeUnknownResult(
  Schema.Struct({
    stop_reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
);

const decodeArguments = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.JsonObject));
const isIndex = Schema.is(NonNegativeInt);
const isJsonObject = Schema.is(Schema.JsonObject);

interface PendingThinkingBlock {
  readonly kind: "thinking";
  thinking: string;
  signature: string;
}

interface PendingRedactedThinkingBlock {
  readonly kind: "redacted_thinking";
  readonly data: string;
}

interface PendingToolCall {
  readonly kind: "tool_use";
  readonly toolCallId: string;
  readonly toolName: string;
  readonly fragments: string[];
  readonly initialInput?: Schema.JsonObject;
  bytes: number;
}

type PendingBlock = PendingThinkingBlock | PendingRedactedThinkingBlock | PendingToolCall;

function anthropicErrorReason(errorType: string | undefined): SilanModelError["reason"] {
  switch (errorType) {
    case "authentication_error":
    case "permission_error":
      return "authenticationFailed";
    case "not_found_error":
      return "modelNotFound";
    case "rate_limit_error":
    case "overloaded_error":
      return "rateLimited";
    case "api_error":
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
  let servedModel = requestedModel;
  let stopReason: string | undefined;
  let seenUsage = false;
  let baseInputTokens = 0;
  let cacheCreationInputTokens = 0;
  let cacheReadInputTokens: number | undefined;
  let outputTokens = 0;
  let upstreamCost: { readonly costUsd?: number } = {};

  const blocks = new Map<number, PendingBlock>();
  const toolCallIds = new Set<string>();
  const toolCalls = new Map<number, PendingToolCall>();
  const reasoning = new Map<number, SilanModelReasoningItem>();
  const invalid = new SilanModelError({ reason: "protocolError" });

  const applyUsage = (
    patch:
      | {
          readonly input_tokens?: number | null;
          readonly output_tokens?: number | null;
          readonly cache_creation_input_tokens?: number | null;
          readonly cache_read_input_tokens?: number | null;
          readonly cost?: unknown;
        }
      | null
      | undefined,
  ) => {
    if (!patch) return;
    seenUsage = true;
    if (typeof patch.input_tokens === "number") baseInputTokens = patch.input_tokens;
    if (typeof patch.cache_creation_input_tokens === "number") {
      cacheCreationInputTokens = patch.cache_creation_input_tokens;
    }
    if (typeof patch.cache_read_input_tokens === "number") {
      cacheReadInputTokens = patch.cache_read_input_tokens;
    }
    if (typeof patch.output_tokens === "number") outputTokens = patch.output_tokens;
    const cost = reportedCost(patch);
    if (cost.costUsd !== undefined) upstreamCost = cost;
  };

  // Frame decoding shares the request's tracing boundary.
  const readFrame = Effect.fnUntraced(function* (frame: Sse.Event) {
    if (utf8.encode(frame.data).byteLength > MAX_FRAME_BYTES) return yield* invalid;
    const decoded = decodeEvent(frame.data);
    if (Result.isFailure(decoded)) {
      const providerMessage = providerErrorMessage(frame.data, apiKey);
      return yield* new SilanModelError({
        reason:
          hasImages && isVisionUnsupportedError(undefined, providerMessage)
            ? "visionUnsupported"
            : "protocolError",
        ...(providerMessage === undefined ? {} : { providerMessage }),
      });
    }
    const event = decoded.success;
    const type = event.type ?? frame.event;
    if (type === "ping") return [] as SilanModelStreamEvent[];

    if (type === "error" || frame.event === "error") {
      const providerMessage =
        typeof event.error?.message === "string"
          ? providerErrorMessage(event.error.message, apiKey, true)
          : providerErrorMessage(frame.data, apiKey);
      return yield* new SilanModelError({
        reason:
          hasImages && isVisionUnsupportedError(undefined, providerMessage)
            ? "visionUnsupported"
            : anthropicErrorReason(event.error?.type),
        ...(providerMessage === undefined ? {} : { providerMessage }),
      });
    }

    const events: SilanModelStreamEvent[] = [];
    const ensureStarted = (model?: string, responseId?: string) => {
      if (started) return;
      started = true;
      servedModel = model ?? requestedModel;
      events.push({
        type: "responseStarted",
        model: servedModel,
        ...(responseId === undefined ? {} : { responseId }),
      });
    };

    switch (type) {
      case "message_start": {
        if (!event.message) return yield* invalid;
        applyUsage(event.message.usage);
        ensureStarted(event.message.model, event.message.id);
        break;
      }
      case "content_block_start": {
        if (!isIndex(event.index)) return yield* invalid;
        const blockResult = decodeBlockStart(event.content_block);
        if (Result.isFailure(blockResult)) return yield* invalid;
        const block = blockResult.success;
        ensureStarted();
        if (block.type === "text") {
          if (block.text && block.text.length > 0) {
            events.push({ type: "textDelta", text: block.text });
          }
          break;
        }
        if (block.type === "thinking") {
          const initialThinking = block.thinking ?? "";
          blocks.set(event.index, {
            kind: "thinking",
            thinking: initialThinking,
            signature: block.signature ?? "",
          });
          if (initialThinking.length > 0) {
            events.push({ type: "reasoningDelta", text: initialThinking });
          }
          break;
        }
        if (block.type === "redacted_thinking") {
          if (!block.data || block.data.length === 0) return yield* invalid;
          blocks.set(event.index, { kind: "redacted_thinking", data: block.data });
          break;
        }
        if (block.type === "tool_use") {
          if (
            block.id === undefined ||
            block.name === undefined ||
            block.id.length > 128 ||
            block.name.length > 128 ||
            toolCallIds.has(block.id) ||
            toolCalls.size >= SILAN_MAX_MODEL_TOOL_CALLS
          ) {
            return yield* new SilanModelError({ reason: "protocolError", toolIndex: event.index });
          }
          const pending: PendingToolCall = {
            kind: "tool_use",
            toolCallId: block.id,
            toolName: block.name,
            fragments: [],
            ...(isJsonObject(block.input) ? { initialInput: block.input } : {}),
            bytes: 0,
          };
          toolCallIds.add(block.id);
          toolCalls.set(event.index, pending);
          blocks.set(event.index, pending);
          events.push({
            type: "toolCallDelta",
            index: event.index,
            toolCallId: pending.toolCallId,
            toolName: pending.toolName,
            argumentsDelta: "",
          });
        }
        break;
      }
      case "content_block_delta": {
        if (!isIndex(event.index)) return yield* invalid;
        const deltaResult = decodeBlockDelta(event.delta);
        if (Result.isFailure(deltaResult)) return yield* invalid;
        const delta = deltaResult.success;
        ensureStarted();
        switch (delta.type) {
          case "text_delta":
            if (typeof delta.text !== "string") return yield* invalid;
            if (delta.text.length > 0) events.push({ type: "textDelta", text: delta.text });
            break;
          case "thinking_delta": {
            if (typeof delta.thinking !== "string") return yield* invalid;
            const block = blocks.get(event.index);
            if (block?.kind === "thinking") block.thinking += delta.thinking;
            if (delta.thinking.length > 0) {
              events.push({ type: "reasoningDelta", text: delta.thinking });
            }
            break;
          }
          case "signature_delta": {
            if (typeof delta.signature !== "string") return yield* invalid;
            const block = blocks.get(event.index);
            if (block?.kind === "thinking") block.signature += delta.signature;
            break;
          }
          case "input_json_delta": {
            if (typeof delta.partial_json !== "string") return yield* invalid;
            const call = toolCalls.get(event.index);
            if (!call) {
              return yield* new SilanModelError({
                reason: "protocolError",
                toolIndex: event.index,
              });
            }
            call.bytes += utf8.encode(delta.partial_json).byteLength;
            if (call.bytes > maxArgumentBytes(call.toolName)) {
              return yield* new SilanModelError({
                reason: "invalidToolCallArguments",
                toolIndex: event.index,
              });
            }
            if (delta.partial_json.length > 0) call.fragments.push(delta.partial_json);
            events.push({
              type: "toolCallDelta",
              index: event.index,
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              argumentsDelta: delta.partial_json,
            });
            break;
          }
        }
        break;
      }
      case "content_block_stop": {
        if (!isIndex(event.index)) return yield* invalid;
        const block = blocks.get(event.index);
        if (block?.kind === "thinking" && block.signature.length > 0) {
          reasoning.set(event.index, {
            index: event.index,
            item: {
              type: "thinking",
              thinking: block.thinking,
              signature: block.signature,
            },
          });
        } else if (block?.kind === "redacted_thinking") {
          reasoning.set(event.index, {
            index: event.index,
            item: {
              type: "redacted_thinking",
              data: block.data,
            },
          });
        }
        break;
      }
      case "message_delta": {
        const messageDelta = decodeMessageDelta(event.delta);
        if (Result.isFailure(messageDelta)) return yield* invalid;
        if (messageDelta.success.stop_reason != null) {
          stopReason = messageDelta.success.stop_reason;
        }
        applyUsage(event.usage);
        break;
      }
      case "message_stop": {
        if (stopReason === undefined) return yield* invalid;
        ensureStarted();
        const truncated = stopReason === "max_tokens";
        if (!truncated) {
          for (const [index, call] of [...toolCalls].sort(([a], [b]) => a - b)) {
            const raw = call.fragments.join("");
            const args =
              raw === "" && call.initialInput !== undefined
                ? Result.succeed(call.initialInput)
                : decodeArguments(raw);
            if (Result.isFailure(args)) {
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

        let usage: SilanModelTokenUsage | undefined;
        if (seenUsage) {
          const inputTokens =
            baseInputTokens + cacheCreationInputTokens + (cacheReadInputTokens ?? 0);
          const totalTokens = inputTokens + outputTokens;
          const computedCost =
            upstreamCost.costUsd !== undefined
              ? upstreamCost.costUsd
              : (estimateSilanModelCostUsd(requestedModel, {
                  inputTokens,
                  outputTokens,
                  cachedInputTokens: cacheReadInputTokens,
                }) ??
                estimateSilanModelCostUsd(servedModel, {
                  inputTokens,
                  outputTokens,
                  cachedInputTokens: cacheReadInputTokens,
                }));
          usage = {
            inputTokens,
            outputTokens,
            totalTokens,
            ...(cacheReadInputTokens === undefined
              ? {}
              : { cachedInputTokens: cacheReadInputTokens }),
            ...(computedCost === undefined ? {} : { costUsd: computedCost }),
          };
        }

        const reasoningItems = [...reasoning.values()].sort((a, b) => a.index - b.index);
        completed = true;
        events.push({
          type: "completed",
          finishReason: truncated ? "length" : toolCalls.size > 0 ? "tool_calls" : "stop",
          ...(usage === undefined ? {} : { usage }),
          ...(truncated || reasoningItems.length === 0 ? {} : { reasoning: reasoningItems }),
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

export const connect = Effect.fn("AnthropicMessagesDriver.connect")(function* (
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
  const normalizedBaseUrl = normalizeAnthropicBaseUrl(connection.baseUrl);
  const endpointUrl = `${normalizedBaseUrl}/messages`;
  const timeoutMs =
    input.firstOutputTimeoutMs ?? connection.firstOutputTimeoutMs ?? SILAN_FIRST_OUTPUT_TIMEOUT_MS;
  const cacheKey = `${normalizedBaseUrl}\0${input.selection.model}`;
  const wirePayload = buildAnthropicRequestPayload(input.messages);
  const wireTools = buildAnthropicTools(input.tools);
  const hasImages = input.messages.some(
    (message) => message.role === "user" && (message.images?.length ?? 0) > 0,
  );

  const makeRequest = (disableThinking: boolean) => {
    const { maxTokens, thinking } = resolveAnthropicThinkingConfig({
      model: input.selection.model,
      requestedMaxTokens: input.maxTokens,
      effort: requestedEffort,
      disableThinking,
    });
    const includeInterleavedBeta =
      thinking !== undefined &&
      (wireTools?.length ?? 0) > 0 &&
      isInterleavedThinkingModel(input.selection.model);

    let request = HttpClientRequest.post(endpointUrl).pipe(
      HttpClientRequest.setHeader("anthropic-version", ANTHROPIC_VERSION),
      HttpClientRequest.bodyJsonUnsafe({
        model: input.selection.model,
        max_tokens: maxTokens,
        stream: true,
        ...wirePayload,
        ...(wireTools ? { tools: wireTools } : {}),
        ...(thinking !== undefined ? { thinking } : {}),
        // Anthropic rejects explicit temperature values when extended thinking is enabled.
        ...(thinking === undefined && input.temperature !== undefined
          ? { temperature: input.temperature }
          : {}),
      }),
    );
    if (connection.apiKey.trim() !== "") {
      request = HttpClientRequest.setHeader(request, "x-api-key", connection.apiKey);
    }
    if (includeInterleavedBeta) {
      request = HttpClientRequest.setHeader(
        request,
        "anthropic-beta",
        ANTHROPIC_INTERLEAVED_THINKING_BETA,
      );
    }
    return { request, sentThinking: thinking !== undefined };
  };

  const openStream = (disableThinking: boolean) => {
    const built = makeRequest(disableThinking);
    return openModelStream(built.request, connection.apiKey, signal, timeoutMs, {
      hasImages,
      authMode: "none",
    }).pipe(Effect.map((opened) => ({ ...opened, sentThinking: built.sentThinking })));
  };

  const isUnsupportedParamError = (error: {
    readonly reason: string;
    readonly status?: number | undefined;
  }) => error.reason !== "visionUnsupported" && (error.status === 400 || error.status === 422);

  const initialDisableThinking = thinkingUnsupported.has(cacheKey);
  const initialWillSendThinking =
    !initialDisableThinking &&
    resolveAnthropicThinkingConfig({
      model: input.selection.model,
      requestedMaxTokens: input.maxTokens,
      effort: requestedEffort,
    }).thinking !== undefined;

  const opened = yield* openStream(initialDisableThinking).pipe(
    Effect.catchIf(
      (error) => initialWillSendThinking && isUnsupportedParamError(error),
      () =>
        openStream(true).pipe(
          Effect.tap(() => Effect.sync(() => rememberUnsupported(thinkingUnsupported, cacheKey))),
        ),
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
