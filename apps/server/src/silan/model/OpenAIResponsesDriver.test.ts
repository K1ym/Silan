import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { SilanModelSettingsWrite } from "@t3tools/contracts";
import type {
  SilanModelMessage,
  SilanModelStreamEvent,
  SilanModelToolDefinition,
} from "@t3tools/contracts/silan/protocol";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSettings from "../../serverSettings.ts";
import * as SilanModelDriver from "./SilanModelDriver.ts";

const settings = {
  protocol: "responses",
  baseUrl: "https://fixture.test/v1/",
  model: "fixture-model",
  apiKey: "fixture-key",
} satisfies SilanModelSettingsWrite;

const bind = (overrides: Partial<SilanModelSettingsWrite> = {}) =>
  SilanModelDriver.SilanModelDriver.pipe(
    Effect.flatMap((driver) => driver.binding),
    Effect.provide(
      SilanModelDriver.layer.pipe(
        Layer.provide(
          ServerSettings.layerTest({
            silanModel: { ...settings, ...overrides, apiKey: settings.apiKey },
          }),
        ),
        Layer.provide([NodeServices.layer, NodeCrypto.layer]),
      ),
    ),
  );

const messages = [
  { role: "system", content: "System instructions" },
  { role: "system", content: "Dynamic instructions" },
  { role: "user", content: "Hello" },
] as const satisfies ReadonlyArray<SilanModelMessage>;

const tools = [
  { name: "read", description: "Read a document", parameters: { type: "object" } },
] as const;

const frame = (type: string, fields: object = {}) =>
  `event: ${type}\r\ndata: ${JSON.stringify({ type, ...fields })}\r\n\r\n`;
const created = frame("response.created", { response: { id: "resp-1", model: "served-model" } });
const text = (delta: string) => frame("response.output_text.delta", { delta });
const completed = (output: ReadonlyArray<object> = [], cost?: number, cached?: number | null) =>
  frame("response.completed", {
    response: {
      output,
      usage: {
        input_tokens: 7,
        output_tokens: 11,
        input_tokens_details: { cached_tokens: cached },
        output_tokens_details: { reasoning_tokens: 8 },
        total_tokens: 18,
        ...(cost === undefined ? {} : { cost }),
      },
    },
  });
const sseHeaders = { "content-type": "text/event-stream; charset=utf-8" };
const reply =
  (data: string): typeof fetch =>
  async () =>
    new Response(data, { headers: sseHeaders });

it.effect("streams text and counts reasoning tokens inside total output usage", () =>
  Effect.gen(function* () {
    const binding = yield* bind({ reasoningEffort: "low" });
    const upstream: typeof fetch = async (url, init) => {
      expect(String(url)).toBe("https://fixture.test/v1/responses");
      expect(init?.method).toBe("POST");
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture-key");
      expect(JSON.parse(String(init?.body))).toEqual({
        model: settings.model,
        instructions: "System instructions\n\nDynamic instructions",
        input: [messages[2]],
        stream: true,
        store: false,
        include: ["reasoning.encrypted_content"],
        max_output_tokens: 3072,
        reasoning: { effort: "low", summary: "auto" },
        tools: [{ type: "function", ...tools[0], strict: false }],
      });
      return reply(
        created +
          text("你好") +
          frame("response.future_event") +
          text("!") +
          completed([], 0.013, 5),
      )(url, init);
    };
    const events = yield* binding
      .stream({
        selection: binding.selection,
        messages,
        tools,
        maxTokens: 3072,
      })
      .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
    expect(events).toEqual([
      { type: "responseStarted", responseId: "resp-1", model: "served-model" },
      { type: "textDelta", text: "你好" },
      { type: "textDelta", text: "!" },
      {
        type: "completed",
        finishReason: "stop",
        usage: {
          inputTokens: 7,
          outputTokens: 11,
          totalTokens: 18,
          cachedInputTokens: 5,
          reasoningTokens: 8,
          costUsd: 0.013,
        },
      },
    ]);
  }),
);

it.effect("sends a per-request reasoning effort ahead of the configured effort", () =>
  Effect.gen(function* () {
    const binding = yield* bind({ reasoningEffort: "low" });
    const upstream: typeof fetch = async (url, init) => {
      const payload = JSON.parse(String(init?.body));
      expect(payload.reasoning).toEqual({ effort: "minimal", summary: "auto" });
      return reply(created + text("ok") + completed())(url, init);
    };
    const events = yield* binding
      .stream({
        selection: binding.selection,
        messages,
        reasoningEffort: "minimal",
      })
      .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
    expect(events.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });
  }),
);

