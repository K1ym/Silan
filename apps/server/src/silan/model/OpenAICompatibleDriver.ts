import { NonNegativeInt, TrimmedNonEmptyString } from "@t3tools/contracts";
import type { SilanReasoningEffort } from "@t3tools/contracts";
import {
  SilanModelError,
  type SilanModelMessage,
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

const MAX_FRAME_BYTES = 32_768;
const MAX_FRAME_BYTES_CAP = 512 * 1024;
const THOUGHT_TAG_PAIRS = [
  { open: "<thought>", close: "</thought>" },
  { open: "<think>", close: "</think>" },
  { open: "<thinking>", close: "</thinking>" },
] as const;
const utf8 = new TextEncoder();

function isGoogleGeminiEndpoint(baseUrl: string): boolean {
  try {
    const { hostname, pathname } = new URL(baseUrl);
    return (
      hostname === "generativelanguage.googleapis.com" ||
      (hostname.endsWith(".googleapis.com") && pathname.includes("/openai"))
    );
  } catch {
    return false;
  }
}

function isGeminiModel(model: string): boolean {
  return /(?:^|[/:-])gemini(?:$|[/:-]|\d)/i.test(model);
}

function geminiThinkingLevel(effort: SilanReasoningEffort | undefined): string | undefined {
  if (effort === undefined || effort === "none") return undefined;
  return effort === "xhigh" ? "high" : effort;
}

function suffixTagPrefixLength(text: string, tag: string): number {
  const lower = text.toLowerCase();
  const max = Math.min(lower.length, tag.length - 1);
  for (let len = max; len > 0; len -= 1) {
    if (lower.endsWith(tag.slice(0, len))) return len;
  }
  return 0;
}

/**
 * Splits a leading `<thought>...</thought>` (Google's Gemini OpenAI compat) or
 * `<think>...</think>` / `<thinking>...</thinking>` block inside `delta.content`
 * into `reasoningDelta` vs `textDelta`. Once ordinary content begins, tags inside
 * the body pass through untouched.
 */
function createThoughtTagSplitter() {
  let mode: "initial" | "inThought" | "body" = "initial";
  let closeTag = "</thought>";
  let pending = "";

  const push = (chunk: string, events: SilanModelStreamEvent[]) => {
    if (!chunk) return;
    if (mode === "body") {
      events.push({ type: "textDelta", text: chunk });
      return;
    }
    pending += chunk;
    while (pending.length > 0) {
      if (mode === "initial") {
        const trimmed = pending.trimStart();
        if (trimmed.length === 0) {
          if (pending.length >= 16) {
            events.push({ type: "textDelta", text: pending });
            pending = "";
            mode = "body";
          }
          return;
        }
        const lowerTrimmed = trimmed.toLowerCase();
        const matched = THOUGHT_TAG_PAIRS.find((pair) => lowerTrimmed.startsWith(pair.open));
        if (matched) {
          mode = "inThought";
          closeTag = matched.close;
          pending = trimmed.slice(matched.open.length);
          continue;
        }
        if (THOUGHT_TAG_PAIRS.some((pair) => pair.open.startsWith(lowerTrimmed))) {
          return;
        }
        mode = "body";
        events.push({ type: "textDelta", text: pending });
        pending = "";
        return;
      }
      if (mode === "inThought") {
        const closeIndex = pending.toLowerCase().indexOf(closeTag);
        if (closeIndex !== -1) {
          const thought = pending.slice(0, closeIndex);
          if (thought) events.push({ type: "reasoningDelta", text: thought });
          const after = pending.slice(closeIndex + closeTag.length).replace(/^\r?\n/, "");
          pending = "";
          mode = "body";
          if (after) events.push({ type: "textDelta", text: after });
          return;
        }
        const keep = suffixTagPrefixLength(pending, closeTag);
        const safe = pending.slice(0, pending.length - keep);
        if (safe) events.push({ type: "reasoningDelta", text: safe });
        pending = pending.slice(pending.length - keep);
        return;
      }
    }
  };

  const enterBody = (events: SilanModelStreamEvent[]) => {
    if (mode === "initial" && pending.length > 0) {
      // Drop leading whitespace placeholders so they never emit a premature textDelta ahead of reasoning.
      if (pending.trim().length > 0) {
        events.push({ type: "textDelta", text: pending });
      }
      pending = "";
    }
    if (mode !== "inThought") mode = "body";
  };

  const flush = (events: SilanModelStreamEvent[]) => {
    if (!pending) return;
    events.push({
      type: mode === "inThought" ? "reasoningDelta" : "textDelta",
      text: pending,
    });
    pending = "";
  };

  return { push, enterBody, flush };
}

function extractReasoningDetails(
  details: ReadonlyArray<unknown> | null | undefined,
): string | undefined {
  if (!details?.length) return undefined;
  const parts: string[] = [];
  for (const item of details) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const type = typeof record.type === "string" ? record.type.toLowerCase() : "";
    if (type.includes("encrypted")) continue;
    const text =
      typeof record.summary === "string" && record.summary.length > 0
        ? record.summary
        : typeof record.text === "string" && record.text.length > 0
          ? record.text
          : typeof record.thinking === "string" && record.thinking.length > 0
            ? record.thinking
            : undefined;
    if (text !== undefined) parts.push(text);
  }
  return parts.length > 0 ? parts.join("") : undefined;
}

