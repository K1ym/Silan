import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { SilanModelSettingsWrite } from "@t3tools/contracts";
import type {
  SilanModelMessage,
  SilanModelToolDefinition,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../../serverSettings.ts";
import * as SilanModelDriver from "./SilanModelDriver.ts";

const FAKE_ANTHROPIC_KEY = ["sk", "ant", "api03", "fixture-secret-key"].join("-");

const defaultSettings = {
  protocol: "anthropicMessages",
  baseUrl: "https://api.anthropic.com",
  model: "claude-sonnet-4-5",
  apiKey: FAKE_ANTHROPIC_KEY,
} satisfies SilanModelSettingsWrite;

const bind = (overrides: Partial<SilanModelSettingsWrite> = {}) =>
  SilanModelDriver.SilanModelDriver.pipe(
    Effect.flatMap((driver) => driver.binding),
    Effect.provide(
      SilanModelDriver.layer.pipe(
        Layer.provide(
          ServerSettings.layerTest({
            silanModel: { ...defaultSettings, ...overrides, apiKey: FAKE_ANTHROPIC_KEY },
          }),
        ),
        Layer.provide([NodeServices.layer, NodeCrypto.layer]),
      ),
    ),
  );

const sseHeaders = { "content-type": "text/event-stream; charset=utf-8" };

const sseEvent = (event: string, data: object) =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

const sseResponse = (body: string) => new Response(body, { headers: sseHeaders });

const tools = [
  {
    name: "read_file",
    description: "Read a file",
    parameters: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
  },
  {
    name: "search_notes",
    description: "Search notes",
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
  },
] as const satisfies ReadonlyArray<SilanModelToolDefinition>;

function countCacheBreakpoints(body: Record<string, unknown>): number {
  let count = 0;
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value === "object" && value !== null) {
      const record = value as Record<string, unknown>;
      if (record.cache_control !== undefined) count += 1;
      for (const child of Object.values(record)) visit(child);
    }
  };
  visit(body);
  return count;
}