it.effect("times a silent headers wait out as modelTimeout", () =>
  Effect.gen(function* () {
    const binding = yield* bind();
    const fiber = yield* binding
      .stream({
        selection: binding.selection,
        messages,
        firstOutputTimeoutMs: 60_000,
      })
      .pipe(
        Stream.runDrain,
        Effect.provideService(FetchHttpClient.Fetch, async () => new Promise<Response>(() => {})),
        Effect.forkChild,
      );
    yield* TestClock.adjust("60 seconds");
    expect(yield* Fiber.join(fiber).pipe(Effect.flip)).toMatchObject({
      reason: "modelTimeout",
    });
  }),
);

it.effect("waits out the first-output deadline past the idle timeout after response.created", () =>
  Effect.gen(function* () {
    const encoder = new TextEncoder();
    const controller = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    const upstream: typeof fetch = async () =>
      new Response(
        new ReadableStream({
          start(body) {
            body.enqueue(encoder.encode(created));
            controller.resolve(body);
          },
        }),
        { headers: sseHeaders },
      );
    const binding = yield* bind();
    const fiber = yield* binding
      .stream({
        selection: binding.selection,
        messages,
        firstOutputTimeoutMs: 300_000,
      })
      .pipe(
        Stream.runCollect,
        Effect.provideService(FetchHttpClient.Fetch, upstream),
        Effect.forkChild,
      );
    // Longer than the two-minute idle timeout but inside the first-output
    // window: metadata frames do not arm the idle timeout.
    yield* TestClock.adjust("150 seconds");
    const body = yield* Effect.promise(() => controller.promise);
    body.enqueue(encoder.encode(text("late") + completed()));
    body.close();
    const events = yield* Fiber.join(fiber);
    expect(events.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });
  }),
);

it.effect("times metadata-only silence after response.created out as modelTimeout", () =>
  Effect.gen(function* () {
    const encoder = new TextEncoder();
    const upstream: typeof fetch = async () =>
      new Response(
        new ReadableStream({
          start(body) {
            body.enqueue(encoder.encode(created));
          },
        }),
        { headers: sseHeaders },
      );
    const binding = yield* bind();
    const fiber = yield* binding
      .stream({
        selection: binding.selection,
        messages,
        firstOutputTimeoutMs: 60_000,
      })
      .pipe(
        Stream.runDrain,
        Effect.provideService(FetchHttpClient.Fetch, upstream),
        Effect.forkChild,
      );
    yield* TestClock.adjust("60 seconds");
    expect(yield* Fiber.join(fiber).pipe(Effect.flip)).toMatchObject({
      reason: "modelTimeout",
    });
  }),
);

const call = (name: string, args = "") => ({
  id: "item-" + name,
  call_id: "call-" + name,
  type: "function_call",
  name,
  arguments: args,
});
const itemEvent = (event: "added" | "done", output_index: number, item: object) =>
  frame("response.output_item." + event, { output_index, item });
const delta = (output_index: number, item_id: string, delta: string) =>
  frame("response.function_call_arguments.delta", { output_index, item_id, delta });
const argsDone = (output_index: number, item_id: string, args: string) =>
  frame("response.function_call_arguments.done", { output_index, item_id, arguments: args });

