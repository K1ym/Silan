import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProviderInstanceId, SecretProviderId, type TextGeneratorConfig } from "@t3tools/contracts";
import type {
  SilanModelRequest,
  SilanModelStreamEvent,
  SilanModelToolDefinition,
} from "@t3tools/contracts/silan/protocol";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import * as ServerSettings from "../../serverSettings.ts";
import * as TestClock from "effect/testing/TestClock";
import * as SilanModelDriver from "./SilanModelDriver.ts";

const instanceId = ProviderInstanceId.make("fixture");
const config = {
  kind: "openaiCompatible",
  baseUrl: "https://fixture.test/v1/",
  apiKey: "fixture-key",
  enabled: true,
} satisfies TextGeneratorConfig;
const request = {
  selection: { instanceId, model: "fixture-model" },
  messages: [{ role: "user", content: "Hello" }],
} satisfies SilanModelRequest;

const driver = (generator: TextGeneratorConfig | null = config) =>
  SilanModelDriver.SilanModelDriver.pipe(
    Effect.flatMap((service) => service.binding),
    Effect.provide(
      SilanModelDriver.layer.pipe(
        Layer.provide(
          ServerSettings.layerTest({
            textGenerationModelSelection: request.selection,
            textGenerators: {
              [ProviderInstanceId.make("other")]: { ...config, baseUrl: "https://other.test" },
              ...(generator === null ? {} : { [instanceId]: generator }),
            },
          }),
        ),
        Layer.provide([NodeServices.layer, NodeCrypto.layer]),
      ),
    ),
  );

const encoder = new TextEncoder();
const frame = (data: unknown) => `data: ${JSON.stringify(data)}\r\n\r\n`;
const chunk = (delta: object, finishReason: string | null = null) =>
  frame({
    id: "response-1",
    model: "fixture-model",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  });
const done = "data: [DONE]\r\n\r\n";
const response = (body: ReadableStream<Uint8Array>) =>
  new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
const reply =
  (data: string): typeof fetch =>
  async () =>
    response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(data));
          controller.close();
        },
      }),
    );

it.effect.each([
  [],
  [{ index: 0, delta: {}, finish_reason: null }],
  [{ index: 0, delta: { content: "" }, finish_reason: null }],
])("streams split UTF-8 text before the finish frame and reads trailing usage with %j", (choices) =>
  Effect.gen(function* () {
    const first = encoder.encode(chunk({ content: "你🙂" }));
    const chinese = first.indexOf(0xe4);
    const emoji = first.indexOf(0xf0);
    const body = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    const upstream: typeof fetch = async (url, init) => {
      expect(String(url)).toBe("https://fixture.test/v1/chat/completions");
      expect(init?.method).toBe("POST");
      expect(init?.redirect).toBe("error");
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer fixture-key");
      expect(headers.get("accept")).toBe("text/event-stream");
      expect(JSON.parse(String(init?.body))).toEqual({
        model: request.selection.model,
        messages: request.messages,
        stream: true,
        stream_options: { include_usage: true },
        temperature: 0,
        max_tokens: 32,
      });

      return response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(first.slice(0, chinese + 1));
            controller.enqueue(first.slice(chinese + 1, emoji + 2));
            controller.enqueue(first.slice(emoji + 2));
            body.resolve(controller);
          },
        }),
      );
    };

    const service = yield* driver();
    const events = yield* service.stream({ ...request, temperature: 0, maxTokens: 32 }).pipe(
      Stream.tap((event) =>
        event.type === "textDelta" && event.text === "你🙂"
          ? Effect.promise(() => body.promise).pipe(
              Effect.tap((controller) =>
                Effect.sync(() => {
                  controller.enqueue(encoder.encode(chunk({ content: "好" })));
                  controller.enqueue(encoder.encode(chunk({}, "stop")));
                  controller.enqueue(
                    encoder.encode(
                      frame({
                        choices,
                        usage: {
                          prompt_tokens: 5,
                          completion_tokens: 2,
                          total_tokens: 7,
                          prompt_tokens_details: { cached_tokens: 3 },
                          completion_tokens_details: { reasoning_tokens: 4 },
                          cost: 0.013,
                        },
                      }) + done,
                    ),
                  );
                  controller.close();
                }),
              ),
            )
          : Effect.void,
      ),
      Stream.runCollect,
      Effect.provideService(FetchHttpClient.Fetch, upstream),
    );
    expect(events).toEqual([
      { type: "responseStarted", responseId: "response-1", model: "fixture-model" },
      { type: "textDelta", text: "你🙂" },
      { type: "textDelta", text: "好" },
      {
        type: "completed",
        finishReason: "stop",
        usage: {
          inputTokens: 5,
          outputTokens: 2,
          totalTokens: 7,
          cachedInputTokens: 3,
          reasoningTokens: 4,
          costUsd: 0.013,
        },
      },
    ]);
  }),
);

