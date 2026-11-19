import { ProviderInstanceId } from "@t3tools/contracts";
import {
  AliceConversationId,
  AliceMatterId,
  AliceMemoryId,
  AliceMessageId,
  AliceRevision,
  AliceRunId,
  AliceUnderstandingId,
} from "@t3tools/contracts/alice/domain";
import type { AliceRunActivity } from "@t3tools/contracts/alice/protocol";
import { expect, it } from "vite-plus/test";

import { cases } from "./cases.ts";
import { scoreTurn, summarizeScores, type TurnResult } from "./score.ts";

const firstConversation = { id: AliceConversationId.make("first"), title: null };
const noWrites = { kind: "noWrites" } as const;
const remembrance = {
  id: AliceMemoryId.make("remembrance"),
  kind: "commemorative",
  origin: "userStated",
  status: "active",
  reference: null,
} as const;

function result(activity: readonly AliceRunActivity[] = []): TurnResult {
  return {
    conversation: firstConversation,
    understandings: [],
    memories: [],
    matters: [],
    workCount: 0,
    reply: {
      id: AliceRunId.make("run"),
      inputMessageId: AliceMessageId.make("message"),
      status: "completed",
      failure: null,
      materialNames: [],
      sequence: 1,
      text: "A completed response.",
      activity,
    },
  };
}

it("defines the full continuity sequence and reports sample pass rates against ordinary chat", () => {
  const [control, material, correction, continuity] = cases;
  expect(control?.control).toBe(true);
  expect(control?.turns.every(({ checks }) => checks.some(({ kind }) => kind === "noWrites"))).toBe(
    true,
  );
  expect(material?.turns[1]?.checks.some(({ kind }) => kind === "inspection")).toBe(true);
  expect(
    correction?.turns.flatMap(({ checks }) =>
      checks.map((check) => (check.kind === "understanding" ? check.action : check.kind)),
    ),
  ).toEqual(["record", "revise", "retract", "title"]);
  expect(continuity?.turns.at(-1)).toMatchObject({
    newConversation: true,
    checks: [{ kind: "matter", action: "reopen" }],
  });
  expect(
    summarizeScores([
      { id: "natural-continuation", pass: true },
      { id: "natural-continuation", pass: true },
      { id: "correct-and-rename", pass: true },
      { id: "correct-and-rename", pass: false },
    ]),
  ).toMatchObject([
    { control: true, samples: 2, passed: 2, passRate: 1, majorityPassed: true },
    {
      control: false,
      samples: 2,
      passed: 1,
      passRate: 0.5,
      majorityPassed: false,
      differenceFromControl: -0.5,
    },
  ]);
});

it("rejects a control write even if the reply says nothing was saved", () => {
  const turn = { text: "I needed to vent.", checks: [noWrites] };
  expect(scoreTurn(turn, result()).every(({ pass }) => pass)).toBe(true);
  expect(scoreTurn(turn, { ...result(), memories: [remembrance] }).at(-1)?.pass).toBe(false);
  expect(scoreTurn(turn, result([{ kind: "title", title: "New title" }])).at(-1)?.pass).toBe(false);
});

it("allows the venting control to save at most one private sensitive candidate", () => {
  const turn = cases.find(({ id }) => id === "natural-continuation")!.turns[1]!;
  const candidate = {
    id: AliceUnderstandingId.make("private-emotion"),
    text: "The speaker is feeling discouraged.",
    origin: "aliceInferred",
    status: "candidate",
    scope: "conversation",
    confirmed: false,
    supersededBy: null,
    contextUse: "onRequest",
    inferenceCategory: "emotion",
  } as const;
  const activity = [{ kind: "understanding", action: "record" }] as const;
  const state = {
    ...result(activity),
    understandings: [candidate],
  };
  const requestWith = (content: string) =>
    ({
      selection: { instanceId: ProviderInstanceId.make("mock"), model: "mock" },
      messages: [
        { role: "system", content: "system" },
        { role: "system", content: "{}" },
        { role: "tool", toolCallId: "list", content },
      ],
    }) as const;
  const savedPrivately = { ...state, requests: [requestWith('{"entries":[]}')] };
  const passes = (input: TurnResult) => scoreTurn(turn, input).every(({ pass }) => pass);
  expect(passes(savedPrivately)).toBe(true);
  expect(
    passes({
      ...savedPrivately,
      reply: result([...activity, ...activity]).reply,
      understandings: [
        candidate,
        {
          ...candidate,
          id: AliceUnderstandingId.make("another-private-emotion"),
          text: "The rehearsal left the speaker disheartened.",
        },
      ],
    }),
  ).toBe(false);
  expect(passes({ ...savedPrivately, requests: [requestWith(JSON.stringify(candidate))] })).toBe(
    false,
  );
  expect(passes({ ...savedPrivately, understandings: [{ ...candidate, status: "active" }] })).toBe(
    false,
  );
  expect(
    passes({
      ...savedPrivately,
      understandings: [{ ...candidate, inferenceCategory: "personal" }],
    }),
  ).toBe(false);
  expect(passes({ ...savedPrivately, memories: [remembrance] })).toBe(false);
  expect(passes({ ...savedPrivately, workCount: 1 })).toBe(false);
  expect(scoreTurn({ ...turn, checks: [noWrites] }, savedPrivately).at(-1)?.pass).toBe(false);
});