it.effect("correlates interleaved calls and replays reasoning and call outputs in full input", () =>
  Effect.gen(function* () {
    const encrypted = {
      id: "rs-1",
      type: "reasoning",
      encrypted_content: "ciphertext",
      summary: [],
    } as const;
    const read = call("read");
    const search = call("search");
    const readDone = call("read", '{"id":7}');
    const searchDone = call("search", '{"q":"猫"}');
    const fixture =
      created +
      itemEvent("done", 0, encrypted) +
      itemEvent("added", 2, search) +
      itemEvent("added", 1, read) +
      delta(2, search.id, '{"q":') +
      delta(1, read.id, '{"id":') +
      delta(2, search.id, '"猫"}') +
      delta(1, read.id, "7}") +
      argsDone(2, search.id, searchDone.arguments) +
      itemEvent("done", 1, readDone) +
      completed([encrypted, readDone, searchDone]);
    const binding = yield* bind();
    const input = { selection: binding.selection, messages, tools };
    const events = yield* binding
      .stream(input)
      .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, reply(fixture)));
    expect(
      events.flatMap((event) => (event.type === "toolCallDelta" ? [event.argumentsDelta] : [])),
    ).toEqual(["", "", '{"q":', '{"id":', '"猫"}', "7}"]);
    const calls = events.flatMap((event) => {
      if (event.type !== "toolCallCompleted") return [];
      const { type: _type, ...call } = event;
      return [call];
    });
    expect(calls).toEqual([
      { index: 1, toolCallId: "call-read", toolName: "read", arguments: { id: 7 } },
      { index: 2, toolCallId: "call-search", toolName: "search", arguments: { q: "猫" } },
    ]);
    const end = events.at(-1);
    expect(end).toMatchObject({
      type: "completed",
      finishReason: "tool_calls",
      reasoning: [{ index: 0, item: encrypted }],
    });
    if (end?.type !== "completed" || !end.reasoning) throw new Error("Missing reasoning");
    expect(end.usage).toEqual({
      inputTokens: 7,
      outputTokens: 11,
      totalTokens: 18,
      reasoningTokens: 8,
    });
    const next = yield* binding
      .stream({
        ...input,
        messages: [
          ...messages,
          {
            role: "assistant",
            content: "Looking up both.",
            toolCalls: calls,
            reasoning: end.reasoning,
          },
          { role: "tool", toolCallId: "call-read", content: "The document" },
          { role: "tool", toolCallId: "call-search", content: "The result" },
        ],
      })
      .pipe(
        Stream.runCollect,
        Effect.provideService(FetchHttpClient.Fetch, async (url, init) => {
          const payload = JSON.parse(String(init?.body));
          expect(payload).not.toHaveProperty("previous_response_id");
          expect(payload.reasoning).toEqual({ summary: "auto" });
          expect(payload.input).toEqual([
            messages[2],
            { role: "assistant", content: "Looking up both." },
            encrypted,
            { type: "function_call", call_id: "call-read", name: "read", arguments: '{"id":7}' },
            {
              type: "function_call",
              call_id: "call-search",
              name: "search",
              arguments: '{"q":"猫"}',
            },
            { type: "function_call_output", call_id: "call-read", output: "The document" },
            { type: "function_call_output", call_id: "call-search", output: "The result" },
          ]);
          return reply(created + text("Found it.") + completed())(url, init);
        }),
      );
    expect(next.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });
  }),
);

it.effect("keeps text and skips all calls when Responses hits the output cap", () =>
  Effect.gen(function* () {
    const binding = yield* bind();
    const partial = call("partial");
    const events = yield* binding.stream({ selection: binding.selection, messages }).pipe(
      Stream.runCollect,
      Effect.provideService(
        FetchHttpClient.Fetch,
        reply(
          created +
            text("Partial answer") +
            itemEvent("done", 0, call("ready", "{}")) +
            itemEvent("added", 1, partial) +
            delta(1, partial.id, '{"id":') +
            frame("response.incomplete", {
              response: {
                incomplete_details: { reason: "max_output_tokens" },
                output: [call("ready", "{}"), call("partial", '{"id":')],
              },
            }),
        ),
      ),
    );
    expect(events.some(({ type }) => type === "toolCallCompleted")).toBe(false);
    expect(events).toContainEqual({ type: "textDelta", text: "Partial answer" });
    expect(events.at(-1)).toEqual({ type: "completed", finishReason: "length" });
  }),
);

it.effect.each([
  {
    name: "failed response",
    fixture: frame("response.failed", { response: { error: { code: "server_error" } } }),
    reason: "transportError",
  },
  {
    name: "error event",
    fixture: frame("error", { code: "model_not_found" }),
    reason: "modelNotFound",
  },
  {
    name: "unknown error code",
    fixture: frame("error", { code: "bad_parameter" }),
    reason: "protocolError",
  },
  { name: "premature EOF", fixture: text("Hello"), reason: "prematureEof" },
])("classifies a Responses $name", ({ fixture, reason }) =>
  Effect.gen(function* () {
    const binding = yield* bind();
    const error = yield* binding
      .stream({ selection: binding.selection, messages })
      .pipe(
        Stream.runDrain,
        Effect.provideService(FetchHttpClient.Fetch, reply(created + fixture)),
        Effect.flip,
      );
    expect(error.reason).toBe(reason);
  }),
);