it.effect.each([undefined, "", null])(
  "correlates interleaved tool calls with continuation identity %j",
  (identity) =>
    Effect.gen(function* () {
      const extraContent = { google: { thought_signature: "opaque==", vendorField: [1, null] } };
      const upstream = reply(
        chunk({
          tool_calls: [
            {
              index: 1,
              id: "call-b",
              type: "function",
              function: { name: "read", arguments: '{"id":' },
            },
            {
              index: 0,
              id: "call-a",
              type: "function",
              function: { name: "search", arguments: '{"q":' },
            },
          ],
        }) +
          chunk({
            tool_calls: [
              {
                index: 1,
                id: identity,
                function: { name: identity, arguments: "7}" },
                extra_content: extraContent,
              },
            ],
          }) +
          chunk({
            tool_calls: [
              { index: 0, id: identity, function: { name: identity, arguments: '"猫"}' } },
            ],
          }) +
          chunk({}, "tool_calls") +
          frame({
            choices: [],
            usage: {
              prompt_tokens: 5,
              completion_tokens: 6,
              total_tokens: 11,
              prompt_tokens_details: null,
              completion_tokens_details: { reasoning_tokens: 3 },
            },
          }) +
          done,
      );
      const service = yield* driver();
      const events = yield* service
        .stream(request)
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(events.slice(1)).toEqual([
        {
          type: "toolCallDelta",
          index: 1,
          toolCallId: "call-b",
          toolName: "read",
          argumentsDelta: '{"id":',
        },
        {
          type: "toolCallDelta",
          index: 0,
          toolCallId: "call-a",
          toolName: "search",
          argumentsDelta: '{"q":',
        },
        {
          type: "toolCallDelta",
          index: 1,
          toolCallId: "call-b",
          toolName: "read",
          argumentsDelta: "7}",
        },
        {
          type: "toolCallDelta",
          index: 0,
          toolCallId: "call-a",
          toolName: "search",
          argumentsDelta: '"猫"}',
        },
        {
          type: "toolCallCompleted",
          index: 0,
          toolCallId: "call-a",
          toolName: "search",
          arguments: { q: "猫" },
        },
        {
          type: "toolCallCompleted",
          index: 1,
          toolCallId: "call-b",
          toolName: "read",
          arguments: { id: 7 },
          extraContent,
        },
        {
          type: "completed",
          finishReason: "tool_calls",
          usage: { inputTokens: 5, outputTokens: 6, totalTokens: 11, reasoningTokens: 3 },
        },
      ]);
    }),
);

it.effect.each([
  { name: "truncated at DONE", arguments: '{"q":', suffix: done },
  { name: "truncated at EOF", arguments: '{"q":', suffix: "" },
  {
    name: "truncated at the output limit",
    arguments: '{"q":',
    suffix: chunk({ content: "Partial answer" }, "length") + done,
    lengthLimited: true,
  },
  { name: "array", arguments: "[]", suffix: chunk({}, "tool_calls") + done },
  {
    name: "malformed after a valid prefix",
    arguments: "{}!",
    suffix: chunk({}, "tool_calls") + done,
  },
])("does not publish tool calls with $name arguments", (test) =>
  Effect.gen(function* () {
    const upstream = reply(
      chunk({
        tool_calls: [
          { index: 0, id: "valid", function: { name: "search", arguments: "{}" } },
          {
            index: 1,
            id: "invalid",
            function: { name: "search", arguments: test.arguments.slice(0, 2) },
          },
        ],
      }) +
        chunk({ tool_calls: [{ index: 1, function: { arguments: test.arguments.slice(2) } }] }) +
        test.suffix,
    );
    const service = yield* driver();
    const events: SilanModelStreamEvent[] = [];
    const outcome = yield* service.stream(request).pipe(
      Stream.runForEach((event) => Effect.sync(() => events.push(event))),
      Effect.provideService(FetchHttpClient.Fetch, upstream),
      Effect.result,
    );
    expect(events.some(({ type }) => type === "toolCallCompleted")).toBe(false);
    if (test.lengthLimited) {
      expect(outcome._tag).toBe("Success");
      expect(events.slice(-2)).toEqual([
        { type: "textDelta", text: "Partial answer" },
        { type: "completed", finishReason: "length" },
      ]);
    } else {
      expect(outcome).toMatchObject({
        _tag: "Failure",
        failure: { reason: "invalidToolCallArguments", toolIndex: 1 },
      });
      expect(events.some(({ type }) => type === "completed")).toBe(false);
    }
  }),
);

