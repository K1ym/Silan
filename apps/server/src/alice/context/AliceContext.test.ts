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
  compileAliceContext,
  estimateAliceExchange,
  estimateAliceInput,
  planAliceSummary,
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
  ).toEqual([]);

  const anchors = summary?.anchors(
    '{"anchors":[{"kind":"decision","text":"Use the main hall","messageIds":["1"]}]}',
  );
  expect(anchors).toEqual([
    {
      kind: "decision",
      text: "Use the main hall",
      sources: [{ messageId: older.messageId, revision: 1 }],
    },
  ]);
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
  const anchors = plan?.anchors(
    '{"anchors":[{"kind":"correction","text":"Meet in the east hall","messageIds":["correction"]}]}',
  );
  expect(anchors?.map(({ text }) => text)).toEqual([
    "Meet in the east hall",
    "Meet in the west hall",
  ]);
  expect(anchors?.[0]?.sources).toEqual([{ messageId: currentId, revision: 3 }]);
  expect(plan?.anchors("malformed")).toBeUndefined();
  expect(plan?.anchors('{"anchors":[]}')).toBeUndefined();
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
