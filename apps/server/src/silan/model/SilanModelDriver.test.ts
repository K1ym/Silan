import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../../serverSettings.ts";
import { SilanModelDriver, layer } from "./SilanModelDriver.ts";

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
