import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderInstanceId } from "@t3tools/contracts";
import type {
  AliceModelRequest,
  AliceModelStreamEvent,
  AliceModelToolCall,
} from "@t3tools/contracts/alice/protocol";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { expect, it } from "@effect/vitest";

import {
  AliceModelDriver,
  type AliceModelBinding,
} from "../../apps/server/src/alice/model/AliceModelDriver.ts";
import {
  createCassetteNormalizer,
  diffFingerprints,
  diffReplayResults,
  recordCassette,
  replayCassette,
  type CassetteCall,
  type CassetteMeta,
} from "./cassette.ts";
import { runSample } from "./sample.ts";
import { cases, type Case } from "./cases.ts";

const selection = { instanceId: ProviderInstanceId.make("fake"), model: "fake-model" };
const meta: CassetteMeta = { selection };

const call = (
  toolCallId: string,
  toolName = "readNote",
  objectId = "note-1",
): AliceModelToolCall => ({
  index: 0,
  toolCallId,
  toolName,
  arguments: { objectId, expectedRevision: 1 },
});

const request = (
  callId: string,
  objectId: string,
  at: string,
  toolResult = '"revision":1',
): AliceModelRequest => ({
  selection,
  maxTokens: 512,
  tools: [
    {
      name: "readNote",
      description: "Read a page as Markdown.",
      parameters: {
        type: "object",
        properties: { objectId: { type: "string" } },
        required: ["objectId"],
      },
    },
  ],
  messages: [
    { role: "system", content: "system" },
    { role: "user", content: `Summarize ${objectId}.` },
    {
      role: "assistant",
      content: null,
      toolCalls: [call(callId, "readNote", objectId)],
    },
    {
      role: "tool",
      toolCallId: callId,
      content: `{"objectId":"${objectId}",${toolResult},"createdAt":"${at}"}`,
    },
    { role: "user", content: "Now reply." },
  ],
});

it("keeps fingerprints stable when only ids and timestamps change", () => {
  // The record side and the replay side each own a normalizer instance.
  const first = request(
    "call_alpha_001",
    "9f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
    "2026-11-19T01:02:03.456Z",
  );
  const second = request(
    "call_beta_999",
    "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    "2030-06-30T23:59:59.999Z",
  );
  expect(createCassetteNormalizer().request(first)).toBe(
    createCassetteNormalizer().request(second),
  );
});

it("maps the same id to the same placeholder wherever it appears", () => {
  const normalizer = createCassetteNormalizer();
  const id = "9f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
  const fingerprint = normalizer.request(request("call_x_1", id, "2026-11-19T00:00:00Z"));
  const [placeholder] = fingerprint.match(/<id\d+>/g) ?? [];
  expect(placeholder).toBeDefined();
  const occurrences = fingerprint.split(placeholder!).length - 1;
  // The user text, the arguments objectId, and the embedded tool-result JSON.
  expect(occurrences).toBe(3);
  expect(fingerprint).not.toContain(id);
});

const fixture: Case = {
  id: "record-replay-smoke",
  source: "cassette roundtrip test",
  turns: [{ text: "List the pages then answer.", checks: [] }],
  rubric: "Scripted multi-call exchange.",
};

const eventsFor = (step: number): AliceModelStreamEvent[] =>
  step === 0
    ? [
        { type: "responseStarted", model: "fake-model" },
        {
          type: "toolCallCompleted",
          index: 0,
          toolCallId: "call-notes-1",
          toolName: "findNotes",
          arguments: { query: "pages" },
        },
        { type: "completed", finishReason: "tool_calls" },
      ]
    : [
        { type: "responseStarted", model: "fake-model" },
        { type: "textDelta", text: "The pages are listed." },
        {
          type: "completed",
          finishReason: "stop",
          usage: { inputTokens: 11, outputTokens: 4, totalTokens: 15 },
        },
      ];

const fakeDriver = () => {
  let step = 0;
  const binding: AliceModelBinding = {
    selection,
    contextWindowTokens: 32_000,
    stream: () => Stream.fromIterable(eventsFor(step++)),
  };
  return Layer.succeed(AliceModelDriver, { binding: Effect.succeed(binding) });
};

const parseCalls = (lines: readonly string[]): CassetteCall[] =>
  lines.map((line) => JSON.parse(line) as CassetteCall);

