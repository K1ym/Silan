import { CommandId } from "@t3tools/contracts";
import {
  isWellFormedUnicode,
  type AliceConversationId,
  type AliceWorkObjectId,
} from "@t3tools/contracts/alice/domain";
import type {
  AliceModelMessage,
  AliceModelRequest,
  AliceModelReasoningItem,
  AliceModelToolCall,
  AliceRunFailure,
} from "@t3tools/contracts/alice/protocol";
import { AliceWorkError } from "@t3tools/contracts/alice/work";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type * as SqlError from "effect/sql/SqlError";

import {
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
import {
  AliceOutbox,
  WORKING_RULE_JOB_PREFIX,
  type AliceChannel,
  type AliceJob,
} from "../foundation/AliceOutbox.ts";
import { AliceRunStore } from "../foundation/AliceRunStore.ts";
import { AliceStore, type AliceOwner } from "../foundation/AliceStore.ts";
import { resolveNamedNote } from "../execution/AliceActionGate.ts";
import {
  AliceWorkerScheduler,
  FOREGROUND_WORKERS,
  type YieldForWork,
} from "../execution/AliceWorkerScheduler.ts";
import { AliceNotes } from "../workspace/AliceNotes.ts";
import { AliceModelDriver, type AliceModelBinding } from "../model/AliceModelDriver.ts";
import * as AliceRunControl from "./AliceRunControl.ts";
import * as AliceService from "./AliceService.ts";
import { ALICE_TOOLS, executeAliceTool, materialMetadata, writeCallTarget } from "./AliceTools.ts";

const MAX_TOOL_ROUNDS = 64;
const MAX_ROUND_CALLS = 4;
const MAX_ANSWER_BYTES = 65_536;
const RUN_TIMEOUT = Duration.minutes(5);
const FINAL_REPLY_TIMEOUT = Duration.seconds(10);
const FINAL_REPLY_RESERVE_MS = 15_000;
const FINAL_REPLY_TOKENS = 512;
const BUDGET_REPLY = "I reached this turn’s limit and couldn’t finish.";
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
  const notes = yield* AliceNotes;
  const scheduler = yield* AliceWorkerScheduler;

  type Run = NonNullable<Effect.Success<ReturnType<typeof runs.get>>>;
  type RunText = Effect.Success<ReturnType<typeof control.openText>>;
  const claimGate = yield* Semaphore.make(1);
  // A stopped run loses its lease before its model stream has necessarily exited.
  const executing = new Set<AliceConversationId>();
  type PendingTerminal = {
    readonly job: AliceJob;
    readonly run: Run;
    readonly text: RunText;
    readonly status: "completed" | "failed" | "interrupted";
    readonly failure: AliceRunFailure | null;
    readonly outcome?: { readonly truncated?: boolean; readonly budgetLimited?: boolean };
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
    onToolCall: Effect.Effect<void, AliceRunFailure> = Effect.void,
    onStarted: Effect.Effect<void, AliceRunFailure | SqlError.SqlError> = Effect.void,
  ) {
    const requestedAt = yield* Clock.currentTimeMillis;
    let eventCount = 0;
    let text = "";
    let started = false;
    let stop: string | undefined;
    let reasoning: ReadonlyArray<AliceModelReasoningItem> | undefined;
    let reachedOutputCap = false;
    const calls: AliceModelToolCall[] = [];
    const ids = new Set<string>();
    const indexes = new Set<number>();
    yield* binding.stream(request, signal).pipe(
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
              yield* onStarted;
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
              yield* onToolCall;
              break;
            }
            case "completed":
              stop = event.finishReason;
              reasoning = event.reasoning;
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
    return { text, calls: reachedOutputCap ? [] : calls, truncated: reachedOutputCap, reasoning };
  });

  const loadBasis = Effect.fn("AliceRuntime.loadBasis")(function* (
    run: Run,
    owner: AliceOwner,
    epoch: number,
  ) {
    const runInput = yield* store.readRunInput(run, run.inputMessageId);
    if (!runInput) return yield* Effect.fail("accessChanged" as const);
    const checkpoint = yield* runs.checkpoint(run, epoch);
    const recent = yield* store.recentContextTurns(run, {
      after: checkpoint?.through ?? 0,
      before: runInput.ordinal,
      limit: RECENT_TURN_LIMIT,
      minEpoch: yield* understanding.inferenceEpoch(run),
    });
    const materials = (yield* runs.materials(run.id)).map(materialMetadata);
    const noteReference = yield* loadNoteReference(owner, runInput.noteReference);
    return {
      epoch,
      checkpoint,
      recent,
      materials,
      input: runInput.input,
      ...(noteReference ? { noteReference } : {}),
      inputMessageId: run.inputMessageId,
    };
  });

  const loadNoteReference = Effect.fn("AliceRuntime.loadNoteReference")(function* (
    owner: AliceOwner,
    selected: NonNullable<Effect.Success<ReturnType<typeof store.readRunInput>>>["noteReference"],
  ) {
    const preview =
      selected &&
      (yield* notes
        .exportMarkdown(Effect.succeed(owner), {
          objectId: selected.objectId,
          ...(selected.blockIds ? { blockIds: selected.blockIds } : {}),
          expectedRevision: selected.revision,
          limitBytes: 256,
        })
        .pipe(Effect.option));
    return (
      selected && {
        ...selected,
        ...(preview?._tag === "Some"
          ? { title: preview.value.title, excerpt: preview.value.markdown }
          : { unavailableAtRevision: true as const }),
      }
    );
  });

  const pendingSteering = Effect.fn("AliceRuntime.pendingSteering")(function* (run: Run) {
    const pending = [];
    for (const item of yield* runs.steering(run.id, "queued")) {
      const owner = yield* store.resolveRunOwner(item.sessionId).pipe(Effect.option);
      if (owner._tag === "None") break;
      const input = yield* store.readRunInput(run, item.inputMessageId);
      if (!input) break;
      pending.push({
        ...item,
        input: input.input,
        noteReference: yield* loadNoteReference(owner.value, input.noteReference),
        materials: yield* runs.materials(item.id),
      });
    }
    return pending;
  });

  // Keep the queued fallback until the provider acknowledges the request that carries it.
  const consumeSteering = Effect.fn("AliceRuntime.consumeSteering")(
    function* (
      job: AliceJob,
      run: Run,
      text: RunText,
      selected: Effect.Success<ReturnType<typeof pendingSteering>>,
    ) {
      if (selected.length === 0) return;
      text.sequence = yield* outbox.transaction(
        Effect.gen(function* () {
          yield* fenceRunning(job, run);
          for (const item of selected) {
            yield* runs.consumeSteering(run, item.id);
          }
          yield* outbox.retireQueuedForeground(selected.map(({ id }) => id));
          return yield* runs.position(run);
        }),
      );
      yield* runs.publish(run.conversationId);
    },
    (effect) => control.synchronizeText(Effect.uninterruptible(effect)),
  );

  const foreground = Effect.fn("AliceRuntime.foreground")(function* (
    job: AliceJob,
    initial: Run,
    text: RunText,
    binding: AliceModelBinding,
    yieldForWork: YieldForWork,
  ) {
    let epoch = initial.epoch;
    const signal = yield* control.signal(initial.id);
    let basis: Effect.Success<ReturnType<typeof loadBasis>> | undefined;
    let exchangeEpoch: number | undefined;
    let visibleText = initial.text;
    let partialReply = visibleText;
    let outputBytes = bytes(initial.text);
    let budgetLimited = false;
    let omittedToolRounds = false;
    const toolDeadline =
      (yield* Clock.currentTimeMillis) + Duration.toMillis(RUN_TIMEOUT) - FINAL_REPLY_RESERVE_MS;
    const callCounts = new Map<string, number>();
    const namedNotes = new Set<AliceWorkObjectId>();
    const workFileReads = new Set<string>();
    let exchange: AliceModelMessage[][] = [];
    const steered: Effect.Success<ReturnType<typeof pendingSteering>> = [];
    const pushText = Effect.fnUntraced(function* (delta: string, maxBytes: number) {
      const byteLength = bytes(delta);
      if (outputBytes + byteLength > maxBytes) return yield* Effect.fail("budgetExceeded" as const);
      yield* control.pushText(text, delta, byteLength);
      outputBytes += byteLength;
      visibleText += delta;
    });

    for (let iteration = 0; ; iteration += 1) {
      const finalizing =
        budgetLimited ||
        iteration === MAX_TOOL_ROUNDS ||
        (yield* Clock.currentTimeMillis) >= toolDeadline;
      const {
        contextBasis,
        conversation,
        recalled,
        recalledMemories,
        activeMatters,
        ownerUnderstanding,
        ownerMatters,
        workingDefaults,
      } = yield* outbox.transaction(
        Effect.gen(function* () {
          const owner = yield* fenceRunning(job, initial);
          const currentEpoch = yield* understanding.expireRules(owner);
          if (
            epoch !== currentEpoch &&
            !(yield* runs.advanceContextEpoch(initial, job.lease, currentEpoch))
          ) {
            return yield* Effect.fail("accessChanged" as const);
          }
          const contextBasis =
            basis?.epoch === currentEpoch ? basis : yield* loadBasis(initial, owner, currentEpoch);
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
            workingDefaults: yield* understanding.workingDefaults(initial),
            recalled: yield* memoryIndex.retrieve(recallScope, contextBasis.input),
            recalledMemories: yield* memory.retrieve(recallScope, contextBasis.input),
          };
        }),
      );
      const rebuilt = basis !== contextBasis;
      if (rebuilt && basis) {
        partialReply = visibleText;
        if (exchangeEpoch !== contextBasis.epoch) {
          exchange = exchange.filter((group) => group[0]?.role === "user");
          omittedToolRounds = false;
        }
      }
      basis = contextBasis;
      epoch = basis.epoch;
      const run = { ...initial, epoch };
      exchangeEpoch = basis.epoch;
      const contextStartedAt = yield* Clock.currentTimeMillis;
      const maxTokens = aliceOutputBudget(
        binding.contextWindowTokens,
        finalizing
          ? Math.min(FINAL_REPLY_TOKENS, binding.maxOutputTokens ?? FINAL_REPLY_TOKENS)
          : binding.maxOutputTokens,
      );
      const compile = (pending: typeof steered) => {
        const steer = [...steered, ...pending];
        const steeringNotes = steer.flatMap(({ inputMessageId, noteReference }) =>
          noteReference ? [{ inputMessageId, ...noteReference }] : [],
        );
        return compileAliceContext({
          ...contextBasis,
          materials: [
            ...contextBasis.materials,
            ...steer.flatMap(({ materials }) => materials.map(materialMetadata)),
          ],
          ...(steeringNotes.length ? { steeringNotes } : {}),
          ...(steer.length
            ? { steeringMessageIds: steer.map(({ inputMessageId }) => inputMessageId) }
            : {}),
          partialReply,
          conversation: {
            conversationId: conversation.id,
            title: conversation.title,
            revision: conversation.revision,
          },
          system: {
            ...prompts.system,
            content:
              prompts.system.content +
              (omittedToolRounds
                ? "\nEarlier tool results were omitted to fit this request."
                : "") +
              (finalizing
                ? "\nThis turn reached its limit and tools are unavailable. Reply now using the available evidence. Say plainly what you could not finish."
                : ""),
          },
          recalled,
          recalledMemories,
          matters: activeMatters,
          ownerUnderstanding,
          ownerMatters,
          workingDefaults,
          tools: finalizing ? [] : ALICE_TOOLS,
          exchange: [
            ...exchange.flat(),
            ...pending.map(({ input }): AliceModelMessage => ({ role: "user", content: input })),
          ],
          ...(binding.contextWindowTokens === undefined
            ? {}
            : { window: binding.contextWindowTokens }),
          maxOutputTokens: maxTokens,
        });
      };
      const { context, selected, timeRemaining } = yield* control.synchronizeText(
        outbox.transaction(
          Effect.gen(function* () {
            yield* fenceRunning(job, run);
            const selected = yield* pendingSteering(run);
            let context = compile(selected);
            while (!context) {
              const oldestToolRound = exchange.findIndex((group) => group[0]?.role === "assistant");
              if (oldestToolRound !== -1) {
                const [omitted] = exchange.splice(oldestToolRound, 1);
                partialReply += omitted?.[0]?.content ?? "";
                omittedToolRounds = true;
              } else if (selected.length > 0) {
                selected.pop();
              } else {
                break;
              }
              context = compile(selected);
            }
            const timeRemaining = toolDeadline - (yield* Clock.currentTimeMillis);
            text.sequence = yield* runs.position(run);
            if (rebuilt && context?.compact) {
              yield* outbox.enqueue("summary", run.conversationId, run.id);
            }
            return { context, selected, timeRemaining };
          }),
        ),
      );
      const contextAssembledAt = yield* Clock.currentTimeMillis;
      if (rebuilt && context?.compact) yield* outbox.wake("summary");
      const answerStart = visibleText.length;
      const answer =
        context && (finalizing || timeRemaining > 0)
          ? yield* round(
              {
                selection: binding.selection,
                messages: context.messages,
                ...(finalizing ? {} : { tools: ALICE_TOOLS }),
                maxTokens,
              },
              binding,
              signal,
              (delta) => pushText(delta, MAX_ANSWER_BYTES - bytes(BUDGET_REPLY) - 2),
              control.flushText(text),
              selected.length === 0
                ? Effect.void
                : consumeSteering(job, run, text, selected).pipe(
                    Effect.tap(() =>
                      Effect.sync(() => {
                        steered.push(...selected);
                        exchange.push(
                          selected.map(({ input }) => ({ role: "user", content: input })),
                        );
                      }),
                    ),
                  ),
            ).pipe(
              Effect.timeoutOrElse({
                duration: finalizing ? FINAL_REPLY_TIMEOUT : Duration.millis(timeRemaining),
                orElse: () => Effect.fail("budgetExceeded" as const),
              }),
              Effect.withSpan("AliceRuntime.generate", {
                attributes: {
                  "alice.input_tokens_estimate": context.estimatedInput,
                  "alice.context_ms": contextAssembledAt - contextStartedAt,
                  "alice.round": iteration + 1,
                },
              }),
              Effect.result,
            )
          : Result.fail("budgetExceeded" as const);
      if (finalizing) {
        if (Result.isFailure(answer) && answer.failure === "accessChanged")
          return yield* Effect.fail(answer.failure);
        if (Result.isFailure(answer) || !visibleText.slice(answerStart).trim()) {
          const fallback = visibleText ? "\n\n" + BUDGET_REPLY : BUDGET_REPLY;
          if (outputBytes + bytes(fallback) <= MAX_ANSWER_BYTES)
            yield* pushText(fallback, MAX_ANSWER_BYTES);
        }
        return {
          budgetLimited: true,
          truncated: Result.isSuccess(answer) && answer.success.truncated,
        };
      }
      if (Result.isFailure(answer)) {
        if (answer.failure !== "budgetExceeded") return yield* Effect.fail(answer.failure);
        yield* control.flushText(text);
        budgetLimited = true;
        partialReply += visibleText.slice(answerStart);
        continue;
      }
      const result = answer.success;
      if (result.truncated) {
        if (visibleText.trim()) return { truncated: true };
        yield* control.flushText(text);
        budgetLimited = true;
        continue;
      }
      if (result.calls.length === 0) {
        if (visibleText === initial.text) return yield* Effect.fail("invalidResponse" as const);
        return {};
      }
      yield* control.flushText(text);
      let assistantContent = result.text || null;
      const echoedCalls: AliceModelToolCall[] = [];
      const responses: AliceModelMessage[] = [];
      for (const call of result.calls) {
        let nextEpoch = run.epoch;
        const fingerprints = [stableStringify([call.toolName, call.arguments])];
        const target = writeCallTarget(call);
        if (target) fingerprints.push(stableStringify(["write", call.toolName, target]));
        let repeated = false;
        for (const fingerprint of fingerprints) {
          const count = (callCounts.get(fingerprint) ?? 0) + 1;
          callCounts.set(fingerprint, count);
          repeated ||= count >= 3;
        }
        const commandId = CommandId.make(
          `alice:${run.id}:${initial.sequence}:${iteration}:${call.index}`,
        );
        const { response, activity, redactCall } = yield* executeAliceTool(call, {
          repeated,
          proposeWork: (input) => service.proposeRunWork(job, run, commandId, input),
          startWork: (input) => service.startRunWork(job, run, commandId, input),
          checkWork: (workId) => service.checkRunWork(job, run, workId),
          cancelWork: (input) => service.cancelRunWork(job, run, commandId, input),
          verifyWork: (input) => yieldForWork(service.verifyRunWork(job, run, commandId, input)),
          readWorkFile: (input) =>
            yieldForWork(service.readRunWorkFile(job, run, input)).pipe(
              Effect.tap(({ path, sha256 }) =>
                Effect.sync(() => {
                  workFileReads.add(`${input.workId}:${input.attempt}:${sha256}:${path}`);
                }),
              ),
            ),
          recordJudgement: (input) =>
            workFileReads.has(`${input.workId}:${input.attempt}:${input.sha256}:${input.path}`)
              ? yieldForWork(service.recordRunWorkJudgement(job, run, commandId, input))
              : Effect.fail(new AliceWorkError({ reason: "invalidEvidence" })),

          userEvidence: steered.length
            ? { id: steered.at(-1)!.inputMessageId, text: steered.at(-1)!.input }
            : { id: run.inputMessageId, text: contextBasis.input },
          notes: {
            findNotes: (input) =>
              service.findRunNotePages(job, run, input).pipe(
                Effect.tap((result) =>
                  Effect.sync(() => {
                    if (input.after !== undefined) return;
                    const named = resolveNamedNote(
                      steered.at(-1)?.input ?? contextBasis.input,
                      input.query,
                      result,
                    );
                    if (named) namedNotes.add(named);
                  }),
                ),
              ),
            readNote: (input) => service.exportRunNoteMarkdown(job, run, input),
            createNote: (input) => service.createRunNote(job, run, { ...input, commandId }),
            appendToNote: (input) =>
              service.appendRunNote(
                job,
                run,
                { ...input, commandId },
                namedNotes.has(input.objectId),
              ),
          },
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
                  return yield* matters.list(owner, before === undefined ? {} : { before }, true);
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
                  return (yield* runs.materials(run.id, true)).find(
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
        const echoedCall = redactCall ? { ...call, arguments: {} } : call;
        if (redactCall) assistantContent = null;
        if (activity) {
          yield* outbox
            .transaction(runs.recordActivity(run.id, job.lease, activity))
            .pipe(Effect.andThen(runs.publish(run.conversationId)), Effect.uninterruptible);
        }
        if (nextEpoch !== run.epoch) {
          epoch = nextEpoch;
          partialReply = visibleText;
          exchangeEpoch = nextEpoch;
          exchange = exchange.filter((group) => group[0]?.role === "user");
          omittedToolRounds = false;
          echoedCalls.length = 0;
          responses.length = 0;
          assistantContent = null;
        }
        echoedCalls.push(echoedCall);
        responses.push(response);
        if (nextEpoch !== run.epoch) {
          break;
        }
      }
      exchange.push([
        {
          role: "assistant",
          content: assistantContent,
          toolCalls: echoedCalls,
          ...(epoch !== run.epoch || result.reasoning === undefined
            ? {}
            : { reasoning: result.reasoning }),
        },
        ...responses,
      ]);
    }
  });

  const summarize = Effect.fn("AliceRuntime.summarize")(function* (
    job: AliceJob,
    run: Run,
    binding: AliceModelBinding,
  ) {
    const signal = yield* control.signal(run.id);
    const { plan, epoch, minEpoch } = yield* outbox.transaction(
      Effect.gen(function* () {
        const owner = yield* fence(job, run);
        const epoch = yield* understanding.expireRules(owner);
        const runInput = yield* store.readRunInput(run, run.inputMessageId);
        if (!runInput) return yield* Effect.fail("accessChanged" as const);
        const checkpoint = yield* runs.checkpoint(run, epoch);
        const minEpoch = yield* understanding.inferenceEpoch(run);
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
          plan: planAliceSummary(
            checkpoint,
            candidates,
            binding.contextWindowTokens,
            prompts.compaction,
            yield* matters.forContext(run, runInput.input, checkpoint?.matters),
            binding.maxOutputTokens,
            yield* understanding.policyEvidenceMessages(run, [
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
    const summary = yield* round(
      {
        selection: binding.selection,
        messages: plan.messages,
        maxTokens: Math.min(
          SUMMARY_OUTPUT_TOKENS,
          aliceOutputBudget(binding.contextWindowTokens, binding.maxOutputTokens),
        ),
      },
      binding,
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
        const owner = yield* fence(job, run);
        if ((yield* understanding.expireRules(owner)) !== epoch) return;
        yield* store.saveContextCheckpoint(
          run,
          epoch,
          plan.previous,
          plan.sources,
          {
            through: plan.through,
            anchors,
            matters: plan.matterAnchors,
          },
          minEpoch,
        );
      }),
    );
  });

  const commitTerminal = Effect.fn("AliceRuntime.commitTerminal")(function* (
    terminal: PendingTerminal,
  ) {
    const { job, run, text, status, failure, outcome } = terminal;
    yield* control.synchronizeText(
      Effect.gen(function* () {
        yield* outbox.transaction(
          Effect.gen(function* () {
            if (!(yield* outbox.owns(job))) return;
            const authorized = yield* control
              .authorizeRun(run)
              .pipe(
                Effect.as(true),
                Effect.catchTags({ AliceAccessDeniedError: () => Effect.succeed(false) }),
              );
            if (authorized) {
              yield* control.writeText(text);
            } else if (text.deltas.length) {
              yield* runs.skipText(run, text.sequence + 1);
            }
            yield* runs.settle(
              run.id,
              job.lease,
              authorized ? status : "failed",
              authorized ? failure : "accessChanged",
              authorized ? outcome : undefined,
            );
            yield* outbox.finish(job);
          }),
        );
        control.closeText(text);
        pending.delete(job.lease);
        yield* runs.publish(run.conversationId);
      }),
    );
  }, Effect.uninterruptible);

  const claim = Effect.fn("AliceRuntime.claim")(function* (channel: AliceChannel) {
    return yield* outbox.transaction(
      Effect.gen(function* () {
        const job = yield* outbox.claim(channel, executing);
        if (!job) return undefined;
        const run = yield* runs.get(job.runId);
        if (!run) return yield* Effect.die("Missing Alice outbox run");
        if (channel === "summary") return { channel, job, run } as const;
        if (!(yield* runs.start(run.id, job.lease))) {
          return yield* Effect.die("Alice queued run has already started");
        }
        // Every nonempty delta consumes at least one byte of the run's answer budget.
        const sequence = yield* runs.reserveTextSequence(run, 2 * MAX_ANSWER_BYTES);
        return { channel, job, run, sequence } as const;
      }),
    );
  });

  const nextForeground = Effect.fn("AliceRuntime.nextForeground")(function* () {
    const next = yield* claim("foreground");
    if (next?.channel === "foreground") {
      executing.add(next.run.conversationId);
      return next;
    }
    const terminal = pending.values().next().value;
    if (!terminal) return false;
    yield* commitTerminal(terminal);
    return true;
  }, claimGate.withPermit);

  const executeForeground = Effect.fn("AliceRuntime.executeForeground")(
    (yieldForWork: YieldForWork) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const next = yield* nextForeground();
          if (typeof next === "boolean") return next;
          const { job, run, sequence } = next;
          const text = yield* control.openText(job, run, sequence);
          yield* runs.publish(run.conversationId);
          yield* outbox.wake("foreground");
          const exit = yield* restore(
            model.binding.pipe(
              Effect.mapError(() => "modelUnavailable" as const),
              Effect.flatMap((binding) =>
                Effect.scoped(foreground(job, run, text, binding, yieldForWork)),
              ),
              Effect.raceFirst(control.flushOnTimer(text)),
              Effect.timeoutOrElse({
                duration: RUN_TIMEOUT,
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
            text,
            status: interrupted ? "interrupted" : failure === null ? "completed" : "failed",
            failure,
            ...(Exit.isSuccess(exit) ? { outcome: exit.value } : {}),
          };
          yield* claimGate.withPermit(
            Effect.gen(function* () {
              executing.delete(run.conversationId);
              pending.set(job.lease, terminal);
              yield* commitTerminal(terminal);
            }),
          );
          return true;
        }),
      ),
  );

  const executeSummary = Effect.fn("AliceRuntime.executeSummary")(() =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const next = yield* claim("summary");
        if (!next) return false;
        if (next.job.key.startsWith(WORKING_RULE_JOB_PREFIX)) {
          yield* service.mergeRunWorkingRule(next.job, next.run);
          return true;
        }
        yield* restore(
          model.binding.pipe(
            Effect.flatMap((binding) => Effect.scoped(summarize(next.job, next.run, binding))),
          ),
        ).pipe(Effect.exit);
        yield* outbox.finish(next.job);
        return true;
      }),
    ),
  );

  const executeOne = Effect.fn("AliceRuntime.executeOne")((channel: AliceChannel) =>
    channel === "foreground" ? scheduler.withForeground(executeForeground) : executeSummary(),
  );

  const drain = Effect.fn("AliceRuntime.drain")(function* (channel: AliceChannel) {
    let pending = yield* executeOne(channel);
    while (pending) pending = yield* executeOne(channel);
  });

  const workLoop = (channel: AliceChannel) =>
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

  const work = Effect.fn("AliceRuntime.work")((channel: AliceChannel) =>
    channel === "summary"
      ? workLoop(channel)
      : Effect.forEach(Array.from({ length: FOREGROUND_WORKERS }), () => workLoop(channel), {
          concurrency: "unbounded",
          discard: true,
        }),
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