it.effect(
  "normalizes baseUrl, sends Anthropic headers, places cache_control breakpoints, and merges same-role turns",
  () =>
    Effect.gen(function* () {
      const captured: Array<{
        url: string;
        headers: Headers;
        body: Record<string, unknown>;
      }> = [];
      const upstream: typeof fetch = async (url, init) => {
        captured.push({
          url: String(url),
          headers: new Headers(init?.headers),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        });
        return sseResponse(
          sseEvent("message_start", {
            type: "message_start",
            message: {
              id: "msg_01",
              type: "message",
              role: "assistant",
              model: "claude-sonnet-4-5-20250929",
              usage: {
                input_tokens: 1_000,
                cache_creation_input_tokens: 500,
                cache_read_input_tokens: 2_000,
                output_tokens: 1,
              },
            },
          }) +
            sseEvent("content_block_start", {
              type: "content_block_start",
              index: 0,
              content_block: { type: "text", text: "" },
            }) +
            sseEvent("content_block_delta", {
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: "Hello from Claude" },
            }) +
            sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }) +
            sseEvent("message_delta", {
              type: "message_delta",
              delta: { stop_reason: "end_turn" },
              usage: { output_tokens: 200 },
            }) +
            sseEvent("message_stop", { type: "message_stop" }),
        );
      };

      const messages: ReadonlyArray<SilanModelMessage> = [
        { role: "system", content: "Core stable prompt" },
        { role: "system", content: "Space profile context" },
        { role: "user", content: "First question" },
        { role: "user", content: "Additional context" },
        { role: "assistant", content: "First answer" },
        { role: "assistant", content: "Follow-up clarification" },
        { role: "system", content: "Turn-local time and reminders" },
        {
          role: "user",
          content: "Check these images",
          images: [
            {
              url: "data:image/png;base64,iVBORw0KGgo=",
              mimeType: "image/png",
            },
            {
              url: "https://example.com/chart.webp",
              mimeType: "image/webp",
            },
          ],
        },
      ];

      // Test both bare host and /v1 baseUrl normalization.
      for (const baseUrl of ["https://api.anthropic.com", "https://api.anthropic.com/v1/"]) {
        const binding = yield* bind({ baseUrl });
        const events = yield* binding
          .stream({
            selection: binding.selection,
            messages,
            temperature: 0.2,
          })
          .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));

        expect(events).toEqual([
          {
            type: "responseStarted",
            responseId: "msg_01",
            model: "claude-sonnet-4-5-20250929",
          },
          { type: "textDelta", text: "Hello from Claude" },
          {
            type: "completed",
            finishReason: "stop",
            usage: {
              inputTokens: 3_500,
              outputTokens: 200,
              totalTokens: 3_700,
              cachedInputTokens: 2_000,
              // uncached 1500 @ $3/M ($0.0045) + cached 2000 @ $0.3/M ($0.0006) + output 200 @ $15/M ($0.003) = $0.0081
              costUsd: 0.0081,
            },
          },
        ]);
      }

      expect(captured).toHaveLength(2);
      for (const call of captured) {
        expect(call.url).toBe("https://api.anthropic.com/v1/messages");
        expect(call.headers.get("x-api-key")).toBe(FAKE_ANTHROPIC_KEY);
        expect(call.headers.get("anthropic-version")).toBe("2023-06-01");
        expect(call.headers.get("authorization")).toBeNull();
        expect(call.headers.get("anthropic-beta")).toBeNull();

        expect(call.body.temperature).toBe(0.2);
        expect(call.body.system).toEqual([
          { type: "text", text: "Core stable prompt" },
          {
            type: "text",
            text: "Space profile context",
            cache_control: { type: "ephemeral" },
          },
        ]);

        const wireMessages = call.body.messages as ReadonlyArray<{
          readonly role: string;
          readonly content: ReadonlyArray<Record<string, unknown>>;
        }>;
        // Strict alternation: user -> assistant -> user (merged consecutive turns).
        expect(wireMessages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
        expect(wireMessages[0]?.content).toEqual([
          { type: "text", text: "First question" },
          { type: "text", text: "Additional context" },
        ]);
        expect(wireMessages[1]?.content).toEqual([
          { type: "text", text: "First answer" },
          {
            type: "text",
            text: "Follow-up clarification",
            cache_control: { type: "ephemeral" },
          },
        ]);
        expect(wireMessages[2]?.content).toEqual([
          {
            type: "text",
            text: "<system_context>\nTurn-local time and reminders\n</system_context>",
          },
          { type: "text", text: "Check these images" },
          {
            type: "image",
            source: {
              type: "base64",
              media_type: "image/png",
              data: "iVBORw0KGgo=",
            },
          },
          {
            type: "image",
            source: {
              type: "url",
              url: "https://example.com/chart.webp",
            },
            cache_control: { type: "ephemeral" },
          },
        ]);
        expect(countCacheBreakpoints(call.body)).toBeLessThanOrEqual(4);
      }
    }),
);