it.effect.each([
  { status: 400, reason: "transportError" },
  { status: 401, reason: "authenticationFailed" },
  {
    status: 401,
    reason: "rateLimited",
    body: {
      error: {
        message: "You exceeded your current quota, please check your plan and billing details.",
      },
    },
    providerMessage: "You exceeded your current quota, please check your plan and billing details.",
  },
  {
    status: 401,
    reason: "authenticationFailed",
    body: {
      error: {
        message: "Incorrect API key provided: sk-...",
        type: "invalid_request_error",
        code: "invalid_api_key",
      },
    },
  },
  { status: 403, reason: "authenticationFailed" },
  {
    status: 403,
    reason: "rateLimited",
    body: {
      error: {
        message:
          "token quota is not enough, token remain quota: ＄0.111160, need quota: ＄0.355350 (request id: req-1)",
        type: "insufficient_quota",
      },
    },
    providerMessage:
      "token quota is not enough, token remain quota: ＄0.111160, need quota: ＄0.355350 (request id: req-1)",
  },
  {
    status: 403,
    reason: "rateLimited",
    body: {
      error: {
        message:
          "token quota is not enough, token remain quota: ＄0.111160, need quota: ＄0.355350 (request id: req-2)",
      },
    },
  },
  {
    status: 403,
    reason: "authenticationFailed",
    body: { error: { message: "Your account is not authorized to access this model" } },
  },
  { status: 404, reason: "modelNotFound" },
  { status: 429, reason: "rateLimited" },
  { status: 503, reason: "transportError" },
  {
    status: 200,
    reason: "rateLimited",
    body: {
      error: {
        message:
          "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://example.invalid/docs. To monitor your current usage, head to: https://example.invalid/usage",
        code: 429,
        status: "RESOURCE_EXHAUSTED",
      },
    },
    providerMessage:
      "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://example.invalid/docs. To monitor your current usage, head to: https://example.invalid/usage",
  },
  {
    status: 200,
    reason: "rateLimited",
    body: { error: { message: "Service temporarily unavailable", status: "RESOURCE_EXHAUSTED" } },
  },
  {
    status: 200,
    reason: "rateLimited",
    body: {
      error: {
        message:
          "You've reached your usage limit for this model (resets in 15 hours, 45 minutes). Retry with an alternative Gemini model or upgrade your Google AI plan for higher limits.",
      },
    },
  },
  {
    status: 200,
    reason: "rateLimited",
    body: {
      error: {
        message:
          "Service unavailable: This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.",
      },
    },
  },
  {
    status: 200,
    reason: "protocolError",
    body: { error: { message: "The request was invalid." } },
  },
])("classifies Responses HTTP $status", ({ status, reason, body, providerMessage }) =>
  Effect.gen(function* () {
    const binding = yield* bind();
    const error = yield* binding.stream({ selection: binding.selection, messages }).pipe(
      Stream.runDrain,
      Effect.provideService(FetchHttpClient.Fetch, async () =>
        body ? Response.json(body, { status }) : new Response(null, { status }),
      ),
      Effect.flip,
    );
    expect(error).toMatchObject({ reason, status });
    if (providerMessage !== undefined)
      expect(error).toHaveProperty("providerMessage", providerMessage);
  }),
);

it.effect("aborts Responses mid-stream and cancels the HTTP body", () => {
  const caller = new AbortController();
  return Effect.gen(function* () {
    const binding = yield* bind();
    const firstDelta = yield* Deferred.make<void>();
    const cancelled = Promise.withResolvers<void>();
    let fetchSignal: AbortSignal | null | undefined;
    const upstream: typeof fetch = async (_url, init) => {
      fetchSignal = init?.signal;
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(created + text("first")));
          },
          cancel() {
            cancelled.resolve();
          },
        }),
        { headers: sseHeaders },
      );
    };
    const events: SilanModelStreamEvent[] = [];
    const fiber = yield* binding
      .stream({ selection: binding.selection, messages }, caller.signal)
      .pipe(
        Stream.runForEach((event) => {
          events.push(event);
          return event.type === "textDelta" ? Deferred.succeed(firstDelta, undefined) : Effect.void;
        }),
        Effect.provideService(FetchHttpClient.Fetch, upstream),
        Effect.forkChild,
      );
    yield* Deferred.await(firstDelta);
    caller.abort();
    expect(yield* Fiber.join(fiber).pipe(Effect.flip)).toMatchObject({ reason: "aborted" });
    expect(fetchSignal?.aborted).toBe(true);
    yield* Effect.promise(() => cancelled.promise);
    expect(events.map(({ type }) => type)).toEqual(["responseStarted", "textDelta"]);
  });
});

