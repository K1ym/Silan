import { type SilanReasoningEffort, TextGenerationError } from "@t3tools/contracts";
import { isWellFormedUnicode } from "@t3tools/contracts/silan/domain";
import type { SilanModelRequest } from "@t3tools/contracts/silan/protocol";
import type {
  ThreadTitleGenerationInput,
  ThreadTitleGenerationResult,
} from "@t3tools/provider-core/server/textGeneration";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { silanOutputBudget } from "../context/SilanContext.ts";
import { SILAN_FIRST_OUTPUT_TIMEOUT_MS } from "../model/OpenAIStream.ts";
import type { SilanModelBinding } from "../model/SilanModelDriver.ts";

const AUTO_TITLE_REASONING_EFFORT = "minimal" as const;
const AUTO_TITLE_OUTPUT_TOKENS = 256;
// Reasoning models spend hidden tokens before the JSON reply; keep a reserve so
// max_tokens does not truncate the output while AUTO_TITLE_MAX_BYTES bounds text.
const AUTO_TITLE_REASONING_RESERVE_TOKENS = 4_096;
const AUTO_TITLE_MAX_BYTES = 2_048;
const AUTO_TITLE_TIMEOUT = Duration.seconds(30);

const utf8Encoder = new TextEncoder();

export function resolveAutoTitleReasoningEffort(
  requestedReasoningEffort: SilanReasoningEffort | null | undefined,
): SilanReasoningEffort | null {
  if (requestedReasoningEffort === "none") return "none";
  if (requestedReasoningEffort === null) return null;
  return AUTO_TITLE_REASONING_EFFORT;
}

const streamStructuredText = Effect.fn("SilanAutoTitle.streamStructuredText")(function* (
  binding: SilanModelBinding,
  request: SilanModelRequest,
  operation: TextGenerationOperations.Operation,
  signal: AbortSignal,
) {
  let started = false;
  let stop: string | undefined;
  let text = "";
  let outputBytes = 0;
  yield* binding.stream(request, signal).pipe(
    Stream.mapError(
      (error) =>
        new TextGenerationError({
          operation,
          detail: error.providerMessage ?? `Silan model error (${error.reason}).`,
          cause: error,
        }),
    ),
    Stream.runForEach((event) =>
      Effect.gen(function* () {
        if (stop !== undefined || (event.type === "responseStarted" ? started : !started)) {
          return yield* new TextGenerationError({
            operation,
            detail: "Silan model returned an invalid event sequence.",
          });
        }
        switch (event.type) {
          case "responseStarted":
            started = true;
            break;
          case "reasoningDelta":
            break;
          case "textDelta":
            if (!isWellFormedUnicode(event.text)) {
              return yield* new TextGenerationError({
                operation,
                detail: "Silan model returned invalid Unicode.",
              });
            }
            outputBytes += utf8Encoder.encode(event.text).byteLength;
            if (outputBytes > AUTO_TITLE_MAX_BYTES) {
              return yield* new TextGenerationError({
                operation,
                detail: "Silan title output exceeded size limit.",
              });
            }
            text += event.text;
            break;
          case "toolCallDelta":
          case "toolCallCompleted":
            return yield* new TextGenerationError({
              operation,
              detail: "Silan title generation received unexpected tool call.",
            });
          case "completed":
            stop = event.finishReason;
            break;
        }
      }),
    ),
    Effect.scoped,
  );
  if (stop !== "stop") {
    return yield* new TextGenerationError({
      operation,
      detail:
        stop === "length"
          ? "Silan title generation truncated before completion."
          : "Silan title generation did not complete cleanly.",
    });
  }
  return text;
});

export const generateSilanThreadTitle = Effect.fn("SilanAutoTitle.generateSilanThreadTitle")(
  function* (options: {
    readonly binding: SilanModelBinding;
    readonly model: string;
    readonly reasoningEffort: SilanReasoningEffort | null;
    readonly input: ThreadTitleGenerationInput;
    readonly timeout?: Duration.Input | undefined;
  }): Effect.fn.Return<ThreadTitleGenerationResult, TextGenerationError> {
    const timeout = Duration.fromInputUnsafe(options.timeout ?? AUTO_TITLE_TIMEOUT);
    const firstOutputMs = Math.min(
      options.binding.firstOutputTimeoutMs ?? SILAN_FIRST_OUTPUT_TIMEOUT_MS,
      Math.max(1, Duration.toMillis(timeout)),
    );
    const maxTokens = Math.min(
      AUTO_TITLE_OUTPUT_TOKENS + AUTO_TITLE_REASONING_RESERVE_TOKENS,
      silanOutputBudget(options.binding.contextWindowTokens, options.binding.maxOutputTokens),
    );
    const runner: TextGenerationOperations.Runner = (request) =>
      Effect.scoped(
        Effect.gen(function* () {
          const controller = yield* Effect.acquireRelease(
            Effect.sync(() => new AbortController()),
            (abortController) => Effect.sync(() => abortController.abort()),
          );
          const text = yield* streamStructuredText(
            options.binding,
            {
              selection: {
                instanceId: options.binding.selection.instanceId,
                model: options.model || options.binding.selection.model,
              },
              messages: [{ role: "user", content: request.prompt }],
              maxTokens,
              reasoningEffort: options.reasoningEffort,
              firstOutputTimeoutMs: firstOutputMs,
            },
            request.operation,
            controller.signal,
          ).pipe(
            Effect.timeoutOrElse({
              duration: timeout,
              orElse: () =>
                Effect.fail(
                  new TextGenerationError({
                    operation: request.operation,
                    detail: "Silan title generation timed out.",
                  }),
                ),
            }),
          );
          return yield* TextGenerationOperations.decodeJsonReply(request, "Silan", text);
        }),
      );
    const textGeneration = TextGenerationOperations.fromRunner("Silan", runner);
    return yield* textGeneration.generateThreadTitle(options.input);
  },
);