it.effect.each([
  { name: "clean EOF after finish reason", suffix: chunk({}, "stop"), reason: undefined },
  { name: "premature EOF", suffix: "", reason: "prematureEof" },
  { name: "DONE without a finish reason", suffix: done, reason: "protocolError" },
  { name: "invalid frame", suffix: "data: {bad json}\n\n", reason: "protocolError" },
])("handles $name", ({ suffix, reason }) =>
  Effect.gen(function* () {
    const service = yield* driver();
    const result = yield* service
      .stream(request)
      .pipe(
        Stream.runCollect,
        Effect.provideService(FetchHttpClient.Fetch, reply(chunk({ content: "Hello" }) + suffix)),
        Effect.result,
      );
    if (reason !== undefined) {
      expect(result).toMatchObject({ _tag: "Failure", failure: { reason } });
    } else {
      expect(result).toMatchObject({ _tag: "Success" });
      if (result._tag === "Success") {
        expect(result.success.at(-1)).toEqual({ type: "completed", finishReason: "stop" });
      }
    }
  }),
);

it.effect.each([
  {
    status: 401,
    reason: "authenticationFailed",
    body: { error: { message: "Invalid API key fixture-key" } },
    providerMessage: "Invalid API key [redacted]",
  },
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
  {
    status: 200,
    reason: "protocolError",
    body: { error: { message: "This model's maximum context length was exceeded." } },
  },
])("classifies HTTP $status", ({ status, reason, body, providerMessage }) =>
  Effect.gen(function* () {
    const service = yield* driver();
    const error = yield* service.stream(request).pipe(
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

it.effect("surfaces a body disconnect after a delta as a transport failure", () =>
  Effect.gen(function* () {
    const body = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    const service = yield* driver();
    const events: SilanModelStreamEvent[] = [];
    const upstream: typeof fetch = async () =>
      response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(chunk({ content: "first" })));
            body.resolve(controller);
          },
        }),
      );
    const error = yield* service.stream(request).pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          events.push(event);
          if (event.type === "textDelta") {
            const controller = yield* Effect.promise(() => body.promise);
            controller.error(new Error("connection reset"));
          }
        }),
      ),
      Effect.provideService(FetchHttpClient.Fetch, upstream),
      Effect.flip,
    );
    expect(events.map(({ type }) => type)).toEqual(["responseStarted", "textDelta"]);
    expect(error.reason).toBe("transportError");
  }),
);

