import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, SILAN_MODEL_CATALOG } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import bundledManifest from "../../provider/model-manifest.json" with { type: "json" };
import * as ServerSettings from "../../serverSettings.ts";
import { SILAN_DEFAULT_WINDOW } from "../context/SilanContext.ts";
import {
  SilanModelDriver,
  layer,
  resolveSilanModelWindow,
  type SilanModelWindowCatalog,
} from "./SilanModelDriver.ts";

const instanceId = ProviderInstanceId.make("silan-test-generator");
const selection = { instanceId, model: "test-model" };
const generator = {
  kind: "openaiCompatible",
  enabled: true,
  apiKey: "",
  baseUrl: "http://localhost:1/v1",
  modelContextWindows: { [selection.model]: 8_192, other: 4_096 },
} as const;
const settingsLayer = ServerSettings.layerTest({
  textGenerationModelSelection: selection,
  textGenerators: { [instanceId]: generator },
});

it.effect("uses the explicit Chat Completions selection only when Silan settings are unset", () =>
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const model = yield* SilanModelDriver;
    const legacy = yield* model.binding;
    assert.deepEqual(legacy.selection, selection);
    assert.equal(legacy.contextWindowTokens, 8_192);
    assert.equal(legacy.resolveContextWindow?.("other").contextWindowTokens, 4_096);
    assert.equal(legacy.resolveContextWindow?.("gpt-5.4").contextWindowTokens, 400_000);

    yield* settings.updateSettings({
      silanModel: {
        protocol: "responses",
        baseUrl: "https://fixture.test/v1",
        model: "silan-model-id",
        contextWindowTokens: 64_000,
        maxOutputTokens: 4096,
        firstOutputTimeoutSeconds: 240,
      },
      textGenerationModelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "cli-model",
      },
    });
    const own = yield* model.binding;
    assert.equal(own.selection.model, "silan-model-id");
    assert.equal(own.contextWindowTokens, 64_000);
    assert.equal(own.maxOutputTokens, 4096);
    assert.equal(own.firstOutputTimeoutMs, 240_000);
    // Per-turn model switch must not inherit the default model's explicit context window.
    assert.equal(own.resolveContextWindow?.("silan-model-id").contextWindowTokens, 64_000);
    assert.equal(own.resolveContextWindow?.("gemini-2.5-pro").contextWindowTokens, 1_000_000);
    assert.equal(own.resolveContextWindow?.("qwen-max").contextWindowTokens, 32_000);
    assert.equal(
      own.resolveContextWindow?.("custom-unlisted-model").contextWindowTokens,
      SILAN_DEFAULT_WINDOW,
    );

    yield* settings.updateSettings({
      silanModel: {
        protocol: "responses",
        baseUrl: "https://fixture.test/v1",
        model: "gpt-5.4",
      },
    });
    const inferredDefault = yield* model.binding;
    assert.equal(inferredDefault.contextWindowTokens, 400_000);

    yield* settings.updateSettings({ silanModel: null });
    assert.equal((yield* model.binding.pipe(Effect.flip)).reason, "unconfigured");
  }).pipe(
    Effect.provide(
      layer.pipe(
        Layer.provideMerge(settingsLayer),
        Layer.provide([NodeServices.layer, NodeCrypto.layer]),
      ),
    ),
  ),
);

