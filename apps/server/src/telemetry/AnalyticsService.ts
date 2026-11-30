// Silan telemetry batches events to a configured PostHog-compatible ingest endpoint; UUIDs deduplicate retries.
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  createExceptionRateLimiter,
  sanitizeExceptionReport,
  type ExceptionReportInput,
  type ExceptionSurface,
} from "@t3tools/shared/exceptionTelemetry";
import type { ClientOs } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { getTelemetryIdentity, type TelemetryOwner } from "./Identify.ts";

declare const __SILAN_BUILD_TELEMETRY_KEY__: string | undefined;
declare const __SILAN_BUILD_TELEMETRY_HOST__: string | undefined;

interface BufferedAnalyticsEvent {
  readonly uuid: string;
  readonly event: string;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly capturedAt: string;
}

interface DeliveryState {
  readonly failedBatch: ReadonlyArray<BufferedAnalyticsEvent>;
  readonly batchAttempts: number;
  readonly firstFailedAt: number;
  readonly failures: number;
  readonly retryAt: number;
}

// Retry delays shorter than this still wait for the next background check.
const FLUSH_INTERVAL_MS = 10_000;
// A hung send would hold the flush lock for the next background flush.
const SEND_TIMEOUT = "10 seconds";
// Quit and restart wait for this flush; events it cannot send in time are dropped.
const SHUTDOWN_FLUSH_TIMEOUT = "1 second";
// A failed batch is tried again until it has failed for this long. Ingest answers 503 when it
// cannot store a batch, and a broken Cloudflare location can take about 5 minutes to fail over.
// The waiting batch holds newer events back; `maxBufferedEvents` bounds them meanwhile.
const MAX_BATCH_RETRY_MS = 30 * 60_000;
const RETRY_BASE_DELAY_MS = 2_000;
// Clients can report any number of owner ids; past this many per observer, new ones
// are not sent. Each observer has its own cap, so client reports never crowd out the
// server's own.
const MAX_RECORDED_OWNERS = 1_000;
const RETRY_MAX_DELAY_MS = 300_000;
// These statuses reject the batch itself; unlike 408/429, retrying cannot help.
const REJECTED_BATCH_STATUSES = new Set([400, 401, 413]);

