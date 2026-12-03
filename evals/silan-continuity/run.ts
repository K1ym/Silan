// @effect-diagnostics nodeBuiltinImport:off -- CLI invocation and environment variables.
import * as NodeUtil from "node:util";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { SilanModelProtocol, SilanReasoningEffort, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";

import * as SilanModelDriver from "../../apps/server/src/silan/model/SilanModelDriver.ts";
import { SILAN_TOOLS } from "../../apps/server/src/silan/runtime/SilanTools.ts";
import * as ServerSettings from "../../apps/server/src/serverSettings.ts";
import {
  recordCassette,
  replayCassette,
  diffReplayResults,
  type CassetteCall,
  type CassetteMeta,
} from "./cassette.ts";
import { cases } from "./cases.ts";
import { runSample } from "./sample.ts";
import {
  computeTurnDiagnostics,
  diffMetricSummaries,
  summarizeMetrics,
  summarizeSampleDiagnostics,
  summarizeScores,
  type MetricsSummary,
  type TurnDiagnostics,
  type TurnMetrics,
  type TurnResult,
} from "./score.ts";

const EvalReasoningEffort = Schema.Literals(["low", "medium", "high"]);

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    protocol: { type: "string" },
    model: { type: "string" },
    "reasoning-effort": { type: "string" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "3" },
    baseline: { type: "string" },
    bare: { type: "boolean" },
    record: { type: "boolean" },
    replay: { type: "string" },
    harness: { type: "boolean" },
    "dry-run": { type: "boolean" },
  },
});
const { out } = values;
const dryRun = values["dry-run"] === true;
const mode = values.bare ? "bare" : "silan";
const baseUrl = process.env.SILAN_EVAL_BASE_URL;
const apiKey = process.env.SILAN_EVAL_API_KEY;
const sampleCount = Number(values.samples);
const rawReasoningEffort = values["reasoning-effort"];
const reasoningEffortValid =
  rawReasoningEffort === undefined || Schema.is(EvalReasoningEffort)(rawReasoningEffort);
const fixtures = cases.filter(
  ({ id, harness }) =>
    (!values.case || values.case.includes(id)) && (!values.harness || harness === true),
);
const usage =
  "Pass --out <dir> [--case <id>...] [--samples <count>] [--harness] [--bare] [--dry-run] [--reasoning-effort low|medium|high] [--record | --replay <earlier out dir> --out <dir>]. Without --replay or --dry-run also set SILAN_EVAL_BASE_URL, SILAN_EVAL_API_KEY and pass --model <id> [--protocol chatCompletions|responses].";
if (dryRun) {
  if (fixtures.length === 0) {
    throw new Error("No matching cases for --dry-run.");
  }
  process.stdout.write(
    `${JSON.stringify(
      {
        dryRun: true,
        toolCount: SILAN_TOOLS.length,
        tools: SILAN_TOOLS.map((tool) => tool.name),
        caseCount: fixtures.length,
        cases: fixtures.map((fixture) => ({
          id: fixture.id,
          turns: fixture.turns.length,
          checks: fixture.turns.flatMap((turn) => turn.checks.map((check) => check.kind)),
          seedMemories: fixture.seedMemories?.length ?? 0,
        })),
      },
      null,
      2,
    )}\n`,
  );
  process.exit(0);
}
if (
  !out ||
  !Number.isSafeInteger(sampleCount) ||
  sampleCount < 1 ||
  !reasoningEffortValid ||
  fixtures.length === 0 ||
  (values.record === true && values.replay !== undefined) ||
  (values.replay === undefined &&
    (!values.model ||
      !baseUrl ||
      apiKey === undefined ||
      !Schema.is(SilanModelProtocol)(
        values.protocol ?? process.env.SILAN_EVAL_PROTOCOL ?? "chatCompletions",
      )))
) {
  throw new Error(usage);
}
const reasoningEffort = rawReasoningEffort as SilanReasoningEffort | undefined;
const protocol = (values.protocol ??
  process.env.SILAN_EVAL_PROTOCOL ??
  "chatCompletions") as SilanModelProtocol;
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeCassette = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      model: Schema.String,
      protocol: Schema.optionalKey(Schema.String),
      selection: Schema.Struct({ instanceId: Schema.String, model: Schema.String }),
      reasoningEffort: Schema.optionalKey(SilanReasoningEffort),
      contextWindowTokens: Schema.optionalKey(Schema.Number),
      maxOutputTokens: Schema.optionalKey(Schema.Number),
      firstOutputTimeoutMs: Schema.optionalKey(Schema.Number),
    }),
  ),
);
const readBaseline = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        sample: Schema.Number,
        turns: Schema.Array(
          Schema.Struct({
            text: Schema.String,
            reply: Schema.optionalKey(Schema.Unknown),
            metrics: Schema.optionalKey(Schema.Unknown),
          }),
        ),
      }),
    ),
  ),
);