it.effect.each(["headers", "first event"] as const)(
  "times a silent %s wait out as modelTimeout",
  (stage) =>
    Effect.gen(function* () {
      const service = yield* driver();
      const upstream: typeof fetch =
        stage === "headers"
          ? async () => new Promise<Response>(() => {})
          : async () => response(new ReadableStream({ start() {} }));
      const fiber = yield* service
        .stream({ ...request, firstOutputTimeoutMs: 60_000 })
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

it.effect("times silence after a metadata-only chunk out as modelTimeout", () =>
  Effect.gen(function* () {
    const service = yield* driver();
    const upstream: typeof fetch = async () =>
      response(
        new ReadableStream({
          start(body) {
            body.enqueue(encoder.encode(chunk({ role: "assistant", content: "" })));
          },
        }),
      );
    const fiber = yield* service
      .stream({ ...request, firstOutputTimeoutMs: 60_000 })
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

it.effect("times a silent gap after the first output out as transportError", () =>
  Effect.gen(function* () {
    const service = yield* driver();
    const upstream: typeof fetch = async () =>
      response(
        new ReadableStream({
          start(body) {
            body.enqueue(encoder.encode(chunk({ content: "hi" })));
          },
        }),
      );
    const fiber = yield* service
      .stream(request)
      .pipe(
        Stream.runDrain,
        Effect.provideService(FetchHttpClient.Fetch, upstream),
        Effect.forkChild,
      );
    yield* TestClock.adjust("3 minutes");
    expect(yield* Fiber.join(fiber).pipe(Effect.flip)).toMatchObject({
      reason: "transportError",
    });
  }),
);

it.effect("resets the post-output idle timeout on keepalive comment bytes", () =>
  Effect.gen(function* () {
    const controller = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    const upstream: typeof fetch = async () =>
      response(
        new ReadableStream({
          start(body) {
            body.enqueue(encoder.encode(chunk({ content: "hi" })));
            controller.resolve(body);
          },
        }),
      );
    const service = yield* driver();
    const fiber = yield* service
      .stream(request)
      .pipe(
        Stream.runCollect,
        Effect.provideService(FetchHttpClient.Fetch, upstream),
        Effect.forkChild,
      );
    const body = yield* Effect.promise(() => controller.promise);
    yield* TestClock.adjust("90 seconds");
    body.enqueue(encoder.encode(": keepalive\r\n\r\n"));
    yield* TestClock.adjust("90 seconds");
    body.enqueue(encoder.encode(": keepalive\r\n\r\n"));
    yield* TestClock.adjust("90 seconds");
    body.enqueue(encoder.encode(chunk({}, "stop") + done));
    body.close();
    const events = yield* Fiber.join(fiber);
    expect(events.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });
  }),
);

it.effect("keeps the configured first-output window before timing out", () =>
  Effect.gen(function* () {
    const service = yield* SilanModelDriver.SilanModelDriver.pipe(
      Effect.flatMap((driver) => driver.binding),
      Effect.provide(
        SilanModelDriver.layer.pipe(
          Layer.provide(
            ServerSettings.layerTest({
              silanModel: {
                protocol: "chatCompletions",
                baseUrl: "https://fixture.test/v1/",
                model: "fixture-model",
                apiKey: "fixture-key",
                firstOutputTimeoutSeconds: 45,
              },
            }),
          ),
          Layer.provide([NodeServices.layer, NodeCrypto.layer]),
        ),
      ),
    );
    expect(service.firstOutputTimeoutMs).toBe(45_000);
    const controller = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    const upstream: typeof fetch = async () =>
      response(
        new ReadableStream({
          start(body) {
            controller.resolve(body);
          },
        }),
      );
    const fiber = yield* service
      .stream(request)
      .pipe(
        Stream.runCollect,
        Effect.provideService(FetchHttpClient.Fetch, upstream),
        Effect.forkChild,
      );
    const body = yield* Effect.promise(() => controller.promise);
    yield* TestClock.adjust("44 seconds");
    body.enqueue(encoder.encode(chunk({ content: "hi" }) + chunk({}, "stop") + done));
    body.close();
    const events = yield* Fiber.join(fiber);
    expect(events.at(-1)).toEqual({ type: "completed", finishReason: "stop" });

    const timedOut = yield* service.stream(request).pipe(
      Stream.runDrain,
      Effect.provideService(FetchHttpClient.Fetch, async () => new Promise<Response>(() => {})),
      Effect.forkChild,
    );
    yield* TestClock.adjust("45 seconds");
    expect(yield* Fiber.join(timedOut).pipe(Effect.flip)).toMatchObject({
      reason: "modelTimeout",
    });
  }),
);

it.effect.each(["caller signal", "fiber interruption"] as const)(
  "cancels the HTTP body on %s after the first delta",
  (mode) => {
    const caller = new AbortController();
    return Effect.gen(function* () {
      const firstDelta = yield* Deferred.make<void>();
      const bodyCancelled = Promise.withResolvers<void>();
      let fetchSignal: AbortSignal | undefined;
      const upstream: typeof fetch = async (_url, init) => {
        fetchSignal = init?.signal ?? undefined;
        return response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(chunk({ content: "first" })));
            },
            cancel() {
              bodyCancelled.resolve();
            },
          }),
        );
      };

      const service = yield* driver();
      const events: SilanModelStreamEvent[] = [];
      const run = service
        .stream(request, mode === "caller signal" ? caller.signal : undefined)
        .pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => events.push(event)).pipe(
              Effect.andThen(
                event.type === "textDelta" ? Deferred.succeed(firstDelta, undefined) : Effect.void,
              ),
            ),
          ),
          Effect.provideService(FetchHttpClient.Fetch, upstream),
        );
      const fiber = yield* Effect.forkChild(run);
      yield* Deferred.await(firstDelta);
      if (mode === "caller signal") {
        caller.abort();
        expect(fetchSignal?.aborted).toBe(true);
        expect(yield* Effect.flip(Fiber.join(fiber))).toMatchObject({ reason: "aborted" });
      } else {
        yield* Fiber.interrupt(fiber);
        const exit = yield* Fiber.await(fiber);
        expect(exit._tag === "Failure" && Cause.hasInterrupts(exit.cause)).toBe(true);
        expect(fetchSignal?.aborted).toBe(true);
      }
      yield* Effect.promise(() => bodyCancelled.promise);
      expect(events.map(({ type }) => type)).toEqual(["responseStarted", "textDelta"]);
    });
  },
);

it.effect.each(["", "   "])(
  "allows keyless endpoints without an authorization header (%j)",
  (apiKey) =>
    Effect.gen(function* () {
      const service = yield* driver({ ...config, apiKey });
      const events = yield* service.stream(request).pipe(
        Stream.runCollect,
        Effect.provideService(FetchHttpClient.Fetch, async (url, init) => {
          expect(new Headers(init?.headers).has("authorization")).toBe(false);
          return reply(chunk({ content: "hello" }) + chunk({}, "stop") + done)(url, init);
        }),
      );
      expect(events.at(-1)).toEqual({ type: "completed", finishReason: "stop" });
    }),
);

it.effect.each([
  { name: "missing instance", config: null },
  { name: "disabled instance", config: { ...config, enabled: false } },
  {
    name: "unresolved secret",
    config: {
      ...config,
      apiKey: { provider: SecretProviderId.make("missing"), reference: "missing" },
    },
  },
])("reports $name without falling back to another generator", (test) =>
  Effect.gen(function* () {
    const error = yield* driver(test.config).pipe(Effect.flip);
    expect(error).toMatchObject({ reason: "unconfigured" });
  }),
);

