import type { DesktopHostExceptionReport, DesktopHostExceptionSource } from "@t3tools/contracts";
import {
  createExceptionRateLimiter,
  extractErrorDetails,
  sanitizeExceptionReport,
} from "@t3tools/shared/exceptionTelemetry";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopTelemetryPublisher from "./DesktopTelemetryPublisher.ts";

function formatSanitizedStack(
  frames: ReadonlyArray<{
    readonly function?: string;
    readonly filename: string;
    readonly lineno?: number;
    readonly colno?: number;
  }>,
): string | undefined {
  if (frames.length === 0) return undefined;
  return frames
    .map((frame) => {
      const location =
        frame.lineno !== undefined
          ? frame.colno !== undefined
            ? `${frame.filename}:${frame.lineno}:${frame.colno}`
            : `${frame.filename}:${frame.lineno}`
          : frame.filename;
      return frame.function ? `    at ${frame.function} (${location})` : `    at ${location}`;
    })
    .join("\n");
}

export const listen: Effect.Effect<
  void,
  never,
  | DesktopEnvironment.DesktopEnvironment
  | ElectronApp.ElectronApp
  | DesktopTelemetryPublisher.DesktopTelemetryPublisher
  | Scope.Scope
> = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronApp = yield* ElectronApp.ElectronApp;
  const publisher = yield* DesktopTelemetryPublisher.DesktopTelemetryPublisher;
  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);
  const limiter = createExceptionRateLimiter();

  const reportException = (input: {
    readonly source: DesktopHostExceptionSource;
    readonly type: string;
    readonly message: string;
    readonly stack?: string;
    readonly handled: boolean;
  }): void => {
    const sanitized = sanitizeExceptionReport(
      {
        source: input.source,
        type: input.type,
        message: input.message,
        ...(input.stack === undefined ? {} : { stack: input.stack }),
        handled: input.handled,
        surface: "desktop",
        appVersion: environment.appVersion,
      },
      { homeDir: environment.homeDirectory },
    );
    if (!limiter.shouldAllow(sanitized.fingerprint)) return;
    const stack = formatSanitizedStack(sanitized.frames);
    const payload: DesktopHostExceptionReport = {
      version: 1,
      type: "desktopException",
      source: input.source,
      errorType: sanitized.type,
      message: sanitized.message,
      ...(stack === undefined ? {} : { stack }),
      handled: sanitized.handled,
      ...(sanitized.appVersion === undefined ? {} : { appVersion: sanitized.appVersion }),
    };
    runFork(publisher.publishException(payload).pipe(Effect.ignoreCause));
  };

  // Monitor rather than handle uncaughtException so Node/Electron keeps its crash exit behavior.
  const onUncaughtException = (error: unknown) => {
    const details = extractErrorDetails(error);
    reportException({
      source: "desktop.uncaughtException",
      type: details.type,
      message: details.message,
      ...(details.stack === undefined ? {} : { stack: details.stack }),
      handled: false,
    });
  };
  const onUnhandledRejection = (reason: unknown) => {
    const details = extractErrorDetails(reason);
    reportException({
      source: "desktop.unhandledRejection",
      type: details.type,
      message: details.message,
      ...(details.stack === undefined ? {} : { stack: details.stack }),
      handled: false,
    });
  };

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      process.on("uncaughtExceptionMonitor", onUncaughtException);
      process.on("unhandledRejection", onUnhandledRejection);
    }),
    () =>
      Effect.sync(() => {
        process.removeListener("uncaughtExceptionMonitor", onUncaughtException);
        process.removeListener("unhandledRejection", onUnhandledRejection);
      }),
  );

  yield* electronApp.on(
    "render-process-gone",
    (
      _event: Electron.Event,
      _webContents: Electron.WebContents,
      details: Electron.RenderProcessGoneDetails,
    ) => {
      if (details.reason === "clean-exit") return;
      reportException({
        source: "desktop.renderProcessGone",
        type: "RenderProcessGone",
        message: `Renderer process gone (reason: ${details.reason}, exitCode: ${details.exitCode})`,
        handled: false,
      });
    },
  );

  yield* electronApp.on(
    "child-process-gone",
    (_event: Electron.Event, details: Electron.Details) => {
      if (details.reason === "clean-exit") return;
      const service =
        typeof details.serviceName === "string" && details.serviceName.trim().length > 0
          ? `, service: ${details.serviceName.trim()}`
          : "";
      reportException({
        source: "desktop.childProcessGone",
        type: "ChildProcessGone",
        message: `Child process gone (type: ${details.type}, reason: ${details.reason}, exitCode: ${details.exitCode}${service})`,
        handled: false,
      });
    },
  );
});