it("resolves model windows by priority: explicit config -> catalog -> prefix table -> 128k default", () => {
  const manifestCatalog = bundledManifest as unknown as SilanModelWindowCatalog;

  // Explicit per-model map wins over default contextWindowTokens, catalog, and prefixes.
  assert.deepEqual(
    resolveSilanModelWindow(
      "gpt-5.4",
      {
        defaultModel: "gpt-5.4",
        contextWindowTokens: 96_000,
        maxOutputTokens: 8_192,
        modelContextWindows: { "gpt-5.4": 50_000 },
      },
      manifestCatalog,
    ),
    { contextWindowTokens: 50_000, maxOutputTokens: 8_192, source: "explicit" },
  );

  // Explicit default contextWindowTokens applies only to the default model, not per-turn overrides.
  assert.deepEqual(
    resolveSilanModelWindow("my-default", {
      defaultModel: "my-default",
      contextWindowTokens: 32_000,
    }),
    { contextWindowTokens: 32_000, source: "explicit" },
  );
  assert.deepEqual(
    resolveSilanModelWindow("claude-sonnet-4-6", {
      defaultModel: "my-default",
      contextWindowTokens: 32_000,
    }),
    { contextWindowTokens: 200_000, maxOutputTokens: 64_000, source: "catalog" },
  );

  // Manifest catalog resolves Claude profiles, aliases, and [1m]/[200k] context options.
  assert.deepEqual(resolveSilanModelWindow("claude-opus-5-5", undefined, manifestCatalog), {
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 64_000,
    source: "catalog",
  });
  assert.deepEqual(resolveSilanModelWindow("claude-sonnet-4-6", undefined, manifestCatalog), {
    contextWindowTokens: 200_000,
    maxOutputTokens: 64_000,
    source: "catalog",
  });
  assert.deepEqual(resolveSilanModelWindow("claude-sonnet-4-6[1m]", undefined, manifestCatalog), {
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 64_000,
    source: "catalog",
  });
  assert.deepEqual(resolveSilanModelWindow("claude-opus-4-6[200k]", undefined, manifestCatalog), {
    contextWindowTokens: 200_000,
    maxOutputTokens: 64_000,
    source: "catalog",
  });
  assert.deepEqual(resolveSilanModelWindow("claude-haiku-4-5", undefined, manifestCatalog), {
    contextWindowTokens: 200_000,
    maxOutputTokens: 64_000,
    source: "catalog",
  });
  assert.deepEqual(
    resolveSilanModelWindow("custom-flat-model", undefined, { "custom-flat-model": 77_000 }),
    { contextWindowTokens: 77_000, source: "catalog" },
  );

  // Machine-readable official model catalog exposes version/date metadata and supplies context + max output.
  assert.match(SILAN_MODEL_CATALOG.version, /^\d+\.\d+\.\d+$/);
  assert.match(SILAN_MODEL_CATALOG.updatedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(resolveSilanModelWindow("claude-sonnet-4-5"), {
    contextWindowTokens: 200_000,
    maxOutputTokens: 64_000,
    source: "catalog",
  });
  assert.deepEqual(resolveSilanModelWindow("gpt-5.4"), {
    contextWindowTokens: 400_000,
    maxOutputTokens: 128_000,
    source: "catalog",
  });
  assert.deepEqual(resolveSilanModelWindow("gemini-2.5-pro"), {
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 65_536,
    source: "catalog",
  });
  assert.deepEqual(resolveSilanModelWindow("deepseek-reasoner"), {
    contextWindowTokens: 128_000,
    maxOutputTokens: 64_000,
    source: "catalog",
  });

  // Mainstream prefix table and provider-namespaced slugs.
  const prefixCases: ReadonlyArray<readonly [string, number]> = [
    ["gpt-5", 400_000],
    ["openai/gpt-5.4-mini", 400_000],
    ["gpt-6.1-sol", 400_000],
    ["gpt-4.1-mini", 1_000_000],
    ["gpt-4o-2024-11-20", 128_000],
    ["gpt-4-32k", 32_768],
    ["gpt-4", 8_192],
    ["o3-mini", 200_000],
    ["o1-mini", 128_000],
    ["anthropic/claude-sonnet-4-5", 200_000],
    ["openrouter/anthropic/claude-sonnet-4-6[1m]", 1_000_000],
    ["google/gemini-2.5-pro", 1_000_000],
    ["gemini-3.8-flash-high", 1_000_000],
    ["gemini-1.5-pro", 2_000_000],
    ["deepseek/deepseek-v2", 64_000],
    ["deepseek-r1", 128_000],
    ["deepseek-chat", 128_000],
    ["qwen-max", 32_000],
    ["qwen3-coder", 128_000],
    ["qwen2.5-72b-instruct", 128_000],
    ["qwen-long", 1_000_000],
  ];
  for (const [modelName, expectedTokens] of prefixCases) {
    assert.equal(
      resolveSilanModelWindow(modelName).contextWindowTokens,
      expectedTokens,
      `expected ${modelName} -> ${expectedTokens}`,
    );
  }

  // Unknown models and prefix boundary misses fall back to 128k.
  assert.deepEqual(resolveSilanModelWindow("local-finetuned-model"), {
    contextWindowTokens: SILAN_DEFAULT_WINDOW,
    source: "default",
  });
  assert.deepEqual(resolveSilanModelWindow("gpt-4000-custom"), {
    contextWindowTokens: SILAN_DEFAULT_WINDOW,
    source: "default",
  });
});

it.effect(
  "computes fallback costUsd from catalog pricing when upstream omits cost, preserving explicit cost and leaving unknown models unpriced",
  () =>
    Effect.gen(function* () {
      const sse = (frames: ReadonlyArray<string>) =>
        new Response(frames.join(""), {
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        });
      const upstream: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { readonly model: string };
        const usage =
          body.model === "gpt-4o"
            ? {
                prompt_tokens: 1_000,
                completion_tokens: 500,
                total_tokens: 1_500,
                prompt_tokens_details: { cached_tokens: 400 },
              }
            : body.model === "gpt-4.1"
              ? {
                  prompt_tokens: 1_000,
                  completion_tokens: 500,
                  total_tokens: 1_500,
                  cost: 0.42,
                }
              : {
                  prompt_tokens: 1_000,
                  completion_tokens: 500,
                  total_tokens: 1_500,
                };
        return sse([
          `data: ${JSON.stringify({ id: "c1", model: body.model, choices: [{ index: 0, delta: { content: "ok" }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ id: "c1", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage })}\n\n`,
          "data: [DONE]\n\n",
        ]);
      };

      const binding = yield* SilanModelDriver.pipe(
        Effect.flatMap((driver) => driver.binding),
        Effect.provide(
          layer.pipe(
            Layer.provide(
              ServerSettings.layerTest({
                silanModel: {
                  protocol: "chatCompletions",
                  baseUrl: "https://api.openai.com/v1",
                  model: "gpt-4o",
                  apiKey: ["sk", "proj", "fixture-cost-key"].join("-"),
                },
              }),
            ),
            Layer.provide([NodeServices.layer, NodeCrypto.layer]),
          ),
        ),
      );

      // 1. Direct OpenAI omits cost -> computed from catalog:
      // uncached 600 @ $2.5/M ($0.0015) + cached 400 @ $1.25/M ($0.0005) + output 500 @ $10/M ($0.005) = $0.007
      const openaiEvents = yield* binding
        .stream({
          selection: { instanceId: binding.selection.instanceId, model: "gpt-4o" },
          messages: [{ role: "user", content: "hi" }],
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      const openaiCompleted = openaiEvents.at(-1);
      assert.equal(openaiCompleted?.type, "completed");
      if (openaiCompleted?.type === "completed") {
        assert.equal(openaiCompleted.usage?.costUsd, 0.007);
      }

      // 2. Gateway reports explicit cost -> preserved verbatim.
      const gatewayEvents = yield* binding
        .stream({
          selection: { instanceId: binding.selection.instanceId, model: "gpt-4.1" },
          messages: [{ role: "user", content: "hi" }],
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      const gatewayCompleted = gatewayEvents.at(-1);
      if (gatewayCompleted?.type === "completed") {
        assert.equal(gatewayCompleted.usage?.costUsd, 0.42);
      }

      // 3. Unknown custom model -> costUsd remains undefined.
      const unknownEvents = yield* binding
        .stream({
          selection: { instanceId: binding.selection.instanceId, model: "my-custom-finetune" },
          messages: [{ role: "user", content: "hi" }],
        })
        .pipe(Stream.runCollect, Effect.provideService(FetchHttpClient.Fetch, upstream));
      const unknownCompleted = unknownEvents.at(-1);
      if (unknownCompleted?.type === "completed") {
        assert.equal(unknownCompleted.usage?.costUsd, undefined);
      }
    }),
);
