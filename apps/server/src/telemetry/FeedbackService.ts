import {
  FeedbackSubmissionError,
  type FeedbackDiagnostics,
  type GetFeedbackDiagnosticsInput,
  type ProviderDriverKind,
  type SubmitFeedbackInput,
  type SubmitFeedbackResult,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { extractErrorDetails, sanitizeTelemetryText } from "@t3tools/shared/exceptionTelemetry";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";
import * as RecentDiagnosticIssues from "../observability/RecentDiagnosticIssues.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { resolveTelemetryEndpointConfig, serverOsFromNodePlatform } from "./AnalyticsService.ts";
import { getTelemetryIdentity } from "./Identify.ts";

const FEEDBACK_SEND_TIMEOUT = "10 seconds";
const BCP47_PATTERN = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/u;

export class FeedbackService extends Context.Service<
  FeedbackService,
  {
    readonly getDiagnostics: (
      input: GetFeedbackDiagnosticsInput,
    ) => Effect.Effect<FeedbackDiagnostics>;
    readonly submitFeedback: (
      input: SubmitFeedbackInput,
    ) => Effect.Effect<SubmitFeedbackResult, FeedbackSubmissionError>;
  }
>()("t3/telemetry/FeedbackService") {}

function resolveHostLanguage(): string {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale?.trim();
    if (locale && locale.length <= 32 && BCP47_PATTERN.test(locale)) {
      return locale;
    }
  } catch {
    // Fall back to a closed tag when host locale inspection fails.
  }
  return "en";
}

function uniqueSortedDrivers(
  drivers: Iterable<ProviderDriverKind>,
): ReadonlyArray<ProviderDriverKind> {
  const unique = new Set<ProviderDriverKind>();
  for (const driver of drivers) {
    if (driver === "devReplay") continue;
    unique.add(driver);
  }
  return [...unique].toSorted((left, right) => String(left).localeCompare(String(right)));
}

function formatSubmissionFailureDetail(error: unknown, homeDir: string): string | undefined {
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "TimeoutError"
  ) {
    return "Feedback request timed out.";
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "HttpClientError" &&
    "reason" in error &&
    typeof error.reason === "object" &&
    error.reason !== null &&
    "_tag" in error.reason
  ) {
    if (
      error.reason._tag === "StatusCodeError" &&
      "response" in error.reason &&
      typeof error.reason.response === "object" &&
      error.reason.response !== null &&
      "status" in error.reason.response &&
      typeof error.reason.response.status === "number"
    ) {
      return `Telemetry endpoint returned HTTP ${error.reason.response.status}.`;
    }
  }
  const details = extractErrorDetails(error);
  const sanitized = sanitizeTelemetryText(details.message, { homeDir }, 200).trim();
  return sanitized.length > 0 ? sanitized : undefined;
}

