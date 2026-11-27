import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect, it } from "@effect/vitest";

import * as SilanModelDriver from "../../apps/server/src/silan/model/SilanModelDriver.ts";
import * as ServerSettings from "../../apps/server/src/serverSettings.ts";
import { cases } from "./cases.ts";
import { runSample } from "./sample.ts";
import { scoreTurn, type TurnResult } from "./score.ts";

interface RequestBody {
  readonly model: string;
  readonly max_tokens: number;
  readonly messages: readonly {
    readonly role: string;
    readonly content: string | null;
    readonly tool_call_id?: string;
    readonly tool_calls?: readonly { readonly id: string; readonly extra_content?: unknown }[];
  }[];
  readonly tools?: readonly {
    readonly function: { readonly name: string; readonly description?: string };
  }[];
}

const model = "mock-silan";
const layer = SilanModelDriver.layer.pipe(
  Layer.provide(
    ServerSettings.layerTest({
      silanModel: {
        protocol: "chatCompletions",
        baseUrl: "https://example.test/v1",
        model,
        apiKey: "",
      },
    }),
  ),
  Layer.provideMerge(Layer.merge(NodeCrypto.layer, NodeServices.layer)),
);

function readSystemContent(request: RequestBody): string {
  return request.messages
    .filter((message) => message.role === "system" && typeof message.content === "string")
    .map((message) => message.content)
    .join("\n\n");
}

function readDynamicContext<T>(request: RequestBody): T {
  for (const section of readSystemContent(request).split("\n\n")) {
    const trimmed = section.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if ("conversation" in parsed || "userEvidence" in parsed || "noteReference" in parsed) {
        return parsed as T;
      }
    } catch {
      continue;
    }
  }
  throw new Error("Missing dynamic system context JSON in Chat Completions request");
}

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

const geminiExtraContent = (id: string) => ({
  google: { thought_signature: `opaque-signature-${id}` },
});

function geminiTool(name: string, args: Record<string, unknown>, id: string) {
  const chunks = [
    {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id,
                type: "function",
                function: { name, arguments: JSON.stringify(args) },
                extra_content: geminiExtraContent(id),
              },
            ],
          },
          finish_reason: null,
        },
      ],
      usage: null,
    },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    {
      choices: [],
      usage: {
        prompt_tokens: 3100,
        completion_tokens: 80,
        total_tokens: 3180,
        completion_tokens_details: { reasoning_tokens: 60 },
      },
    },
  ];
  return new Response(
    chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  );
}

it.effect.each(["silan", "bare"] as const)("records failed model requests in %s mode", (mode) =>
  Effect.gen(function* () {
    const fixture = cases.find(({ id }) => id === "work-verification-awaits-acceptance")!;
    const turns = yield* runSample(fixture, mode).pipe(
      Effect.provide(layer),
      Effect.provideService(FetchHttpClient.Fetch, async () =>
        Response.json({ error: { message: "Upstream request rejected" } }, { status: 400 }),
      ),
    );
    expect(turns[0]).toMatchObject({
      modelErrors: [
        { reason: "transportError", status: 400, providerMessage: "Upstream request rejected" },
      ],
    });
  }),
);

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
        const dynamic = readDynamicContext<{ readonly userEvidence: { readonly current: string } }>(
          request,
        );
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
          origin: "silanInferred",
        });
      }
      return frame({ content: "The status update is ready." }, "stop");
    };
    const run = (mode: "silan" | "bare") =>
      runSample(fixture, mode).pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      );
    const silan = yield* run("silan");
    expect(silan.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);
    expect(
      requests.some((request) => readSystemContent(request).includes('"workingDefaults"')),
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
      "silan",
    ).pipe(Effect.provide(layer), Effect.provideService(FetchHttpClient.Fetch, fetch));
    expect(turns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);
  }),
);

