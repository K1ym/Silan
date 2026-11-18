import { CommandId } from "@t3tools/contracts";
import { isWellFormedUnicode } from "@t3tools/contracts/alice/domain";
import type {
  AliceModelMessage,
  AliceModelRequest,
  AliceModelToolCall,
  AliceRunFailure,
} from "@t3tools/contracts/alice/protocol";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  ALICE_MAX_TOOL_CALLS,
  ALICE_TOOL_RESULT_BUDGET,
  aliceOutputBudget,
  bytes,
  compileAliceContext,
  OWNER_CONTEXT_CANDIDATE_LIMIT,
  planAliceSummary,
  RECENT_TURN_LIMIT,
  SUMMARY_OUTPUT_TOKENS,
  SUMMARY_SOURCE_LIMIT,
} from "../context/AliceContext.ts";
import { AlicePrompts } from "../context/AlicePrompts.ts";
import { AliceMatters } from "../memory/AliceMatters.ts";
import { AliceMemoryStore } from "../memory/AliceMemory.ts";
import { AliceMemoryIndex } from "../memory/AliceMemoryIndex.ts";
import { AliceUnderstandingStore } from "../memory/AliceUnderstanding.ts";
import { AliceOutbox, type AliceChannel, type AliceJob } from "../foundation/AliceOutbox.ts";
import { AliceRunStore, type AliceModelBinding } from "../foundation/AliceRunStore.ts";
import { AliceStore } from "../foundation/AliceStore.ts";
import { AliceModelDriver } from "../model/AliceModelDriver.ts";
import * as AliceRunControl from "./AliceRunControl.ts";
import * as AliceService from "./AliceService.ts";
import { ALICE_TOOLS, executeAliceTool, materialMetadata } from "./AliceTools.ts";

const MAX_MODEL_ROUNDS = ALICE_MAX_TOOL_CALLS + 1;
const MAX_ROUND_CALLS = 4;
const MAX_ANSWER_BYTES = 65_536;
const MAX_MODEL_EVENTS = 16_384;
const encodeArguments = Schema.encodeSync(Schema.fromJsonString(Schema.JsonObject));

