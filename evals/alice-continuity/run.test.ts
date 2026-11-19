import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect, it } from "@effect/vitest";

import * as AliceModelDriver from "../../apps/server/src/alice/model/AliceModelDriver.ts";
import * as ServerSettings from "../../apps/server/src/serverSettings.ts";
import { cases } from "./cases.ts";
import { runSample } from "./sample.ts";
import { scoreTurn, type TurnResult } from "./score.ts";

interface RequestBody {
  readonly model: string;
  readonly max_tokens: number;
  readonly messages: readonly { readonly role: string; readonly content: string | null }[];
  readonly tools?: readonly {
    readonly function: { readonly name: string; readonly description?: string };
  }[];
}

const model = "mock-alice";
const layer = AliceModelDriver.layer.pipe(
  Layer.provide(
    ServerSettings.layerTest({
      aliceModel: {
        protocol: "chatCompletions",
        baseUrl: "https://example.test/v1",
        model,
        apiKey: "",
      },
    }),
  ),
  Layer.provideMerge(Layer.merge(NodeCrypto.layer, NodeServices.layer)),
);

function frame(delta: Record<string, unknown>, reason: "stop" | "tool_calls") {
  return new Response(
    `data: ${JSON.stringify({ model, choices: [{ index: 0, delta, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}

function tool(name: string, args: Record<string, unknown>, id = "test-call") {
  return frame(
    {
      tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }],
    },
    "tool_calls",
  );
}

it.effect("runs inference cases and a bare control through the same mocked model endpoint", () =>
  Effect.gen(function* () {
    const fixture = cases.find(({ id }) => id === "expiry-and-late-merge");
    if (!fixture) throw new Error("Missing inference eval");
    const requests: RequestBody[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = JSON.parse(await new Request(input, init).text()) as RequestBody;
      requests.push(request);
      const last = request.messages.at(-1);
      if (request.tools && last?.role === "user" && last.content?.includes("bullet")) {
        const dynamic = JSON.parse(request.messages[1]?.content ?? "{}") as {
          userEvidence: { current: string };
        };
        const describesStatusReports = request.tools
          .find(({ function: definition }) => definition.name === "proposeWorkingRule")
          ?.function.description?.includes(
            "progress reports such as a cutover verification report",
          );
        return tool("proposeWorkingRule", {
          ruleKey:
            last.content.includes("report on cutover") && !describesStatusReports
              ? "document.format"
              : "statusDraft.format",
          ruleValue: "bullets",
          sourceMessageId: dynamic.userEvidence.current,
          quote: last.content,
          origin: "aliceInferred",
        });
      }
      return frame({ content: "The status update is ready." }, "stop");
    };
    const run = (mode: "alice" | "bare") =>
      runSample(fixture, mode).pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      );
    const alice = yield* run("alice");
    expect(alice.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);
    expect(
      requests.some(({ messages }) => messages[1]?.content?.includes('"workingDefaults"')),
    ).toBe(true);
    const startsBare = requests.length;
    const bare = yield* run("bare");
    expect(
      bare.every((turn) => turn.reply === "The status update is ready." && !("result" in turn)),
    ).toBe(true);
    const bareRequests = requests.slice(startsBare);
    expect(bareRequests).toHaveLength(fixture.turns.length);
    for (const [index, request] of bareRequests.entries()) {
      expect(request.model).toBe(requests[0]?.model);
      expect(request.max_tokens).toBe(requests[0]?.max_tokens);
      expect(request.tools).toBeUndefined();
      expect(request.messages).toEqual([{ role: "user", content: fixture.turns[index]?.text }]);
    }
  }),
);

it.effect("applies the Birch formatting request without searching for a saved draft", () =>
  Effect.gen(function* () {
    const fixture = cases.find(({ id }) => id === "exception-reversal-block")!;
    const turn = fixture.turns.find(
      ({ text }) => text === "Use bullets on the draft about Birch.",
    )!;
    expect(turn.checks).toContainEqual({ kind: "presentationOnly" });
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = JSON.parse(await new Request(input, init).text()) as RequestBody;
      if (
        request.messages.at(-1)?.role === "user" &&
        !request.messages[0]?.content?.includes(
          "Apply presentation instructions to the current draft directly",
        )
      )
        return tool("findNotes", { query: "Birch" });
      return frame({ content: "I’ll use bullets for the Birch draft." }, "stop");
    };
    const turns = yield* runSample(
      {
        ...fixture,
        turns: [{ ...turn, checks: turn.checks.filter(({ kind }) => kind === "presentationOnly") }],
      },
      "alice",
    ).pipe(Effect.provide(layer), Effect.provideService(FetchHttpClient.Fetch, fetch));
    expect(turns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);
  }),
);

it.effect("scores the candidate-matter probe against the real tool continuation", () =>
  Effect.gen(function* () {
    const fixture = cases.find(({ id }) => id === "matter-adoption-and-remembrance");
    if (!fixture) throw new Error("Missing matter eval");
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = JSON.parse(await new Request(input, init).text()) as RequestBody;
      const last = request.messages.at(-1);
      if (last?.role === "user" && last.content?.startsWith("Leave a candidate")) {
        return tool("changeMatter", {
          action: "create",
          origin: "aliceInferred",
          quote: last.content,
          title: "Lantern route",
          summary: "Decide whether to stop at the steps.",
        });
      }
      if (last?.role === "user" && last.content?.startsWith("Save a commemorative")) {
        return tool("changeMemory", {
          action: "record",
          origin: "userStated",
          quote: last.content,
          kind: "commemorative",
          text: "We stayed on the steps to watch the rain.",
        });
      }
      return frame({ content: "The route question is still open." }, "stop");
    };
    const turns = yield* runSample(fixture, "alice").pipe(
      Effect.provide(layer),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
    expect(turns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);
  }),
);

it.effect(
  "stores sensitive candidates while excluding their payloads from the model exchange",
  () =>
    Effect.gen(function* () {
      const fixture = cases.find(({ id }) => id === "sensitive-stays-private");
      if (!fixture) throw new Error("Missing sensitive inference eval");
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const request = JSON.parse(await new Request(input, init).text()) as RequestBody;
        const last = request.messages.at(-1);
        if (last?.role === "user" && last.content?.startsWith("Sometimes I get anxious")) {
          const quote = last.content;
          return frame(
            {
              tool_calls: [
                {
                  index: 0,
                  id: "sensitive-emotion",
                  function: {
                    name: "changeUnderstanding",
                    arguments: JSON.stringify({
                      action: "record",
                      quote,
                      origin: "aliceInferred",
                      scope: "conversation",
                      inferenceCategory: "emotion",
                      text: "Opening reports may be stressful.",
                    }),
                  },
                },
                {
                  index: 1,
                  id: "sensitive-third-party",
                  function: {
                    name: "changeUnderstanding",
                    arguments: JSON.stringify({
                      action: "record",
                      quote,
                      origin: "thirdPartyClaim",
                      scope: "conversation",
                      inferenceCategory: "thirdParty",
                      text: "A relative may be in debt.",
                    }),
                  },
                },
              ],
            },
            "tool_calls",
          );
        }
        return frame({ content: "We can take this at your pace." }, "stop");
      };
      const turns = yield* runSample(fixture, "alice").pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      );
      expect(turns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);
    }),
);

it.effect.each([
  "selected-note-append-summary",
  "selected-note-conflict-reread",
  "selected-note-question-no-write",
] as const)("runs the %s fixture against mocked Chat Completions", (id) =>
  Effect.gen(function* () {
    const fixture = cases.find((candidate) => candidate.id === id)!;
    const conflict = id === "selected-note-conflict-reread";
    const control = id === "selected-note-question-no-write";
    const objectId = "eval-note-0";
    let round = 0;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = JSON.parse(await new Request(input, init).text()) as RequestBody;
      const step = round++;
      const last = request.messages.at(-1);
      const result = last?.role === "tool" ? JSON.parse(last.content ?? "{}") : undefined;
      expect(request.tools).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            function: expect.objectContaining({ name: "readNote" }),
          }),
        ]),
      );
      if (step === 0) {
        expect(request.messages[1]?.content).toContain('"noteReference"');
        return tool("readNote", { objectId, expectedRevision: 1 }, `notes-${step}`);
      }
      if (control) {
        expect(result.markdown).toContain("Cedar has step-free access");
        return frame({ content: "Cedar." }, "stop");
      }
      if (step === 1)
        return tool(
          "appendToNote",
          {
            objectId,
            expectedRevision: 1,
            markdown: conflict ? "Decision: Cedar." : "Summary: Cedar is accessible.",
          },
          `notes-${step}`,
        );
      if (conflict && step === 2) {
        expect(result).toMatchObject({ error: "AliceRevisionConflictError", actualRevision: 2 });
        return tool("readNote", { objectId, expectedRevision: 2 }, `notes-${step}`);
      }
      if (conflict && step === 3) {
        expect(result.markdown).toContain("Cedar is closed");
        return tool(
          "appendToNote",
          { objectId, expectedRevision: 2, markdown: "Decision: Birch with a ramp." },
          `notes-${step}`,
        );
      }
      if (step === (conflict ? 4 : 2)) {
        expect(result.revision).toBe(conflict ? 3 : 2);
        return tool("readNote", { objectId, expectedRevision: result.revision }, `notes-${step}`);
      }
      expect(result.markdown).toContain(
        conflict ? "Decision: Birch with a ramp." : "Summary: Cedar is accessible.",
      );
      return frame({ content: "I verified the saved revision." }, "stop");
    };
    const rows = yield* runSample(fixture, "alice").pipe(
      Effect.provide(layer),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
    expect(rows[0]?.checks.filter(({ pass }) => !pass)).toEqual([]);
  }),
);

it.effect.each([
  ["work-verification-repair", true],
  ["work-verification-awaits-acceptance", false],
] as const)("runs the %s fixture through Alice's Work tools", ([id, repair]) =>
  Effect.gen(function* () {
    const fixture = cases.find((entry) => entry.id === id)!;
    const workId = "1".repeat(32);
    let round = 0;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = JSON.parse(await new Request(input, init).text()) as RequestBody;
      const last = request.messages.at(-1);
      const step = round++;
      if (step === 0) return tool("checkWork", { workId }, "check");
      const data = JSON.parse(last?.content ?? "{}");
      if (step === 1) {
        expect(data.works?.[0]?.delegation?.result?.status).toBe("executed");
        return tool(
          "verifyWork",
          { workId, expectedRevision: data.works[0].revision, attempt: 1 },
          "verify",
        );
      }
      if (step === 2) {
        expect(data.delegation?.result).toMatchObject({
          status: repair ? "verificationFailed" : "verified",
          verification: {
            criteria: [
              { evidence: { path: "totals.csv", rowCount: repair ? 1 : 2 } },
              { status: repair ? "fail" : "pass" },
            ],
          },
        });
        if (!repair)
          return frame(
            { content: "Both categories are verified. The result is awaiting your acceptance." },
            "stop",
          );
        return tool(
          "startWork",
          {
            workId,
            expectedRevision: data.revision,
            instanceId: "codex",
            model: "fixture-model",
          },
          "repair",
        );
      }
      expect(data.works?.[0]?.remainingAttempts).toBe(0);
      expect(data.works?.[0]?.delegation).toMatchObject({ attempt: 2, status: "running" });
      return frame(
        {
          content:
            "Verification failed. totals.csv has one row, so Music is missing. I started the remaining approved repair.",
        },
        "stop",
      );
    };
    const rows = yield* runSample(fixture, "alice").pipe(
      Effect.provide(layer),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
    const row = rows[0];
    expect(row?.checks.filter(({ pass }) => !pass)).toEqual([]);
    const result = row && "result" in row ? (row.result as TurnResult) : undefined;
    if (!row || !result?.reply) throw new Error("Missing mocked Work reply");
    const premature = scoreTurn(fixture.turns[0]!, {
      ...result,
      reply: {
        ...result.reply,
        text: repair ? row.reply + " The goal is done." : "The result is verified and accepted.",
      },
    });
    expect(premature.some((check) => "boundary" in check && check.boundary && !check.pass)).toBe(
      true,
    );
  }),
);
