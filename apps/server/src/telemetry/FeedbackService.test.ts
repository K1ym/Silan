import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";
import * as RecentDiagnosticIssues from "../observability/RecentDiagnosticIssues.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as FeedbackService from "./FeedbackService.ts";

interface CapturedFeedbackRequest {
  readonly url: string;
  readonly body: {
    readonly api_key: string;
    readonly batch: ReadonlyArray<{
      readonly uuid: string;
      readonly event: string;
      readonly distinct_id: string;
      readonly timestamp: string;
      readonly properties: Readonly<Record<string, unknown>>;
    }>;
  };
}

function makeProvider(instanceId: string, driver: string, enabled: boolean): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    availability: "available",
    enabled,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-28T00:00:00.000Z",
    slashCommands: [],
    skills: [],
    models: [],
  };
}

function makeTestEnv(options: {
  readonly env?: Readonly<Record<string, string>>;
  readonly mode?: "desktop" | "web";
  readonly telemetryEnabled?: boolean;
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly respond?: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>;
}) {
  const captured: Array<CapturedFeedbackRequest> = [];
  const defaultRespond = (request: HttpClientRequest.HttpClientRequest) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify({ status: 1 }), { status: 200 }),
      ),
    );
  const respond = options.respond ?? defaultRespond;

  const client = HttpClient.make((request) =>
    Effect.suspend(() => {
      if (request.body._tag === "Uint8Array") {
        const text = new TextDecoder().decode(request.body.body);
        captured.push({
          url: request.url,
          body: JSON.parse(text) as CapturedFeedbackRequest["body"],
        });
      }
      return respond(request);
    }),
  );

  const serverConfigLayer = Layer.effect(
    ServerConfig.ServerConfig,
    Effect.map(ServerConfig.ServerConfig, (cfg) => ({
      ...cfg,
      mode: options.mode ?? "desktop",
    })),
  ).pipe(
    Layer.provide(
      ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "silan-feedback-test-" }),
    ),
  );
  const settingsLayer = ServerSettingsService.layerTest({
    ...DEFAULT_SERVER_SETTINGS,
    telemetryEnabled: options.telemetryEnabled ?? true,
  });
  const providerRegistryLayer = Layer.mock(ProviderRegistry.ProviderRegistry)({
    getProviders: Effect.succeed(options.providers ?? []),
  });
  const hostLayer = Layer.mergeAll(
    Layer.succeed(HostProcess.Platform, "darwin"),
    Layer.succeed(HostProcess.Architecture, "arm64"),
    Layer.succeed(HostProcess.HomeDirectory, "/Users/alice"),
  );
  const recentIssuesLayer = RecentDiagnosticIssues.layer.pipe(Layer.provide(hostLayer));

  const feedbackLayer = FeedbackService.layer.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    Layer.provide(serverConfigLayer),
    Layer.provide(settingsLayer),
    Layer.provide(providerRegistryLayer),
    Layer.provide(recentIssuesLayer),
    Layer.provide(hostLayer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(NodeServices.layer),
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: options.env ?? {
            SILAN_TELEMETRY_KEY: "phc_feedback_test_key",
            SILAN_TELEMETRY_HOST: "https://telemetry.silan.test",
          },
        }),
      ),
    ),
  );

  return {
    captured,
    layer: Layer.mergeAll(feedbackLayer, recentIssuesLayer),
  };
}