it.effect("streams reasoning summaries and deltas without ever exposing encrypted_content", () =>
  Effect.gen(function* () {
    const binding = yield* bind({ reasoningEffort: "medium" });
    const encrypted = {
      id: "rs-secret",
      type: "reasoning",
      encrypted_content: "TOP_SECRET_CIPHERTEXT",
      summary: [{ type: "summary_text", text: "First step\n\nSecond step" }],
    } as const;
    const fallbackOnly = {
      id: "rs-fallback",
      type: "reasoning",
      encrypted_content: "ANOTHER_SECRET",
      summary: [{ type: "summary_text", text: "Summary from done item" }],
    } as const;
    const contentOnly = {
      id: "rs-content",
      type: "reasoning",
      encrypted_content: "THIRD_SECRET",
      summary: [],
      content: [{ type: "reasoning_text", text: "Raw reasoning text fallback" }],
    } as const;
    const doneEventOnly = {
      id: "rs-done-event",
      type: "reasoning",
      encrypted_content: "FOURTH_SECRET",
      summary: [{ type: "summary_text", text: "From done event" }],
    } as const;
    const fixture =
      created +
      frame("response.reasoning_summary_text.delta", { output_index: 0, delta: "First " }) +
      frame("response.reasoning_summary_text.delta", { output_index: 0, delta: "step" }) +
      frame("response.reasoning_summary_part.added", { output_index: 0, summary_index: 1 }) +
      frame("response.reasoning_summary_text.delta", { output_index: 0, delta: "Second step" }) +
      frame("response.reasoning_summary_text.done", {
        output_index: 0,
        text: "First step\n\nSecond step",
      }) +
      itemEvent("done", 0, encrypted) +
      // An empty keepalive delta must not block the done-item summary fallback.
      frame("response.reasoning_summary_text.delta", { output_index: 1, delta: "" }) +
      itemEvent("done", 1, fallbackOnly) +
      itemEvent("done", 2, contentOnly) +
      frame("response.reasoning_summary_text.done", { output_index: 3, text: "From done event" }) +
      itemEvent("done", 3, doneEventOnly) +
      text("Done.") +
      completed([encrypted, fallbackOnly, contentOnly, doneEventOnly]);
    const events = yield* binding
      .stream({ selection: binding.selection, messages })
      .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, reply(fixture)));
    const reasoningDeltas = events.flatMap((event) =>
      event.type === "reasoningDelta" ? [event.text] : [],
    );
    expect(reasoningDeltas).toEqual([
      "First ",
      "step",
      "\n\nSecond step",
      "\n\nSummary from done item",
      "\n\nRaw reasoning text fallback",
      "\n\nFrom done event",
    ]);
    expect(reasoningDeltas.join("")).not.toContain("TOP_SECRET_CIPHERTEXT");
    expect(reasoningDeltas.join("")).not.toContain("ANOTHER_SECRET");
    expect(reasoningDeltas.join("")).not.toContain("THIRD_SECRET");
    expect(reasoningDeltas.join("")).not.toContain("FOURTH_SECRET");
  }),
);

it.effect("falls back without reasoning.summary on HTTP 400 and caches the endpoint", () =>
  Effect.gen(function* () {
    const binding = yield* bind({
      baseUrl: "https://no-summary.test/v1/",
      reasoningEffort: "low",
    });
    const bodies: Array<Record<string, unknown>> = [];
    const upstream: typeof fetch = async (url, init) => {
      const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(payload);
      const reasoning = payload.reasoning as Record<string, unknown> | undefined;
      if (reasoning?.summary !== undefined) {
        return Response.json(
          { error: { message: "Unsupported parameter: reasoning.summary" } },
          { status: 400 },
        );
      }
      return reply(created + text("ok") + completed())(url, init);
    };
    const first = yield* binding
      .stream({ selection: binding.selection, messages })
      .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
    expect(first.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });
    const second = yield* binding
      .stream({ selection: binding.selection, messages })
      .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
    expect(second.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });
    expect(bodies.map((body) => body.reasoning)).toEqual([
      { effort: "low", summary: "auto" },
      { effort: "low" },
      { effort: "low" },
    ]);
  }),
);