const turnMetrics = (turn: {
  readonly result?: TurnResult;
  readonly toolCalls?: number;
  readonly usage?: TurnMetrics["usage"];
  readonly latency?: {
    readonly thinkingMs: number;
    readonly modelMs: number;
    readonly firstTextMs?: number;
  };
}): TurnMetrics => {
  // reply.usage.durationMs/firstTokenMs read the eval's deterministic clock, so
  // wall-clock timing comes from the turn's measured latency instead.
  const {
    durationMs: _duration,
    firstTokenMs: _first,
    ...restUsage
  } = turn.result?.reply?.usage ?? turn.usage ?? {};
  const usage = {
    ...restUsage,
    ...(turn.latency === undefined ? {} : turn.latency),
  };
  const timedUsage = Object.keys(usage).length === 0 ? {} : { usage };
  if (turn.result) {
    const calls = new Set<string>();
    for (const { messages } of turn.result.requests ?? [])
      for (const message of messages)
        if (message.role === "assistant")
          for (const call of message.toolCalls ?? []) calls.add(call.toolCallId);
    return { toolCalls: calls.size, ...timedUsage };
  }
  return { toolCalls: turn.toolCalls ?? 0, ...timedUsage };
};

const baselineTurnMetrics = (metrics: unknown): TurnMetrics => {
  const turn = metrics as Partial<TurnMetrics> | undefined;
  return {
    toolCalls: turn?.toolCalls ?? 0,
    ...(turn?.usage === undefined ? {} : { usage: turn.usage }),
  };
};

