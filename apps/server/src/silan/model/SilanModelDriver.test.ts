import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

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
    { contextWindowTokens: 200_000, source: "catalog" },
  );

  // Manifest catalog resolves Claude profiles, aliases, and [1m]/[200k] context options.
  assert.deepEqual(resolveSilanModelWindow("claude-opus-5-5", undefined, manifestCatalog), {
    contextWindowTokens: 1_000_000,
    source: "catalog",
  });
  assert.deepEqual(resolveSilanModelWindow("claude-sonnet-4-6", undefined, manifestCatalog), {
    contextWindowTokens: 200_000,
    source: "catalog",
  });
  assert.deepEqual(resolveSilanModelWindow("claude-sonnet-4-6[1m]", undefined, manifestCatalog), {
    contextWindowTokens: 1_000_000,
    source: "catalog",
  });
  assert.deepEqual(resolveSilanModelWindow("claude-opus-4-6[200k]", undefined, manifestCatalog), {
    contextWindowTokens: 200_000,
    source: "catalog",
  });
  assert.deepEqual(resolveSilanModelWindow("claude-haiku-4-5", undefined, manifestCatalog), {
    contextWindowTokens: 200_000,
    source: "catalog",
  });
  assert.deepEqual(
    resolveSilanModelWindow("custom-flat-model", undefined, { "custom-flat-model": 77_000 }),
    { contextWindowTokens: 77_000, source: "catalog" },
  );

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