it.effect("routes legacy anthropic textGenerator fallback to native /v1/messages", () =>
  Effect.gen(function* () {
    const service = yield* driver({ ...config, kind: "anthropic" as const });
    const events = yield* service.stream(request).pipe(
      Stream.runCollect,
      Effect.provideService(FetchHttpClient.Fetch, async (url, init) => {
        expect(String(url)).toBe("https://fixture.test/v1/messages");
        const headers = new Headers(init?.headers);
        expect(headers.get("x-api-key")).toBe(config.apiKey);
        expect(headers.get("anthropic-version")).toBe("2023-06-01");
        expect(headers.get("authorization")).toBeNull();
        return new Response(
          `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "msg_legacy", model: request.selection.model } })}\n\n` +
            `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "ok" } })}\n\n` +
            `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}\n\n` +
            `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" } })}\n\n` +
            `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
          { headers: { "content-type": "text/event-stream; charset=utf-8" } },
        );
      }),
    );
    expect(events.at(-1)).toEqual({ type: "completed", finishReason: "stop" });
  }),
);

it.effect(
  "parses delta reasoning variants without leaking signatures, encrypted blocks, or leading whitespace text",
  () =>
    Effect.gen(function* () {
      const upstream = reply(
        // Leading whitespace in content before structured reasoning must not emit a premature textDelta.
        chunk({ content: "\n  " }) +
          chunk({ reasoning_content: "Step 1. " }) +
          chunk({
            reasoning: "Step 2. ",
            reasoning_details: [{ type: "reasoning.text", text: "Step 2. " }],
          }) +
          chunk({ thinking: "Step 3. " }) +
          chunk({ thought: "Step 4. " }) +
          chunk({
            reasoning_details: [
              { type: "reasoning.summary", summary: "Step 5. " },
              { type: "reasoning.text", text: "Step 6." },
              { type: "reasoning.encrypted", data: "ENCRYPTED_BLOB==" },
            ],
          }) +
          chunk({
            tool_calls: [
              {
                index: 0,
                id: "call-1",
                type: "function",
                function: { name: "findNotes", arguments: "{}" },
                extra_content: { google: { thought_signature: "SECRET_SIG==" } },
              },
            ],
          }) +
          chunk({}, "tool_calls") +
          done,
      );
      const service = yield* driver();
      const events = yield* service
        .stream(request)
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(events.some((event) => event.type === "textDelta")).toBe(false);
      const reasoning = events.flatMap((event) =>
        event.type === "reasoningDelta" ? [event.text] : [],
      );
      expect(reasoning).toEqual([
        "Step 1. ",
        "Step 2. ",
        "Step 3. ",
        "Step 4. ",
        "Step 5. Step 6.",
      ]);
      expect(reasoning.join("")).not.toContain("SECRET_SIG");
      expect(reasoning.join("")).not.toContain("ENCRYPTED_BLOB");
    }),
);

it.effect(
  "splits leading <thought>, <think>, and <thinking> tags across chunks while preserving literal body tags",
  () =>
    Effect.gen(function* () {
      const service = yield* driver();
      const splitThought = reply(
        chunk({ content: "<thou" }) +
          chunk({ content: "ght>Plan " }) +
          chunk({ content: "it</thou" }) +
          chunk({ content: "ght>\nAnswer with <thought>literal</thought>." }) +
          chunk({}, "stop") +
          done,
      );
      const events = yield* service
        .stream(request)
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, splitThought));
      expect(events.filter((e) => e.type === "reasoningDelta" || e.type === "textDelta")).toEqual([
        { type: "reasoningDelta", text: "Plan " },
        { type: "reasoningDelta", text: "it" },
        { type: "textDelta", text: "Answer with <thought>literal</thought>." },
      ]);

      const splitThink = reply(
        chunk({ content: "<think>Check" }) +
          chunk({ content: "</think>\nOK" }) +
          chunk({}, "stop") +
          done,
      );
      const thinkEvents = yield* service
        .stream(request)
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, splitThink));
      expect(
        thinkEvents.filter((e) => e.type === "reasoningDelta" || e.type === "textDelta"),
      ).toEqual([
        { type: "reasoningDelta", text: "Check" },
        { type: "textDelta", text: "OK" },
      ]);

      const splitThinking = reply(
        chunk({ content: "<THINKING>Deep " }) +
          chunk({ content: "check</THINKING>\nReady" }) +
          chunk({}, "stop") +
          done,
      );
      const thinkingEvents = yield* service
        .stream(request)
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, splitThinking));
      expect(
        thinkingEvents.filter((e) => e.type === "reasoningDelta" || e.type === "textDelta"),
      ).toEqual([
        { type: "reasoningDelta", text: "Deep " },
        { type: "reasoningDelta", text: "check" },
        { type: "textDelta", text: "Ready" },
      ]);
    }),
);

it.effect(
  "requests thinking_config for Gemini models and falls back to reasoning_effort on HTTP 400",
  () =>
    Effect.gen(function* () {
      const bindSilan = (baseUrl: string, model: string) =>
        SilanModelDriver.SilanModelDriver.pipe(
          Effect.flatMap((service) => service.binding),
          Effect.provide(
            SilanModelDriver.layer.pipe(
              Layer.provide(
                ServerSettings.layerTest({
                  silanModel: {
                    protocol: "chatCompletions",
                    baseUrl,
                    model,
                    apiKey: "fixture-key",
                    reasoningEffort: "low",
                  },
                }),
              ),
              Layer.provide([NodeServices.layer, NodeCrypto.layer]),
            ),
          ),
        );

      // Official Google Gemini OpenAI-compat uses extra_body.google.thinking_config.
      const googleBodies: Array<Record<string, unknown>> = [];
      const googleBinding = yield* bindSilan(
        "https://generativelanguage.googleapis.com/v1beta/openai/",
        "gemini-4-hydrogen",
      );
      yield* googleBinding
        .stream({ selection: googleBinding.selection, messages: request.messages })
        .pipe(
          Stream.runCollect,
          Effect.provideService(FetchHttpClient.Fetch, async (url, init) => {
            googleBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
            return reply(chunk({ content: "<thought>hi</thought>ok" }) + chunk({}, "stop") + done)(
              url,
              init,
            );
          }),
        );
      expect(googleBodies[0]?.extra_body).toEqual({
        google: { thinking_config: { include_thoughts: true, thinking_level: "low" } },
      });
      expect(googleBodies[0]).not.toHaveProperty("reasoning_effort");

      // Third-party Gemini gateway uses top-level thinking_config without conflicting reasoning_effort,
      // and falls back cleanly on HTTP 400 if the gateway rejects thinking_config.
      const proxyBodies: Array<Record<string, unknown>> = [];
      const proxyBinding = yield* bindSilan("https://strict-proxy.test/v1/", "gemini-4-hydrogen");
      const upstream: typeof fetch = async (url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        proxyBodies.push(body);
        if ("thinking_config" in body) {
          return Response.json(
            { error: { message: "Unknown field: thinking_config" } },
            { status: 400 },
          );
        }
        return reply(chunk({ content: "ok" }) + chunk({}, "stop") + done)(url, init);
      };
      const first = yield* proxyBinding
        .stream({ selection: proxyBinding.selection, messages: request.messages })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(first.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });
      const second = yield* proxyBinding
        .stream({ selection: proxyBinding.selection, messages: request.messages })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(second.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });
      expect(proxyBodies[0]).toMatchObject({
        thinking_config: { include_thoughts: true, thinking_level: "low" },
      });
      expect(proxyBodies[0]).not.toHaveProperty("reasoning_effort");
      expect(proxyBodies[1]).toMatchObject({ reasoning_effort: "low" });
      expect(proxyBodies[1]).not.toHaveProperty("thinking_config");
      expect(proxyBodies[2]).toMatchObject({ reasoning_effort: "low" });
      expect(proxyBodies[2]).not.toHaveProperty("thinking_config");
    }),
);

it.effect(
  "folds only leading system messages and keeps mid-conversation system context in-place without breaking prefix cache or user/assistant alternation",
  () =>
    Effect.gen(function* () {
      const sentBodies: Array<Record<string, unknown>> = [];
      const upstream: typeof fetch = async (url, init) => {
        sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return reply(chunk({ content: "Noted." }) + chunk({}, "stop") + done)(url, init);
      };
      const service = yield* driver();
      const baseHistory = [
        { role: "system" as const, content: "STABLE-PREFIX" },
        { role: "system" as const, content: '{"workingDefaults":[{"artifact":"reply"}]}' },
        { role: "system" as const, content: '{"conversationAnchors":[{"text":"A1"}]}' },
        { role: "user" as const, content: "Turn 1" },
        { role: "assistant" as const, content: "Reply 1" },
      ];

      // Turn A: mid-conversation turn context before text user turn + compacted tool results after user turn
      const eventsA = yield* service
        .stream({
          selection: request.selection,
          messages: [
            ...baseHistory,
            { role: "system", content: '{"nowSurface":{"localTimeOfDay":"09:30"}}' },
            { role: "user", content: "Turn 2" },
            { role: "system", content: '{"compactedToolResults":[{"id":"r1"}]}' },
            {
              role: "assistant",
              content: null,
              toolCalls: [{ index: 0, toolCallId: "c1", toolName: "read", arguments: {} }],
            },
            { role: "tool", toolCallId: "c1", content: "ok" },
            { role: "system", content: '{"extraNote":"after-tool"}' },
          ],
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(eventsA.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });

      // Turn B: different mid-conversation turn context before a multipart (image) user turn
      const eventsB = yield* service
        .stream({
          selection: request.selection,
          messages: [
            ...baseHistory,
            { role: "system", content: '{"nowSurface":{"localTimeOfDay":"09:35"}}' },
            {
              role: "user",
              content: "Look at this",
              images: [{ url: "data:image/png;base64,AA==", mimeType: "image/png" }],
            },
          ],
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(eventsB.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });

      const messagesA = sentBodies[0]?.messages as ReadonlyArray<Record<string, unknown>>;
      const messagesB = sentBodies[1]?.messages as ReadonlyArray<Record<string, unknown>>;

      expect(messagesA).toEqual([
        {
          role: "system",
          content: [
            "STABLE-PREFIX",
            '{"workingDefaults":[{"artifact":"reply"}]}',
            '{"conversationAnchors":[{"text":"A1"}]}',
          ].join("\n\n"),
        },
        { role: "user", content: "Turn 1" },
        { role: "assistant", content: "Reply 1" },
        {
          role: "user",
          content:
            '<system_context>\n{"nowSurface":{"localTimeOfDay":"09:30"}}\n</system_context>\n\nTurn 2\n\n<system_context>\n{"compactedToolResults":[{"id":"r1"}]}\n</system_context>',
        },
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }],
        },
        { role: "tool", tool_call_id: "c1", content: "ok" },
        {
          role: "user",
          content: '<system_context>\n{"extraNote":"after-tool"}\n</system_context>',
        },
      ]);

      expect(messagesB).toEqual([
        messagesA[0],
        messagesA[1],
        messagesA[2],
        {
          role: "user",
          content: [
            {
              type: "text",
              text: '<system_context>\n{"nowSurface":{"localTimeOfDay":"09:35"}}\n</system_context>',
            },
            { type: "text", text: "Look at this" },
            { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
          ],
        },
      ]);

      // Prefix through history tail is byte-identical across turns.
      expect(JSON.stringify(messagesB.slice(0, 3))).toBe(JSON.stringify(messagesA.slice(0, 3)));
    }),
);

it.effect(
  "honors per-turn model override and explicit reasoningEffort null/level overrides over configured defaults",
  () =>
    Effect.gen(function* () {
      const sentBodies: Array<Record<string, unknown>> = [];
      const upstream: typeof fetch = async (url, init) => {
        sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return reply(chunk({ content: "OK" }) + chunk({}, "stop") + done)(url, init);
      };
      const binding = yield* SilanModelDriver.SilanModelDriver.pipe(
        Effect.flatMap((service) => service.binding),
        Effect.provide(
          SilanModelDriver.layer.pipe(
            Layer.provide(
              ServerSettings.layerTest({
                silanModel: {
                  protocol: "chatCompletions",
                  baseUrl: "https://override.test/v1/",
                  apiKey: "fixture-key",
                  model: "gpt-default",
                  reasoningEffort: "low",
                },
              }),
            ),
            Layer.provide([NodeServices.layer, NodeCrypto.layer]),
          ),
        ),
      );
      expect(binding.reasoningEffort).toBe("low");

      // 1. Per-turn model + effort level override.
      yield* binding
        .stream({
          selection: { instanceId: binding.selection.instanceId, model: "gpt-custom" },
          messages: request.messages,
          reasoningEffort: "high",
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));

      // 2. Per-turn reasoningEffort: null explicitly omits reasoning_effort even though default is "low".
      yield* binding
        .stream({
          selection: binding.selection,
          messages: request.messages,
          reasoningEffort: null,
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));

      // 3. Omitted reasoningEffort inherits configured default "low".
      yield* binding
        .stream({
          selection: binding.selection,
          messages: request.messages,
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect(sentBodies[0]).toMatchObject({ model: "gpt-custom", reasoning_effort: "high" });
      expect(sentBodies[1]).toMatchObject({ model: "gpt-default" });
      expect(sentBodies[1]).not.toHaveProperty("reasoning_effort");
      expect(sentBodies[2]).toMatchObject({ model: "gpt-default", reasoning_effort: "low" });
    }),
);

it.effect(
  "serializes multimodal user images as image_url parts and maps vision rejections to visionUnsupported",
  () =>
    Effect.gen(function* () {
      const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
      let sentBody: Record<string, unknown> | undefined;
      const service = yield* driver();
      const multimodalRequest: SilanModelRequest = {
        selection: request.selection,
        messages: [
          {
            role: "user",
            content: "What is in this screenshot?",
            images: [{ url: dataUrl, mimeType: "image/png", name: "screen.png", sizeBytes: 8 }],
          },
        ],
      };
      const okEvents = yield* service.stream(multimodalRequest).pipe(
        Stream.runCollect,
        Effect.provideService(FetchHttpClient.Fetch, async (url, init) => {
          sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return reply(chunk({ content: "A chart." }) + chunk({}, "stop") + done)(url, init);
        }),
      );
      expect(okEvents.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });
      expect(sentBody?.messages).toEqual([
        {
          role: "user",
          content: [
            { type: "text", text: "What is in this screenshot?" },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ]);

      const failure = yield* service.stream(multimodalRequest).pipe(
        Stream.runDrain,
        Effect.flip,
        Effect.provideService(FetchHttpClient.Fetch, async () =>
          Response.json(
            {
              error: {
                message: "Invalid content type. image_url is only supported by certain models.",
              },
            },
            { status: 400 },
          ),
        ),
      );
      expect(failure._tag).toBe("SilanModelError");
      expect(failure.reason).toBe("visionUnsupported");
    }),
);

it.effect("accepts more than four tool calls in one round for runtime-level capping", () =>
  Effect.gen(function* () {
    const upstream = reply(
      chunk({
        tool_calls: Array.from({ length: 5 }, (_, index) => ({
          index,
          id: `call-${index}`,
          type: "function",
          function: { name: "readNote", arguments: JSON.stringify({ objectId: `note-${index}` }) },
        })),
      }) +
        chunk({}, "tool_calls") +
        done,
    );
    const service = yield* driver();
    const events = yield* service
      .stream(request)
      .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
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
      const service = yield* driver();
      const okEvents = yield* service.stream({ ...request, tools: noteTools }).pipe(
        Stream.runCollect,
        Effect.provideService(
          FetchHttpClient.Fetch,
          reply(
            chunk({
              tool_calls: [
                {
                  index: 0,
                  id: "call-long",
                  type: "function",
                  function: {
                    name: "appendToNote",
                    arguments: JSON.stringify({
                      objectId: "note-1",
                      expectedRevision: 1,
                      markdown: longMarkdown,
                    }),
                  },
                },
              ],
            }) +
              chunk({}, "tool_calls") +
              done,
          ),
        ),
      );
      expect(okEvents).toContainEqual({
        type: "toolCallCompleted",
        index: 0,
        toolCallId: "call-long",
        toolName: "appendToNote",
        arguments: { objectId: "note-1", expectedRevision: 1, markdown: longMarkdown },
      });

      const smallError = yield* service.stream({ ...request, tools: noteTools }).pipe(
        Stream.runDrain,
        Effect.provideService(
          FetchHttpClient.Fetch,
          reply(
            chunk({
              tool_calls: [
                {
                  index: 0,
                  id: "call-too-big",
                  type: "function",
                  function: {
                    name: "readNote",
                    arguments: JSON.stringify({ objectId: "x".repeat(2_100) }),
                  },
                },
              ],
            }) +
              chunk({}, "tool_calls") +
              done,
          ),
        ),
        Effect.flip,
      );
      expect(smallError).toMatchObject({ reason: "invalidToolCallArguments", toolIndex: 0 });
    }),
);

it.effect(
  "falls back from minimal reasoning_effort when the endpoint rejects it with 400 and caches the fallback",
  () =>
    Effect.gen(function* () {
      const sentBodies: Array<Record<string, unknown>> = [];
      const upstream: typeof globalThis.fetch = async (url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentBodies.push(body);
        if (body.reasoning_effort === "minimal") {
          return Response.json(
            { error: { message: "Unsupported value: 'minimal' for reasoning_effort." } },
            { status: 400 },
          );
        }
        return reply(chunk({ content: '{"anchors":[]}' }) + chunk({}, "stop") + done)(url, init);
      };
      const binding = yield* SilanModelDriver.SilanModelDriver.pipe(
        Effect.flatMap((service) => service.binding),
        Effect.provide(
          SilanModelDriver.layer.pipe(
            Layer.provide(
              ServerSettings.layerTest({
                silanModel: {
                  protocol: "chatCompletions",
                  baseUrl: "https://minimal-fallback.test/v1/",
                  apiKey: "fixture-key",
                  model: "gpt-no-minimal",
                  reasoningEffort: "low",
                },
              }),
            ),
            Layer.provide([NodeServices.layer, NodeCrypto.layer]),
          ),
        ),
      );
      const minimalReq: SilanModelRequest = {
        selection: binding.selection,
        messages: request.messages,
        reasoningEffort: "minimal",
      };
      const first = yield* binding
        .stream(minimalReq)
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(first.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });
      const second = yield* binding
        .stream(minimalReq)
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(second.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });
      expect(sentBodies.map((body) => body.reasoning_effort)).toEqual(["minimal", "low", "low"]);
    }),
);