it.effect(
  "streams thinking, signature, redacted_thinking, and parallel tool_use and replays them in protocol order",
  () =>
    Effect.gen(function* () {
      const sentRequests: Array<{ headers: Headers; body: Record<string, unknown> }> = [];
      let round = 0;
      const upstream: typeof fetch = async (_url, init) => {
        round += 1;
        sentRequests.push({
          headers: new Headers(init?.headers),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        });
        if (round === 1) {
          return sseResponse(
            sseEvent("message_start", {
              type: "message_start",
              message: {
                id: "msg_round1",
                model: "claude-sonnet-4-5",
                usage: {
                  input_tokens: 400,
                  cache_creation_input_tokens: 0,
                  cache_read_input_tokens: 0,
                  output_tokens: 1,
                },
              },
            }) +
              sseEvent("ping", { type: "ping" }) +
              sseEvent("content_block_start", {
                type: "content_block_start",
                index: 0,
                content_block: { type: "thinking", thinking: "" },
              }) +
              sseEvent("content_block_delta", {
                type: "content_block_delta",
                index: 0,
                delta: { type: "thinking_delta", thinking: "Step 1: " },
              }) +
              sseEvent("content_block_delta", {
                type: "content_block_delta",
                index: 0,
                delta: { type: "thinking_delta", thinking: "inspect files." },
              }) +
              sseEvent("content_block_delta", {
                type: "content_block_delta",
                index: 0,
                delta: { type: "signature_delta", signature: "sig-part-1" },
              }) +
              sseEvent("content_block_delta", {
                type: "content_block_delta",
                index: 0,
                delta: { type: "signature_delta", signature: "-part-2" },
              }) +
              sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }) +
              sseEvent("content_block_start", {
                type: "content_block_start",
                index: 1,
                content_block: { type: "redacted_thinking", data: "opaque-redacted-blob" },
              }) +
              sseEvent("content_block_stop", { type: "content_block_stop", index: 1 }) +
              sseEvent("content_block_start", {
                type: "content_block_start",
                index: 2,
                content_block: { type: "text", text: "" },
              }) +
              sseEvent("content_block_delta", {
                type: "content_block_delta",
                index: 2,
                delta: { type: "text_delta", text: "Let me check both." },
              }) +
              sseEvent("content_block_stop", { type: "content_block_stop", index: 2 }) +
              sseEvent("content_block_start", {
                type: "content_block_start",
                index: 3,
                content_block: { type: "tool_use", id: "toolu_1", name: "read_file", input: {} },
              }) +
              sseEvent("content_block_delta", {
                type: "content_block_delta",
                index: 3,
                delta: { type: "input_json_delta", partial_json: '{"path":' },
              }) +
              sseEvent("content_block_delta", {
                type: "content_block_delta",
                index: 3,
                delta: { type: "input_json_delta", partial_json: '"README.md"}' },
              }) +
              sseEvent("content_block_stop", { type: "content_block_stop", index: 3 }) +
              sseEvent("content_block_start", {
                type: "content_block_start",
                index: 4,
                content_block: {
                  type: "tool_use",
                  id: "toolu_2",
                  name: "search_notes",
                  input: {},
                },
              }) +
              sseEvent("content_block_delta", {
                type: "content_block_delta",
                index: 4,
                delta: { type: "input_json_delta", partial_json: '{"query":"design"}' },
              }) +
              sseEvent("content_block_stop", { type: "content_block_stop", index: 4 }) +
              sseEvent("message_delta", {
                type: "message_delta",
                delta: { stop_reason: "tool_use" },
                usage: { output_tokens: 95 },
              }) +
              sseEvent("message_stop", { type: "message_stop" }),
          );
        }

        return sseResponse(
          sseEvent("message_start", {
            type: "message_start",
            message: {
              id: "msg_round2",
              model: "claude-sonnet-4-5",
              usage: { input_tokens: 100, cache_read_input_tokens: 500, output_tokens: 1 },
            },
          }) +
            sseEvent("content_block_start", {
              type: "content_block_start",
              index: 0,
              content_block: { type: "text", text: "All set." },
            }) +
            sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }) +
            sseEvent("message_delta", {
              type: "message_delta",
              delta: { stop_reason: "end_turn" },
              usage: { output_tokens: 10 },
            }) +
            sseEvent("message_stop", { type: "message_stop" }),
        );
      };

      const binding = yield* bind({ reasoningEffort: "high" });
      // Request maxTokens smaller than high thinking budget (16384): must auto-lift max_tokens > budget_tokens.
      const firstRound = yield* binding
        .stream({
          selection: binding.selection,
          messages: [
            { role: "system", content: "Be concise." },
            { role: "user", content: "Inspect README and notes." },
          ],
          tools,
          temperature: 0.3,
          maxTokens: 2_048,
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));

      // Verify round 1 headers, thinking budget, auto-lifted max_tokens, and omitted temperature.
      expect(sentRequests[0]?.headers.get("anthropic-beta")).toBe(
        "interleaved-thinking-2025-05-14",
      );
      expect(sentRequests[0]?.body.thinking).toEqual({ type: "enabled", budget_tokens: 16_384 });
      expect(sentRequests[0]?.body.max_tokens).toBe(20_480);
      expect(sentRequests[0]?.body.temperature).toBeUndefined();
      expect(sentRequests[0]?.body.tools).toEqual([
        { name: "read_file", description: "Read a file", input_schema: tools[0].parameters },
        { name: "search_notes", description: "Search notes", input_schema: tools[1].parameters },
      ]);

      // Verify streamed reasoningDelta (no redacted_thinking leaked) and completed reasoning + tool calls.
      expect(firstRound.filter((e) => e.type === "reasoningDelta")).toEqual([
        { type: "reasoningDelta", text: "Step 1: " },
        { type: "reasoningDelta", text: "inspect files." },
      ]);
      const toolCalls = firstRound.filter((e) => e.type === "toolCallCompleted");
      expect(toolCalls).toEqual([
        {
          type: "toolCallCompleted",
          index: 3,
          toolCallId: "toolu_1",
          toolName: "read_file",
          arguments: { path: "README.md" },
        },
        {
          type: "toolCallCompleted",
          index: 4,
          toolCallId: "toolu_2",
          toolName: "search_notes",
          arguments: { query: "design" },
        },
      ]);
      const completed1 = firstRound.at(-1);
      expect(completed1).toMatchObject({
        type: "completed",
        finishReason: "tool_calls",
        reasoning: [
          {
            index: 0,
            item: {
              type: "thinking",
              thinking: "Step 1: inspect files.",
              signature: "sig-part-1-part-2",
            },
          },
          {
            index: 1,
            item: {
              type: "redacted_thinking",
              data: "opaque-redacted-blob",
            },
          },
        ],
      });
      if (completed1?.type !== "completed" || !completed1.reasoning) {
        throw new Error("Expected completed event with reasoning items");
      }

      // Round 2: replay assistant message with reasoning + text + toolCalls, plus two parallel tool results.
      const secondRound = yield* binding
        .stream({
          selection: binding.selection,
          messages: [
            { role: "system", content: "Be concise." },
            { role: "user", content: "Inspect README and notes." },
            {
              role: "assistant",
              content: "Let me check both.",
              reasoning: completed1.reasoning,
              toolCalls: toolCalls.map(({ type: _t, ...call }) => call),
            },
            { role: "tool", toolCallId: "toolu_1", content: "# README" },
            { role: "tool", toolCallId: "toolu_2", content: "Note: design doc" },
          ],
          tools,
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect(secondRound.at(-1)).toMatchObject({ type: "completed", finishReason: "stop" });
      const round2Messages = sentRequests[1]?.body.messages as ReadonlyArray<{
        readonly role: string;
        readonly content: ReadonlyArray<Record<string, unknown>>;
      }>;
      expect(round2Messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
      // Assistant message MUST place thinking & redacted_thinking strictly BEFORE text & tool_use,
      // and NEVER place cache_control on thinking blocks.
      expect(round2Messages[1]?.content).toEqual([
        {
          type: "thinking",
          thinking: "Step 1: inspect files.",
          signature: "sig-part-1-part-2",
        },
        {
          type: "redacted_thinking",
          data: "opaque-redacted-blob",
        },
        {
          type: "text",
          text: "Let me check both.",
        },
        {
          type: "tool_use",
          id: "toolu_1",
          name: "read_file",
          input: { path: "README.md" },
        },
        {
          type: "tool_use",
          id: "toolu_2",
          name: "search_notes",
          input: { query: "design" },
          cache_control: { type: "ephemeral" },
        },
      ]);
      // Parallel tool results merged into ONE user message.
      expect(round2Messages[2]?.content).toEqual([
        {
          type: "tool_result",
          tool_use_id: "toolu_1",
          content: "# README",
        },
        {
          type: "tool_result",
          tool_use_id: "toolu_2",
          content: "Note: design doc",
          cache_control: { type: "ephemeral" },
        },
      ]);
      expect(countCacheBreakpoints(sentRequests[1]!.body)).toBeLessThanOrEqual(4);
    }),
);