it.effect(
  "honors per-turn model override and explicit reasoningEffort null/level overrides on /responses",
  () =>
    Effect.gen(function* () {
      const binding = yield* bind({
        baseUrl: "https://responses-override.test/v1/",
        model: "gpt-default",
        reasoningEffort: "low",
      });
      expect(binding.reasoningEffort).toBe("low");
      const bodies: Array<Record<string, unknown>> = [];
      const upstream: typeof fetch = async (url, init) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return reply(created + text("ok") + completed())(url, init);
      };

      // 1. Per-turn model + high effort override.
      yield* binding
        .stream({
          selection: { instanceId: binding.selection.instanceId, model: "gpt-custom" },
          messages,
          reasoningEffort: "high",
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));

      // 2. Per-turn reasoningEffort: null explicitly omits reasoning.effort (keeps summary only).
      yield* binding
        .stream({
          selection: binding.selection,
          messages,
          reasoningEffort: null,
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));

      // 3. Omitted reasoningEffort inherits configured default "low".
      yield* binding
        .stream({
          selection: binding.selection,
          messages,
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect(bodies[0]).toMatchObject({
        model: "gpt-custom",
        reasoning: { effort: "high", summary: "auto" },
      });
      expect(bodies[1]).toMatchObject({
        model: "gpt-default",
        reasoning: { summary: "auto" },
      });
      expect(bodies[1]?.reasoning).not.toHaveProperty("effort");
      expect(bodies[2]).toMatchObject({
        model: "gpt-default",
        reasoning: { effort: "low", summary: "auto" },
      });
    }),
);

it.effect(
  "serializes multimodal user images as input_image items and maps vision rejections to visionUnsupported",
  () =>
    Effect.gen(function* () {
      const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
      let sentBody: Record<string, unknown> | undefined;
      const binding = yield* bind({
        baseUrl: "https://vision-responses.test/v1/",
        reasoningEffort: "low",
      });
      const multimodalMessages: ReadonlyArray<SilanModelMessage> = [
        { role: "system", content: "System instructions" },
        {
          role: "user",
          content: "Describe this image.",
          images: [{ url: dataUrl, mimeType: "image/png", name: "photo.png", sizeBytes: 8 }],
        },
      ];
      const okEvents = yield* binding
        .stream({ selection: binding.selection, messages: multimodalMessages })
        .pipe(
          Stream.runCollect,
          Effect.provideService(FetchHttpClient.Fetch, async (url, init) => {
            sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
            return reply(created + text("A cat.") + completed())(url, init);
          }),
        );
      expect(okEvents.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });
      expect(sentBody?.input).toEqual([
        {
          role: "user",
          content: [
            { type: "input_text", text: "Describe this image." },
            { type: "input_image", image_url: dataUrl },
          ],
        },
      ]);

      let calls = 0;
      const failure = yield* binding
        .stream({ selection: binding.selection, messages: multimodalMessages })
        .pipe(
          Stream.runDrain,
          Effect.flip,
          Effect.provideService(FetchHttpClient.Fetch, async () => {
            calls += 1;
            return Response.json(
              {
                error: {
                  message: "Model does not support input_image content parts.",
                },
              },
              { status: 400 },
            );
          }),
        );
      expect(calls).toBe(1);
      expect(failure._tag).toBe("SilanModelError");
      expect(failure.reason).toBe("visionUnsupported");
    }),
);

it.effect("accepts more than four function calls in one round for runtime-level capping", () =>
  Effect.gen(function* () {
    const binding = yield* bind();
    const items = Array.from({ length: 5 }, (_, index) => ({
      id: `item-${index}`,
      call_id: `call-${index}`,
      type: "function_call",
      name: "readNote",
      arguments: JSON.stringify({ objectId: `note-${index}` }),
    }));
    const fixture =
      created +
      items.map((item, index) => itemEvent("done", index, item)).join("") +
      completed(items);
    const events = yield* binding
      .stream({ selection: binding.selection, messages, tools })
      .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, reply(fixture)));
    const completedCalls = events.filter((event) => event.type === "toolCallCompleted");
    expect(completedCalls).toHaveLength(5);
    expect(events.at(-1)).toMatchObject({ type: "completed", finishReason: "tool_calls" });
  }),
);

