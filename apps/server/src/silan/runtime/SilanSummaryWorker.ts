import { SilanConversationId, type SilanRunId } from "@t3tools/contracts/silan/domain";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import type * as SqlError from "effect/sql/SqlError";

import {
  bytes,
  planSilanSummary,
  silanOutputBudget,
  SUMMARY_OUTPUT_TOKENS,
  SUMMARY_SOURCE_LIMIT,
} from "../context/SilanContext.ts";
import type { SilanPrompts } from "../context/SilanPrompts.ts";
import type { SilanMemoryConsolidator } from "../memory/SilanMemoryConsolidator.ts";
import type * as UnifiedMemoryStore from "../memory/SilanMemoryStore.ts";
import {
  MEMORY_CONSOLIDATION_JOB_PREFIX,
  WORKING_RULE_JOB_PREFIX,
  type SilanChannel,
  type SilanJob,
  type SilanOutbox,
} from "../foundation/SilanOutbox.ts";
import type { SilanRunStore } from "../foundation/SilanRunStore.ts";
import type { SilanOwner, SilanStore } from "../foundation/SilanStore.ts";
import { resolveLightweightReasoningEffort } from "../model/OpenAIResponsesDriver.ts";
import { SILAN_FIRST_OUTPUT_TIMEOUT_MS } from "../model/OpenAIStream.ts";
import {
  resolveSilanModelWindow,
  type SilanModelBinding,
  type SilanModelDriver,
} from "../model/SilanModelDriver.ts";
import type * as SilanRunControl from "./SilanRunControl.ts";
import type * as SilanService from "./SilanService.ts";
import { addCallUsage, runStreamRound, type RunUsage } from "./SilanStreamRound.ts";

// Reasoning models spend hidden tokens before the summary JSON; the reserve
// keeps max_tokens from truncating the reply while the 2048-byte text cap still
// bounds the summary body. Effort is also lowered where the model family honors it.
const SUMMARY_REASONING_RESERVE_TOKENS = 1_024;

type RuntimeRun = NonNullable<Effect.Success<ReturnType<SilanRunStore["Service"]["get"]>>>;

export interface SummaryWorkerDeps {
  readonly outbox: SilanOutbox["Service"];
  readonly prompts: SilanPrompts["Service"];
  readonly unifiedMemory: UnifiedMemoryStore.SilanMemoryStore["Service"];
  readonly consolidator: SilanMemoryConsolidator["Service"];
  readonly runs: SilanRunStore["Service"];
  readonly store: SilanStore["Service"];
  readonly model: SilanModelDriver["Service"];
  readonly control: SilanRunControl.SilanRunControl["Service"];
  readonly service: SilanService.SilanService["Service"];
  readonly executing: Set<SilanConversationId>;
  readonly usageByRun: Map<SilanRunId, RunUsage>;
  readonly fence: (
    job: SilanJob,
    run: RuntimeRun,
  ) => Effect.Effect<SilanOwner, "accessChanged" | SqlError.SqlError>;
  readonly claim: (channel: SilanChannel) => Effect.Effect<
    | { readonly channel: "summary"; readonly job: SilanJob; readonly run: RuntimeRun }
    | {
        readonly channel: "foreground";
        readonly job: SilanJob;
        readonly run: RuntimeRun;
        readonly sequence: number;
      }
    | undefined,
    SqlError.SqlError
  >;
  readonly scheduleIdleWake: (retryAfterMs: number) => void;
}