/** `random` is in [0, 1). */
function retryDelayMs(failures: number, random: number): number {
  const ceiling = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (failures - 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}

const TelemetryEndpointEnvConfig = Config.all({
  silanKey: Config.String("SILAN_TELEMETRY_KEY").pipe(Config.option),
  silanPosthogKey: Config.String("SILAN_POSTHOG_KEY").pipe(Config.option),
  silanHost: Config.String("SILAN_TELEMETRY_HOST").pipe(Config.option),
  silanPosthogHost: Config.String("SILAN_POSTHOG_HOST").pipe(Config.option),
});

export const resolveTelemetryEndpointConfig = Effect.map(
  TelemetryEndpointEnvConfig,
  ({ silanKey, silanPosthogKey, silanHost, silanPosthogHost }) => {
    const buildKey =
      typeof __SILAN_BUILD_TELEMETRY_KEY__ === "string" ? __SILAN_BUILD_TELEMETRY_KEY__.trim() : "";
    const buildHost =
      typeof __SILAN_BUILD_TELEMETRY_HOST__ === "string"
        ? __SILAN_BUILD_TELEMETRY_HOST__.trim()
        : "";
    const apiKey =
      Option.getOrUndefined(silanKey)?.trim() ||
      Option.getOrUndefined(silanPosthogKey)?.trim() ||
      buildKey;
    const rawHost =
      Option.getOrUndefined(silanHost)?.trim() ||
      Option.getOrUndefined(silanPosthogHost)?.trim() ||
      buildHost;
    const host = rawHost.replace(/\/+$/, "");
    return apiKey.length > 0 && host.length > 0 ? ({ apiKey, host } as const) : null;
  },
);

export const isTelemetryConfigured: Effect.Effect<boolean> = resolveTelemetryEndpointConfig.pipe(
  Effect.map((endpoint) => endpoint !== null),
  Effect.orElseSucceed(() => false),
);

const TelemetryEnvConfig = Config.all({
  silanEnabled: Config.Boolean("SILAN_TELEMETRY_ENABLED").pipe(Config.option),
  legacyEnabled: Config.Boolean("T3CODE_TELEMETRY_ENABLED").pipe(Config.option),
  silanFlushBatchSize: Config.Number("SILAN_TELEMETRY_FLUSH_BATCH_SIZE").pipe(Config.option),
  legacyFlushBatchSize: Config.Number("T3CODE_TELEMETRY_FLUSH_BATCH_SIZE").pipe(Config.option),
  silanMaxBufferedEvents: Config.Number("SILAN_TELEMETRY_MAX_BUFFERED_EVENTS").pipe(Config.option),
  legacyMaxBufferedEvents: Config.Number("T3CODE_TELEMETRY_MAX_BUFFERED_EVENTS").pipe(
    Config.option,
  ),
  wslDistroName: Config.String("WSL_DISTRO_NAME").pipe(Config.option),
});

export class AnalyticsService extends Context.Service<
  AnalyticsService,
  {
    readonly record: (
      event: string,
      properties?: Readonly<Record<string, unknown>>,
    ) => Effect.Effect<void>;

    readonly flush: Effect.Effect<void>;

    /**
     * Records `install.owner_observed` for each owner of this install that the
     * server read itself or a connecting client reported. Each owner is sent once
     * per server process, so reconnects and repeated reads are free.
     */
    readonly recordOwners: (
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void>;

    /**
     * Records a sanitized PostHog `$exception` event, subject to the same telemetry
     * switches and a per-session fingerprint rate limit.
     */
    readonly recordException: (input: ExceptionReportInput) => Effect.Effect<void>;
  }
>()("t3/telemetry/AnalyticsService") {}

export function serverOsFromNodePlatform(platform: string): ClientOs {
  switch (platform) {
    case "darwin":
      return "macOS";
    case "win32":
      return "Windows";
    case "linux":
      return "Linux";
    case "android":
      return "Android";
    default:
      return "other";
  }
}

/** @public */
/** @public */
export const make = Effect.gen(function* () {
  const endpoint = yield* resolveTelemetryEndpointConfig;
  const telemetryConfig = yield* TelemetryEnvConfig;
  const envEnabled = Option.getOrElse(telemetryConfig.silanEnabled, () =>
    Option.getOrElse(telemetryConfig.legacyEnabled, () => true),
  );
  const flushBatchSize = Option.getOrElse(telemetryConfig.silanFlushBatchSize, () =>
    Option.getOrElse(telemetryConfig.legacyFlushBatchSize, () => 20),
  );
  const maxBufferedEvents = Option.getOrElse(telemetryConfig.silanMaxBufferedEvents, () =>
    Option.getOrElse(telemetryConfig.legacyMaxBufferedEvents, () => 1_000),
  );
  const serverSettings = yield* Effect.serviceOption(ServerSettingsService);
  const hostEnvironment = yield* HostProcess.Environment;
  const awaitingShellConsent = hostEnvironment.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING === "1";
  // A managed policy can switch analytics off over the environment, never on.
  const policyAllows =
    ManagedPolicy.deniedBy(yield* ManagedPolicy.ManagedPolicy, "telemetry") === undefined;
  const settingsAllows = Option.match(serverSettings, {
    onNone: () => Effect.succeed(true),
    onSome: (service) =>
      service.getSettings.pipe(
        Effect.map((settings) => settings.telemetryEnabled),
        Effect.orElseSucceed(() => false),
      ),
  });
  // A cached PATH does not establish consent from the current login shell.
  const shellConsentAllows = Effect.suspend(() => {
    if (!awaitingShellConsent) return Effect.succeed(true);
    if (hostEnvironment.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING === "1")
      return Effect.succeed(false);
    const silanPreference = hostEnvironment.SILAN_TELEMETRY_ENABLED;
    const legacyPreference = hostEnvironment.T3CODE_TELEMETRY_ENABLED;
    const preference = silanPreference ?? legacyPreference;
    const variableName =
      silanPreference !== undefined ? "SILAN_TELEMETRY_ENABLED" : "T3CODE_TELEMETRY_ENABLED";
    return Config.Boolean(variableName).pipe(
      Config.withDefault(true),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv({
          env: preference === undefined ? {} : { [variableName]: preference },
        }),
      ),
      Effect.orElseSucceed(() => false),
    );
  });
  const telemetryEnabled = Effect.gen(function* () {
    if (endpoint === null || !envEnabled || !policyAllows) return false;
    if (!(yield* shellConsentAllows)) return false;
    return yield* settingsAllows;
  });
  const httpClient = yield* HttpClient.HttpClient;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const { distinctId, installId } = yield* getTelemetryIdentity;
  const crypto = yield* SecureRandom.SecureRandom;
  const bufferRef = yield* Ref.make<ReadonlyArray<BufferedAnalyticsEvent>>([]);
  const deliveryRef = yield* Ref.make<DeliveryState>({
    failedBatch: [],
    batchAttempts: 0,
    firstFailedAt: 0,
    failures: 0,
    retryAt: 0,
  });
  const recordedOwnersRef = yield* Ref.make<
    Readonly<Record<"server" | "client", ReadonlySet<string>>>
  >({ server: new Set(), client: new Set() });
  // The background flush and the shutdown flush must not send the same batch at once.
  const flushLock = yield* Semaphore.make(1);
  const clientType = serverConfig.mode === "desktop" ? "desktop-app" : "cli-web-client";
  const hostPlatform = yield* HostProcess.Platform;
  const hostArchitecture = yield* HostProcess.Architecture;
  const hostHomeDirectory = yield* HostProcess.HomeDirectory;
  const exceptionLimiter = createExceptionRateLimiter();

  const enqueueBufferedEvent = (
    uuid: string,
    event: string,
    properties?: Readonly<Record<string, unknown>>,
  ) =>
    Effect.flatMap(DateTime.now, (now) =>
      Ref.modify(bufferRef, (current) => {
        const appended = [
          ...current,
          {
            uuid,
            event,
            ...(properties ? { properties } : {}),
            capturedAt: DateTime.formatIso(now),
          } satisfies BufferedAnalyticsEvent,
        ];

        const next =
          appended.length > maxBufferedEvents
            ? appended.slice(appended.length - maxBufferedEvents)
            : appended;

        return [
          {
            size: next.length,
            dropped: next.length !== appended.length,
          } as const,
          next,
        ] as const;
      }),
    );

  const sendBatch = Effect.fn("AnalyticsService.sendBatch")(function* (
    events: ReadonlyArray<BufferedAnalyticsEvent>,
  ) {
    if (endpoint === null || !(yield* telemetryEnabled) || !distinctId) {
      yield* Ref.set(bufferRef, []);
      return;
    }

    const payload = {
      api_key: endpoint.apiKey,
      batch: events.map((event) => ({
        uuid: event.uuid,
        event: event.event,
        distinct_id: distinctId,
        properties: {
          ...event.properties,
          ...(installId === null ? {} : { installId }),
          $process_person_profile: false,
          platform: hostPlatform,
          wsl: Option.getOrUndefined(telemetryConfig.wslDistroName),
          arch: hostArchitecture,
          t3CodeVersion: packageJson.version,
          telemetryChannel: ServerConfig.telemetryChannel,
          clientType,
          serverOs: serverOsFromNodePlatform(hostPlatform),
          serverArch: hostArchitecture,
          serverWslDistro: Option.getOrUndefined(telemetryConfig.wslDistroName),
          serverAppVersion: packageJson.version,
          serverMode: serverConfig.mode,
        },
        timestamp: event.capturedAt,
      })),
    };

    yield* HttpClientRequest.post(`${endpoint.host}/batch/`).pipe(
      HttpClientRequest.bodyJson(payload),
      Effect.flatMap(httpClient.execute),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.timeout(SEND_TIMEOUT),
    );
  });

  const takeBatch = Ref.modify(bufferRef, (current) => {
    const nextBatch = current.slice(0, flushBatchSize);
    return [nextBatch, current.slice(nextBatch.length)] as const;
  });

  // Back off even after dropping rejected batches so bad API keys cannot drain the queue in a tight loop.
  const flush: AnalyticsService["Service"]["flush"] = Effect.gen(function* () {
    while (true) {
      const delivery = yield* Ref.get(deliveryRef);
      const batch = delivery.failedBatch.length > 0 ? delivery.failedBatch : yield* takeBatch;
      if (batch.length === 0) {
        return;
      }

      const sent = yield* Effect.result(sendBatch(batch));
      if (Result.isSuccess(sent)) {
        yield* Ref.set(deliveryRef, {
          failedBatch: [],
          batchAttempts: 0,
          firstFailedAt: 0,
          failures: 0,
          retryAt: 0,
        });
        continue;
      }

      const now = yield* Clock.currentTimeMillis;
      const failures = delivery.failures + 1;
      const batchAttempts = delivery.batchAttempts + 1;
      const firstFailedAt = delivery.batchAttempts === 0 ? now : delivery.firstFailedAt;
      const retryAt = now + retryDelayMs(failures, yield* Random.next);
      const error = sent.failure;
      const rejected =
        error._tag === "HttpClientError" &&
        error.reason._tag === "StatusCodeError" &&
        REJECTED_BATCH_STATUSES.has(error.reason.response.status);
      if (!rejected && now - firstFailedAt < MAX_BATCH_RETRY_MS) {
        yield* Ref.set(deliveryRef, {
          failedBatch: batch,
          batchAttempts,
          firstFailedAt,
          failures,
          retryAt,
        });
        yield* Effect.logDebug("Failed to send telemetry batch; will retry", {
          attempt: batchAttempts,
          cause: error,
        });
        return;
      }
      yield* Ref.set(deliveryRef, {
        failedBatch: [],
        batchAttempts: 0,
        firstFailedAt: 0,
        failures,
        retryAt,
      });
      yield* Effect.logWarning(
        rejected
          ? "Dropped telemetry batch the endpoint rejected"
          : "Dropped telemetry batch after repeated send failures",
        { events: batch.length, attempts: batchAttempts, cause: error },
      );
      return;
    }
  }).pipe(flushLock.withPermit);

  const flushWhenDue = Effect.gen(function* () {
    const { retryAt } = yield* Ref.get(deliveryRef);
    if ((yield* Clock.currentTimeMillis) >= retryAt) {
      yield* flush;
    }
  });

  const record: AnalyticsService["Service"]["record"] = Effect.fn("AnalyticsService.record")(
    function* (event, properties) {
      if (!(yield* telemetryEnabled) || !distinctId) {
        yield* Ref.set(bufferRef, []);
        return;
      }

      // Catch Node UUID defects too; best-effort telemetry drops events without UUIDs.
      const uuid = yield* Effect.exit(crypto.uuidV7());
      if (Exit.isFailure(uuid)) return;

      const enqueueResult = yield* enqueueBufferedEvent(uuid.value, event, properties);
      if (enqueueResult.dropped) {
        yield* Effect.logDebug("analytics buffer full; dropping oldest event", {
          size: enqueueResult.size,
          event,
        });
      }
    },
  );

  const recordOwners: AnalyticsService["Service"]["recordOwners"] = Effect.fn(
    "AnalyticsService.recordOwners",
  )((owners, observedBy) =>
    Effect.forEach(
      owners,
      ({ source, ownerId }) =>
        Ref.modify(recordedOwnersRef, (recorded) => {
          const key = `${source}:${ownerId}`;
          const seen = recorded[observedBy];
          return seen.has(key) || seen.size >= MAX_RECORDED_OWNERS
            ? [false, recorded]
            : [true, { ...recorded, [observedBy]: new Set(seen).add(key) }];
        }).pipe(
          Effect.flatMap((isNew) =>
            isNew
              ? record("install.owner_observed", { ownerSource: source, ownerId, observedBy })
              : Effect.void,
          ),
        ),
      { discard: true },
    ),
  );

  const recordException: AnalyticsService["Service"]["recordException"] = Effect.fn(
    "AnalyticsService.recordException",
  )(function* (input) {
    if (!(yield* telemetryEnabled) || !distinctId) {
      return;
    }
    const sanitized = sanitizeExceptionReport(input, { homeDir: hostHomeDirectory });
    if (!exceptionLimiter.shouldAllow(sanitized.fingerprint)) {
      return;
    }
    const surface: ExceptionSurface =
      sanitized.surface ?? (serverConfig.mode === "desktop" ? "desktop" : "cli");
    yield* record("$exception", {
      $exception_type: sanitized.type,
      $exception_message: sanitized.message,
      $exception_fingerprint: sanitized.fingerprint,
      $exception_list: [
        {
          type: sanitized.type,
          value: sanitized.message,
          mechanism: {
            type: sanitized.source,
            handled: sanitized.handled,
          },
          ...(sanitized.frames.length > 0
            ? {
                stacktrace: {
                  type: "raw",
                  frames: sanitized.frames,
                },
              }
            : {}),
        },
      ],
      exceptionSource: sanitized.source,
      surface,
      ...(sanitized.provider === undefined ? {} : { provider: sanitized.provider }),
      ...(sanitized.appVersion === undefined ? {} : { appVersion: sanitized.appVersion }),
    });
  });

  if (endpoint !== null) {
    yield* Effect.forever(Effect.sleep(FLUSH_INTERVAL_MS).pipe(Effect.andThen(flushWhenDue)), {
      disableYield: true,
    }).pipe(Effect.forkScoped);

    yield* Effect.addFinalizer(() =>
      flush.pipe(Effect.timeout(SHUTDOWN_FLUSH_TIMEOUT), Effect.ignore),
    );
  }

  return AnalyticsService.of({ record, flush, recordOwners, recordException });
});

export const layer = Layer.effect(AnalyticsService, make);
