import { AliceModelError } from "@t3tools/contracts/alice/protocol";
import * as Effect from "effect/Effect";
import * as Sse from "effect/encoding/Sse";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const HEADERS_TIMEOUT = "2 minutes";
const IDLE_TIMEOUT = "2 minutes";
const MAX_ERROR_BODY_BYTES = 16_384;
const MAX_ERROR_MESSAGE_LENGTH = 512;

const decodeError = Schema.decodeUnknownResult(
  Schema.fromJsonString(Schema.Struct({ error: Schema.Struct({ message: Schema.String }) })),
);

export function providerErrorMessage(body: string, apiKey: string, plainText = false) {
  const decoded = decodeError(body);
  const message = Result.isSuccess(decoded) ? decoded.success.error.message : plainText ? body : "";
  const key = apiKey.trim();
  const redacted = key === "" ? message : message.replaceAll(key, "[redacted]");
  return (
    redacted
      .replace(/[\s\p{Cc}]+/gu, " ")
      .trim()
      .slice(0, MAX_ERROR_MESSAGE_LENGTH) || undefined
  );
}

const readError = Effect.fn("AliceOpenAI.readError")(function* (
  response: HttpClientResponse.HttpClientResponse,
  apiKey: string,
) {
  let bytes = 0;
  const body = yield* response.stream.pipe(
    Stream.takeUntil((chunk) => (bytes += chunk.byteLength) > MAX_ERROR_BODY_BYTES, {
      excludeLast: true,
    }),
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (body, chunk) => body + chunk,
    ),
    Effect.orElseSucceed(() => ""),
    Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed("") }),
  );
  if (bytes > MAX_ERROR_BODY_BYTES) return;
  const mediaType = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  return providerErrorMessage(body, apiKey, mediaType === "text/plain");
});

const statusReason = (status: number): AliceModelError["reason"] => {
  switch (status) {
    case 401:
    case 403:
      return "authenticationFailed";
    case 404:
      return "modelNotFound";
    case 429:
      return "rateLimited";
    default:
      return "transportError";
  }
};

export function reportedCost(usage: { readonly cost?: unknown }) {
  const { cost } = usage;
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {};
}

export const openModelStream = Effect.fn("AliceOpenAI.openModelStream")(function* (
  request: HttpClientRequest.HttpClientRequest,
  apiKey: string,
  signal?: AbortSignal,
) {
  const http = yield* HttpClient.HttpClient;
  const fetch = yield* FetchHttpClient.Fetch;
  request = HttpClientRequest.accept(request, "text/event-stream");
  if (apiKey.trim() !== "") request = HttpClientRequest.bearerToken(request, apiKey);

  const response = yield* HttpClient.withScope(http)
    .execute(request)
    .pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      // The caller's signal can fire while the stream consumer is between pulls.
      Effect.provideService(
        FetchHttpClient.Fetch,
        signal === undefined
          ? fetch
          : (url, init) =>
              fetch(url, {
                ...init,
                signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
              }),
      ),
      Effect.mapError(() => new AliceModelError({ reason: "transportError" })),
      Effect.timeoutOrElse({
        duration: HEADERS_TIMEOUT,
        orElse: () => Effect.fail(new AliceModelError({ reason: "transportError" })),
      }),
    );
  const success = response.status >= 200 && response.status < 300;
  if (
    !success ||
    response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "text/event-stream"
  ) {
    const providerMessage = yield* readError(response, apiKey);
    return yield* new AliceModelError({
      reason: success ? "protocolError" : statusReason(response.status),
      status: response.status,
      ...(providerMessage === undefined ? {} : { providerMessage }),
    });
  }

  return response;
});

export const readSse = (response: HttpClientResponse.HttpClientResponse, maxFrameBytes: number) =>
  response.stream.pipe(
    Stream.mapError(() => new AliceModelError({ reason: "transportError" })),
    Stream.timeoutOrElse({
      duration: IDLE_TIMEOUT,
      orElse: () => Stream.fail(new AliceModelError({ reason: "transportError" })),
    }),
    Stream.decodeText({ encoding: "utf-8" }),
    Stream.pipeThroughChannel(Sse.decode({ maxEventSize: maxFrameBytes })),
    Stream.mapError((error) =>
      error._tag === "AliceModelError" ? error : new AliceModelError({ reason: "protocolError" }),
    ),
  );