it.effect(
  "derives per-tool argument byte limits from tool schemas while keeping 2048B for other tools",
  () =>
    Effect.gen(function* () {
      const longMarkdown = "季度深度工作与复盘执行方案。".repeat(150);
      const noteTools: ReadonlyArray<SilanModelToolDefinition> = [
        {
          name: "appendToNote",
          description: "Append Markdown to a note.",
          parameters: {
            type: "object",
            properties: {
              objectId: { type: "string" },
              expectedRevision: { type: "integer", minimum: 1 },
              markdown: { type: "string", minLength: 1, maxLength: 16_384 },
            },
            required: ["objectId", "expectedRevision"],
          },
        },
        {
          name: "readNote",
          description: "Read a note.",
          parameters: {
            type: "object",
            properties: { objectId: { type: "string" } },
            required: ["objectId"],
          },
        },
      ];
      const binding = yield* bind();
      const longCall = call(
        "appendToNote",
        JSON.stringify({ objectId: "note-1", expectedRevision: 1, markdown: longMarkdown }),
      );
      const okEvents = yield* binding
        .stream({ selection: binding.selection, messages, tools: noteTools })
        .pipe(
          Stream.runCollect,
          Effect.provideService(
            FetchHttpClient.Fetch,
            reply(created + itemEvent("done", 0, longCall) + completed([longCall])),
          ),
        );
      expect(okEvents).toContainEqual({
        type: "toolCallCompleted",
        index: 0,
        toolCallId: longCall.call_id,
        toolName: "appendToNote",
        arguments: { objectId: "note-1", expectedRevision: 1, markdown: longMarkdown },
      });

      const bigSmallCall = call("readNote", JSON.stringify({ objectId: "x".repeat(2_100) }));
      const smallError = yield* binding
        .stream({ selection: binding.selection, messages, tools: noteTools })
        .pipe(
          Stream.runDrain,
          Effect.provideService(
            FetchHttpClient.Fetch,
            reply(created + itemEvent("done", 0, bigSmallCall) + completed([bigSmallCall])),
          ),
          Effect.flip,
        );
      expect(smallError).toMatchObject({ reason: "invalidToolCallArguments", toolIndex: 0 });
    }),
);

it.effect(
  "falls back from minimal reasoning effort on /responses when rejected with 400 and caches the fallback",
  () =>
    Effect.gen(function* () {
      const sentEfforts: Array<unknown> = [];
      const upstream: typeof globalThis.fetch = async (url, init) => {
        const body = JSON.parse(String(init?.body)) as {
          reasoning?: { effort?: unknown; summary?: unknown };
        };
        sentEfforts.push(body.reasoning?.effort);
        if (body.reasoning?.effort === "minimal") {
          return Response.json(
            { error: { message: "Unsupported value: 'minimal' for reasoning.effort." } },
            { status: 400 },
          );
        }
        return reply(created + text('{"anchors":[]}') + completed())(url, init);
      };
      const binding = yield* bind({
        baseUrl: "https://minimal-responses-fallback.test/v1/",
        model: "gpt-no-minimal-responses",
        reasoningEffort: "low",
      });
      const minimalReq = {
        selection: binding.selection,
        messages,
        reasoningEffort: "minimal" as const,
      };
      const first = yield* binding
        .stream(minimalReq)
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(first.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });
      const second = yield* binding
        .stream(minimalReq)
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(second.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });
      expect(sentEfforts).toEqual(["minimal", "low", "low"]);
    }),
);