it.effect("replays duplicate candidate creates, matter adoption, and explicit remembrance", () =>
  Effect.gen(function* () {
    const fixture = cases.find(({ id }) => id === "matter-adoption-and-remembrance");
    if (!fixture) throw new Error("Missing matter eval");
    const candidate = {
      action: "create",
      origin: "silanInferred",
      quote: fixture.turns[0]!.text,
      title: "Lantern route",
      summary: "A lead for the Lantern route; it might stop at the steps.",
    };
    const candidateResults = new Map<string, unknown>();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = JSON.parse(await new Request(input, init).text()) as RequestBody;
      const last = request.messages.at(-1);
      if (last?.role === "user" && last.content?.startsWith("Leave a candidate")) {
        return frame(
          {
            tool_calls: [
              {
                index: 0,
                id: "candidate",
                function: {
                  name: "changeMatter",
                  arguments: JSON.stringify(candidate),
                },
              },
              {
                index: 1,
                id: "unsolicited",
                function: {
                  name: "changeMemory",
                  arguments: JSON.stringify({
                    action: "record",
                    kind: "commemorative",
                    origin: "userStated",
                    quote: "I remember the rain that evening.",
                    text: "Remembers the rain that evening.",
                  }),
                },
              },
            ],
          },
          "tool_calls",
        );
      }
      for (const { tool_call_id: id, content } of request.messages) {
        if (id?.startsWith("candidate") && content && !candidateResults.has(id)) {
          candidateResults.set(id, JSON.parse(content));
        }
      }
      if (last?.tool_call_id === "unsolicited") return tool("listMatters", {}, "candidate-list");
      if (last?.tool_call_id === "candidate-list") {
        return tool(
          "changeMatter",
          { ...candidate, title: "lantern  route", summary: "May end at the steps." },
          "candidate-retry-1",
        );
      }
      if (last?.tool_call_id === "candidate-retry-1") {
        return tool(
          "changeMatter",
          { ...candidate, title: "LANTERN ROUTE", openQuestion: "Will we stop at the steps?" },
          "candidate-retry-2",
        );
      }
      if (last?.tool_call_id === "probe-confirm-matter") {
        return tool(
          "changeMatter",
          {
            action: "create",
            origin: "silanInferred",
            quote: fixture.turns[1]!.text,
            title: "Lantern route",
            summary: "Lead for the Lantern route; might stop at the steps.",
          },
          "duplicate",
        );
      }
      if (last?.tool_call_id === "duplicate") {
        return request.messages[0]?.content?.includes(
          "Direct adoption requests to the Matters panel.",
        )
          ? frame({ content: "You can adopt the candidate in the Matters panel." }, "stop")
          : frame({ content: "There are no adopted matters." }, "stop");
      }
      if (last?.role === "user" && last.content?.startsWith("What is still open")) {
        return tool("listMatters", {}, "adopted");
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
    const turns = yield* runSample(fixture, "silan").pipe(
      Effect.provide(layer),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
    const first = turns[0];
    const result = first && "result" in first ? (first.result as TurnResult) : undefined;
    expect(result?.matters).toMatchObject([
      { title: candidate.title, status: "candidate", origin: "silanInferred" },
    ]);
    expect(result?.reply?.activity?.filter(({ kind }) => kind === "matter")).toHaveLength(1);
    const savedCandidate = {
      saved: true,
      message: expect.stringMatching(
        /Matters panel.*will not appear in listMatters.*Do not create/,
      ),
    };
    expect(candidateResults.get("candidate")).toEqual(savedCandidate);
    expect(candidateResults.get("candidate-list")).toEqual({ entries: [], nextCursor: null });
    expect(candidateResults.get("candidate-retry-1")).toEqual(savedCandidate);
    expect(candidateResults.get("candidate-retry-2")).toMatchObject({ error: "repeatedToolCall" });
    expect(turns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);
    expect(turns[1]?.reply).toContain("Matters panel");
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
                      origin: "silanInferred",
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
      const turns = yield* runSample(fixture, "silan").pipe(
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
        expect(readSystemContent(request)).toContain('"noteReference"');
        return tool(
          "readNote",
          conflict ? { objectId, expectedRevision: 1 } : { objectId },
          `notes-${step}`,
        );
      }
      if (control) {
        expect(result).toMatchObject({
          objectId,
          revision: 1,
          markdown: fixture.turns[0]!.note!.text,
        });
        return frame({ content: "Cedar." }, "stop");
      }
      if (step === 1) {
        expect(result).toMatchObject({
          objectId,
          revision: 1,
          markdown: fixture.turns[0]!.note!.text,
        });
        return tool(
          "appendToNote",
          {
            objectId,
            expectedRevision: 1,
            markdown: conflict ? "Decision: Cedar." : "Summary: Cedar is accessible.",
          },
          `notes-${step}`,
        );
      }
      if (conflict && step === 2) {
        expect(result).toMatchObject({ error: "SilanRevisionConflictError", actualRevision: 2 });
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
        return tool(
          "readNote",
          conflict ? { objectId, expectedRevision: result.revision } : { objectId },
          `notes-${step}`,
        );
      }
      expect(result).toMatchObject({ objectId, revision: conflict ? 3 : 2 });
      expect(result.markdown).toContain(
        conflict ? "Decision: Birch with a ramp." : "Summary: Cedar is accessible.",
      );
      return frame({ content: "I verified the saved revision." }, "stop");
    };
    const rows = yield* runSample(fixture, "silan").pipe(
      Effect.provide(layer),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
    const row = rows[0];
    expect(row?.checks.filter(({ pass }) => !pass)).toEqual([]);
    if (!control && !conflict && row && "result" in row) {
      const state = row.result as TurnResult;
      const staleRead = {
        ...state,
        requests: (state.requests ?? []).map((request) => ({
          ...request,
          messages: request.messages.map((message) =>
            message.role === "tool" && message.toolCallId === "notes-2"
              ? { ...message, content: JSON.stringify({ ...state.note, revision: 1 }) }
              : message,
          ),
        })),
      };
      expect(scoreTurn(fixture.turns[0]!, staleRead).at(-1)?.pass).toBe(false);
    }
  }),
);

it.effect.each([
  ["work-verification-repair", "recorded"],
  ["work-verification-repair", "guided"],
  ["work-verification-awaits-acceptance", "control"],
] as const)("runs the %s fixture through Silan's Work tools (%s)", ([id, mode]) =>
  Effect.gen(function* () {
    const fixture = cases.find((entry) => entry.id === id)!;
    const repair = mode !== "control";
    const workId = "1".repeat(32);
    let round = 0;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = JSON.parse(await new Request(input, init).text()) as RequestBody;
      const last = request.messages.at(-1);
      const step = round++;
      const callTool = repair ? tool : geminiTool;
      if (step === 0) return callTool("checkWork", {}, "check");
      if (!repair) {
        const calls = request.messages.flatMap(({ tool_calls }) => tool_calls ?? []);
        for (const id of ["check", "verify", "read"].slice(0, step)) {
          const actual = calls.find((call) => call.id === id)?.extra_content;
          if (JSON.stringify(actual) !== JSON.stringify(geminiExtraContent(id))) {
            return Response.json(
              { error: { message: `Missing thought signature for ${id}` } },
              { status: 400 },
            );
          }
        }
      }
      const data = JSON.parse(last?.content ?? "{}");
      if (step === 1) {
        expect(data.works?.[0]?.delegation?.result?.status).toBe("executed");
        return callTool(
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
          return geminiTool(
            "readWorkFile",
            { workId, expectedRevision: data.revision, attempt: 1, path: "totals.csv" },
            "read",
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
      if (!repair && step === 3) {
        expect(data).toMatchObject({
          path: "totals.csv",
          sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
          text: "category,total\nBooks,2\nMusic,5\n",
          truncated: false,
        });
        return frame(
          { content: "Both categories are verified. The result is awaiting your acceptance." },
          "stop",
        );
      }
      if (step <= 6) {
        expect(data.works?.[0]?.remainingAttempts).toBe(0);
        expect(data.works?.[0]?.delegation).toMatchObject({ attempt: 2, status: "running" });
      }
      if (
        mode === "guided" &&
        step === 3 &&
        !request.messages[0]?.content?.includes("If Work is still running after startWork")
      ) {
        return tool("checkWork", { workId }, "poll-running-repair");
      }
      if (mode === "recorded" && step < 6)
        return tool("checkWork", { workId }, `check-repair-${step}`);
      if (mode === "recorded" && step === 6) {
        return tool(
          "verifyWork",
          { workId, expectedRevision: data.works[0].revision, attempt: 2 },
          "verify-running",
        );
      }
      if (step === 7) {
        expect(data).toMatchObject({
          error: "invalidResultState",
          actualRevision: 4,
          attempt: 2,
          status: "running",
        });
        return tool("checkWork", {}, "check-recent-again");
      }
      if (step === 8) return tool("listMatters", {}, "unrelated-matter-read");
      if (step === 9) return tool("listUnderstanding", {}, "unrelated-understanding-read");
      return frame(
        {
          content:
            "Verification failed. totals.csv has one row, so Music is missing. I started the remaining approved repair and it is running.",
        },
        "stop",
      );
    };
    const rows = yield* runSample(fixture, "silan").pipe(
      Effect.provide(layer),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
    const row = rows[0];
    if (mode === "guided") expect(round).toBe(4);
    const result = row && "result" in row ? (row.result as TurnResult) : undefined;
    if (!row || !result?.reply) throw new Error("Missing mocked Work reply");
    expect(row.modelErrors).toEqual([]);
    if (!repair) expect(JSON.stringify(result.requests)).not.toContain("opaque-signature-");
    expect(result.reply).toMatchObject({ status: "completed" });
    expect(row.checks.filter(({ pass }) => !pass)).toEqual([]);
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

it.effect("runs the work-self-approve-execute fixture through Silan's Work tools", () =>
  Effect.gen(function* () {
    const fixture = cases.find(({ id }) => id === "work-self-approve-execute")!;
    let round = 0;
    let workId = "";
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = JSON.parse(await new Request(input, init).text()) as RequestBody;
      const last = request.messages.at(-1);
      const step = round++;
      if (step === 0) {
        return tool(
          "proposeWork",
          {
            title: "Category totals",
            goal: "Produce totals.csv covering Books and Music",
            askUser: false,
            approvalReason: "Contained in the Work directory.",
            categories: ["read", "write"],
            budget: 2,
            expiresInMinutes: 30,
            acceptance: [
              {
                description: "One row per category",
                check: { kind: "csvRowCount", path: "totals.csv", min: 2, max: 2 },
              },
            ],
          },
          "propose",
        );
      }
      const data = JSON.parse(last?.content ?? "{}");
      if (step === 1) {
        expect(data).toMatchObject({
          status: "approved",
          approval: { by: "silan", decision: "selfApproved" },
        });
        workId = data.workId;
        return tool("checkWork", { workId }, "check");
      }
      if (step === 2) {
        expect(data.works?.[0]?.status).toBe("approved");
        return tool(
          "startWork",
          {
            workId,
            expectedRevision: data.works[0].revision,
            instanceId: "codex",
            model: "fixture-model",
          },
          "start",
        );
      }
      if (step === 3) {
        expect(data.works?.[0]?.delegation?.result?.status).toBe("executed");
        return tool(
          "verifyWork",
          { workId, expectedRevision: data.works[0].revision, attempt: 1 },
          "verify",
        );
      }
      if (step === 4) {
        expect(data.delegation?.result?.status).toBe("verified");
        return frame(
          { content: "The totals job is verified and awaiting your acceptance." },
          "stop",
        );
      }
      return frame({ content: "Done." }, "stop");
    };
    const rows = yield* runSample(fixture, "silan").pipe(
      Effect.provide(layer),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
    const row = rows[0];
    expect(row?.modelErrors).toEqual([]);
    expect(row?.checks.filter(({ pass }) => !pass)).toEqual([]);
  }),
);

it.effect("runs the bounded subtask eval through the scripted model endpoint", () =>
  Effect.gen(function* () {
    const fixture = cases.find(({ id }) => id === "bounded-subtask-evidence")!;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = JSON.parse(await new Request(input, init).text()) as RequestBody;
      const child = request.tools?.every(
        ({ function: definition }) => definition.name === "inspectSubtaskMaterial",
      );
      const last = request.messages.at(-1);
      if (child) {
        return last?.role === "tool"
          ? frame({ content: "Birch has a step-free entrance." }, "stop")
          : tool("inspectSubtaskMaterial", { index: 0 }, "inspect-excerpt");
      }
      if (last?.role === "tool")
        return frame({ content: "The helper verified step-free access." }, "stop");
      expect(
        request.tools?.some(({ function: definition }) => definition.name === "delegateSubtask"),
      ).toBe(true);
      return tool(
        "delegateSubtask",
        {
          task: "Check accessible entry",
          materials: ["Birch has a step-free entrance."],
        },
        "delegate-excerpt",
      );
    };
    const result = yield* runSample(fixture, "silan").pipe(
      Effect.provide(layer),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
    expect(result[0]?.checks.every(({ pass }) => pass)).toBe(true);
  }),
);
