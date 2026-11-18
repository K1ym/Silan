// @effect-diagnostics nodeBuiltinImport:off -- CLI invocation and environment variables.
import * as NodeUtil from "node:util";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import type { AliceModelMessage, AliceRunProjection } from "@t3tools/contracts/alice/protocol";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as Alice from "../../apps/server/src/alice/layer.ts";
import { AliceModelDriver } from "../../apps/server/src/alice/model/AliceModelDriver.ts";
import { connect } from "../../apps/server/src/alice/model/OpenAICompatibleDriver.ts";
import { AliceRuntime } from "../../apps/server/src/alice/runtime/AliceRuntime.ts";
import { AliceService } from "../../apps/server/src/alice/runtime/AliceService.ts";
import { ServerEnvironmentIdentity } from "../../apps/server/src/environment/ServerEnvironment.ts";
import { AuthSessionRepository } from "../../apps/server/src/persistence/AuthSessions.ts";
import { layerMemory } from "../../apps/server/src/persistence/Sqlite.ts";
import { cases } from "./cases.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string" },
    case: { type: "string" },
    samples: { type: "string", default: "3" },
    baseline: { type: "string" },
  },
});
const { out, model } = values;
const baseUrl = process.env.ALICE_EVAL_BASE_URL;
const apiKey = process.env.ALICE_EVAL_API_KEY;
const sampleCount = Number(values.samples);
const fixtures = cases.filter(({ id }) => !values.case || id === values.case);
if (
  !out ||
  !model ||
  !baseUrl ||
  apiKey === undefined ||
  fixtures.length === 0 ||
  !Number.isSafeInteger(sampleCount) ||
  sampleCount < 1
) {
  throw new Error(
    "Set ALICE_EVAL_BASE_URL and ALICE_EVAL_API_KEY and pass --out <dir> --model <id> [--case <id>] [--samples <count>].",
  );
}
const endpoint = { baseUrl, apiKey };
const binding = {
  selection: { instanceId: ProviderInstanceId.make("alice-eval"), model },
  endpointDigest: "eval-endpoint",
};
const owner = {
  sessionId: AuthSessionId.make("alice-eval"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
} as const;

const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const readBaseline = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        sample: Schema.Number,
        turns: Schema.Array(Schema.Unknown),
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
        const exchanges: Array<AliceModelMessage> = [];
        const liveModel = Layer.succeed(AliceModelDriver, {
          binding: Effect.succeed(binding),
          stream: (request) => {
            exchanges.push(...request.messages.filter((message) => message.role === "tool"));
            return Stream.unwrap(connect(endpoint, request)).pipe(
              Stream.provide(FetchHttpClient.layer),
            );
          },
        });
        const turns = yield* Effect.gen(function* () {
          const auth = yield* AuthSessionRepository;
          const service = yield* AliceService;
          const runtime = yield* AliceRuntime;
          const now = yield* DateTime.now;
          yield* auth.create({
            ...owner,
            scopes: [...owner.scopes],
            issuedAt: now,
            expiresAt: DateTime.add(now, { hours: 1 }),
            client: {
              label: null,
              ipAddress: null,
              userAgent: null,
              deviceType: "desktop",
              os: null,
              browser: null,
            },
          });
          let { conversation } = yield* service.createConversation(owner, {
            commandId: CommandId.make("new"),
          });
          const replies: Array<{
            readonly text: string;
            readonly reply?: AliceRunProjection;
            readonly toolResults: ReadonlyArray<AliceModelMessage>;
          }> = [];
          for (const [index, input] of fixture.turns.entries()) {
            exchanges.length = 0;
            const appended = yield* service.appendUserMessage(owner, {
              commandId: CommandId.make(`turn-${index}`),
              conversationId: conversation.id,
              expectedRevision: conversation.revision,
              content: input.text,
              runRequest: { materials: input.materials ?? [] },
            });
            conversation = appended.conversation;
            yield* runtime.drain("foreground");
            const detail = yield* service.getConversation(owner, {
              conversationId: conversation.id,
              includeRuns: true,
            });
            const reply = detail.runs?.find(({ id }) => id === appended.runId);
            replies.push({
              text: input.text,
              ...(reply ? { reply } : {}),
              toolResults: [...exchanges],
            });
          }
          return replies;
        }).pipe(
          Effect.provide(
            Alice.layerServices.pipe(
              Layer.provide(liveModel),
              Layer.provideMerge(layerMemory),
              Layer.provide(
                Layer.succeed(ServerEnvironmentIdentity, {
                  getEnvironmentId: Effect.succeed(EnvironmentId.make("alice-eval")),
                }),
              ),
            ),
          ),
        );
        rows.push({ id: fixture.id, sample, turns });
        const before = baseline.find((row) => row.id === fixture.id && row.sample === sample);
        if (values.baseline && !before)
          return yield* Effect.die(`Missing baseline for ${fixture.id} sample ${sample}`);
        const candidateFirst = !before || (yield* Random.nextBoolean);
        review.push({
          id: fixture.id,
          sample,
          rubric: fixture.rubric,
          A: candidateFirst ? turns : before?.turns,
          B: candidateFirst ? before?.turns : turns,
        });
        answerKey.push({ id: fixture.id, sample, candidate: candidateFirst ? "A" : "B" });
      }
    }
    yield* fs.makeDirectory(out, { recursive: true });
    for (const [filename, data] of [
      ["results", rows],
      ["review", review],
      ["answer-key", answerKey],
    ] as const) {
      yield* fs.writeFileString(path.join(out, filename + ".json"), yield* encode(data));
    }
  }).pipe(Effect.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer))),
);