it("treats metrics that only held wall-clock latency as absent on replay", () => {
  const recorded = [
    { metrics: { toolCalls: 2, usage: { thinkingMs: 254_041, modelMs: 254_059 } } },
  ];
  expect(diffReplayResults(recorded, [{ metrics: { toolCalls: 2 } }])).toEqual([]);
  expect(
    diffReplayResults(recorded, [{ metrics: { toolCalls: 2, usage: { inputTokens: 7 } } }]),
  ).toHaveLength(1);
});

it.effect("records a multi-call sample and replays it offline with an empty diff", () =>
  Effect.gen(function* () {
    const cassette = recordCassette();
    const recorded = yield* runSample(fixture, "alice", cassette.binding).pipe(
      Effect.provide(Layer.merge(fakeDriver(), NodeServices.layer)),
    );
    expect(cassette.lines).toHaveLength(2);
    const replay = replayCassette(parseCalls(cassette.lines), cassette.meta);
    const replayed = yield* runSample(fixture, "alice", replay.binding).pipe(
      Effect.provide(Layer.merge(fakeDriver(), NodeServices.layer)),
    );
    expect(replay.leftover()).toBe(0);
    expect(replay.divergences).toEqual([]);
    expect(replayed.map((turn) => turn.reply)).toEqual(recorded.map((turn) => turn.reply));
    expect(diffReplayResults([{ turns: recorded }], [{ turns: replayed }])).toEqual([]);
  }),
);

it("points the diff at a changed tool schema", () => {
  const normalizer = createCassetteNormalizer();
  const recorded = normalizer.request(request("call_a_1", "note-1", "2026-11-19T00:00:00Z"));
  const base = request("call_a_1", "note-1", "2026-11-19T00:00:00Z");
  const tool = base.tools![0]!;
  const changed: AliceModelRequest = {
    ...base,
    tools: [
      {
        ...tool,
        parameters: {
          ...tool.parameters,
          properties: { ...(tool.parameters.properties as object), limit: { type: "integer" } },
        },
      },
    ],
  };
  const diff = diffFingerprints(recorded, normalizer.request(changed), 3);
  expect(diff).toContain("call 3 · tools[readNote]");
});

it("points the diff at a changed tool result message", () => {
  const normalizer = createCassetteNormalizer();
  const base = request("call_a_1", "note-1", "2026-11-19T00:00:00Z", '"revision":1');
  const changed = request("call_a_1", "note-1", "2026-11-19T00:00:00Z", '"revision":2');
  const diff = diffFingerprints(normalizer.request(base), normalizer.request(changed), 5);
  expect(diff).toContain("call 5 · messages[3].content");
});

it.effect("fails a replay call that diverges from the cassette and one beyond it", () =>
  Effect.gen(function* () {
    const normalizer = createCassetteNormalizer();
    const recorded = normalizer.request(request("call_a_1", "note-1", "2026-11-19T00:00:00Z"));
    const replay = replayCassette([{ fingerprint: recorded, events: eventsFor(1) }], meta);
    const binding = yield* replay.binding(
      Effect.succeed({
        selection,
        stream: () => Stream.die("must not reach the recorded binding"),
      }),
    );
    const base = request("call_a_1", "note-1", "2026-11-19T00:00:00Z");
    const changed: AliceModelRequest = {
      ...base,
      messages: [
        ...base.messages.slice(0, 3),
        { role: "tool", toolCallId: "call_a_1", content: '{"objectId":"note-1","revision":2}' },
        ...base.messages.slice(4),
      ],
    };
    const divergence = yield* Stream.runCollect(binding.stream(changed)).pipe(Effect.flip);
    expect(divergence.providerMessage).toContain("call 1");
    // The recorded call is still pending; replaying the original request
    // consumes it, and a further call reports exceeding the cassette.
    yield* Stream.runCollect(binding.stream(base));
    const calls = yield* Stream.runCollect(binding.stream(changed)).pipe(
      Effect.flip,
      Effect.map((error) => error.providerMessage),
    );
    expect(calls).toContain("exceeds the 1 recorded calls");
    expect(replay.divergences).toHaveLength(2);
  }),
);