const make = Effect.gen(function* () {
  const endpoint = yield* resolveTelemetryEndpointConfig;
  const httpClient = yield* HttpClient.HttpClient;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const serverSettings = yield* Effect.serviceOption(ServerSettingsService);
  const recentIssuesService = yield* Effect.serviceOption(
    RecentDiagnosticIssues.RecentDiagnosticIssues,
  );
  const hostPlatform = yield* HostProcess.Platform;
  const hostArchitecture = yield* HostProcess.Architecture;
  const hostHomeDirectory = yield* HostProcess.HomeDirectory;
  const crypto = yield* SecureRandom.SecureRandom;
  const identity = yield* getTelemetryIdentity;

  const resolveEnabledProviders = Effect.gen(function* () {
    if (Option.isSome(providerRegistry)) {
      const providers = yield* providerRegistry.value.getProviders.pipe(
        Effect.orElseSucceed(() => []),
      );
      return uniqueSortedDrivers(
        providers.filter((provider) => provider.enabled).map((provider) => provider.driver),
      );
    }
    if (Option.isSome(serverSettings)) {
      const settings = yield* serverSettings.value.getSettings.pipe(
        Effect.orElseSucceed(() => null),
      );
      if (settings !== null) {
        return uniqueSortedDrivers(
          Object.values(settings.providerInstances)
            .filter((instance) => instance.enabled !== false)
            .map((instance) => instance.driver),
        );
      }
    }
    return [] as ReadonlyArray<ProviderDriverKind>;
  });

  const getDiagnostics: FeedbackService["Service"]["getDiagnostics"] = Effect.fn(
    "FeedbackService.getDiagnostics",
  )(function* (input) {
    const enabledProviders = yield* resolveEnabledProviders;
    const recentIssues = Option.isSome(recentIssuesService)
      ? yield* recentIssuesService.value.list
      : [];

    return {
      appVersion: packageJson.version,
      channel: ServerConfig.telemetryChannel,
      surface: serverConfig.mode === "desktop" ? "desktop" : "cli",
      os: serverOsFromNodePlatform(hostPlatform),
      platform: hostPlatform,
      arch: hostArchitecture,
      language: input.language ?? resolveHostLanguage(),
      enabledProviders,
      recentIssues,
    };
  });

  const submitFeedback: FeedbackService["Service"]["submitFeedback"] = Effect.fn(
    "FeedbackService.submitFeedback",
  )(function* (input) {
    // Explicit user action: never gated by telemetryEnabled, env opt-out, or managed policy.
    if (endpoint === null) {
      return yield* new FeedbackSubmissionError({ reason: "not_configured" });
    }

    const now = yield* DateTime.now;
    const submittedAt = DateTime.formatIso(now);
    const uuid = yield* crypto.uuidV7().pipe(Effect.orElseSucceed(() => `feedback-${submittedAt}`));
    const distinctId = identity.distinctId ?? identity.installId ?? uuid;
    const includeDiagnostics = input.includeDiagnostics === true;
    const diagnostics = includeDiagnostics
      ? yield* getDiagnostics(input.language === undefined ? {} : { language: input.language })
      : undefined;
    const contact =
      input.contact !== undefined && input.contact.trim().length > 0 ? input.contact : undefined;

    const payload = {
      api_key: endpoint.apiKey,
      batch: [
        {
          uuid,
          event: "feedback_submitted",
          distinct_id: distinctId,
          properties: {
            $process_person_profile: false,
            ...(identity.installId === null ? {} : { installId: identity.installId }),
            feedbackCategory: input.category,
            feedbackMessage: input.message,
            ...(contact === undefined ? {} : { feedbackContact: contact }),
            includeDiagnostics,
            ...(diagnostics === undefined
              ? {}
              : {
                  diagnostics,
                  appVersion: diagnostics.appVersion,
                  telemetryChannel: diagnostics.channel,
                  surface: diagnostics.surface,
                  os: diagnostics.os,
                  platform: diagnostics.platform,
                  arch: diagnostics.arch,
                  language: diagnostics.language,
                  enabledProviders: diagnostics.enabledProviders,
                  recentIssues: diagnostics.recentIssues,
                  recentIssueCount: diagnostics.recentIssues.length,
                }),
          },
          timestamp: submittedAt,
        },
      ],
    };

    yield* HttpClientRequest.post(`${endpoint.host}/batch/`).pipe(
      HttpClientRequest.bodyJson(payload),
      Effect.flatMap(httpClient.execute),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.timeout(FEEDBACK_SEND_TIMEOUT),
      Effect.mapError((error) => {
        const detail = formatSubmissionFailureDetail(error, hostHomeDirectory);
        return new FeedbackSubmissionError({
          reason: "network_error",
          ...(detail === undefined ? {} : { detail }),
        });
      }),
    );

    return { submittedAt };
  });

  return FeedbackService.of({ getDiagnostics, submitFeedback });
});

export const layer = Layer.effect(FeedbackService, make);