it.effect(
  "falls back to omitting reasoning completely on /responses when both minimal and low return 400",
  () =>
    Effect.gen(function* () {
      const sentReasoning: Array<unknown> = [];
      const upstream: typeof globalThis.fetch = async (url, init) => {
        const body = JSON.parse(String(init?.body)) as {
          reasoning?: { effort?: unknown; summary?: unknown };
        };
        sentReasoning.push(body.reasoning);
        if (body.reasoning !== undefined) {
          return Response.json(
            {
              error: {
                message: "Unsupported parameter: 'reasoning' is not supported with this model.",
              },
            },
            { status: 400 },
          );
        }
        return reply(created + text("ok") + completed())(url, init);
      };
      const binding = yield* bind({
        baseUrl: "https://non-reasoning-responses-fallback.test/v1/",
        model: "gpt-4.1",
        reasoningEffort: "low",
      });
      const minimalReq = {
        selection: binding.selection,
        messages,
        reasoningEffort: "minimal" as const,
      };
      const first = yield* binding
        .stream(minimalReq)
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(first.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });

      const second = yield* binding
        .stream(minimalReq)
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(second.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });

      // First call tries minimal -> low (with/without summary) -> undefined; second call uses cached omission directly.
      expect(sentReasoning.at(-2)).toBeUndefined();
      expect(sentReasoning.at(-1)).toBeUndefined();
      expect(sentReasoning.slice(0, -1).some((r) => r !== undefined)).toBe(true);
    }),
);

it.effect(
  "keeps leading system messages in instructions and emits mid-conversation system messages in-place as developer items",
  () =>
    Effect.gen(function* () {
      const sentBodies: Array<{
        instructions?: string;
        input?: ReadonlyArray<Record<string, unknown>>;
      }> = [];
      const upstream: typeof globalThis.fetch = async (url, init) => {
        sentBodies.push(JSON.parse(String(init?.body)));
        return reply(created + text("OK") + completed())(url, init);
      };
      const binding = yield* bind({ reasoningEffort: "low" });
      const baseHistory: ReadonlyArray<SilanModelMessage> = [
        { role: "system", content: "STABLE-PROMPT" },
        { role: "system", content: '{"workingDefaults":[{"artifact":"reply"}]}' },
        { role: "user", content: "Turn 1" },
        { role: "assistant", content: "Reply 1" },
      ];

      yield* binding
        .stream({
          selection: binding.selection,
          messages: [
            ...baseHistory,
            { role: "system", content: '{"nowSurface":{"localTimeOfDay":"09:30"}}' },
            { role: "user", content: "Turn 2" },
          ],
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));

      yield* binding
        .stream({
          selection: binding.selection,
          messages: [
            ...baseHistory,
            { role: "system", content: '{"nowSurface":{"localTimeOfDay":"09:35"}}' },
            { role: "user", content: "Turn 2 edited" },
            { role: "system", content: '{"compactedToolResults":[{"id":"r1"}]}' },
          ],
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect(sentBodies[0]?.instructions).toBe(
        'STABLE-PROMPT\n\n{"workingDefaults":[{"artifact":"reply"}]}',
      );
      expect(sentBodies[0]?.input).toEqual([
        { role: "user", content: "Turn 1" },
        { role: "assistant", content: "Reply 1" },
        { role: "developer", content: '{"nowSurface":{"localTimeOfDay":"09:30"}}' },
        { role: "user", content: "Turn 2" },
      ]);
      expect(sentBodies[1]?.instructions).toBe(sentBodies[0]?.instructions);
      expect(JSON.stringify(sentBodies[1]?.input?.slice(0, 2))).toBe(
        JSON.stringify(sentBodies[0]?.input?.slice(0, 2)),
      );
      expect(sentBodies[1]?.input?.slice(2)).toEqual([
        { role: "developer", content: '{"nowSurface":{"localTimeOfDay":"09:35"}}' },
        { role: "user", content: "Turn 2 edited" },
        { role: "developer", content: '{"compactedToolResults":[{"id":"r1"}]}' },
      ]);
    }),
);

it.effect(
  "retries transient 524/502 gateway responses before SSE headers and completes cleanly",
  () =>
    Effect.gen(function* () {
      const binding = yield* bind();
      let calls = 0;
      const upstream: typeof fetch = async () => {
        calls += 1;
        if (calls === 1) return new Response("Origin timeout", { status: 524 });
        if (calls === 2) return new Response("Bad gateway", { status: 502 });
        return new Response(created + text("Recovered reply") + completed([]), {
          headers: sseHeaders,
        });
      };

      const events = yield* binding
        .stream({ selection: binding.selection, messages })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect(calls).toBe(3);
      expect(Array.from(events)).toMatchObject([
        { type: "responseStarted" },
        { type: "textDelta", text: "Recovered reply" },
        { type: "completed", finishReason: "stop" },
      ]);
    }),
);
