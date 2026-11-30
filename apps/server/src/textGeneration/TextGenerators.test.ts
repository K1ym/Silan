import { it } from "@effect/vitest";
import {
  type ManagedPolicySummary,
  ProviderDriverKind,
  ProviderInstanceId,
  type TextGeneratorConfig,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect, vi } from "vite-plus/test";

import * as ServerSettings from "../serverSettings.ts";
import { SECRET_REDACTED } from "../settingsSecrets.ts";
import * as TextGenerators from "./TextGenerators.ts";

const ID = ProviderInstanceId.make("router");

const layer = (generator: Partial<TextGeneratorConfig>, policy?: ManagedPolicySummary) =>
  Layer.effect(TextGenerators.TextGenerators, TextGenerators.make).pipe(
    Layer.provideMerge(
      ServerSettings.layerTest(
        {
          textGenerators: {
            [ID]: { kind: "openaiCompatible", baseUrl: "https://api.test/v1", ...generator },
          },
        },
        policy,
      ),
    ),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
  );

const request = {
  operation: "generateThreadTitle",
  cwd: "/unused",
  prompt: "Name this thread.",
  outputSchema: Schema.Struct({ title: Schema.String }),
  modelSelection: { instanceId: ID, model: "some/model" },
} as const;

it.effect.each([
  {
    kind: "openaiCompatible",
    path: "/v1/chat/completions",
    auth: ["authorization", "Bearer secret"],
    reply: { choices: [{ finish_reason: "stop", message: { content: '{"title":"Fix login"}' } }] },
  },
  {
    kind: "anthropic",
    path: "/v1/messages",
    auth: ["x-api-key", "secret"],
    reply: { stop_reason: "end_turn", content: [{ type: "text", text: '{"title":"Fix login"}' }] },
  },
] as const)("$kind generates structured text with its API's request shape", (api) =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async (url, init) => {
      expect(new URL(String(url)).pathname).toBe(api.path);
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get(api.auth[0])).toBe(api.auth[1]);
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("some/model");
      expect(body.messages).toEqual([{ role: "user", content: "Name this thread." }]);
      return Response.json(api.reply);
    });
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ kind: api.kind, apiKey: "secret" })),
    );
    const run = yield* generators.runner(ID);
    expect(run).toBeDefined();
    const result = yield* run!(request).pipe(
      Effect.provideService(FetchHttpClient.Fetch, upstream),
    );
    expect(result).toEqual({ title: "Fix login" });
    expect(yield* generators.runner(ProviderInstanceId.make("codex"))).toBeUndefined();

    upstream.mockResolvedValueOnce(
      Response.json({ error: { message: "Incorrect API key provided" } }, { status: 401 }),
    );
    const failure = yield* Effect.flip(
      run!(request).pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
    );
    expect(failure.detail).toMatch(/rejected the API key: Incorrect API key provided$/);
  }),
);

it.effect("a turned-off text generator fails instead of calling its API", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>();
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ enabled: false, label: "OpenRouter" })),
    );
    const run = yield* generators.runner(ID);
    const failure = yield* Effect.flip(
      run!(request).pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
    );
    expect(failure.detail).toBe("OpenRouter is off. Turn it on in Settings → Coding providers.");
    expect(upstream).not.toHaveBeenCalled();
  }),
);

