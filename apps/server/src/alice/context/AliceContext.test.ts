import { ALICE_TOOLS } from "../runtime/AliceTools.ts";
import { defaultAlicePrompts } from "./AlicePrompts.ts";
import {
  AliceExperienceId,
  AliceMessageId,
  AliceRevision,
  AliceUnderstandingId,
} from "@t3tools/contracts/alice/domain";
import { expect, it } from "vite-plus/test";

import {
  aliceBaseBudget,
  aliceOutputBudget,
  compileAliceContext,
  estimateAliceExchange,
  estimateAliceInput,
  planAliceSummary,
  UNCOMPACTED_TURN_LIMIT,
} from "./AliceContext.ts";

it("keeps a stable prefix, compacts at 75% toward 50%, and protects the current exchange", () => {
  const turn = (ordinal: number, length: number) => ({
    messageId: AliceMessageId.make(String(ordinal)),
    revision: 1,
    ordinal,
    input: "x".repeat(length),
    text: "reply",
  });
  const prefix = Math.ceil(estimateAliceInput([defaultAlicePrompts.system], ALICE_TOOLS));
  const older = turn(1, Math.max(6_000, 3 * prefix));
  const recent = turn(2, 240);
  const window = 4 * prefix + 1_000;
  const first = compileAliceContext({
    input: "What did we decide?",
    materials: [],
    tools: ALICE_TOOLS,
    checkpoint: undefined,
    recent: [recent, older],
    exchange: [],
    window,
  });
  expect(first?.compact).toBe(true);
  expect(first?.messages[0]).toBe(defaultAlicePrompts.system);
  expect(first?.messages[1]?.content).not.toContain("continuingPartialReply");
  expect(first?.estimatedInput).toBeGreaterThan(aliceBaseBudget(window) * 0.75);
  const summary = planAliceSummary(undefined, [older]);
  const policyEvidence = planAliceSummary(
    undefined,
    [older],
    window,
    undefined,
    [],
    undefined,
    new Set([older.messageId]),
  );
  expect(
    policyEvidence?.anchors(
      '{"anchors":[{"kind":"decision","text":"Use bullets","messageIds":["1"]}]}',
    ),
  ).toEqual({ anchors: [] });

  const decoded = summary?.anchors(
    '{"anchors":[{"kind":"decision","text":"Use the main hall","messageIds":["1"]}]}',
  );
  expect(decoded).toEqual({
    anchors: [
      {
        kind: "decision",
        text: "Use the main hall",
        sources: [{ messageId: older.messageId, revision: 1 }],
      },
    ],
  });
  const anchors = decoded && "anchors" in decoded ? decoded.anchors : undefined;
  const exchange = [
    {
      role: "assistant",
      content: null,
      toolCalls: [{ index: 0, toolName: "inspectMaterial", toolCallId: "a", arguments: {} }],
    },
    { role: "tool", toolCallId: "a", content: "material result" },
  ] as const;
  const next = compileAliceContext({
    input: "What about the material?",
    materials: [{ name: "plan.md", materialId: "123", revision: 1, digest: "abc", sizeBytes: 1 }],
    tools: ALICE_TOOLS,
    checkpoint: { through: 1, anchors: anchors ?? [] },
    recent: [recent, older],
    exchange,
    window,
  });
  expect(next?.messages[0]).toBe(first?.messages[0]);
  expect(next?.messages.at(1)).not.toEqual(first?.messages.at(1));
  expect(next?.messages.slice(-2)).toEqual(exchange);
  const preferred = {
    id: AliceUnderstandingId.make("memory"),
    revision: AliceRevision.make(1),
    scope: "owner",
    origin: "userStated",
    confirmed: false,
    source: {
      experienceId: AliceExperienceId.make("source"),
      experienceRevision: AliceRevision.make(1),
    },
    text: "Prefer the east hall",
  } as const;
  const keywordHit = {
    ...preferred,
    id: AliceUnderstandingId.make("hit"),
    text: "Keep a copy of the material",
  };
  const withRecall = compileAliceContext({
    input: "What about the material?",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [],
    exchange: [],
    partialReply: "I checked",
    ownerUnderstanding: [
      preferred,
      { ...preferred, id: AliceUnderstandingId.make("overflow"), text: "中".repeat(1_600) },
      keywordHit,
    ],
    recalled: [preferred, keywordHit],
  });
  expect(withRecall?.messages[0]).toBe(first?.messages[0]);
  expect(JSON.parse(withRecall?.messages[1]?.content ?? "{}")).toMatchObject({
    recalledUnderstanding: [preferred, keywordHit],
    continuingPartialReply: true,
    ownerContextTruncated: true,
  });
  expect(withRecall?.messages.slice(-2)).toEqual([
    { role: "user", content: "What about the material?" },
    { role: "assistant", content: "I checked" },
  ]);
  expect(
    estimateAliceInput(next?.messages ?? [], ALICE_TOOLS) - estimateAliceExchange(exchange),
  ).toBeLessThanOrEqual(aliceBaseBudget(window) * 0.5);
  expect(
    compileAliceContext({
      input: "中".repeat(aliceBaseBudget()),
      materials: [],
      tools: [],
      checkpoint: undefined,
      recent: [],
      exchange,
    }),
  ).toBeUndefined();
});