export function createSummaryWorker(deps: SummaryWorkerDeps) {
  const {
    outbox,
    prompts,
    unifiedMemory,
    consolidator,
    runs,
    store,
    model,
    control,
    service,
    executing,
    usageByRun,
    fence,
    claim,
    scheduleIdleWake,
  } = deps;

  const summarize = Effect.fn("SilanRuntime.summarize")(function* (
    job: SilanJob,
    run: RuntimeRun,
    binding: SilanModelBinding,
  ) {
    const signal = yield* control.signal(run.id);
    const skip = (reason: string) =>
      Effect.logWarning("Silan summary produced no checkpoint", {
        reason,
        runId: run.id,
        conversationId: run.conversationId,
      });
    const summaryWindow =
      binding.resolveContextWindow?.(binding.selection.model) ??
      resolveSilanModelWindow(binding.selection.model, {
        defaultModel: binding.selection.model,
        contextWindowTokens: binding.contextWindowTokens,
        maxOutputTokens: binding.maxOutputTokens,
        modelContextWindows: binding.modelContextWindows,
      });
    const { plan, epoch, minEpoch } = yield* outbox.transaction(
      Effect.gen(function* () {
        const owner = yield* fence(job, run);
        const epoch = yield* unifiedMemory.expireRules(owner);
        const runInput = yield* store.readRunInput(run, run.inputMessageId);
        if (!runInput) return yield* Effect.fail("accessChanged" as const);
        const checkpoint = yield* runs.checkpoint(run, epoch);
        const minEpoch = yield* unifiedMemory.inferenceEpoch(run);
        const candidates = yield* store.recentContextTurns(run, {
          after: checkpoint?.through ?? 0,
          before: runInput.ordinal,
          limit: SUMMARY_SOURCE_LIMIT,
          forSummary: true,
          minEpoch,
        });
        return {
          epoch,
          minEpoch,
          plan: planSilanSummary(
            checkpoint,
            candidates,
            summaryWindow.contextWindowTokens,
            prompts.compaction,
            summaryWindow.maxOutputTokens,
            yield* unifiedMemory.policyEvidenceMessages(run, [
              ...candidates.map(({ messageId }) => messageId),
              ...(checkpoint?.anchors.flatMap(({ sources }) =>
                sources.map(({ messageId }) => messageId),
              ) ?? []),
            ]),
          ),
        };
      }),
    );
    if (!plan) return;

    let outputBytes = 0;
    const firstOutputMs = binding.firstOutputTimeoutMs ?? SILAN_FIRST_OUTPUT_TIMEOUT_MS;
    const summaryReasoningEffort = resolveLightweightReasoningEffort(
      binding.selection.model,
      binding.reasoningEffort,
    );
    const summary = yield* runStreamRound(
      {
        selection: binding.selection,
        messages: plan.messages,
        maxTokens: Math.min(
          SUMMARY_OUTPUT_TOKENS + SUMMARY_REASONING_RESERVE_TOKENS,
          silanOutputBudget(summaryWindow.contextWindowTokens, summaryWindow.maxOutputTokens),
        ),
        ...(summaryReasoningEffort === undefined
          ? {}
          : { reasoningEffort: summaryReasoningEffort }),
      },
      binding,
      signal,
      (delta) => {
        outputBytes += bytes(delta);
        return outputBytes <= 2_048 ? Effect.void : Effect.fail("budgetExceeded" as const);
      },
    ).pipe(
      Effect.timeoutOrElse({
        // The summary shares the foreground's first-output policy, then one idle
        // window for the rest of the bounded reply.
        duration: Duration.millis(firstOutputMs + 120_000),
        orElse: () => Effect.fail("modelTimeout" as const),
      }),
      Effect.result,
    );

    if (Result.isFailure(summary)) {
      return yield* skip(
        summary.failure === "modelTimeout"
          ? "timeout"
          : summary.failure === "budgetExceeded"
            ? "truncated"
            : summary.failure === "accessChanged"
              ? "stale"
              : "modelError",
      );
    }
    const result = summary.success;
    const acc = usageByRun.get(run.id);
    if (acc) {
      addCallUsage(acc, result.usage);
    } else {
      const callUsage = result.usage;
      yield* outbox.transaction(
        runs.mergeUsage(run.id, {
          modelCalls: 1,
          inputTokens: callUsage?.inputTokens ?? 0,
          outputTokens: callUsage?.outputTokens ?? 0,
          ...(callUsage?.cachedInputTokens === undefined
            ? {}
            : { cachedInputTokens: callUsage.cachedInputTokens }),
          ...(callUsage?.reasoningTokens === undefined
            ? {}
            : { reasoningTokens: callUsage.reasoningTokens }),
          ...(callUsage?.costUsd === undefined ? {} : { costUsd: callUsage.costUsd }),
          durationMs: 0,
        }),
      );
    }
    if (result.truncated) return yield* skip("truncated");
    const decoded = plan.anchors(result.text);
    if ("reason" in decoded) return yield* skip(decoded.reason);
    const saved = yield* outbox.transaction(
      Effect.gen(function* () {
        const owner = yield* fence(job, run);
        if ((yield* unifiedMemory.expireRules(owner)) !== epoch) return false;
        return yield* store.saveContextCheckpoint(
          run,
          epoch,
          plan.previous,
          plan.sources,
          {
            through: plan.through,
            anchors: decoded.anchors,
          },
          minEpoch,
        );
      }),
    );
    if (!saved) return yield* skip("stale");
  });

  const executeSummary = Effect.fn("SilanRuntime.executeSummary")(() =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const next = yield* claim("summary");
        if (!next) return false;
        if (next.job.key.startsWith(WORKING_RULE_JOB_PREFIX)) {
          yield* service.mergeRunWorkingRule(next.job, next.run);
          return true;
        }
        if (next.job.key.startsWith(MEMORY_CONSOLIDATION_JOB_PREFIX)) {
          if (executing.size > 0) {
            yield* outbox.unclaim(next.job);
            return false;
          }
          const conversationId = SilanConversationId.make(
            next.job.key.slice(MEMORY_CONSOLIDATION_JOB_PREFIX.length),
          );
          const authorized = yield* Effect.result(control.fence(next.job, next.run));
          if (Result.isFailure(authorized)) {
            if (authorized.failure._tag === "SqlError") return yield* authorized.failure;
            yield* outbox.finish(next.job);
            return true;
          }
          const owner = authorized.success;
          const outcome = yield* restore(
            consolidator.runIdleConsolidation(owner, { conversationId }),
          ).pipe(Effect.exit);
          if (Exit.isFailure(outcome)) {
            yield* Effect.logWarning("Silan idle memory consolidation failed", {
              runId: next.run.id,
              conversationId,
              cause: Cause.squash(outcome.cause),
            });
            yield* outbox.finish(next.job);
            return true;
          }
          if (!outcome.value.ran) {
            if (outcome.value.skip) {
              yield* outbox.finish(next.job);
              return true;
            }
            scheduleIdleWake(outcome.value.retryAfterMs);
            yield* outbox.unclaim(next.job);
            return false;
          }
          yield* outbox.finish(next.job);
          if (outcome.value.mutated) {
            yield* service.publishMemoryChanged(owner);
          }
          return true;
        }
        const exit = yield* restore(
          model.binding.pipe(
            Effect.flatMap((binding) => Effect.scoped(summarize(next.job, next.run, binding))),
          ),
        ).pipe(Effect.exit);
        if (Exit.isFailure(exit)) {
          const error = Exit.findErrorOption(exit);
          yield* Effect.logWarning("Silan summary job failed", {
            reason:
              error._tag === "Some" && error.value === "accessChanged" ? "stale" : "modelError",
            runId: next.run.id,
            conversationId: next.run.conversationId,
          });
        }
        yield* outbox.finish(next.job);
        return true;
      }),
    ),
  );

  return { summarize, executeSummary };
}