it.effect("lists models once per config, following Anthropic pagination, until refreshed", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async (url) => {
      const parsed = new URL(String(url));
      expect(parsed.pathname).toBe("/v1/models");
      return parsed.searchParams.get("after_id") === "claude-b"
        ? Response.json({ data: [{ id: "claude-a" }], has_more: false })
        : Response.json({
            data: [{ id: "claude-b", display_name: "Claude B" }],
            has_more: true,
            last_id: "claude-b",
          });
    });
    const program = Effect.gen(function* () {
      const generators = yield* TextGenerators.TextGenerators;
      const settings = yield* ServerSettings.ServerSettingsService;
      const list = (refresh?: boolean) =>
        generators
          .listModels({ id: ID, ...(refresh ? { refresh } : {}) })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect((yield* list()).models).toEqual([
        { id: "claude-a", name: "claude-a" },
        { id: "claude-b", name: "Claude B" },
      ]);
      yield* list();
      expect(upstream).toHaveBeenCalledTimes(2);

      yield* list(true);
      expect(upstream).toHaveBeenCalledTimes(4);

      yield* settings.updateSettings({
        textGenerators: {
          [ID]: {
            kind: "anthropic",
            baseUrl: "https://api.test/v1",
            apiKey: "rotated",
            enabled: true,
          },
        },
      });
      yield* list();
      expect(upstream).toHaveBeenCalledTimes(6);
    });
    yield* program.pipe(Effect.provide(layer({ kind: "anthropic", apiKey: "secret" })));
  }),
);

it.effect("checks unsaved settings, keeping the saved key behind a redaction marker", () =>
  Effect.gen(function* () {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const upstream = vi.fn<typeof fetch>(async (url, init) => {
      seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
      return String(url).endsWith("/chat/completions")
        ? Response.json({
            model: JSON.parse(String(init?.body)).model,
            choices: [{ finish_reason: "stop", message: { content: "OK" } }],
          })
        : Response.json({ data: [{ id: "model-a" }] });
    });
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ apiKey: "saved-key" })),
    );
    const list = (id: string, config: Partial<TextGeneratorConfig>) =>
      generators
        .listModels({
          id: ProviderInstanceId.make(id),
          config: {
            kind: "openaiCompatible",
            baseUrl: "https://new.test/v1",
            apiKey: "",
            enabled: true,
            ...config,
          },
        })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

    expect((yield* list("draft", { apiKey: "typed-key" })).models).toEqual([
      { id: "model-a", name: "model-a" },
    ]);
    yield* list(ID, { apiKey: SECRET_REDACTED, baseUrl: "https://api.test/v1" });
    // The saved key goes only to the endpoint it was saved for.
    yield* list(ID, { apiKey: SECRET_REDACTED });
    expect(seen).toEqual([
      { url: "https://new.test/v1/models", auth: "Bearer typed-key" },
      { url: "https://api.test/v1/models", auth: "Bearer saved-key" },
      { url: "https://new.test/v1/models", auth: null },
    ]);

    // Listing alone proves nothing about the key on some APIs; a test asks the model itself.
    const tested = yield* generators
      .listModels({ id: ID, test: true, model: "chosen/model" })
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    expect(tested.testedModel).toBe("chosen/model");
    expect(seen.at(-1)).toEqual({
      url: "https://api.test/v1/chat/completions",
      auth: "Bearer saved-key",
    });

    // An allow-list names agent drivers only, so no unsaved config may reach an API either.
    const managed = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(
        layer(
          { apiKey: "saved-key" },
          {
            organization: "Example Corp",
            lockedSettings: [],
            limits: {
              providers: {
                allowedDrivers: [ProviderDriverKind.make("codex")],
                lockedInstanceFields: {},
              },
            },
          },
        ),
      ),
    );
    const requestsBefore = seen.length;
    const refused = yield* managed
      .listModels({
        id: ProviderInstanceId.make("draft"),
        config: {
          kind: "openaiCompatible",
          baseUrl: "https://new.test/v1",
          apiKey: "k",
          enabled: true,
        },
        test: true,
      })
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream), Effect.flip);
    expect(refused.detail).toContain("policy");
    expect(seen).toHaveLength(requestsBefore);
  }),
);