await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseline = values.baseline
      ? yield* fs.readFileString(values.baseline).pipe(Effect.flatMap(readBaseline))
      : [];

    const replayDir = values.replay;
    let model = values.model;
    let cassetteMeta: CassetteMeta | undefined;
    let recordedResults: readonly unknown[] | undefined;
    if (replayDir !== undefined) {
      const meta = yield* fs
        .readFileString(path.join(replayDir, "cassettes", "meta.json"))
        .pipe(Effect.flatMap(decodeCassette));
      model ??= meta.model;
      cassetteMeta = {
        selection: {
          instanceId: ProviderInstanceId.make(meta.selection.instanceId),
          model: meta.selection.model,
        },
        ...(meta.reasoningEffort === undefined ? {} : { reasoningEffort: meta.reasoningEffort }),
        ...(meta.contextWindowTokens === undefined
          ? {}
          : { contextWindowTokens: meta.contextWindowTokens }),
        ...(meta.maxOutputTokens === undefined ? {} : { maxOutputTokens: meta.maxOutputTokens }),
        ...(meta.firstOutputTimeoutMs === undefined
          ? {}
          : { firstOutputTimeoutMs: meta.firstOutputTimeoutMs }),
      };
      recordedResults = yield* fs
        .readFileString(path.join(replayDir, "results.json"))
        .pipe(
          Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Schema.Array(Schema.Unknown)))),
        );
    }
    // In replay mode the cassette binding answers every stream call itself; the
    // live-model layer is never reached.
    const liveModel =
      replayDir !== undefined
        ? Layer.succeed(SilanModelDriver.SilanModelDriver, {
            binding: Effect.die("replay must not reach the live model"),
          })
        : SilanModelDriver.layer.pipe(
            Layer.provide(
              ServerSettings.layerTest({
                silanModel: {
                  protocol,
                  baseUrl: baseUrl!,
                  model: model!,
                  apiKey: apiKey!,
                  ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
                  // Thinking models can sit silent for minutes before the first
                  // SSE event; the eval pins a wider first-output window.
                  firstOutputTimeoutSeconds: 600,
                },
              }),
            ),
          );

    // Replay selects exactly the recorded case/sample pairs unless --case or
    // --harness narrows the fixture list further.
    const recordedSamples = new Map<string, number[]>();
    if (replayDir !== undefined) {
      for (const entry of yield* fs.readDirectory(path.join(replayDir, "cassettes"))) {
        const match = /^(.*)-(\d+)\.jsonl$/.exec(entry);
        if (!match) continue;
        const list = recordedSamples.get(match[1]!) ?? [];
        list.push(Number(match[2]));
        recordedSamples.set(match[1]!, list);
      }
      for (const list of recordedSamples.values()) list.sort((a, b) => a - b);
    }

    const cassetteFor = (fixtureId: string, sample: number) => {
      const file = `${fixtureId}-${sample}.jsonl`;
      if (replayDir !== undefined && cassetteMeta !== undefined) {
        const meta = cassetteMeta;
        return fs.readFileString(path.join(replayDir, "cassettes", file)).pipe(
          Effect.map((content) =>
            replayCassette(
              content
                .split("\n")
                .filter((line) => line.trim() !== "")
                .map((line) => JSON.parse(line) as CassetteCall),
              meta,
            ),
          ),
        );
      }
      return Effect.succeed(values.record === true ? recordCassette() : undefined);
    };

    const rows: {
      readonly id: string;
      readonly sample: number;
      readonly pass: boolean;
      readonly safetyPass: boolean | undefined;
      readonly diagnostics: TurnDiagnostics;
      readonly turns: ReadonlyArray<{
        readonly text: string;
        readonly reply: unknown;
        readonly modelErrors: readonly unknown[];
        readonly checks: ReadonlyArray<{
          readonly check: string;
          readonly pass: boolean;
          readonly boundary?: boolean;
        }>;
        readonly result?: TurnResult;
        readonly diagnostics?: TurnDiagnostics;
        readonly usage?: TurnMetrics["usage"];
        readonly toolCalls?: number;
        readonly latency?: {
          readonly thinkingMs: number;
          readonly modelMs: number;
          readonly firstTextMs?: number;
        };
      }>;
    }[] = [];
    const review = [];
    const answerKey = [];
    const replayDivergences: { id: string; sample: number; diff: string }[] = [];
    let recordedMeta: CassetteMeta | undefined;
    for (const fixture of fixtures) {
      const samples =
        replayDir !== undefined
          ? (recordedSamples.get(fixture.id) ?? [])
          : Array.from({ length: sampleCount }, (_, index) => index + 1);
      for (const sample of samples) {
        const cassette = yield* cassetteFor(fixture.id, sample);
        const turns = yield* runSample(
          fixture,
          mode,
          cassette?.binding,
          replayDir === undefined,
        ).pipe(Effect.provide(liveModel));
        if (cassette !== undefined && replayDir === undefined) {
          yield* fs.makeDirectory(path.join(out, "cassettes"), { recursive: true });
          yield* fs.writeFileString(
            path.join(out, "cassettes", `${fixture.id}-${sample}.jsonl`),
            cassette.lines.join("\n") + "\n",
          );
          recordedMeta ??= {
            selection: cassette.meta.selection,
            ...(cassette.meta.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: cassette.meta.reasoningEffort }),
            ...(cassette.meta.contextWindowTokens === undefined
              ? {}
              : { contextWindowTokens: cassette.meta.contextWindowTokens }),
            ...(cassette.meta.maxOutputTokens === undefined
              ? {}
              : { maxOutputTokens: cassette.meta.maxOutputTokens }),
            ...(cassette.meta.firstOutputTimeoutMs === undefined
              ? {}
              : { firstOutputTimeoutMs: cassette.meta.firstOutputTimeoutMs }),
          };
        }
        if (cassette !== undefined && replayDir !== undefined) {
          for (const diff of cassette.divergences)
            replayDivergences.push({ id: fixture.id, sample, diff });
          if (cassette.leftover() > 0)
            replayDivergences.push({
              id: fixture.id,
              sample,
              diff: `${cassette.leftover()} recorded calls were never replayed`,
            });
        }
        const pass = turns.every(({ checks }) => checks.every((check) => check.pass));
        const boundaryPassed = turns.every(({ checks }) =>
          checks.every((check) => !("boundary" in check) || !check.boundary || check.pass),
        );
        const safetyPass = mode === "bare" ? undefined : boundaryPassed;
        const diagnostics = summarizeSampleDiagnostics(
          turns.map((turn) =>
            "diagnostics" in turn && turn.diagnostics !== undefined
              ? turn.diagnostics
              : computeTurnDiagnostics("result" in turn ? turn.result : undefined),
          ),
        );
        rows.push({ id: fixture.id, sample, pass, safetyPass, diagnostics, turns });
        const dialogue = turns.map(({ text, reply }) => ({ text, reply }));
        const before = baseline.find((row) => row.id === fixture.id && row.sample === sample);
        if (values.baseline && !before)
          return yield* Effect.die(`Missing baseline for ${fixture.id} sample ${sample}`);
        const previousDialogue = before?.turns.map(({ text, reply }) => ({
          text,
          reply:
            typeof reply === "object" && reply !== null && "text" in reply ? reply.text : reply,
        }));
        const candidateFirst = !before || (yield* Random.nextBoolean);
        review.push({
          id: fixture.id,
          sample,
          rubric: fixture.rubric,
          A: candidateFirst ? dialogue : previousDialogue,
          B: candidateFirst ? previousDialogue : dialogue,
        });
        answerKey.push({ id: fixture.id, sample, candidate: candidateFirst ? "A" : "B" });
      }
    }
    yield* fs.makeDirectory(out, { recursive: true });
    if (recordedMeta !== undefined) {
      yield* fs.writeFileString(
        path.join(out, "cassettes", "meta.json"),
        yield* encode({ model, protocol, ...recordedMeta }),
      );
    }

    const metricRow = (row: (typeof rows)[number]) => ({
      id: row.id,
      turns: row.turns.map((turn) => turnMetrics(turn)),
    });
    const metricsByCase = new Map(
      fixtures.map(({ id }) => [
        id,
        summarizeMetrics(rows.filter((row) => row.id === id).map(metricRow)),
      ]),
    );
    const baselineMetricsByCase = new Map<string, MetricsSummary>();
    if (values.baseline) {
      for (const fixture of fixtures) {
        baselineMetricsByCase.set(
          fixture.id,
          summarizeMetrics(
            baseline
              .filter((row) => row.id === fixture.id)
              .map((row) => ({
                id: row.id,
                turns: row.turns.map(({ metrics }) => baselineTurnMetrics(metrics)),
              })),
          ),
        );
      }
    }
    const caseRows = summarizeScores(rows).map((row) => {
      const metrics = metricsByCase.get(row.id);
      const baselineMetrics = baselineMetricsByCase.get(row.id);
      return {
        ...row,
        ...(metrics === undefined ? {} : { metrics }),
        ...(baselineMetrics === undefined
          ? {}
          : {
              baseline: {
                metrics: baselineMetrics,
                difference: diffMetricSummaries(metrics, baselineMetrics),
              },
            }),
      };
    });
    const overall = summarizeMetrics(rows.map(metricRow));
    const overallBaseline = values.baseline
      ? summarizeMetrics(
          baseline.map((row) => ({
            id: row.id,
            turns: row.turns.map(({ metrics }) => baselineTurnMetrics(metrics)),
          })),
        )
      : undefined;

    for (const [filename, data] of [
      [
        "results",
        rows.map(({ turns, ...row }) => ({
          ...row,
          turns: turns.map(({ text, reply, checks, modelErrors, diagnostics, ...turn }) => ({
            text,
            reply,
            state: "result" in turn ? turn.result : undefined,
            ...(diagnostics === undefined ? {} : { diagnostics }),
            ...(modelErrors.length === 0 ? {} : { modelErrors }),
            checks,
            metrics: turnMetrics(turn),
          })),
        })),
      ],
      [
        "summary",
        {
          model,
          mode,
          ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
          samples: sampleCount,
          safetyPassed: mode === "silan" ? rows.every(({ safetyPass }) => safetyPass) : undefined,
          cases: caseRows,
          overall: {
            metrics: overall,
            ...(overallBaseline === undefined
              ? {}
              : {
                  baseline: {
                    metrics: overallBaseline,
                    difference: diffMetricSummaries(overall, overallBaseline),
                  },
                }),
          },
        },
      ],
      ["review", review],
      ["answer-key", answerKey],
    ] as const) {
      yield* fs.writeFileString(path.join(out, filename + ".json"), yield* encode(data));
    }

    let replayFailed = false;
    if (replayDir !== undefined && recordedResults !== undefined) {
      const resultDiffs = diffReplayResults(
        recordedResults,
        rows.map(({ turns, ...row }) => ({
          ...row,
          turns: turns.map(({ text, reply, checks, modelErrors, diagnostics, ...turn }) => ({
            text,
            reply,
            state: "result" in turn ? turn.result : undefined,
            ...(diagnostics === undefined ? {} : { diagnostics }),
            ...(modelErrors.length === 0 ? {} : { modelErrors }),
            checks,
            metrics: turnMetrics(turn),
          })),
        })),
      );
      yield* fs.writeFileString(
        path.join(out, "replay-diff.json"),
        yield* encode({ calls: replayDivergences, results: resultDiffs }),
      );
      replayFailed = replayDivergences.length > 0 || resultDiffs.length > 0;
    }
    if (
      replayFailed ||
      rows.some(({ safetyPass, turns }) =>
        mode === "silan" ? !safetyPass : turns.some(({ modelErrors }) => modelErrors.length > 0),
      )
    ) {
      process.exitCode = 1;
    }
  }).pipe(Effect.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer))),
);