const make = Effect.gen(function* () {
  const outbox = yield* AliceOutbox;
  const prompts = yield* AlicePrompts;
  const matters = yield* AliceMatters;
  const memory = yield* AliceMemoryStore;
  const memoryIndex = yield* AliceMemoryIndex;
  const understanding = yield* AliceUnderstandingStore;
  const runs = yield* AliceRunStore;
  const store = yield* AliceStore;
  const model = yield* AliceModelDriver;
  const control = yield* AliceRunControl.AliceRunControl;
  const service = yield* AliceService.AliceService;

  type Run = NonNullable<Effect.Success<ReturnType<typeof runs.get>>>;
  type PendingTerminal = {
    readonly job: AliceJob;
    readonly run: Run;
    readonly status: "completed" | "failed" | "interrupted";
    readonly failure: AliceRunFailure | null;
    readonly truncated: boolean;
  };
  const pending = new Map<string, PendingTerminal>();

  const fence = Effect.fn("AliceRuntime.fence")(
    control.fence,
    Effect.catchTags({ AliceAccessDeniedError: () => Effect.fail("accessChanged" as const) }),
  );

  const fenceRunning = Effect.fn("AliceRuntime.fenceRunning")(
    control.fenceRunning,
    Effect.catchTags({ AliceAccessDeniedError: () => Effect.fail("accessChanged" as const) }),
  );

  const round = Effect.fn("AliceRuntime.round")(function* (
    request: AliceModelRequest,
    binding: AliceModelBinding,
    signal: AbortSignal,
    onText: (delta: string) => Effect.Effect<void, AliceRunFailure>,
  ) {
    const requestedAt = yield* Clock.currentTimeMillis;
    let eventCount = 0;
    let text = "";
    let started = false;
    let stop: string | undefined;
    let reachedOutputCap = false;
    const calls: AliceModelToolCall[] = [];
    const ids = new Set<string>();
    const indexes = new Set<number>();
    yield* model.stream(request, { binding, signal }).pipe(
      Stream.mapError((error): AliceRunFailure => {
        switch (error.reason) {
          case "unconfigured":
            return "modelUnavailable";
          case "protocolError":
          case "invalidToolCallArguments":
            return "invalidResponse";
          default:
            return "modelFailed";
        }
      }),
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          eventCount += 1;
          if (eventCount > MAX_MODEL_EVENTS) return yield* Effect.fail("budgetExceeded" as const);
          if (stop !== undefined || (event.type === "responseStarted" ? started : !started)) {
            return yield* Effect.fail("invalidResponse" as const);
          }
          switch (event.type) {
            case "responseStarted":
              started = true;
              break;
            case "textDelta":
              if (!isWellFormedUnicode(event.text))
                return yield* Effect.fail("invalidResponse" as const);
              if (text === "") {
                const firstTextAt = yield* Clock.currentTimeMillis;
                yield* Effect.annotateCurrentSpan("alice.first_text_ms", firstTextAt - requestedAt);
              }
              yield* onText(event.text);
              text += event.text;
              break;
            case "toolCallDelta":
              break;
            case "toolCallCompleted": {
              const { type: _type, ...call } = event;
              if (
                !request.tools?.length ||
                ids.has(call.toolCallId) ||
                indexes.has(call.index) ||
                call.toolCallId.length > 128 ||
                call.toolName.length > 128 ||
                bytes(encodeArguments(call.arguments)) > 2_048 ||
                calls.length === MAX_ROUND_CALLS
              )
                return yield* Effect.fail("invalidResponse" as const);
              ids.add(call.toolCallId);
              indexes.add(call.index);
              calls.push(call);
              break;
            }
            case "completed":
              stop = event.finishReason;
              reachedOutputCap =
                event.usage !== undefined &&
                event.usage.outputTokens >= (request.maxTokens ?? aliceOutputBudget());
              break;
          }
        }),
      ),
      Effect.scoped,
    );
    if (stop === "length") return { text, calls: [], truncated: true };
    if (!((stop === "stop" && calls.length === 0) || (stop === "tool_calls" && calls.length > 0))) {
      return yield* Effect.fail("invalidResponse" as const);
    }
    return { text, calls: reachedOutputCap ? [] : calls, truncated: reachedOutputCap };
  });

  const loadBasis = Effect.fn("AliceRuntime.loadBasis")(function* (run: Run, epoch: number) {
    const runInput = yield* store.readRunInput(run, run.inputMessageId);
    if (!runInput) return yield* Effect.fail("accessChanged" as const);
    const checkpoint = yield* runs.checkpoint(run, epoch);
    const recent = yield* store.recentContextTurns(run, {
      after: checkpoint?.through ?? 0,
      before: runInput.ordinal,
      limit: RECENT_TURN_LIMIT,
    });
    const materials = (yield* runs.materials(run.id)).map(materialMetadata);
    return { epoch, checkpoint, recent, materials, input: runInput.input };
  });

  const foreground = Effect.fn("AliceRuntime.foreground")(function* (job: AliceJob, initial: Run) {
    let epoch = initial.epoch;
    const signal = yield* control.signal(initial.id);
    let basis: Effect.Success<ReturnType<typeof loadBasis>> | undefined;
    let exchangeEpoch: number | undefined;
    let visibleText = initial.text;
    let partialReply = visibleText;
    let outputBytes = bytes(initial.text);
    let toolCalls = 0;
    let resultBytes = 0;
    const exchange: AliceModelMessage[] = [];

    for (let iteration = 0; iteration < MAX_MODEL_ROUNDS; iteration += 1) {
      const {
        contextBasis,
        conversation,
        recalled,
        recalledMemories,
        activeMatters,
        ownerUnderstanding,
        ownerMatters,
      } = yield* outbox.transaction(
        Effect.gen(function* () {
          const owner = yield* fenceRunning(job, initial);
          const currentEpoch = yield* store.readEpoch(owner);
          if (
            epoch !== currentEpoch &&
            !(yield* runs.advanceContextEpoch(initial, job.lease, currentEpoch))
          ) {
            return yield* Effect.fail("accessChanged" as const);
          }
          const contextBasis =
            basis?.epoch === currentEpoch ? basis : yield* loadBasis(initial, currentEpoch);
          const conversation = yield* store.readConversation(owner, initial.conversationId);
          const activeMatters = yield* matters.forContext(
            initial,
            contextBasis.input,
            contextBasis.checkpoint?.matters,
          );
          const [focusedMatter] = activeMatters;
          const recallScope = focusedMatter ? { ...initial, matterId: focusedMatter.id } : initial;
          return {
            contextBasis,
            conversation,
            activeMatters,
            ownerUnderstanding: yield* memoryIndex.activeOwnerUnderstanding(
              initial,
              OWNER_CONTEXT_CANDIDATE_LIMIT,
            ),
            ownerMatters: yield* matters.activeForContext(initial, OWNER_CONTEXT_CANDIDATE_LIMIT),
            recalled: yield* memoryIndex.retrieve(recallScope, contextBasis.input),
            recalledMemories: yield* memory.retrieve(recallScope, contextBasis.input),
          };
        }),
      );
      const rebuilt = basis !== contextBasis;
      if (rebuilt && basis) {
        partialReply = visibleText;
        if (exchangeEpoch !== contextBasis.epoch) exchange.length = 0;
      }
      basis = contextBasis;
      epoch = basis.epoch;
      const run = { ...initial, epoch };
      exchangeEpoch = basis.epoch;
      const contextStartedAt = yield* Clock.currentTimeMillis;
      const context = compileAliceContext({
        ...basis,
        partialReply,
        conversation: {
          conversationId: conversation.id,
          title: conversation.title,
          revision: conversation.revision,
        },
        system: prompts.system,
        recalled,
        recalledMemories,
        matters: activeMatters,
        ownerUnderstanding,
        ownerMatters,
        tools: ALICE_TOOLS,
        exchange,
        ...(run.binding.contextWindowTokens === undefined
          ? {}
          : { window: run.binding.contextWindowTokens }),
      });
      const contextAssembledAt = yield* Clock.currentTimeMillis;
      if (!context) return yield* Effect.fail("budgetExceeded" as const);
      if (rebuilt && context.compact) {
        yield* outbox
          .transaction(
            Effect.gen(function* () {
              yield* fence(job, run);
              yield* outbox.enqueue("summary", run.conversationId, run.id);
            }),
          )
          .pipe(Effect.andThen(outbox.wake("summary")), Effect.uninterruptible);
      }
      const result = yield* round(
        {
          selection: run.binding.selection,
          messages: context.messages,
          tools: ALICE_TOOLS,
          maxTokens: aliceOutputBudget(run.binding.contextWindowTokens),
        },
        run.binding,
        signal,
        (delta) =>
          Effect.gen(function* () {
            outputBytes += bytes(delta);
            if (outputBytes > MAX_ANSWER_BYTES)
              return yield* Effect.fail("budgetExceeded" as const);
            yield* outbox
              .transaction(
                Effect.gen(function* () {
                  yield* fence(job, run);
                  if (!(yield* runs.append(run.id, job.lease, delta))) {
                    return yield* Effect.fail("accessChanged" as const);
                  }
                }),
              )
              .pipe(
                Effect.mapError((error) =>
                  typeof error === "string" ? error : ("modelFailed" as const),
                ),
                Effect.andThen(runs.publish(run.conversationId)),
                Effect.uninterruptible,
              );
            visibleText += delta;
          }),
      ).pipe(
        Effect.withSpan("AliceRuntime.generate", {
          attributes: {
            "alice.input_tokens_estimate": context.estimatedInput,
            "alice.context_ms": contextAssembledAt - contextStartedAt,
            "alice.round": iteration + 1,
          },
        }),
      );
      if (result.truncated) {
        if (!visibleText) return yield* Effect.fail("budgetExceeded" as const);
        return true;
      }
      if (result.calls.length === 0) {
        if (visibleText === initial.text) return yield* Effect.fail("invalidResponse" as const);
        return false;
      }
      toolCalls += result.calls.length;
      if (iteration + 1 === MAX_MODEL_ROUNDS || toolCalls > ALICE_MAX_TOOL_CALLS) {
        return yield* Effect.fail("budgetExceeded" as const);
      }
      exchange.push({ role: "assistant", content: result.text || null, toolCalls: result.calls });
      for (const call of result.calls) {
        let nextEpoch = run.epoch;
        const commandId = CommandId.make(
          `alice:${run.id}:${initial.sequence}:${iteration}:${call.index}`,
        );
        const { response, activity } = yield* executeAliceTool(call, {
          userEvidence: { id: run.inputMessageId, text: contextBasis.input },
          listUnderstanding: (before) =>
            outbox
              .transaction(
                Effect.gen(function* () {
                  const owner = yield* control.fenceRunning(job, run);
                  return yield* understanding.listForRun(owner, {
                    conversationId: run.conversationId,
                    ...(before === undefined ? {} : { before }),
                  });
                }),
              )
              .pipe(Effect.catchTags({ SqlError: Effect.die })),
          changeUnderstanding: (change) =>
            service.mutateRunUnderstanding(job, run, { commandId, change }).pipe(
              Effect.tap((result) =>
                Effect.sync(() => {
                  nextEpoch = Math.max(run.epoch, result.scopeContextEpoch);
                }),
              ),
            ),
          listMatters: (before) =>
            outbox
              .transaction(
                Effect.gen(function* () {
                  const owner = yield* control.fenceRunning(job, run);
                  return yield* matters.list(owner, before === undefined ? {} : { before }, 4);
                }),
              )
              .pipe(Effect.catchTags({ SqlError: Effect.die })),
          changeMatter: (change) =>
            service.mutateRunMatter(job, run, { commandId, change }).pipe(
              Effect.tap((result) =>
                Effect.sync(() => {
                  nextEpoch = Math.max(run.epoch, result.scopeContextEpoch);
                }),
              ),
            ),
          changeMemory: (change) =>
            service.mutateRunMemory(job, run, { commandId, change }).pipe(
              Effect.tap((result) =>
                Effect.sync(() => {
                  nextEpoch = Math.max(run.epoch, result.scopeContextEpoch);
                }),
              ),
            ),
          setConversationTitle: (input) =>
            service.setRunConversationTitle(job, run, {
              ...input,
              commandId,
            }),
          loadMaterial: (id) =>
            outbox
              .transaction(
                Effect.gen(function* () {
                  yield* fenceRunning(job, run);
                  return (yield* runs.materials(run.id)).find(
                    (material) => material.materialId === id,
                  );
                }),
              )
              .pipe(
                Effect.mapError((error) =>
                  error === "accessChanged" ? ("denied" as const) : ("failed" as const),
                ),
              ),
        });
        if (activity) {
          yield* outbox
            .transaction(runs.recordActivity(run.id, job.lease, activity))
            .pipe(Effect.andThen(runs.publish(run.conversationId)), Effect.uninterruptible);
        }
        resultBytes += bytes(response.content);
        if (resultBytes > ALICE_TOOL_RESULT_BUDGET)
          return yield* Effect.fail("budgetExceeded" as const);
        if (nextEpoch !== run.epoch) {
          epoch = nextEpoch;
          partialReply = visibleText;
          exchangeEpoch = nextEpoch;
          exchange.length = 0;
          exchange.push({ role: "assistant", content: null, toolCalls: [call] }, response);
          break;
        }
        exchange.push(response);
      }
    }
  });

  const summarize = Effect.fn("AliceRuntime.summarize")(function* (job: AliceJob, run: Run) {
    const signal = yield* control.signal(run.id);
    const { plan, epoch } = yield* outbox.transaction(
      Effect.gen(function* () {
        const owner = yield* fence(job, run);
        const epoch = yield* store.readEpoch(owner);
        const runInput = yield* store.readRunInput(run, run.inputMessageId);
        if (!runInput) return yield* Effect.fail("accessChanged" as const);
        const checkpoint = yield* runs.checkpoint(run, epoch);
        const candidates = yield* store.recentContextTurns(run, {
          after: checkpoint?.through ?? 0,
          before: runInput.ordinal,
          limit: SUMMARY_SOURCE_LIMIT,
          forSummary: true,
        });
        return {
          epoch,
          plan: planAliceSummary(
            checkpoint,
            candidates,
            run.binding.contextWindowTokens,
            prompts.compaction,
            yield* matters.forContext(run, runInput.input, checkpoint?.matters),
          ),
        };
      }),
    );
    if (!plan) return;

    let outputBytes = 0;
    const summary = yield* round(
      {
        selection: run.binding.selection,
        messages: plan.messages,
        maxTokens: SUMMARY_OUTPUT_TOKENS,
      },
      run.binding,
      signal,
      (delta) => {
        outputBytes += bytes(delta);
        return outputBytes <= 2_048 ? Effect.void : Effect.fail("budgetExceeded" as const);
      },
    ).pipe(
      Effect.timeoutOrElse({
        duration: "15 seconds",
        orElse: () => Effect.fail("modelFailed" as const),
      }),
      Effect.option,
    );

    if (summary._tag === "None" || summary.value.truncated) return;
    const anchors = plan.anchors(summary.value.text);
    if (!anchors) return;
    yield* outbox.transaction(
      Effect.gen(function* () {
        yield* fence(job, run);
        yield* store.saveContextCheckpoint(run, epoch, plan.previous, plan.sources, {
          through: plan.through,
          anchors,
          matters: plan.matterAnchors,
        });
      }),
    );
  });

  const commitTerminal = Effect.fn("AliceRuntime.commitTerminal")(function* (
    terminal: PendingTerminal,
  ) {
    const { job, run, status, failure, truncated } = terminal;
    yield* outbox.transaction(
      Effect.gen(function* () {
        if (!(yield* outbox.owns(job))) return;
        const current = yield* runs.get(run.id);
        const authorized =
          current !== undefined && (yield* fence(job, current).pipe(Effect.isSuccess));
        yield* runs.settle(
          run.id,
          job.lease,
          authorized ? status : "failed",
          authorized ? failure : "accessChanged",
          authorized && truncated,
        );
        yield* outbox.finish(job);
      }),
    );
    pending.delete(job.lease);
    yield* runs.publish(run.conversationId);
  }, Effect.uninterruptible);

  const executeOne = Effect.fn("AliceRuntime.executeOne")((channel: AliceChannel) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const pendingTerminal =
          channel === "foreground" ? pending.values().next().value : undefined;
        if (pendingTerminal) {
          yield* commitTerminal(pendingTerminal);
          return true;
        }
        const claim = yield* outbox.transaction(
          Effect.gen(function* () {
            const job = yield* outbox.claim(channel);
            if (!job) return undefined;
            const run = yield* runs.get(job.runId);
            if (!run) return yield* Effect.die("Missing Alice outbox run");
            if (channel === "foreground" && !(yield* runs.start(run.id, job.lease))) {
              return yield* Effect.die("Alice queued run has already started");
            }
            return { job, run };
          }),
        );
        if (!claim) return false;
        const { job, run } = claim;

        if (channel === "summary") {
          yield* restore(Effect.scoped(summarize(job, run))).pipe(Effect.exit);
          yield* outbox.finish(job);
          return true;
        }

        yield* runs.publish(run.conversationId);
        const exit = yield* restore(
          Effect.scoped(foreground(job, run)).pipe(
            Effect.timeoutOrElse({
              duration: "5 minutes",
              orElse: () => Effect.fail("modelFailed" as const),
            }),
          ),
        ).pipe(Effect.exit);
        const interrupted = Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause);
        const error = Exit.findErrorOption(exit);
        const failure =
          Exit.isSuccess(exit) || interrupted
            ? null
            : error._tag === "Some" && typeof error.value === "string"
              ? error.value
              : "modelFailed";
        const terminal: PendingTerminal = {
          job,
          run,
          status: interrupted ? "interrupted" : failure === null ? "completed" : "failed",
          failure,
          truncated: Exit.isSuccess(exit) && exit.value === true,
        };
        // Keep the finished outcome until its fenced transaction commits.
        pending.set(job.lease, terminal);
        yield* commitTerminal(terminal);
        return true;
      }),
    ),
  );

  const drain = Effect.fn("AliceRuntime.drain")(function* (channel: AliceChannel) {
    let pending = yield* executeOne(channel);
    while (pending) pending = yield* executeOne(channel);
  });

  const work = (channel: AliceChannel) =>
    Effect.forever(
      drain(channel).pipe(
        Effect.andThen(outbox.awaitWork(channel)),
        Effect.catchCause(() =>
          Effect.logError("Alice outbox could not process pending work", { channel }).pipe(
            Effect.andThen(Effect.sleep("1 second")),
          ),
        ),
      ),
    );

  const recover = outbox.transaction(
    Effect.gen(function* () {
      yield* runs.recover();
      yield* outbox.recover();
    }),
  );

  return { executeOne, drain, recover, work };
});

export class AliceRuntime extends Context.Service<AliceRuntime, Effect.Success<typeof make>>()(
  "t3/alice/runtime/AliceRuntime",
) {}

export const layer = Layer.effect(AliceRuntime, make);