function extractDeltaReasoning(
  delta:
    | {
        readonly reasoning_content?: string | null;
        readonly reasoning?: string | null;
        readonly thinking?: string | null;
        readonly thought?: string | null;
        readonly reasoning_details?: ReadonlyArray<unknown> | null;
      }
    | undefined,
): string | undefined {
  if (!delta) return undefined;
  return (
    delta.reasoning_content ||
    delta.reasoning ||
    delta.thinking ||
    delta.thought ||
    extractReasoningDetails(delta.reasoning_details) ||
    undefined
  );
}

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
            reasoning_content: Schema.optionalKey(Schema.NullOr(Schema.String)),
            reasoning: Schema.optionalKey(Schema.NullOr(Schema.String)),
            thinking: Schema.optionalKey(Schema.NullOr(Schema.String)),
            thought: Schema.optionalKey(Schema.NullOr(Schema.String)),
            reasoning_details: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Unknown))),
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
  hasImages: boolean,
  maxArgumentBytes: (toolName: string) => number,
  maxFrameBytes: number,
) => {
  let started = false;
  let done = false;
  let finishReason: string | undefined;
  let usage: SilanModelTokenUsage | undefined;
  const calls = new Map<number, PendingToolCall>();
  const callIds = new Set<string>();
  const thoughts = createThoughtTagSplitter();

  // Frame decoding shares the request's tracing boundary.
  const readFrame = Effect.fnUntraced(function* (frame: Sse.Event) {
    const events: SilanModelStreamEvent[] = [];
    if (frame.data === "[DONE]") {
      done = true;
      return events;
    }

    if (utf8.encode(frame.data).byteLength > maxFrameBytes) {
      return yield* new SilanModelError({ reason: "protocolError" });
    }
    const decoded = decodeChunk(frame.data);
    if (frame.event === "error" || Result.isFailure(decoded)) {
      const providerMessage = providerErrorMessage(frame.data, apiKey);
      return yield* new SilanModelError({
        reason:
          hasImages && isVisionUnsupportedError(undefined, providerMessage)
            ? "visionUnsupported"
            : "protocolError",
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
        extractDeltaReasoning(choice.delta) ||
        choice.delta?.tool_calls?.length
      ) {
        return yield* new SilanModelError({ reason: "protocolError" });
      }
      return events;
    }
    finishReason = choice.finish_reason ?? undefined;

    const reasoning = extractDeltaReasoning(choice.delta);
    if (reasoning) {
      thoughts.enterBody(events);
      events.push({ type: "reasoningDelta", text: reasoning });
    }
    const text = choice.delta?.content;
    if (text) thoughts.push(text, events);
    if (finishReason !== undefined) thoughts.flush(events);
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
          calls.size >= SILAN_MAX_MODEL_TOOL_CALLS
        ) {
          return yield* new SilanModelError({ reason: "protocolError", toolIndex: index });
        }
        call = { toolCallId: id, toolName: name, fragments: [], bytes: 0 };
        calls.set(index, call);
        callIds.add(id);
      } else if (
        (id !== undefined && id !== call.toolCallId) ||
        (name !== undefined && name !== call.toolName)
      ) {
        return yield* new SilanModelError({ reason: "protocolError", toolIndex: index });
      }

      const argumentsDelta = delta.function?.arguments ?? "";
      call.bytes += utf8.encode(argumentsDelta).byteLength;
      if (call.bytes > maxArgumentBytes(call.toolName)) {
        return yield* new SilanModelError({ reason: "invalidToolCallArguments", toolIndex: index });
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
    const events: SilanModelStreamEvent[] = [];
    thoughts.flush(events);
    for (const [index, call] of finishReason === "length"
      ? []
      : [...calls].sort(([a], [b]) => a - b)) {
      const args = decodeArguments(call.fragments.join(""));
      if (Result.isFailure(args)) {
        return yield* new SilanModelError({ reason: "invalidToolCallArguments", toolIndex: index });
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
      return yield* new SilanModelError({ reason: done ? "protocolError" : "prematureEof" });
    }
    events.push({ type: "completed", finishReason, ...(usage === undefined ? {} : { usage }) });
    return events;
  });

  return readSse(response, maxFrameBytes, firstOutput).pipe(
    Stream.takeUntil((frame) => frame.data === "[DONE]"),
    Stream.mapEffect(readFrame),
    Stream.concat(Stream.fromEffect(finish)),
    Stream.flattenIterable,
    firstOutputBound(firstOutput),
    Stream.mapError((error) => new SilanModelError({ ...error, status: response.status })),
  );
};

const toChatMessage = (message: Exclude<SilanModelMessage, { readonly role: "system" }>) => {
  switch (message.role) {
    case "user":
      if (!message.images?.length) return message;
      return {
        role: "user" as const,
        content: [
          ...(message.content === "" ? [] : [{ type: "text" as const, text: message.content }]),
          ...message.images.map((image) => ({
            type: "image_url" as const,
            image_url: { url: image.url },
          })),
        ],
      };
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

type ChatMessage =
  | { readonly role: "system"; readonly content: string }
  | ReturnType<typeof toChatMessage>;

type ChatUserMessage = Extract<ReturnType<typeof toChatMessage>, { readonly role: "user" }>;

function wrapMidConversationSystem(parts: ReadonlyArray<string>): string {
  return `<system_context>\n${parts.join("\n\n")}\n</system_context>`;
}

function mergeContextIntoUser(
  message: ChatUserMessage,
  contextBlock: string,
  position: "prepend" | "append",
): ChatUserMessage {
  if (typeof message.content === "string") {
    const content =
      message.content === ""
        ? contextBlock
        : position === "prepend"
          ? `${contextBlock}\n\n${message.content}`
          : `${message.content}\n\n${contextBlock}`;
    return { role: "user", content };
  }
  const block = { type: "text" as const, text: contextBlock };
  return {
    role: "user",
    content: position === "prepend" ? [block, ...message.content] : [...message.content, block],
  };
}

// Many gateways reject or hoist mid-conversation system/developer roles and consecutive
// user turns; fold only leading system messages and inline later ones as tagged user context.
function toChatMessages(messages: ReadonlyArray<SilanModelMessage>): Array<ChatMessage> {
  const leadingSystem: string[] = [];
  let index = 0;
  while (index < messages.length) {
    const current = messages[index];
    if (current?.role !== "system") break;
    leadingSystem.push(current.content);
    index += 1;
  }
  const out: Array<ChatMessage> =
    leadingSystem.length > 0 ? [{ role: "system", content: leadingSystem.join("\n\n") }] : [];

  while (index < messages.length) {
    const current = messages[index]!;
    if (current.role === "system") {
      const parts: string[] = [];
      while (index < messages.length) {
        const nextSystem = messages[index];
        if (nextSystem?.role !== "system") break;
        parts.push(nextSystem.content);
        index += 1;
      }
      const block = wrapMidConversationSystem(parts);
      const next = messages[index];
      if (next?.role === "user") {
        const converted = toChatMessage(next);
        if (converted.role === "user") {
          out.push(mergeContextIntoUser(converted, block, "prepend"));
        }
        index += 1;
        continue;
      }
      const prev = out.at(-1);
      if (prev?.role === "user") {
        out[out.length - 1] = mergeContextIntoUser(prev, block, "append");
        continue;
      }
      out.push({ role: "user", content: block });
      continue;
    }
    out.push(toChatMessage(current));
    index += 1;
  }
  return out;
}

const geminiThoughtsUnsupported = new Set<string>();
const minimalReasoningUnsupported = new Set<string>();
const reasoningEffortUnsupported = new Set<string>();
const MAX_UNSUPPORTED_CACHE = 64;

function rememberUnsupported(cache: Set<string>, key: string) {
  if (cache.size >= MAX_UNSUPPORTED_CACHE) {
    const oldest = cache.values().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.add(key);
}

export const connect = Effect.fn("OpenAICompatibleDriver.connect")(function* (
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
  const endpointUrl = `${connection.baseUrl.replace(/\/+$/, "")}/chat/completions`;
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
  const isGoogleEndpoint = isGoogleGeminiEndpoint(connection.baseUrl);
  const geminiThinkingMode: "googleExtraBody" | "topLevelThinkingConfig" | "standard" =
    initialEffort === "none" || geminiThoughtsUnsupported.has(cacheKey)
      ? "standard"
      : isGoogleEndpoint
        ? "googleExtraBody"
        : isGeminiModel(input.selection.model)
          ? "topLevelThinkingConfig"
          : "standard";

  const makeRequest = (
    mode: typeof geminiThinkingMode,
    effort: SilanReasoningEffort | undefined,
  ) => {
    const thinkingLevel = geminiThinkingLevel(effort);
    const thinkingConfig = {
      include_thoughts: true,
      ...(thinkingLevel === undefined ? {} : { thinking_level: thinkingLevel }),
    };
    return HttpClientRequest.post(endpointUrl).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        model: input.selection.model,
        messages: toChatMessages(input.messages),
        stream: true,
        stream_options: { include_usage: true },
        ...(input.tools?.length
          ? { tools: input.tools.map((tool) => ({ type: "function", function: tool })) }
          : {}),
        ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
        ...(input.maxTokens === undefined ? {} : { max_tokens: input.maxTokens }),
        ...(mode === "googleExtraBody"
          ? { extra_body: { google: { thinking_config: thinkingConfig } } }
          : mode === "topLevelThinkingConfig"
            ? { thinking_config: thinkingConfig }
            : effort === undefined
              ? {}
              : { reasoning_effort: effort }),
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
  const openWithEffort = (
    mode: typeof geminiThinkingMode,
    effort: SilanReasoningEffort | undefined,
  ) =>
    openModelStream(makeRequest(mode, effort), connection.apiKey, signal, timeoutMs, { hasImages });

  const opened = yield* openWithEffort(geminiThinkingMode, initialEffort).pipe(
    Effect.catchIf(
      (error) => geminiThinkingMode !== "standard" && isUnsupportedParamError(error),
      () => {
        rememberUnsupported(geminiThoughtsUnsupported, cacheKey);
        return openWithEffort("standard", initialEffort);
      },
    ),
    Effect.catchIf(
      (error) => initialEffort === "minimal" && isUnsupportedParamError(error),
      () =>
        openWithEffort("standard", fallbackEffort).pipe(
          Effect.tap(() =>
            Effect.sync(() => rememberUnsupported(minimalReasoningUnsupported, cacheKey)),
          ),
          Effect.catchIf(isUnsupportedParamError, () =>
            openWithEffort("standard", undefined).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  rememberUnsupported(reasoningEffortUnsupported, cacheKey);
                  rememberUnsupported(minimalReasoningUnsupported, cacheKey);
                }),
              ),
            ),
          ),
        ),
    ),
  );
  const argLimits = buildToolArgumentByteLimits(input.tools);
  const maxFrameBytes = Math.min(
    MAX_FRAME_BYTES_CAP,
    Math.max(MAX_FRAME_BYTES, argLimits.maxLimit * 2 + 16_384),
  );
  return readEvents(
    opened.response,
    input.selection.model,
    connection.apiKey,
    opened.firstOutput,
    hasImages,
    argLimits.limitFor,
    maxFrameBytes,
  );
});