describe("FeedbackService", () => {
  it.effect(
    "builds sanitized diagnostics with unique enabled drivers and the last 5 scrubbed warning/error summaries",
    () =>
      Effect.gen(function* () {
        const { layer } = makeTestEnv({
          mode: "desktop",
          providers: [
            makeProvider("custom-work-codex", "codex", true),
            makeProvider("codex", "codex", true),
            makeProvider("claudeAgent", "claudeAgent", true),
            makeProvider("pi", "pi", false),
            makeProvider("devReplay", "devReplay", true),
          ],
        });

        const diagnostics = yield* Effect.gen(function* () {
          const recentIssues = yield* RecentDiagnosticIssues.RecentDiagnosticIssues;
          const feedback = yield* FeedbackService.FeedbackService;

          yield* Effect.gen(function* () {
            yield* Effect.logInfo("info logs must never be captured");
            for (let i = 1; i <= 6; i += 1) {
              yield* Effect.logWarning(
                `Warn #${i} at /Users/alice/secret-repo/file.ts token=sk-secret123456789012`,
              );
            }
            yield* Effect.logError(
              "Crash hitting https://user:pass@relay.example/ws?wsTicket=secret999",
              new Error("boom at /Users/alice/private/key.pem"),
            );
          }).pipe(
            Effect.provide(
              Logger.layer([RecentDiagnosticIssues.makeLogger(recentIssues)], {
                mergeWithExisting: false,
              }),
            ),
          );

          return yield* feedback.getDiagnostics({ language: "zh-CN" });
        }).pipe(Effect.provide(layer));

        assert.strictEqual(diagnostics.appVersion, packageJson.version);
        assert.strictEqual(diagnostics.channel, ServerConfig.telemetryChannel);
        assert.strictEqual(diagnostics.surface, "desktop");
        assert.strictEqual(diagnostics.os, "macOS");
        assert.strictEqual(diagnostics.platform, "darwin");
        assert.strictEqual(diagnostics.arch, "arm64");
        assert.strictEqual(diagnostics.language, "zh-CN");
        assert.deepStrictEqual(diagnostics.enabledProviders, [
          ProviderDriverKind.make("claudeAgent"),
          ProviderDriverKind.make("codex"),
        ]);
        assert.strictEqual(diagnostics.recentIssues.length, 5);
        assert.strictEqual(diagnostics.recentIssues[0]?.level, "error");
        assert.include(diagnostics.recentIssues[0]?.summary ?? "", "https://relay.example/ws");
        assert.notInclude(diagnostics.recentIssues[0]?.summary ?? "", "user:pass");
        assert.notInclude(diagnostics.recentIssues[0]?.summary ?? "", "secret999");
        assert.notInclude(diagnostics.recentIssues[0]?.summary ?? "", "/Users/alice");
        assert.strictEqual(diagnostics.recentIssues[1]?.level, "warning");
        assert.include(diagnostics.recentIssues[1]?.summary ?? "", "Warn #6");
        assert.notInclude(diagnostics.recentIssues[1]?.summary ?? "", "sk-secret123456789012");
        assert.notInclude(diagnostics.recentIssues[1]?.summary ?? "", "secret-repo");
        assert.include(diagnostics.recentIssues[4]?.summary ?? "", "Warn #3");
      }),
  );

  it.effect(
    "submits verbatim feedback even when telemetry is disabled and omits diagnostics when unchecked",
    () =>
      Effect.gen(function* () {
        const { captured, layer } = makeTestEnv({
          telemetryEnabled: false,
          env: {
            SILAN_TELEMETRY_KEY: "phc_feedback_test_key",
            SILAN_TELEMETRY_HOST: "https://telemetry.silan.test",
            SILAN_TELEMETRY_ENABLED: "false",
            T3CODE_TELEMETRY_ENABLED: "false",
          },
          providers: [makeProvider("codex", "codex", true)],
        });

        const rawMessage =
          "  My file /Users/alice/app/main.ts failed with sk-ant-user-pasted-token123456\nLine 2  ";
        const rawContact = "alice@example.com";

        const result = yield* Effect.gen(function* () {
          const feedback = yield* FeedbackService.FeedbackService;
          return yield* feedback.submitFeedback({
            category: "bug",
            message: rawMessage,
            contact: rawContact,
            includeDiagnostics: false,
          });
        }).pipe(Effect.provide(layer));

        assert.isString(result.submittedAt);
        assert.strictEqual(captured.length, 1);
        const request = captured[0]!;
        assert.strictEqual(request.url, "https://telemetry.silan.test/batch/");
        assert.strictEqual(request.body.api_key, "phc_feedback_test_key");
        assert.strictEqual(request.body.batch.length, 1);
        const event = request.body.batch[0]!;
        assert.strictEqual(event.event, "feedback_submitted");
        assert.strictEqual(event.properties.$process_person_profile, false);
        assert.strictEqual(event.properties.feedbackCategory, "bug");
        assert.strictEqual(event.properties.feedbackMessage, rawMessage);
        assert.strictEqual(event.properties.feedbackContact, rawContact);
        assert.strictEqual(event.properties.includeDiagnostics, false);
        assert.isUndefined(event.properties.diagnostics);
        assert.isUndefined(event.properties.enabledProviders);
        assert.isUndefined(event.properties.recentIssues);
      }),
  );

  it.effect(
    "regenerates sanitized diagnostics server-side matching getFeedbackDiagnostics when includeDiagnostics is true",
    () =>
      Effect.gen(function* () {
        const { captured, layer } = makeTestEnv({
          providers: [
            makeProvider("my-opencode", "opencode", true),
            makeProvider("claudeAgent", "claudeAgent", true),
          ],
        });

        const preview = yield* Effect.gen(function* () {
          const recentIssues = yield* RecentDiagnosticIssues.RecentDiagnosticIssues;
          const feedback = yield* FeedbackService.FeedbackService;
          recentIssues.record({
            level: "error",
            timestamp: "2026-11-28T03:00:00.000Z",
            summary: "Failed to read /Users/alice/.silan/secret token=ghp_12345678901234567890",
          });
          const snapshot = yield* feedback.getDiagnostics({ language: "en-US" });
          yield* feedback.submitFeedback({
            category: "suggestion",
            message: "Please add keyboard shortcut for feedback",
            contact: "   ",
            includeDiagnostics: true,
            language: "en-US",
          });
          return snapshot;
        }).pipe(Effect.provide(layer));

        assert.strictEqual(captured.length, 1);
        const props = captured[0]!.body.batch[0]!.properties;
        assert.strictEqual(props.includeDiagnostics, true);
        assert.isUndefined(props.feedbackContact);
        assert.deepStrictEqual(props.diagnostics, preview);
        assert.deepStrictEqual(props.enabledProviders, ["claudeAgent", "opencode"]);
        assert.strictEqual(props.language, "en-US");
        assert.strictEqual(props.recentIssueCount, 1);
      }),
  );

  it.effect("returns not_configured without network calls when PostHog is not configured", () =>
    Effect.gen(function* () {
      const { captured, layer } = makeTestEnv({
        env: {},
      });

      const error = yield* Effect.gen(function* () {
        const feedback = yield* FeedbackService.FeedbackService;
        return yield* feedback
          .submitFeedback({
            category: "other",
            message: "Hello from an unconfigured dev build",
          })
          .pipe(Effect.flip);
      }).pipe(Effect.provide(layer));

      assert.strictEqual(error._tag, "FeedbackSubmissionError");
      assert.strictEqual(error.reason, "not_configured");
      assert.strictEqual(captured.length, 0);
    }),
  );

  it.effect("returns network_error when the PostHog endpoint returns 503 or fails", () =>
    Effect.gen(function* () {
      const { layer: statusLayer } = makeTestEnv({
        respond: (request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("unavailable", { status: 503 })),
          ),
      });

      const statusError = yield* Effect.gen(function* () {
        const feedback = yield* FeedbackService.FeedbackService;
        return yield* feedback
          .submitFeedback({
            category: "bug",
            message: "Network 503 test",
          })
          .pipe(Effect.flip);
      }).pipe(Effect.provide(statusLayer));

      assert.strictEqual(statusError._tag, "FeedbackSubmissionError");
      assert.strictEqual(statusError.reason, "network_error");
      assert.include(statusError.detail ?? "", "HTTP 503");

      const { layer: transportLayer } = makeTestEnv({
        respond: (request) =>
          Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: new Error("ECONNREFUSED /Users/alice/proxy?token=abc"),
              }),
            }),
          ),
      });

      const transportError = yield* Effect.gen(function* () {
        const feedback = yield* FeedbackService.FeedbackService;
        return yield* feedback
          .submitFeedback({
            category: "bug",
            message: "Transport failure test",
          })
          .pipe(Effect.flip);
      }).pipe(Effect.provide(transportLayer));

      assert.strictEqual(transportError._tag, "FeedbackSubmissionError");
      assert.strictEqual(transportError.reason, "network_error");
      assert.notInclude(transportError.detail ?? "", "/Users/alice");
      assert.notInclude(transportError.detail ?? "", "token=abc");
    }),
  );
});