it.effect(
  "maps stop_reason max_tokens to finishReason length without failing partial tool JSON",
  () =>
    Effect.gen(function* () {
      const upstream: typeof fetch = async () =>
        sseResponse(
          sseEvent("message_start", {
            type: "message_start",
            message: {
              id: "msg_trunc",
              model: "claude-sonnet-4-5",
              usage: { input_tokens: 100, output_tokens: 1 },
            },
          }) +
            sseEvent("content_block_start", {
              type: "content_block_start",
              index: 0,
              content_block: { type: "text", text: "Partial answer" },
            }) +
            sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }) +
            sseEvent("content_block_start", {
              type: "content_block_start",
              index: 1,
              content_block: {
                type: "tool_use",
                id: "toolu_partial",
                name: "read_file",
                input: {},
              },
            }) +
            sseEvent("content_block_delta", {
              type: "content_block_delta",
              index: 1,
              delta: { type: "input_json_delta", partial_json: '{"path":"trunc' },
            }) +
            sseEvent("message_delta", {
              type: "message_delta",
              delta: { stop_reason: "max_tokens" },
              usage: { output_tokens: 4_096 },
            }) +
            sseEvent("message_stop", { type: "message_stop" }),
        );

      const binding = yield* bind({ reasoningEffort: "none" });
      const events = yield* binding
        .stream({
          selection: binding.selection,
          messages: [{ role: "user", content: "Write a long answer" }],
          tools,
          maxTokens: 4_096,
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect(events.some((e) => e.type === "toolCallCompleted")).toBe(false);
      expect(events.at(-1)).toMatchObject({
        type: "completed",
        finishReason: "length",
        usage: { inputTokens: 100, outputTokens: 4_096, totalTokens: 4_196 },
      });
    }),
);

