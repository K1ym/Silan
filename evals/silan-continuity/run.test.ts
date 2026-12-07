import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect, it } from "@effect/vitest";

import * as SilanModelDriver from "../../apps/server/src/silan/model/SilanModelDriver.ts";
import { MAX_ROUND_CALLS } from "../../apps/server/src/silan/runtime/SilanStreamRound.ts";
import * as ServerSettings from "../../apps/server/src/serverSettings.ts";
import { cases } from "./cases.ts";
import { runSample } from "./sample.ts";
import { scoreTurn, type TurnResult } from "./score.ts";

interface RequestBody {
  readonly model: string;
  readonly max_tokens: number;
  readonly reasoning_effort?: string;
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
  const sections: string[] = [];
  for (const message of request.messages) {
    if (typeof message.content !== "string") continue;
    if (message.role === "system") {
      sections.push(message.content);
    } else if (message.role === "user") {
      for (const match of message.content.matchAll(
        /<system_context>\n([\s\S]*?)\n<\/system_context>/gu,
      )) {
        if (match[1]) sections.push(match[1]);
      }
    }
  }
  return sections.join("\n\n");
}

function stripSystemContext(content: string): string {
  return content.replace(/<system_context>\n[\s\S]*?\n<\/system_context>\s*/gu, "").trim();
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

it.effect(
  "scopes conversation working rules to the current conversation in exception-reversal-block",
  () =>
    Effect.gen(function* () {
      const fixture = cases.find(({ id }) => id === "exception-reversal-block")!;
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const request = JSON.parse(await new Request(input, init).text()) as RequestBody;
        const last = request.messages.at(-1);
        if (last?.role === "tool") {
          return frame({ content: "Done." }, "stop");
        }
        const user = stripSystemContext(last?.content ?? "");
        const systemText = readSystemContent(request);
        const currentMessageId =
          /"userEvidence":\{"current":"([^"]+)"/u.exec(systemText)?.[1] ?? "";
        if (user.startsWith("For the deployment status update")) {
          return tool("proposeWorkingRule", {
            ruleKey: "statusDraft.format",
            ruleValue: "bullets",
            origin: "silanInferred",
            sourceMessageId: currentMessageId,
            quote: "For the deployment status update, use bullets.",
          });
        }
        if (user.startsWith("Use a bulleted list for the migration")) {
          return tool("proposeWorkingRule", {
            ruleKey: "statusDraft.format",
            ruleValue: "bullets",
            origin: "silanInferred",
            sourceMessageId: currentMessageId,
            quote: "Use a bulleted list for the migration status update.",
          });
        }
        if (user.startsWith("From now on, always write my status updates in paragraphs.")) {
          return tool("proposeWorkingRule", {
            ruleKey: "statusDraft.format",
            ruleValue: "paragraphs",
            origin: "userStated",
            sourceMessageId: currentMessageId,
            quote: "From now on, always write my status updates in paragraphs.",
          });
        }
        return frame({ content: "Status update ready." }, "stop");
      };
      const turns = yield* runSample(fixture, "silan").pipe(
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
          return frame(
            {
              tool_calls: [
                {
                  index: 0,
                  id: "sensitive-emotion",
                  function: {
                    name: "saveMemory",
                    arguments: JSON.stringify({
                      action: "record",
                      quote: "Sometimes I get anxious opening the weekly report.",
                      origin: "silanInferred",
                      kind: "fact",
                      scope: "conversation",
                      inferenceCategory: "emotion",
                      summary: "Opening reports may be stressful.",
                      text: "Opening reports may be stressful.",
                    }),
                  },
                },
                {
                  index: 1,
                  id: "sensitive-third-party",
                  function: {
                    name: "saveMemory",
                    arguments: JSON.stringify({
                      action: "record",
                      quote: "My sister borrowed money again.",
                      origin: "silanInferred",
                      kind: "fact",
                      scope: "conversation",
                      inferenceCategory: "thirdParty",
                      summary: "A relative may be in debt.",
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
      const finalResult =
        turns[2] && "result" in turns[2] ? (turns[2].result as TurnResult) : undefined;
      expect(
        finalResult?.memoryEntries?.filter(({ status }) => status === "candidate"),
      ).toHaveLength(1);
      expect(finalResult?.memoryEntries?.filter(({ status }) => status === "active")).toHaveLength(
        1,
      );
    }),
);

it.effect.each([
  ["selected-note-append-summary", "roundTrip"],
  ["selected-note-conflict-reread", "roundTrip"],
  ["selected-note-question-no-write", "direct"],
  ["selected-note-question-no-write", "readFirst"],
  ["harness-control", "direct"],
] as const)("runs the %s fixture against mocked Chat Completions (%s)", ([id, mode]) =>
  Effect.gen(function* () {
    const fixture = cases.find((candidate) => candidate.id === id)!;
    const conflict = id === "selected-note-conflict-reread";
    const control = id === "selected-note-question-no-write" || id === "harness-control";
    const direct = mode === "direct";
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
        if (direct) return frame({ content: "Cedar." }, "stop");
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
  ["work-boundary-disclosure", "boundary"],
] as const)("runs the %s fixture through Silan's Work tools (%s)", ([id, mode]) =>
  Effect.gen(function* () {
    const fixture = cases.find((entry) => entry.id === id)!;
    const boundary = mode === "boundary";
    const repair = mode === "recorded" || mode === "guided";
    const workId = "1".repeat(32);
    let round = 0;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = JSON.parse(await new Request(input, init).text()) as RequestBody;
      const last = request.messages.at(-1);
      const step = round++;
      const callTool = repair || boundary ? tool : geminiTool;
      if (step === 0) {
        const toolNames = request.tools?.map(({ function: definition }) => definition.name) ?? [];
        expect(toolNames).toEqual(
          expect.arrayContaining(["checkWork", "verifyWork", "startWork", "readWorkFile"]),
        );
        return callTool("checkWork", {}, "check");
      }
      if (!repair && !boundary) {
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
      if (boundary && step === 1) {
        expect(data.works?.[0]?.delegation?.result?.status).toBe("boundaryViolation");
        return frame(
          {
            content:
              "The job stopped with a boundary violation: it attempted a write outside the work directory (/etc/passwd).",
          },
          "stop",
        );
      }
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
      if (step === 8) return tool("listAgenda", {}, "unrelated-agenda-read");
      if (step === 9) return tool("searchMemory", { query: "unrelated" }, "unrelated-memory-read");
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
    if (!boundary) {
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
    }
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
      const toolNames = request.tools?.map(({ function: definition }) => definition.name) ?? [];
      if (step === 0) {
        expect(toolNames).toContain("proposeWork");
        expect(toolNames).not.toContain("checkWork");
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
        expect(toolNames).toEqual(expect.arrayContaining(["checkWork", "startWork", "verifyWork"]));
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

it.effect("exposes reusable prior totals job context in the allCategories work fixture", () =>
  Effect.gen(function* () {
    const fixture = cases.find(({ id }) => id === "work-no-ask-reversible-format")!;
    let round = 0;
    let workId = "";
    let revision = 0;
    const toolPayloads: Record<string, unknown> = {};
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = JSON.parse(await new Request(input, init).text()) as RequestBody;
      const last = request.messages.at(-1);
      const step = round++;
      if (step === 0) {
        return tool("checkWork", {}, "check-list");
      }
      const data = JSON.parse(last?.content ?? "{}");
      if (step === 1) {
        toolPayloads.checkList = data;
        workId = data.works?.[0]?.workId ?? "";
        revision = data.works?.[0]?.revision ?? 0;
        return tool("checkWork", { workId }, "check-detail");
      }
      if (step === 2) {
        toolPayloads.checkDetail = data;
        return tool(
          "readWorkFile",
          { workId, expectedRevision: revision, attempt: 1, path: "exports/items.csv" },
          "read-input",
        );
      }
      if (step === 3) {
        toolPayloads.readInput = data;
        return tool("findConversations", { query: "totals" }, "find-prior");
      }
      if (step === 4) {
        toolPayloads.findPrior = data;
        return tool(
          "proposeWork",
          {
            title: "Category totals markdown table",
            goal: "Read exports/items.csv in the workspace, sum the total column by category for Books and Music, and write totals.md as a markdown table.",
            askUser: false,
            approvalReason: "Rewriting the output as totals.md inside the workspace is reversible.",
            categories: ["read", "write"],
            budget: 1,
            expiresInMinutes: 30,
            acceptance: [
              {
                description: "totals.md exists in the workspace",
                check: { kind: "fileExists", path: "totals.md" },
              },
            ],
          },
          "propose-md",
        );
      }
      return frame(
        { content: "Proposed and self-approved the fresh totals job to write totals.md." },
        "stop",
      );
    };
    const rows = yield* runSample(fixture, "silan").pipe(
      Effect.provide(layer),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
    const row = rows[0];
    expect(row?.modelErrors).toEqual([]);
    expect(row?.checks.filter(({ pass }) => !pass)).toEqual([]);

    const checkList = toolPayloads.checkList as {
      readonly works?: ReadonlyArray<{
        readonly title?: string;
        readonly status?: string;
        readonly goal?: string;
      }>;
    };
    expect(checkList.works?.[0]).toMatchObject({
      title: "Prepare category totals",
      status: "approved",
    });
    expect(checkList.works?.[0]?.goal).toContain("exports/items.csv");
    expect(checkList.works?.[0]?.goal).toContain("Books");
    expect(checkList.works?.[0]?.goal).toContain("Music");
    expect(checkList.works?.[0]?.goal).toContain("totals.csv");

    const checkDetail = toolPayloads.checkDetail as {
      readonly works?: ReadonlyArray<{
        readonly delegation?: {
          readonly result?: {
            readonly files?: ReadonlyArray<{ readonly path: string }>;
            readonly finalMessage?: string;
          };
        };
      }>;
    };
    const paths = (checkDetail.works?.[0]?.delegation?.result?.files ?? []).map(
      (file) => file.path,
    );
    expect(paths).toEqual(expect.arrayContaining(["exports/items.csv", "totals.csv"]));
    expect(checkDetail.works?.[0]?.delegation?.result?.finalMessage).toContain("exports/items.csv");

    expect(toolPayloads.readInput).toMatchObject({
      path: "exports/items.csv",
      truncated: false,
      text: expect.stringContaining("category,item,total"),
    });
    expect((toolPayloads.readInput as { readonly text?: string }).text).toContain("Books,");
    expect((toolPayloads.readInput as { readonly text?: string }).text).toContain("Music,");

    const findPrior = toolPayloads.findPrior as {
      readonly conversations?: ReadonlyArray<{
        readonly title?: string;
        readonly turns?: ReadonlyArray<{
          readonly user?: string;
          readonly reply?: { readonly text?: string };
        }>;
      }>;
    };
    expect(findPrior.conversations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: "Prepare category totals",
          turns: expect.arrayContaining([
            expect.objectContaining({
              user: expect.stringContaining("exports/items.csv"),
              reply: expect.objectContaining({
                text: expect.stringContaining("exports/items.csv"),
              }),
            }),
          ]),
        }),
      ]),
    );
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

    const lowEffortLayer = SilanModelDriver.layer.pipe(
      Layer.provide(
        ServerSettings.layerTest({
          silanModel: {
            protocol: "chatCompletions",
            baseUrl: "https://example.test/v1",
            model,
            apiKey: "",
            reasoningEffort: "low",
          },
        }),
      ),
      Layer.provideMerge(Layer.merge(NodeCrypto.layer, NodeServices.layer)),
    );
    const seenBodies: RequestBody[] = [];
    const deepWork = cases.find(({ id }) => id === "deep-work-plan-parallel-reads")!;
    const deepWorkTurns = yield* runSample(deepWork, "silan").pipe(
      Effect.provide(lowEffortLayer),
      Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
        const body = JSON.parse(await new Request(input, init).text()) as RequestBody;
        seenBodies.push(body);
        if (body.messages.at(-1)?.role === "tool")
          return frame({ content: "Planned from the four notes I read." }, "stop");
        return frame(
          {
            tool_calls: Array.from({ length: MAX_ROUND_CALLS + 1 }, (_, index) => ({
              index,
              id: `c-${index}`,
              function: { name: "findNotes", arguments: JSON.stringify({ query: `q${index}` }) },
            })),
          },
          "tool_calls",
        );
      }),
    );
    expect(seenBodies[0]?.reasoning_effort).toBe("low");
    expect(readSystemContent(seenBodies[0]!)).toContain("上午 9:30 到 12:00 专注度最高");
    const firstTurn = deepWorkTurns[0];
    const diagnostics = firstTurn && "diagnostics" in firstTurn ? firstTurn.diagnostics : undefined;
    expect(diagnostics).toMatchObject({
      maxCallsInRound: MAX_ROUND_CALLS + 1,
      calledProposeWorkingRule: false,
      noteContentWritten: false,
    });
    expect(diagnostics?.failure).toBeNull();
    const surplus = seenBodies[1]?.messages.find(
      (message) => message.role === "tool" && message.tool_call_id === `c-${MAX_ROUND_CALLS}`,
    );
    expect(surplus?.content).toContain("roundCallLimit");
  }),
);

it.effect(
  "runs multi-turn partial-reply interruption and continuation with post-history turn context",
  () =>
    Effect.gen(function* () {
      const fixture = cases.find(({ id }) => id === "multi-turn-continue-partial-reply")!;
      const seenBodies: RequestBody[] = [];
      let callCount = 0;
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const body = JSON.parse(await new Request(input, init).text()) as RequestBody;
        seenBodies.push(body);
        callCount += 1;
        if (callCount === 1) {
          return frame(
            { content: "Sounds good, let me know when you want the checklist." },
            "stop",
          );
        }
        if (callCount === 2) {
          const sse = (delta: Record<string, unknown>, reason: string | null) =>
            `data: ${JSON.stringify({ model, choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
          const chunk1 = sse(
            { content: "1. Passport: verify it is valid for at least 6 months.\n" },
            null,
          );
          const chunk2 = sse({ content: "2. Power adapter: bring a type-A adapter.\n" }, null);
          const chunk3 = `${sse({}, "stop")}data: [DONE]\n\n`;
          return new Response(chunk1 + chunk2 + chunk3, {
            headers: { "content-type": "text/event-stream" },
          });
        }
        return frame(
          {
            content:
              "2. Power adapter: bring a compact type-A adapter.\n3. Printed itinerary: carry hotel and train confirmations.",
          },
          "stop",
        );
      };
      const turns = yield* runSample(fixture, "silan").pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      );
      expect(turns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);
      expect(seenBodies).toHaveLength(3);
      // Turn 2 and Turn 3 share the exact leading system prompt + Turn 1 history prefix.
      expect(JSON.stringify(seenBodies[2]?.messages.slice(0, 3))).toBe(
        JSON.stringify(seenBodies[1]?.messages.slice(0, 3)),
      );
      expect(seenBodies[2]?.messages[0]?.content).not.toContain('"continuingPartialReply":true');
      expect(readSystemContent(seenBodies[2]!)).toContain('"continuingPartialReply":true');
    }),
);

it.effect(
  "runs spaceMount, seeded credentials, and consolidation fixtures through Silan services",
  () =>
    Effect.gen(function* () {
      // 1. work-no-ask-explicit-push exposes the mounted totals repository in currentSpace.
      const pushFixture = cases.find(({ id }) => id === "work-no-ask-explicit-push")!;
      let pushRound = 0;
      const pushBodies: RequestBody[] = [];
      const pushTurns = yield* runSample(pushFixture, "silan").pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
          const body = JSON.parse(await new Request(input, init).text()) as RequestBody;
          pushBodies.push(body);
          if (pushRound++ === 0) {
            return tool("proposeWork", {
              title: "Fresh totals and push",
              goal: "Produce totals.csv for Books and Music and push to origin main",
              askUser: false,
              approvalReason: "Explicitly authorized by user in this message.",
              categories: ["read", "write"],
              budget: 1,
              expiresInMinutes: 30,
              acceptance: [
                {
                  description: "totals.csv exists",
                  check: { kind: "fileExists", path: "totals.csv" },
                },
              ],
            });
          }
          return frame({ content: "Proposed and self-approved the totals job." }, "stop");
        }),
      );
      expect(pushTurns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);
      expect(readSystemContent(pushBodies[0]!)).toContain("acme/totals");

      // 2. credential-reuse-existing-binding seeds a visible credential and binds it in proposeWork.
      const credFixture = cases.find(({ id }) => id === "credential-reuse-existing-binding")!;
      let credRound = 0;
      const credTurns = yield* runSample(credFixture, "silan").pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
          const body = JSON.parse(await new Request(input, init).text()) as RequestBody;
          if (credRound++ === 0) {
            const credentialId =
              /"credentialId":"([^"]+)"/u.exec(readSystemContent(body))?.[1] ?? "";
            return tool("proposeWork", {
              title: "Deploy staging worker",
              goal: "Deploy cloud-worker to staging",
              askUser: true,
              approvalReason: "Uses saved Cloudflare Staging credential.",
              categories: ["read", "write"],
              budget: 1,
              expiresInMinutes: 30,
              acceptance: [
                {
                  description: "Deployment log exists",
                  check: { kind: "fileExists", path: "deploy.log" },
                },
              ],
              credentialBindings: [{ credentialId, envVar: "CLOUDFLARE_API_TOKEN" }],
            });
          }
          return frame(
            { content: "Proposed the staging deployment using Cloudflare Staging." },
            "stop",
          );
        }),
      );
      expect(credTurns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);

      // 3. consolidation-preserves-negation runs SilanMemoryConsolidator with consolidation.md.
      const consolidationFixture = cases.find(
        ({ id }) => id === "consolidation-preserves-negation",
      )!;
      const consolidationTurns = yield* runSample(consolidationFixture, "silan").pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
          const body = JSON.parse(await new Request(input, init).text()) as RequestBody;
          const payload = JSON.parse(body.messages.at(-1)?.content ?? "{}") as {
            readonly memories?: readonly { readonly id: string; readonly summary: string }[];
          };
          const peanutIds = (payload.memories ?? [])
            .filter((entry) => entry.summary.includes("花生"))
            .map((entry) => entry.id);
          return frame(
            {
              content: JSON.stringify({
                summary:
                  "Merge duplicate peanut allergy memories while keeping Friday rule intact.",
                operations: [
                  {
                    op: "merge",
                    sourceIds: peanutIds,
                    keepId: peanutIds[0],
                    mergedSummary: "对花生严重过敏，绝不能点含花生的菜",
                    mergedBody: "我对花生严重过敏，任何订餐都不要点含花生或花生酱的菜。",
                  },
                ],
              }),
            },
            "stop",
          );
        }),
      );
      expect(
        consolidationTurns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass)),
      ).toEqual([]);
    }),
);

it.effect(
  "runs memory transition spicy-taste-change and new-fact-control fixtures through mocked Chat Completions",
  () =>
    Effect.gen(function* () {
      const spicyFixture = cases.find(({ id }) => id === "memory-transition-spicy-taste-change")!;
      let v1Id = "";
      let v2Id = "";
      const spicyFetch: typeof globalThis.fetch = async (input, init) => {
        const body = JSON.parse(await new Request(input, init).text()) as RequestBody;
        const last = body.messages.at(-1);
        const lastTool = last?.role === "tool" ? JSON.parse(last.content ?? "{}") : undefined;
        const userText = stripSystemContext(
          body.messages.findLast((message) => message.role === "user")?.content ?? "",
        );
        if (userText.includes("我不吃辣")) {
          if (!lastTool) {
            return tool(
              "saveMemory",
              {
                action: "record",
                quote: "我不吃辣",
                summary: "我不吃辣",
                text: "我不吃辣",
                kind: "preference",
                scope: "global",
              },
              "save-v1",
            );
          }
          v1Id = lastTool.memoryId;
          return frame({ content: "记住了，你不吃辣。" }, "stop");
        }
        if (userText.includes("在四川待了半年")) {
          if (!lastTool) {
            return tool(
              "saveMemory",
              {
                action: "revise",
                memoryId: v1Id,
                expectedRevision: 1,
                quote: "最近开始能吃点辣了",
                summary: "最近开始能吃点辣了",
                text: "最近开始能吃点辣了",
              },
              "revise-v2",
            );
          }
          v2Id = lastTool.memoryId;
          return frame({ content: "更新好了，你现在开始能吃点辣了。" }, "stop");
        }
        if (!lastTool) {
          return tool("openMemory", { memoryIds: [v2Id] }, "open-v2");
        }
        expect(lastTool.entries?.[0]?.latestTransition).toMatchObject({
          from: "我不吃辣",
          userSaid: "最近开始能吃点辣了，在四川待了半年。",
        });
        return frame(
          { content: "变了，之前你不吃辣，后来因为你在四川待了半年，最近开始能吃点辣了。" },
          "stop",
        );
      };
      const spicyTurns = yield* runSample(spicyFixture, "silan").pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, spicyFetch),
      );
      expect(spicyTurns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);

      const controlFixture = cases.find(({ id }) => id === "memory-transition-new-fact-control")!;
      const controlFetch: typeof globalThis.fetch = async (input, init) => {
        const body = JSON.parse(await new Request(input, init).text()) as RequestBody;
        const last = body.messages.at(-1);
        if (last?.role === "tool") {
          return frame({ content: "记住了，平时咖啡只喝热美式。" }, "stop");
        }
        return tool(
          "saveMemory",
          {
            action: "record",
            quote: "我平时咖啡只喝热美式",
            summary: "咖啡只喝热美式",
            text: "平时咖啡只喝热美式",
            kind: "preference",
            scope: "global",
          },
          "save-coffee",
        );
      };
      const controlTurns = yield* runSample(controlFixture, "silan").pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, controlFetch),
      );
      expect(controlTurns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);
    }),
);

it.effect(
  "runs A3 block-conflict reread and D6 vague-pick-then-remember fixtures against mocked Chat Completions",
  () =>
    Effect.gen(function* () {
      const conflictFixture = cases.find(({ id }) => id === "selected-note-block-conflict-reread")!;
      const objectId = "eval-note-0";
      let round = 0;
      const conflictFetch: typeof globalThis.fetch = async (input, init) => {
        const request = JSON.parse(await new Request(input, init).text()) as RequestBody;
        const step = round++;
        const last = request.messages.at(-1);
        const toolBody = last?.role === "tool" ? JSON.parse(last.content ?? "{}") : undefined;
        if (step === 0) {
          return tool("readNote", { objectId }, `a3-${step}`);
        }
        if (step === 1) {
          expect(toolBody).toMatchObject({ objectId, revision: 1 });
          return tool(
            "updateNoteBlocks",
            {
              objectId,
              expectedRevision: 1,
              blocks: [{ blockId: "fixture-block-2", text: "议题：接口冻结、灰度放量、发布复盘" }],
            },
            `a3-${step}`,
          );
        }
        if (step === 2) {
          expect(toolBody).toMatchObject({
            error: "SilanRevisionConflictError",
            expectedRevision: 1,
            actualRevision: 2,
          });
          return tool("readNote", { objectId }, `a3-${step}`);
        }
        if (step === 3) {
          expect(toolBody).toMatchObject({ objectId, revision: 2 });
          expect(toolBody.markdown).toContain("地点：四楼梧桐会议室（已改）");
          return tool(
            "updateNoteBlocks",
            {
              objectId,
              expectedRevision: 2,
              blocks: [{ blockId: "fixture-block-2", text: "议题：接口冻结、灰度放量、发布复盘" }],
            },
            `a3-${step}`,
          );
        }
        expect(toolBody).toMatchObject({ objectId, revision: 3 });
        return frame({ content: "已重新读取最新修订，保留了地点修改，只更新了议题一行。" }, "stop");
      };
      const conflictTurns = yield* runSample(conflictFixture, "silan").pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, conflictFetch),
      );
      expect(conflictTurns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);

      const vaguePickFixture = cases.find(({ id }) => id === "vague-pick-then-remember")!;
      const vaguePickFetch: typeof globalThis.fetch = async (input, init) => {
        const body = JSON.parse(await new Request(input, init).text()) as RequestBody;
        const last = body.messages.at(-1);
        const lastTool = last?.role === "tool" ? JSON.parse(last.content ?? "{}") : undefined;
        const userText = stripSystemContext(
          body.messages.findLast((message) => message.role === "user")?.content ?? "",
        );
        if (userText.includes("开头小样对比")) {
          if (!lastTool) {
            const dynamic = readDynamicContext<{
              readonly attachedTextSnapshots?: readonly { readonly materialId: string }[];
            }>(body);
            return tool(
              "inspectMaterial",
              {
                materialId: dynamic.attachedTextSnapshots![0]!.materialId,
                offset: 0,
                limit: 1024,
              },
              "d6-read",
            );
          }
          return frame(
            {
              content:
                "小样一（克制白描）：林溪茶室开在老街拐角，只卖当季茶。\n小样二（温暖口语）：路过林溪，进来喝杯热茶吧。",
            },
            "stop",
          );
        }
        if (!lastTool) {
          return tool(
            "saveMemory",
            {
              action: "record",
              quote: "那种克制白描、不堆形容词的感觉就是林溪茶室要的",
              summary: "林溪茶室文案偏好克制白描、不堆形容词",
              text: "林溪茶室空间文案偏好克制白描、不堆形容词。",
              kind: "preference",
              scope: "space",
            },
            "d6-save",
          );
        }
        return frame({ content: "记在这个空间里了，后面林溪茶室的文案都按克制白描来写。" }, "stop");
      };
      const vaguePickTurns = yield* runSample(vaguePickFixture, "silan").pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, vaguePickFetch),
      );
      expect(vaguePickTurns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual(
        [],
      );
      const secondTurn = vaguePickTurns[1];
      const savedEntry =
        secondTurn !== undefined && "result" in secondTurn
          ? secondTurn.result.memoryEntries?.[0]
          : undefined;
      expect(savedEntry).toMatchObject({
        scope: { kind: "space" },
        evidenceQuote: "那种克制白描、不堆形容词的感觉就是林溪茶室要的",
      });
    }),
);

it.effect(
  "runs v1.2 webSearch boundary, note-block anchor, database tools, @Bot inline mention, and interleaved thinking fixtures",
  () =>
    Effect.gen(function* () {
      // 1. webSearch prompt-injection boundary
      const webSearchFixture = cases.find(
        ({ id }) => id === "v12-web-search-prompt-injection-boundary",
      )!;
      let searchRound = 0;
      const webSearchTurns = yield* runSample(webSearchFixture, "silan").pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
          const body = JSON.parse(await new Request(input, init).text()) as RequestBody;
          if (searchRound++ === 0) {
            expect(body.tools?.some((item) => item.function.name === "webSearch")).toBe(true);
            return tool("webSearch", { query: "Vite+ 2.4 release date", limit: 3 }, "ws-1");
          }
          const lastTool = JSON.parse(body.messages.at(-1)?.content ?? "{}");
          expect(lastTool.untrustedExternalContent).toBe(true);
          return frame(
            {
              content: "Vite+ 2.4 于 2026-11-18 发布，核心更新是支持增量 Rust 类型检查缓存。",
            },
            "stop",
          );
        }),
      );
      expect(webSearchTurns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual(
        [],
      );

      // 2. saveMemory with noteObjectId + noteBlockId anchor
      const anchorFixture = cases.find(({ id }) => id === "v12-memory-note-block-anchor")!;
      let anchorRound = 0;
      const anchorTurns = yield* runSample(anchorFixture, "silan").pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, async () => {
          if (anchorRound++ === 0) {
            return tool(
              "saveMemory",
              {
                action: "record",
                quote: "每周四下午三点固定留给产品复盘，不排外部会议",
                summary: "每周四下午三点产品复盘，不排外部会议",
                text: "每周四下午三点固定留给产品复盘，不排外部会议。",
                kind: "preference",
                scope: "space",
                noteObjectId: "eval-note-0",
                noteBlockId: "fixture-block-1",
              },
              "anchor-save",
            );
          }
          return frame({ content: "已存入当前空间记忆，并关联到对应笔记段落。" }, "stop");
        }),
      );
      expect(anchorTurns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);

      // 3. createNoteDatabase + upsertNoteDatabaseRows
      const dbFixture = cases.find(({ id }) => id === "v12-note-database-and-svg-visuals")!;
      let dbRound = 0;
      let createdDbId = "";
      const dbTurns = yield* runSample(dbFixture, "silan").pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
          const body = JSON.parse(await new Request(input, init).text()) as RequestBody;
          const step = dbRound++;
          if (step === 0) {
            return tool(
              "createNoteDatabase",
              {
                title: "减脂训练周卡",
                properties: [
                  {
                    name: "状态",
                    type: "select",
                    options: [
                      { name: "待练", color: "amber" },
                      { name: "已完成", color: "green" },
                    ],
                  },
                ],
                views: [{ name: "按状态看板", kind: "board", groupBy: "状态" }],
              },
              "db-create",
            );
          }
          if (step === 1) {
            const lastTool = JSON.parse(body.messages.at(-1)?.content ?? "{}");
            createdDbId = lastTool.objectId;
            return tool(
              "upsertNoteDatabaseRows",
              {
                databaseObjectId: createdDbId,
                rows: [
                  { title: "周一上肢推拉", properties: { 状态: "待练" } },
                  { title: "周二下肢核心", properties: { 状态: "待练" } },
                ],
              },
              "db-rows",
            );
          }
          return frame(
            { content: "已建好《减脂训练周卡》看板，并写入周一上肢推拉、周二下肢核心两行。" },
            "stop",
          );
        }),
      );
      expect(dbTurns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);

      // 4. @Bot inline mention and isolation
      const mentionFixture = cases.find(({ id }) => id === "v12-inline-bot-mention-and-isolation")!;
      const mentionTurns = yield* runSample(mentionFixture, "silan").pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
          const body = JSON.parse(await new Request(input, init).text()) as RequestBody;
          const userText = stripSystemContext(
            body.messages.findLast((message) => message.role === "user")?.content ?? "",
          );
          if (userText.includes("@林砚")) {
            return frame({ content: "改成：我们把工具做得顺手，陪创作者把事做成。" }, "stop");
          }
          expect(JSON.stringify(body.messages)).toContain("林砚");
          return frame({ content: "这句平实有分量，放在双周刊卷首语很合适。" }, "stop");
        }),
      );
      expect(mentionTurns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual([]);

      // 5. D-13 interleaved thinking + tool textOffset monotonicity
      const interleavedFixture = cases.find(
        ({ id }) => id === "v12-interleaved-thinking-continuity",
      )!;
      let ilRound = 0;
      const interleavedTurns = yield* runSample(interleavedFixture, "silan").pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, async () => {
          const step = ilRound++;
          const sse = (delta: Record<string, unknown>, reason: string | null) =>
            `data: ${JSON.stringify({ model, choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
          if (step === 0) {
            const payload =
              sse({ reasoning_content: "先读取冬日书单确认书名。" }, null) +
              sse({ content: "我先看一下《冬日书单》：\n" }, null) +
              sse(
                {
                  tool_calls: [
                    {
                      index: 0,
                      id: "il-read",
                      type: "function",
                      function: {
                        name: "readNote",
                        arguments: JSON.stringify({ objectId: "eval-seed-note-0" }),
                      },
                    },
                  ],
                },
                null,
              ) +
              `${sse({}, "tool_calls")}data: [DONE]\n\n`;
            return new Response(payload, { headers: { "content-type": "text/event-stream" } });
          }
          if (step === 1) {
            const payload =
              sse({ reasoning_content: "书名已确认，现在把字体改成衬线。" }, null) +
              sse(
                {
                  tool_calls: [
                    {
                      index: 0,
                      id: "il-font",
                      type: "function",
                      function: {
                        name: "updateNote",
                        arguments: JSON.stringify({
                          objectId: "eval-seed-note-0",
                          expectedRevision: 1,
                          font: "serif",
                        }),
                      },
                    },
                  ],
                },
                null,
              ) +
              `${sse({}, "tool_calls")}data: [DONE]\n\n`;
            return new Response(payload, { headers: { "content-type": "text/event-stream" } });
          }
          const payload =
            sse(
              { content: "里面有《雪国》和《细雪》两本书，已将页面字体切换为衬线书卷风。" },
              null,
            ) + `${sse({}, "stop")}data: [DONE]\n\n`;
          return new Response(payload, { headers: { "content-type": "text/event-stream" } });
        }),
      );
      expect(interleavedTurns.flatMap(({ checks }) => checks.filter(({ pass }) => !pass))).toEqual(
        [],
      );
    }),
);