it("admits larger configured inputs and scales the compaction threshold", () => {
  const options = {
    input: "x".repeat(20_000),
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [
      {
        messageId: AliceMessageId.make("long-prompt"),
        revision: 1,
        ordinal: 1,
        input: "中".repeat(90_000),
        text: "reply",
      },
    ],
    exchange: [],
  };
  expect(compileAliceContext({ ...options, window: 8_192 })).toBeUndefined();
  expect(compileAliceContext(options)?.compact).toBe(true);
  expect(compileAliceContext({ ...options, window: 200_000 })?.compact).toBe(false);
  expect(aliceBaseBudget(200_000) - aliceBaseBudget(128_000)).toBe(72_000);
  const inputCost = (content: string) => estimateAliceInput([{ role: "user", content }]);
  expect(inputCost("中".repeat(2_000)) - inputCost("")).toBe(2_000);
  expect(inputCost("wave".repeat(2_000)) - inputCost("")).toBe(2_000);
});

it("summarizes complete corrections, preserves sourced anchors, and leaves oversized sources raw", () => {
  const priorId = AliceMessageId.make("prior");
  const currentId = AliceMessageId.make("correction");
  const checkpoint = {
    through: 1,
    anchors: [
      {
        kind: "decision" as const,
        text: "Meet in the west hall",
        sources: [{ messageId: priorId, revision: 1 }],
      },
    ],
  };
  const correction = {
    messageId: currentId,
    revision: 3,
    ordinal: 2,
    input: `${"background ".repeat(60)}Correction: meet in the east hall.`,
    text: "Understood.",
  };
  const plan = planAliceSummary(checkpoint, [correction]);
  expect(plan?.messages[1]?.content).toContain(correction.input);
  const decoded = plan?.anchors(
    '{"anchors":[{"kind":"correction","text":"Meet in the east hall","messageIds":["correction"]}]}',
  );
  expect(decoded).toMatchObject({
    anchors: [
      {
        kind: "correction",
        text: "Meet in the east hall",
        sources: [{ messageId: currentId, revision: 3 }],
      },
      { kind: "decision", text: "Meet in the west hall" },
    ],
  });
  expect(plan?.anchors("malformed")).toEqual({ reason: "invalidOutput" });
  expect(plan?.anchors('{"anchors":[]}')).toEqual({ reason: "noAnchors" });
  const oversized = { ...correction, input: "中".repeat(4_000) + correction.input };
  expect(planAliceSummary(checkpoint, [oversized], 2_200)).toBeUndefined();
  const context = compileAliceContext({
    input: "Where are we meeting?",
    materials: [],
    tools: [],
    checkpoint,
    recent: [oversized],
    exchange: [],
    window: 6_000,
  });
  expect(context?.messages.at(-2)?.content).toContain("Correction: meet in the east hall.");
  expect(context?.estimatedInput).toBeLessThanOrEqual(aliceBaseBudget());

  const admittedLargeTurn = {
    messageId: AliceMessageId.make("admitted-large"),
    revision: 1,
    ordinal: 2,
    input: `${"a".repeat(2_500)} Initial decision: hall A.`,
    text: "r".repeat(12_288),
  };
  const interrupted = compileAliceContext({
    input: "Please continue.",
    materials: [],
    tools: [],
    checkpoint,
    recent: [
      {
        ...admittedLargeTurn,
        interrupted: true,
        text: "中".repeat(4000) + " Last saved sentence.",
      },
    ],
    exchange: [],
    window: 6_000,
  });
  const partial = interrupted?.messages.at(-2);
  expect(partial?.role).toBe("assistant");
  expect(partial?.content).toMatch(/^\[Interrupted response\][\s\S]*Last saved sentence\.$/u);
  expect(interrupted?.estimatedInput).toBeLessThanOrEqual(aliceBaseBudget());
  const followUpCorrection = {
    messageId: AliceMessageId.make("followup-correction"),
    revision: 1,
    ordinal: 3,
    input: "Correction: switch to hall B.",
    text: "Switched to hall B.",
  };
  const firstStep = planAliceSummary(checkpoint, [admittedLargeTurn, followUpCorrection]);
  expect(firstStep?.through).toBeGreaterThanOrEqual(2);
  expect(firstStep?.messages[1]?.content).toContain("Initial decision: hall A.");
  const afterOversized = planAliceSummary(checkpoint, [oversized, followUpCorrection], 2_200);
  expect(afterOversized?.through).toBe(2);
  expect(afterOversized?.messages[1]?.content).toContain("Correction: meet in the east hall.");
});