it.effect(
  "retries without thinking on 400 for unknown models, caches omission, and leaves unknown costUsd undefined",
  () =>
    Effect.gen(function* () {
      const sentBodies: Array<Record<string, unknown>> = [];
      const upstream: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentBodies.push(body);
        if (body.thinking !== undefined) {
          return Response.json(
            {
              type: "error",
              error: {
                type: "invalid_request_error",
                message: "thinking is not supported for this custom model",
              },
            },
            { status: 400 },
          );
        }
        return sseResponse(
          sseEvent("message_start", {
            type: "message_start",
            message: {
              id: "msg_custom",
              model: "custom-anthropic-compat-model",
              usage: { input_tokens: 50, output_tokens: 1 },
            },
          }) +
            sseEvent("content_block_start", {
              type: "content_block_start",
              index: 0,
              content_block: { type: "text", text: "ok" },
            }) +
            sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }) +
            sseEvent("message_delta", {
              type: "message_delta",
              delta: { stop_reason: "end_turn" },
              usage: { output_tokens: 12 },
            }) +
            sseEvent("message_stop", { type: "message_stop" }),
        );
      };

      const binding = yield* bind({
        baseUrl: "https://anthropic-thinking-fallback.test/v1",
        model: "custom-anthropic-compat-model",
        reasoningEffort: "medium",
      });
      const req = {
        selection: binding.selection,
        messages: [{ role: "user" as const, content: "Hi" }],
        maxTokens: 1_024,
      };

      const first = yield* binding
        .stream(req)
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      const second = yield* binding
        .stream(req)
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));

      // Attempt 1 sent thinking -> 400 -> Attempt 2 omitted thinking -> succeeded.
      // Second call immediately omitted thinking because unsupported model was cached.
      expect(sentBodies).toHaveLength(3);
      expect(sentBodies[0]?.thinking).toEqual({ type: "enabled", budget_tokens: 8_192 });
      expect(sentBodies[1]?.thinking).toBeUndefined();
      expect(sentBodies[2]?.thinking).toBeUndefined();
      expect(first.at(-1)).toEqual({
        type: "completed",
        finishReason: "stop",
        usage: { inputTokens: 50, outputTokens: 12, totalTokens: 62 },
      });
      expect(second.at(-1)).toEqual({
        type: "completed",
        finishReason: "stop",
        usage: { inputTokens: 50, outputTokens: 12, totalTokens: 62 },
      });
    }),
);

