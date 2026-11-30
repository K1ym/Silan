import { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import { request } from "@t3tools/client-runtime/rpc";
import {
  WS_METHODS,
  type ClientExceptionReportInput,
  type ClientExceptionSource,
  type EnvironmentId,
} from "@t3tools/contracts";
import {
  createExceptionRateLimiter,
  extractErrorDetails,
  sanitizeExceptionReport,
} from "@t3tools/shared/exceptionTelemetry";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { APP_VERSION } from "../branding";
import { isElectron } from "../env";

const REPORT_TIMEOUT_MS = 10_000;
const MAX_PENDING_EXCEPTIONS = 16;
const IGNORED_BROWSER_ERROR_MESSAGES = [
  "ResizeObserver loop limit exceeded",
  "ResizeObserver loop completed with undelivered notifications.",
] as const;

interface ClientExceptionTelemetryGate {
  readonly environmentId: EnvironmentId | null;
  readonly enabled: boolean;
}

const DEFAULT_GATE: ClientExceptionTelemetryGate = {
  environmentId: null,
  enabled: false,
};

let readTelemetryGate: () => ClientExceptionTelemetryGate = () => DEFAULT_GATE;

// Registered from appInit to avoid importing state atoms into connection/runtime.
export function configureClientExceptionTelemetryGate(
  getter: () => ClientExceptionTelemetryGate,
): void {
  readTelemetryGate = getter;
}

const clientExceptionLimiter = createExceptionRateLimiter();
const preStartBuffer: Array<ClientExceptionReportInput> = [];
let activeEnqueue: ((payload: ClientExceptionReportInput) => void) | null = null;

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

export function reportClientException(input: {
  readonly source: ClientExceptionSource;
  readonly error: unknown;
  readonly handled?: boolean;
  readonly filename?: string;
  readonly lineno?: number;
  readonly colno?: number;
}): void {
  if (typeof window === "undefined") return;
  if (!readTelemetryGate().enabled) return;

  const details = extractErrorDetails(input.error);
  if (IGNORED_BROWSER_ERROR_MESSAGES.some((ignored) => details.message.includes(ignored))) {
    return;
  }

  const syntheticStack =
    details.stack ??
    (input.filename
      ? `    at ${input.filename}:${input.lineno ?? 0}:${input.colno ?? 0}`
      : undefined);

  const surface = isElectron ? "desktop" : "web";
  const sanitized = sanitizeExceptionReport(
    {
      source: input.source,
      type: details.type,
      message: details.message,
      ...(syntheticStack === undefined ? {} : { stack: syntheticStack }),
      handled: input.handled ?? false,
      surface,
      appVersion: APP_VERSION,
    },
    { webOrigin: window.location.origin },
  );

  if (!clientExceptionLimiter.shouldAllow(sanitized.fingerprint)) return;

  const stack = formatSanitizedStack(sanitized.frames);
  const payload: ClientExceptionReportInput = {
    source: input.source,
    type: sanitized.type,
    message: sanitized.message,
    ...(stack === undefined ? {} : { stack }),
    handled: sanitized.handled,
    surface,
    ...(sanitized.appVersion === undefined ? {} : { appVersion: sanitized.appVersion }),
  };

  if (activeEnqueue !== null) {
    activeEnqueue(payload);
  } else {
    preStartBuffer.push(payload);
    if (preStartBuffer.length > MAX_PENDING_EXCEPTIONS) {
      preStartBuffer.shift();
    }
  }
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    if (typeof window === "undefined") {
      return;
    }

    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const queue = yield* Queue.sliding<ClientExceptionReportInput>(MAX_PENDING_EXCEPTIONS);

    const onError = (event: ErrorEvent) => {
      reportClientException({
        source: "web.error",
        error: event.error ?? event.message,
        handled: false,
        ...(event.filename ? { filename: event.filename } : {}),
        ...(typeof event.lineno === "number" ? { lineno: event.lineno } : {}),
        ...(typeof event.colno === "number" ? { colno: event.colno } : {}),
      });
    };

    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      reportClientException({
        source: "web.unhandledRejection",
        error: event.reason,
        handled: false,
      });
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const enqueue = (payload: ClientExceptionReportInput) => {
          Queue.offerUnsafe(queue, payload);
        };
        activeEnqueue = enqueue;
        while (preStartBuffer.length > 0) {
          const item = preStartBuffer.shift();
          if (item !== undefined) enqueue(item);
        }
        window.addEventListener("error", onError);
        window.addEventListener("unhandledrejection", onUnhandledRejection);
        return enqueue;
      }),
      (enqueue) =>
        Effect.sync(() => {
          if (activeEnqueue === enqueue) {
            activeEnqueue = null;
          }
          window.removeEventListener("error", onError);
          window.removeEventListener("unhandledrejection", onUnhandledRejection);
        }),
    );

    yield* Stream.fromQueue(queue).pipe(
      Stream.runForEach((payload) => {
        const gate = readTelemetryGate();
        if (!gate.enabled || gate.environmentId === null) return Effect.void;
        return registry
          .run(gate.environmentId, request(WS_METHODS.serverReportClientException, payload))
          .pipe(Effect.timeout(`${REPORT_TIMEOUT_MS} millis`), Effect.ignoreCause);
      }),
      Effect.forkScoped,
    );
  }),
);