it("accepts a single Markdown fence around the summary JSON and rejects other wrappers", () => {
  const turn = {
    messageId: AliceMessageId.make("fenced"),
    revision: 1,
    ordinal: 1,
    input: "decision input",
    text: "reply",
  };
  const plan = planAliceSummary(undefined, [turn]);
  const body = '{"anchors":[{"kind":"decision","text":"Meet in Birch","messageIds":["fenced"]}]}';
  for (const fenced of [
    `\`\`\`json\n${body}\n\`\`\``,
    `  \`\`\`\n${body}\n\`\`\`  `,
    `\`\`\`json\n\n${body}\n\n\`\`\``,
  ]) {
    expect(plan?.anchors(fenced)).toEqual({
      anchors: [
        {
          kind: "decision",
          text: "Meet in Birch",
          sources: [{ messageId: turn.messageId, revision: 1 }],
        },
      ],
    });
  }
  expect(plan?.anchors(`\`\`\`json\n${body}\n\`\`\`\nextra`)).toEqual({
    reason: "invalidOutput",
  });
  expect(plan?.anchors(`\`\`\`\`\`\`json\n${body}\n\`\`\`\`\`\``)).toEqual({
    reason: "invalidOutput",
  });
  expect(plan?.anchors(`\`\`\`json\n${body}`)).toEqual({ reason: "invalidOutput" });
});

it("fills the raw recent window up to the context budget when there is no checkpoint", () => {
  const window = 16_000;
  // Newest turn first, as returned by AliceStore.recentContextTurns.
  const recent = Array.from({ length: 60 }, (_, index) => {
    const ordinal = 60 - index;
    return {
      messageId: AliceMessageId.make(`turn-${ordinal}`),
      revision: 1,
      ordinal,
      input: `question ${ordinal} ${"x".repeat(300)}`,
      text: `answer ${ordinal} ${"y".repeat(300)}`,
    };
  });
  const context = compileAliceContext({
    input: "What did we settle on?",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent,
    recentLimit: UNCOMPACTED_TURN_LIMIT,
    exchange: [],
    window,
  });
  const kept = context?.messages.filter(
    (message) => message.role === "user" && message.content?.startsWith("question "),
  );
  // More than the compacted-tail limit of 32 turns stays raw, the newest turn
  // survives, the oldest falls off, and the whole history stays under B.
  expect(kept?.length).toBeGreaterThan(32);
  expect(kept?.at(-1)?.content).toContain("question 60");
  expect(kept?.some((message) => message.content?.startsWith("question 1 "))).toBe(false);
  expect(context?.estimatedInput).toBeLessThanOrEqual(window - aliceOutputBudget(window));
});