it.effect(
  "auto-routes api.anthropic.com with legacy chatCompletions protocol and redacts keys on auth errors",
  () =>
    Effect.gen(function* () {
      const seenUrls: string[] = [];
      const upstream: typeof fetch = async (url, init) => {
        seenUrls.push(String(url));
        const headers = new Headers(init?.headers);
        if (headers.get("x-api-key") !== FAKE_ANTHROPIC_KEY) {
          return Response.json(
            {
              type: "error",
              error: {
                type: "authentication_error",
                message: `Invalid key ${FAKE_ANTHROPIC_KEY}`,
              },
            },
            { status: 401 },
          );
        }
        return Response.json(
          {
            type: "error",
            error: {
              type: "authentication_error",
              message: `Rejected key ${FAKE_ANTHROPIC_KEY}`,
            },
          },
          { status: 401 },
        );
      };

      const binding = yield* bind({
        protocol: "chatCompletions",
        baseUrl: "https://api.anthropic.com/v1",
        model: "claude-haiku-4-5",
      });
      const error = yield* binding
        .stream({
          selection: binding.selection,
          messages: [{ role: "user", content: "Ping" }],
        })
        .pipe(
          Stream.runCollect,
          Effect.provideService(FetchHttpClient.Fetch, upstream),
          Effect.flip,
        );

      expect(seenUrls).toEqual(["https://api.anthropic.com/v1/messages"]);
      expect(error.reason).toBe("authenticationFailed");
      expect(error.providerMessage).toBe("Rejected key [redacted]");
    }),
);

it.effect("maps overloaded 529, SSE rate_limit_error, and premature EOF cleanly", () =>
  Effect.gen(function* () {
    const binding = yield* bind({ reasoningEffort: "none" });
    const req = {
      selection: binding.selection,
      messages: [{ role: "user" as const, content: "Hi" }],
    };

    const overloaded = yield* binding.stream(req).pipe(
      Stream.runCollect,
      Effect.provideService(FetchHttpClient.Fetch, async () =>
        Response.json(
          { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
          { status: 529 },
        ),
      ),
      Effect.flip,
    );
    expect(overloaded.reason).toBe("rateLimited");

    const sseRateLimited = yield* binding.stream(req).pipe(
      Stream.runCollect,
      Effect.provideService(FetchHttpClient.Fetch, async () =>
        sseResponse(
          sseEvent("message_start", {
            type: "message_start",
            message: { id: "msg_err", model: "claude-sonnet-4-5" },
          }) +
            sseEvent("error", {
              type: "error",
              error: { type: "rate_limit_error", message: "Too many requests" },
            }),
        ),
      ),
      Effect.flip,
    );
    expect(sseRateLimited.reason).toBe("rateLimited");

    const eof = yield* binding.stream(req).pipe(
      Stream.runCollect,
      Effect.provideService(FetchHttpClient.Fetch, async () =>
        sseResponse(
          sseEvent("message_start", {
            type: "message_start",
            message: { id: "msg_eof", model: "claude-sonnet-4-5" },
          }),
        ),
      ),
      Effect.flip,
    );
    expect(eof.reason).toBe("prematureEof");
  }),
);
