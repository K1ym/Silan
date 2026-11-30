import { extractErrorDetails } from "@t3tools/shared/exceptionTelemetry";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as ErrorReporter from "effect/ErrorReporter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as AnalyticsService from "../telemetry/AnalyticsService.ts";

function makeReporter(
  boundAnalytics?: AnalyticsService.AnalyticsService["Service"],
): ErrorReporter.ErrorReporter {
  return {
    [ErrorReporter.TypeId]: ErrorReporter.TypeId,
    report: ({ cause, fiber }) => {
      for (const reason of cause.reasons) {
        if (reason._tag !== "Die" || ErrorReporter.isIgnored(reason.defect)) continue;
        const analytics =
          boundAnalytics ??
          Option.getOrUndefined(
            Context.getOption(fiber.context, AnalyticsService.AnalyticsService),
          );
        const details = extractErrorDetails(reason.defect);
        Effect.runForkWith(fiber.context)(
          Effect.logError("Unhandled defect", Cause.fromReasons([reason])).pipe(
            Effect.andThen(
              analytics === undefined
                ? Effect.void
                : analytics
                    .recordException({
                      source: "server.defect",
                      type: details.type,
                      message: details.message,
                      ...(details.stack === undefined ? {} : { stack: details.stack }),
                      handled: false,
                      ...(details.provider === undefined ? {} : { provider: details.provider }),
                    })
                    .pipe(Effect.ignoreCause),
            ),
            // Prevent any defect inside logging/reporting from re-entering DefectReporter.
            Effect.provideService(ErrorReporter.CurrentErrorReporters, new Set()),
          ),
        );
      }
    },
  };
}

// RpcServer reports typed failures too; log and report only defects.
export const layer: Layer.Layer<never> = Layer.unwrap(
  Effect.map(Effect.serviceOption(AnalyticsService.AnalyticsService), (analytics) =>
    ErrorReporter.layer([makeReporter(Option.getOrUndefined(analytics))]),
  ),
);
