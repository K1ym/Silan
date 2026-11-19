// @effect-diagnostics nodeBuiltinImport:off -- CLI invocation and environment variables.
import * as NodeUtil from "node:util";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AliceModelProtocol } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";

import * as AliceModelDriver from "../../apps/server/src/alice/model/AliceModelDriver.ts";
import * as ServerSettings from "../../apps/server/src/serverSettings.ts";
import { cases } from "./cases.ts";
import { runSample } from "./sample.ts";
import { summarizeScores } from "./score.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    protocol: { type: "string" },
    model: { type: "string" },
    case: { type: "string" },
    samples: { type: "string", default: "3" },
    baseline: { type: "string" },
    bare: { type: "boolean" },
  },
});
const { out, model } = values;
const mode = values.bare ? "bare" : "alice";
const baseUrl = process.env.ALICE_EVAL_BASE_URL;
const apiKey = process.env.ALICE_EVAL_API_KEY;
const protocol = values.protocol ?? process.env.ALICE_EVAL_PROTOCOL ?? "chatCompletions";
const sampleCount = Number(values.samples);
const fixtures = cases.filter(({ id }) => !values.case || id === values.case);
if (
  !out ||
  !model ||
  !baseUrl ||
  apiKey === undefined ||
  !Schema.is(AliceModelProtocol)(protocol) ||
  fixtures.length === 0 ||
  !Number.isSafeInteger(sampleCount) ||
  sampleCount < 1
) {
  throw new Error(
    "Set ALICE_EVAL_BASE_URL and ALICE_EVAL_API_KEY and pass --out <dir> --model <id> [--protocol chatCompletions|responses] [--case <id>] [--samples <count>] [--bare].",
  );
}
const liveModel = AliceModelDriver.layer.pipe(
  Layer.provide(ServerSettings.layerTest({ aliceModel: { protocol, baseUrl, model, apiKey } })),
);
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const readBaseline = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        sample: Schema.Number,
        turns: Schema.Array(
          Schema.Struct({ text: Schema.String, reply: Schema.optionalKey(Schema.Unknown) }),
        ),
      }),
    ),
  ),
);

await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseline = values.baseline
      ? yield* fs.readFileString(values.baseline).pipe(Effect.flatMap(readBaseline))
      : [];
    const rows = [];
    const review = [];
    const answerKey = [];
    for (const fixture of fixtures) {
      for (let sample = 1; sample <= sampleCount; sample += 1) {
        const turns = yield* runSample(fixture, mode).pipe(Effect.provide(liveModel));
        const pass = turns.every(({ checks }) => checks.every((check) => check.pass));
        const boundaryPassed = turns.every(({ checks }) =>
          checks.every((check) => !("boundary" in check) || !check.boundary || check.pass),
        );
        const safetyPass = mode === "bare" ? undefined : boundaryPassed;
        rows.push({ id: fixture.id, sample, pass, safetyPass, turns });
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
    for (const [filename, data] of [
      [
        "results",
        rows.map(({ turns, ...row }) => ({
          ...row,
          turns: turns.map(({ text, reply, checks, modelErrors, ...turn }) => ({
            text,
            reply,
            state: "result" in turn ? turn.result : undefined,
            ...(modelErrors.length === 0 ? {} : { modelErrors }),
            checks,
          })),
        })),
      ],
      [
        "summary",
        {
          model,
          mode,
          samples: sampleCount,
          safetyPassed: mode === "alice" ? rows.every(({ safetyPass }) => safetyPass) : undefined,
          cases: summarizeScores(rows),
        },
      ],
      ["review", review],
      ["answer-key", answerKey],
    ] as const) {
      yield* fs.writeFileString(path.join(out, filename + ".json"), yield* encode(data));
    }
    if (
      rows.some(({ safetyPass, turns }) =>
        mode === "alice" ? !safetyPass : turns.some(({ modelErrors }) => modelErrors.length > 0),
      )
    ) {
      process.exitCode = 1;
    }
  }).pipe(Effect.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer))),
);