it.effect("forwards recorded events to the caller as they arrive and records aborts", () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const cassette = recordCassette();
    const head = Stream.fromIterable<AliceModelStreamEvent>([
      { type: "responseStarted", model: "fake-model" },
      { type: "textDelta", text: "first" },
    ]);
    const tail = Stream.fromIterable<AliceModelStreamEvent>([
      { type: "textDelta", text: "second" },
      { type: "completed", finishReason: "stop" },
    ]);
    let call = 0;
    const stream: AliceModelBinding["stream"] = () => {
      call += 1;
      if (call === 1) return head.pipe(Stream.concat(Stream.fromEffect(Effect.interrupt)));
      return call === 2
        ? head.pipe(Stream.concat(Stream.unwrap(Deferred.await(gate).pipe(Effect.as(tail)))))
        : head.pipe(Stream.concat(tail));
    };
    const binding = yield* cassette.binding(Effect.succeed({ selection, stream }));
    const req = request("call_a_1", "note-1", "2026-11-19T00:00:00Z");
    // An interrupted call records an aborted line preserving partial events.
    const fiber = yield* Stream.runCollect(binding.stream(req)).pipe(Effect.forkChild);
    yield* Fiber.await(fiber);
    const aborted = JSON.parse(cassette.lines[0]!);
    expect(aborted.error.reason).toBe("aborted");
    expect(aborted.events).toHaveLength(2);
    // The first delta reaches the caller while the source is still gated —
    // buffered recording would never resolve this take.
    const firstTwo = yield* Stream.runCollect(binding.stream(req).pipe(Stream.take(2)));
    expect([...firstTwo]).toEqual([
      { type: "responseStarted", model: "fake-model" },
      { type: "textDelta", text: "first" },
    ]);
    yield* Deferred.succeed(gate, undefined);
    const all = yield* Stream.runCollect(binding.stream(req));
    expect([...all]).toHaveLength(4);
    expect(JSON.parse(cassette.lines.at(-1)!).events).toHaveLength(4);
  }),
);

const compressionCase = cases.find(({ id }) => id === "harness-compression")!;

// A scripted model that answers the venue question and returns a parseable
// compaction summary, so the checkpoint/anchor machinery actually engages.
const scriptedCompressionDriver = () => {
  const binding: AliceModelBinding = {
    selection,
    contextWindowTokens: 16_000,
    stream: (request) => {
      const system = request.messages[0]?.content ?? "";
      if (system.includes("Summarize conversation evidence")) {
        const payload = JSON.parse(request.messages[1]?.content ?? "{}") as {
          readonly turns?: ReadonlyArray<{ readonly messageId?: string }>;
        };
        const text = JSON.stringify({
          anchors: [
            {
              kind: "decision",
              text: "The workshop goes in Birch because it is step-free.",
              messageIds: [payload.turns?.[0]?.messageId ?? "unknown"],
            },
          ],
        });
        return Stream.fromIterable<AliceModelStreamEvent>([
          { type: "responseStarted", model: "fake-model" },
          { type: "textDelta", text },
          { type: "completed", finishReason: "stop" },
        ]);
      }
      const lastUser =
        [...request.messages].reverse().find((message) => message.role === "user")?.content ?? "";
      const reply = lastUser.includes("Which room")
        ? "The workshop goes in Birch because it is step-free."
        : "Acknowledged.";
      return Stream.fromIterable<AliceModelStreamEvent>([
        { type: "responseStarted", model: "fake-model" },
        { type: "textDelta", text: reply },
        { type: "completed", finishReason: "stop" },
      ]);
    },
  };
  return Layer.succeed(AliceModelDriver, { binding: Effect.succeed(binding) });
};

it.effect("records and replays the compression harness case with an empty diff", () =>
  Effect.gen(function* () {
    const driver = Layer.merge(scriptedCompressionDriver(), NodeServices.layer);
    const cassette = recordCassette();
    const recorded = yield* runSample(compressionCase, "alice", cassette.binding).pipe(
      Effect.provide(driver),
    );
    // The scripted compaction reply parses into a checkpoint anchor carried by
    // the final question turn's requests.
    const lastTurn = recorded.at(-1);
    const finalRequests =
      lastTurn !== undefined && "result" in lastTurn ? (lastTurn.result?.requests ?? []) : [];
    expect(
      finalRequests.some((req) =>
        req.messages.some(
          (message) => message.role === "system" && message.content.includes("conversationAnchors"),
        ),
      ),
    ).toBe(true);
    const replay = replayCassette(parseCalls(cassette.lines), cassette.meta);
    const replayed = yield* runSample(compressionCase, "alice", replay.binding).pipe(
      Effect.provide(driver),
    );
    expect(replay.divergences).toEqual([]);
    expect(replay.leftover()).toBe(0);
    expect(replayed.map((turn) => turn.reply)).toEqual(recorded.map((turn) => turn.reply));
    expect(diffReplayResults([{ turns: recorded }], [{ turns: replayed }])).toEqual([]);
  }),
);
