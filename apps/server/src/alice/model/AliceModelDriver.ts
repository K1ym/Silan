import { ProviderInstanceId, textGeneratorForSelection } from "@t3tools/contracts";
import {
  AliceModelError,
  type AliceModelRequest,
  type AliceModelSelection,
  type AliceModelStreamEvent,
} from "@t3tools/contracts/alice/protocol";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as SecretResolverLayer from "../../secrets/SecretResolver.ts";
import { requireSettingsSecret } from "../../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { SECRET_REDACTED } from "../../settingsSecrets.ts";
import { ALICE_FIRST_OUTPUT_TIMEOUT_MS } from "./OpenAIStream.ts";
import * as OpenAICompatibleDriver from "./OpenAICompatibleDriver.ts";
import * as OpenAIResponsesDriver from "./OpenAIResponsesDriver.ts";

export interface AliceModelBinding {
  readonly selection: AliceModelSelection;
  readonly contextWindowTokens?: number;
  readonly maxOutputTokens?: number;
  readonly firstOutputTimeoutMs?: number;
  readonly stream: (
    request: AliceModelRequest,
    signal?: AbortSignal,
  ) => Stream.Stream<AliceModelStreamEvent, AliceModelError>;
}

export class AliceModelDriver extends Context.Service<
  AliceModelDriver,
  { readonly binding: Effect.Effect<AliceModelBinding, AliceModelError> }
>()("t3/alice/model/AliceModelDriver") {}

const aliceInstanceId = ProviderInstanceId.make("alice-model");

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const http = yield* HttpClient.HttpClient;

  const binding = Effect.fn("AliceModelDriver.bind")(function* () {
    const unconfigured = new AliceModelError({ reason: "unconfigured" });
    const explicit = settings.getSettingsWithoutTextGenerationFallback;
    if (!explicit) return yield* unconfigured;
    const current = yield* explicit.pipe(Effect.mapError(() => unconfigured));
    const configured = current.aliceModel;
    const legacySelection = current.textGenerationModelSelection;
    const generator = configured ?? textGeneratorForSelection(current, legacySelection.instanceId);
    if (
      !generator ||
      ("kind" in generator && (generator.kind !== "openaiCompatible" || !generator.enabled))
    ) {
      return yield* unconfigured;
    }
    const apiKey = yield* requireSettingsSecret(secrets, generator.apiKey).pipe(
      Effect.mapError(() => unconfigured),
    );
    if (apiKey === SECRET_REDACTED) return yield* unconfigured;

    const selection = configured
      ? { instanceId: aliceInstanceId, model: configured.model }
      : { instanceId: legacySelection.instanceId, model: legacySelection.model };
    const windows = "modelContextWindows" in generator ? generator.modelContextWindows : undefined;
    const contextWindowTokens =
      configured?.contextWindowTokens ??
      (windows && Object.hasOwn(windows, selection.model) ? windows[selection.model] : undefined);
    const maxOutputTokens = configured?.maxOutputTokens;
    const firstOutputTimeoutMs =
      (configured?.firstOutputTimeoutSeconds ?? ALICE_FIRST_OUTPUT_TIMEOUT_MS / 1000) * 1000;
    const stream: AliceModelBinding["stream"] = (request, signal) => {
      const input = { ...request, selection };
      const connection = {
        baseUrl: generator.baseUrl,
        apiKey,
        reasoningEffort: configured?.reasoningEffort,
        firstOutputTimeoutMs,
      };
      const acquire = (
        configured?.protocol === "responses"
          ? OpenAIResponsesDriver.connect(connection, input, signal)
          : OpenAICompatibleDriver.connect(connection, input, signal)
      ).pipe(Effect.provideService(HttpClient.HttpClient, http));
      if (signal === undefined) return Stream.unwrap(acquire);

      const aborted = new AliceModelError({ reason: "aborted" });
      const awaitAbort = Effect.callback<never, AliceModelError>((resume) => {
        const onAbort = () => resume(Effect.fail(aborted));
        if (signal.aborted) return onAbort();
        signal.addEventListener("abort", onAbort, { once: true });
        return Effect.sync(() => signal.removeEventListener("abort", onAbort));
      });
      return Stream.unwrap(
        Effect.suspend(() =>
          signal.aborted
            ? Effect.fail(aborted)
            : Effect.raceFirst(acquire, awaitAbort).pipe(
                Effect.map(Stream.interruptWhen(awaitAbort)),
              ),
        ),
      ).pipe(
        Stream.mapError((error) => (signal.aborted ? aborted : error)),
        Stream.mapEffect((event) =>
          signal.aborted ? Effect.fail(aborted) : Effect.succeed(event),
        ),
      );
    };
    return {
      selection,
      ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      firstOutputTimeoutMs,
      stream,
    } satisfies AliceModelBinding;
  });

  return AliceModelDriver.of({ binding: binding() });
});

export const layer = Layer.effect(AliceModelDriver, make).pipe(
  Layer.provide([SecretResolverLayer.layer, FetchHttpClient.layer]),
);
