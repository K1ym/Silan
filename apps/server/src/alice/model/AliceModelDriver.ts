import { textGeneratorForSelection } from "@t3tools/contracts";
import {
  AliceModelError,
  type AliceModelRequest,
  type AliceModelSelection,
  type AliceModelStreamEvent,
} from "@t3tools/contracts/alice/protocol";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as SecretResolverLayer from "../../secrets/SecretResolver.ts";
import { requireSettingsSecret } from "../../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { SECRET_REDACTED } from "../../settingsSecrets.ts";
import type { AliceModelBinding } from "../foundation/AliceRunStore.ts";
import * as OpenAICompatibleDriver from "./OpenAICompatibleDriver.ts";

export class AliceModelDriver extends Context.Service<
  AliceModelDriver,
  {
    readonly binding: Effect.Effect<AliceModelBinding, AliceModelError>;
    readonly stream: (
      request: AliceModelRequest,
      options?: { readonly signal?: AbortSignal; readonly binding?: AliceModelBinding },
    ) => Stream.Stream<AliceModelStreamEvent, AliceModelError>;
  }
>()("t3/alice/model/AliceModelDriver") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const http = yield* HttpClient.HttpClient;
  const digest = yield* Digest.Digest;

  const resolve = Effect.fn("AliceModelDriver.resolve")(function* (
    selection?: AliceModelSelection,
    bound?: AliceModelBinding,
  ) {
    const unconfigured = new AliceModelError({ reason: "unconfigured" });
    const explicit = settings.getSettingsWithoutTextGenerationFallback;
    if (!explicit) return yield* unconfigured;
    const current = yield* explicit.pipe(Effect.mapError(() => unconfigured));
    const selected = selection ?? current.textGenerationModelSelection;
    const generator = textGeneratorForSelection(current, selected.instanceId);
    if (generator?.kind !== "openaiCompatible" || !generator.enabled) {
      return yield* new AliceModelError({ reason: "unconfigured" });
    }
    const endpointDigest = yield* digest.digestHex(
      Digest.sha256,
      new TextEncoder().encode(generator.baseUrl.replace(/\/+$/, "")),
    );
    if (
      bound &&
      (bound.endpointDigest !== endpointDigest ||
        bound.selection.instanceId !== current.textGenerationModelSelection.instanceId ||
        bound.selection.model !== current.textGenerationModelSelection.model ||
        bound.selection.instanceId !== selected.instanceId ||
        bound.selection.model !== selected.model)
    )
      return yield* unconfigured;
    const apiKey = yield* requireSettingsSecret(secrets, generator.apiKey).pipe(
      Effect.mapError(() => new AliceModelError({ reason: "unconfigured" })),
    );
    if (apiKey === SECRET_REDACTED) {
      return yield* new AliceModelError({ reason: "unconfigured" });
    }
    const windows = generator.modelContextWindows;
    const contextWindowTokens =
      windows && Object.hasOwn(windows, selected.model) ? windows[selected.model] : undefined;
    return {
      baseUrl: generator.baseUrl,
      apiKey,
      binding: {
        selection: { instanceId: selected.instanceId, model: selected.model },
        endpointDigest,
        ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
      },
    };
  });

  const stream: AliceModelDriver["Service"]["stream"] = (request, options) => {
    const signal = options?.signal;
    const acquire = resolve(request.selection, options?.binding).pipe(
      Effect.flatMap((connection) => OpenAICompatibleDriver.connect(connection, request, signal)),
      Effect.provideService(HttpClient.HttpClient, http),
    );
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
      Stream.mapEffect((event) => (signal.aborted ? Effect.fail(aborted) : Effect.succeed(event))),
    );
  };

  return AliceModelDriver.of({
    stream,
    binding: resolve().pipe(Effect.map(({ binding }) => binding)),
  });
});

export const layer = Layer.effect(AliceModelDriver, make).pipe(
  Layer.provide([SecretResolverLayer.layer, FetchHttpClient.layer]),
);