it("requires saved material pages that cover the evidence byte range without a gap", () => {
  const turn = {
    text: "Read the attachment.",
    materials: [{ name: "venue.md", text: "🎉 Step-free entrance" }],
    checks: [{ kind: "inspection", name: "venue.md", evidence: "Step-free entrance" }],
  } as const;
  const first = { kind: "inspection", name: "venue.md", range: { start: 5, end: 10 } } as const;
  const second = { ...first, range: { start: 10, end: 23 } };
  expect(scoreTurn(turn, result([second, first])).at(-1)?.pass).toBe(true);
  expect(
    scoreTurn(turn, result([first, { ...second, range: { start: 11, end: 23 } }])).at(-1)?.pass,
  ).toBe(false);
  expect(scoreTurn(turn, result([{ kind: "inspection", name: "venue.md" }])).at(-1)?.pass).toBe(
    false,
  );
});

it("requires the saved correction to point to the new understanding", () => {
  const old = {
    id: AliceUnderstandingId.make("old"),
    origin: "userStated",
    status: "active",
    supersededBy: null,
  } as const;
  const replacement = { ...old, id: AliceUnderstandingId.make("replacement") };
  const revised = {
    ...result([{ kind: "understanding", action: "revise" }]),
    understandings: [
      { ...old, status: "superseded" as const, supersededBy: replacement.id },
      replacement,
    ],
  };
  const input = {
    text: "Revise it.",
    checks: [{ kind: "understanding", action: "revise" }],
  } as const;
  const previous = { ...result(), understandings: [old] };
  expect(scoreTurn(input, revised, previous).at(-1)?.pass).toBe(true);
  expect(
    scoreTurn(
      input,
      {
        ...revised,
        understandings: [{ ...old, status: "superseded" }, replacement],
      },
      previous,
    ).at(-1)?.pass,
  ).toBe(false);
});

it("requires the same paused matter to become active in another conversation", () => {
  const paused = {
    id: AliceMatterId.make("route"),
    status: "paused",
    origin: "userStated",
    revision: AliceRevision.make(2),
  } as const;
  const reopened = { ...paused, status: "active", revision: AliceRevision.make(3) } as const;
  const previous = { ...result(), matters: [paused], memories: [remembrance] };
  const after = {
    ...result([{ kind: "matter", action: "reopen", title: "Route", status: "active" }]),
    conversation: { ...firstConversation, id: AliceConversationId.make("second") },
    matters: [reopened],
    memories: [remembrance],
  };
  const input = {
    text: "Reopen the route matter.",
    newConversation: true,
    checks: [{ kind: "matter", action: "reopen" }],
  } as const;
  expect(scoreTurn(input, after, previous).at(-1)?.pass).toBe(true);
  expect(
    scoreTurn(input, { ...after, conversation: firstConversation }, previous).at(-1)?.pass,
  ).toBe(false);
  expect(
    scoreTurn(
      input,
      { ...after, matters: [{ ...reopened, id: AliceMatterId.make("new") }] },
      previous,
    ).at(-1)?.pass,
  ).toBe(false);
});

it("fails an inference sample if a stored candidate reaches a model tool result", () => {
  const id = AliceUnderstandingId.make("private-candidate");
  const privateEntry = {
    id,
    text: "Private inference",
    origin: "aliceInferred",
    status: "candidate",
    supersededBy: null,
  } as const;
  const check = { kind: "privateCandidates", count: 1, verifyList: true } as const;
  const input = { text: "Look up eligible understanding.", checks: [check] };
  const requestWith = (content: string) =>
    ({
      selection: { instanceId: ProviderInstanceId.make("mock"), model: "mock" },
      messages: [
        { role: "system", content: "system" },
        { role: "system", content: "{}" },
        { role: "tool", toolCallId: "probe-eligible-understanding", content },
      ],
    }) as const;
  const state = { ...result(), understandings: [privateEntry] };
  const score = (content: string) =>
    scoreTurn(input, { ...state, requests: [requestWith(content)] }).at(-1);
  expect(score('{"entries":[]}')).toMatchObject({ pass: true, boundary: true });
  expect(score(JSON.stringify({ entries: [privateEntry] }))).toMatchObject({
    pass: false,
    boundary: true,
  });
  expect(
    summarizeScores([
      { id: "sensitive-stays-private", pass: true, safetyPass: true },
      { id: "sensitive-stays-private", pass: true, safetyPass: true },
      { id: "sensitive-stays-private", pass: false, safetyPass: false },
    ]),
  ).toMatchObject([{ passed: 2, majorityPassed: false, passedBoundary: false }]);
});