it.effect(
  "lists Silan models without probing by default, reuses saved key only for matching baseUrl, and probes over the chosen protocol when testModel is set",
  () =>
    Effect.gen(function* () {
      const seen: Array<{ url: string; auth: string | null }> = [];
      const sse = (frames: ReadonlyArray<string>) =>
        new Response(frames.join(""), {
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        });
      const upstream = vi.fn<typeof fetch>(async (url, init) => {
        const target = String(url);
        seen.push({ url: target, auth: new Headers(init?.headers).get("authorization") });
        if (target.endsWith("/models")) {
          return Response.json({
            data: [{ id: "gemini-4-hydrogen", name: "Gemini 4" }, { id: "gpt-5.4" }],
          });
        }
        if (target.endsWith("/chat/completions")) {
          return sse([
            `data: ${JSON.stringify({ id: "c1", model: "gemini-4-hydrogen", choices: [{ index: 0, delta: { content: "OK" }, finish_reason: null }] })}\n\n`,
            `data: ${JSON.stringify({ id: "c1", model: "gemini-4-hydrogen", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
            "data: [DONE]\n\n",
          ]);
        }
        if (target.endsWith("/responses")) {
          return sse([
            `event: response.created\ndata: ${JSON.stringify({ type: "response.created", response: { id: "r1", model: "gpt-5.4" } })}\n\n`,
            `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "OK" })}\n\n`,
            `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { id: "r1", model: "gpt-5.4", status: "completed", output: [] } })}\n\n`,
          ]);
        }
        return new Response("not found", { status: 404 });
      });

      const silanLayer = Layer.effect(TextGenerators.TextGenerators, TextGenerators.make).pipe(
        Layer.provideMerge(
          ServerSettings.layerTest({
            silanModel: {
              protocol: "chatCompletions",
              baseUrl: "https://silan.test/v1/",
              apiKey: "saved-silan-key",
              model: "gemini-4-hydrogen",
              models: ["gemini-4-hydrogen", "gpt-5.4"],
            },
          }),
        ),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
      );

      const generators = yield* TextGenerators.TextGenerators.pipe(Effect.provide(silanLayer));

      // 1. Default omits testModel -> only GET /models; saved key reused for matching normalized baseUrl.
      const listed = yield* generators
        .listSilanModels({
          protocol: "chatCompletions",
          baseUrl: "https://silan.test/v1",
        })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(listed).toEqual({
        models: [
          { id: "gemini-4-hydrogen", name: "Gemini 4" },
          { id: "gpt-5.4", name: "gpt-5.4" },
        ],
      });
      expect(seen).toEqual([
        { url: "https://silan.test/v1/models", auth: "Bearer saved-silan-key" },
      ]);

      // 2. Changed baseUrl with redacted or omitted key must NEVER receive saved-silan-key.
      yield* generators
        .listSilanModels({
          protocol: "chatCompletions",
          baseUrl: "https://other-host.test/v1",
          apiKey: SECRET_REDACTED,
        })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(seen.at(-1)).toEqual({ url: "https://other-host.test/v1/models", auth: null });

      // 3. Explicit testModel probes via chatCompletions when protocol is chatCompletions.
      const chatTested = yield* generators
        .listSilanModels({
          protocol: "chatCompletions",
          baseUrl: "https://silan.test/v1",
          testModel: "gemini-4-hydrogen",
        })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(chatTested.testedModel).toBe("gemini-4-hydrogen");
      expect(seen.slice(-2)).toEqual([
        { url: "https://silan.test/v1/models", auth: "Bearer saved-silan-key" },
        { url: "https://silan.test/v1/chat/completions", auth: "Bearer saved-silan-key" },
      ]);

      // 4. Explicit testModel probes via responses when protocol is responses, using typed key.
      const respTested = yield* generators
        .listSilanModels({
          protocol: "responses",
          baseUrl: "https://other-host.test/v1",
          apiKey: "typed-silan-key",
          testModel: "gpt-5.4",
        })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(respTested.testedModel).toBe("gpt-5.4");
      expect(seen.slice(-2)).toEqual([
        { url: "https://other-host.test/v1/models", auth: "Bearer typed-silan-key" },
        { url: "https://other-host.test/v1/responses", auth: "Bearer typed-silan-key" },
      ]);
    }),
);
