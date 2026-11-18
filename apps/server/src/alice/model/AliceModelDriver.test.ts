import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../../serverSettings.ts";
import { AliceModelDriver, layer } from "./AliceModelDriver.ts";

const instanceId = ProviderInstanceId.make("alice-test-generator");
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

it.effect(
  "only uses the selected generator and rejects a queued binding after an endpoint change",
  () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const model = yield* AliceModelDriver;
      const binding = yield* model.binding;
      assert.deepEqual(binding.selection, selection);
      assert.equal(binding.contextWindowTokens, 8_192);

      yield* settings.updateSettings({
        textGenerators: { [instanceId]: { ...generator, baseUrl: "http://localhost:2/v1" } },
      });
      const nextBinding = yield* model.binding;
      assert.notEqual(nextBinding.endpointDigest, binding.endpointDigest);
      const request = {
        selection,
        messages: [{ role: "user" as const, content: "Queued message" }],
      };
      const rejected = yield* model
        .stream(request, { binding })
        .pipe(Stream.runCollect, Effect.flip);
      assert.equal(rejected.reason, "unconfigured");

      yield* settings.updateSettings({
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "cli-model",
        },
      });
      assert.equal((yield* model.binding.pipe(Effect.flip)).reason, "unconfigured");
    }).pipe(
      Effect.provide(
        layer.pipe(
          Layer.provideMerge(settingsLayer),
          Layer.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer)),
        ),
      ),
    ),
);
