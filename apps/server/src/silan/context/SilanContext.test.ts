import { SILAN_TOOLS } from "../runtime/SilanTools.ts";
import { defaultSilanPrompts } from "./SilanPrompts.ts";
import {
  SilanBotId,
  SilanConversationId,
  SilanExperienceId,
  SilanMessageId,
  SilanRevision,
  SilanSpaceId,
  SilanUnderstandingId,
  SilanWorkObjectId,
  silanWorkingRuleKeys,
  silanWorkingRuleValues,
  workingRuleParts,
  type SilanWorkingDefault,
} from "@t3tools/contracts/silan/domain";
import { expect, it } from "vite-plus/test";

import {
  silanAnchorBudget,
  silanBaseBudget,
  silanExchangeBudget,
  silanMemoryL0Budget,
  silanMemoryL1Budget,
  silanOutputBudget,
  compileSilanContext,
  estimateSilanExchange,
  estimateSilanInput,
  formatMemoryCatalogLine,
  formatSilanLocalTimeOfDay,
  planSilanSummary,
  UNCOMPACTED_TURN_LIMIT,
} from "./SilanContext.ts";

it("keeps a stable prefix, compacts at 75% toward 50%, and protects the current exchange", () => {
  const turn = (ordinal: number, length: number) => ({
    messageId: SilanMessageId.make(String(ordinal)),
    revision: 1,
    ordinal,
    input: "x".repeat(length),
    text: "reply",
  });
  const prefix = Math.ceil(estimateSilanInput([defaultSilanPrompts.system], SILAN_TOOLS));
  const older = turn(1, Math.max(6_000, 4 * prefix));
  const recent = turn(2, 240);
  const window = 4 * prefix + 1_000;
  const first = compileSilanContext({
    input: "What did we decide?",
    materials: [],
    tools: SILAN_TOOLS,
    checkpoint: undefined,
    recent: [recent, older],
    exchange: [],
    window,
  });
  expect(first?.compact).toBe(true);
  expect(first?.messages[0]).toBe(defaultSilanPrompts.system);
  expect(first?.messages[1]?.content).not.toContain("continuingPartialReply");
  expect(first?.estimatedInput).toBeGreaterThan(silanBaseBudget(window) * 0.75);
  const summary = planSilanSummary(undefined, [older]);
  const policyEvidence = planSilanSummary(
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
  const next = compileSilanContext({
    input: "What about the material?",
    materials: [{ name: "plan.md", materialId: "123", revision: 1, digest: "abc", sizeBytes: 1 }],
    tools: SILAN_TOOLS,
    checkpoint: { through: 1, anchors: anchors ?? [] },
    recent: [recent, older],
    exchange,
    window,
  });
  expect(next?.messages[0]).toBe(first?.messages[0]);
  expect(next?.messages.at(1)).not.toEqual(first?.messages.at(1));
  expect(next?.messages.slice(-2)).toEqual(exchange);
  const preferred = {
    id: SilanUnderstandingId.make("memory"),
    revision: SilanRevision.make(1),
    scope: "owner",
    origin: "userStated",
    confirmed: false,
    source: {
      experienceId: SilanExperienceId.make("source"),
      experienceRevision: SilanRevision.make(1),
    },
    text: "Prefer the east hall",
  } as const;
  const keywordHit = {
    ...preferred,
    id: SilanUnderstandingId.make("hit"),
    text: "Keep a copy of the material",
  };
  const withRecall = compileSilanContext({
    input: "What about the material?",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [],
    exchange: [],
    partialReply: "I checked",
    ownerUnderstanding: [
      preferred,
      { ...preferred, id: SilanUnderstandingId.make("overflow"), text: "中".repeat(1_600) },
      keywordHit,
    ],
    recalled: [preferred, keywordHit],
  });
  expect(withRecall?.messages[0]).toBe(first?.messages[0]);
  const { source: _preferredSource, ...preferredForModel } = preferred;
  const { source: _keywordSource, ...keywordHitForModel } = keywordHit;
  const withRecallDynamic = JSON.parse(withRecall?.messages[1]?.content ?? "{}");
  expect(withRecallDynamic).toMatchObject({
    recalledUnderstanding: [preferredForModel, keywordHitForModel],
    continuingPartialReply: true,
    ownerContextTruncated: true,
  });
  expect(withRecall?.messages[1]?.content).not.toContain("experienceId");
  expect(withRecall?.messages[1]?.content).not.toContain("attachedTextSnapshots");
  expect(withRecall?.messages.slice(-2)).toEqual([
    { role: "user", content: "What about the material?" },
    { role: "assistant", content: "I checked" },
  ]);
  expect(
    estimateSilanInput(next?.messages ?? [], SILAN_TOOLS) - estimateSilanExchange(exchange),
  ).toBeLessThanOrEqual(silanBaseBudget(window) * 0.5);
  expect(
    compileSilanContext({
      input: "中".repeat(silanBaseBudget()),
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
        messageId: SilanMessageId.make("long-prompt"),
        revision: 1,
        ordinal: 1,
        input: "中".repeat(90_000),
        text: "reply",
      },
    ],
    exchange: [],
  };
  expect(compileSilanContext({ ...options, window: 8_192 })).toBeUndefined();
  expect(compileSilanContext(options)?.compact).toBe(true);
  expect(compileSilanContext({ ...options, window: 200_000 })?.compact).toBe(false);
  expect(silanBaseBudget(200_000) - silanBaseBudget(128_000)).toBe(
    72_000 - (silanExchangeBudget(200_000) - silanExchangeBudget(128_000)),
  );
  const inputCost = (content: string) => estimateSilanInput([{ role: "user", content }]);
  expect(inputCost("中".repeat(2_000)) - inputCost("")).toBe(2_000);
  expect(inputCost("wave".repeat(2_000)) - inputCost("")).toBe(2_000);
});

it("summarizes complete corrections, preserves sourced anchors, and leaves oversized sources raw", () => {
  const priorId = SilanMessageId.make("prior");
  const currentId = SilanMessageId.make("correction");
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
  const plan = planSilanSummary(checkpoint, [correction]);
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
  expect(planSilanSummary(checkpoint, [oversized], 2_200)).toBeUndefined();
  const context = compileSilanContext({
    input: "Where are we meeting?",
    materials: [],
    tools: [],
    checkpoint,
    recent: [oversized],
    exchange: [],
    window: 8_000,
  });
  expect(context?.messages.at(-2)?.content).toContain("Correction: meet in the east hall.");
  expect(context?.estimatedInput).toBeLessThanOrEqual(silanBaseBudget());

  const admittedLargeTurn = {
    messageId: SilanMessageId.make("admitted-large"),
    revision: 1,
    ordinal: 2,
    input: `${"a".repeat(2_500)} Initial decision: hall A.`,
    text: "r".repeat(12_288),
  };
  const interrupted = compileSilanContext({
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
    window: 8_000,
  });
  const partial = interrupted?.messages.at(-2);
  expect(partial?.role).toBe("assistant");
  expect(partial?.content).toMatch(/^\[Interrupted response\][\s\S]*Last saved sentence\.$/u);
  expect(interrupted?.estimatedInput).toBeLessThanOrEqual(silanBaseBudget());
  const followUpCorrection = {
    messageId: SilanMessageId.make("followup-correction"),
    revision: 1,
    ordinal: 3,
    input: "Correction: switch to hall B.",
    text: "Switched to hall B.",
  };
  const firstStep = planSilanSummary(checkpoint, [admittedLargeTurn, followUpCorrection]);
  expect(firstStep?.through).toBeGreaterThanOrEqual(2);
  expect(firstStep?.messages[1]?.content).toContain("Initial decision: hall A.");
  const afterOversized = planSilanSummary(checkpoint, [oversized, followUpCorrection], 2_200);
  expect(afterOversized?.through).toBe(2);
  expect(afterOversized?.messages[1]?.content).toContain("Correction: meet in the east hall.");
});

it("accepts a single Markdown fence around the summary JSON and rejects other wrappers", () => {
  const turn = {
    messageId: SilanMessageId.make("fenced"),
    revision: 1,
    ordinal: 1,
    input: "decision input",
    text: "reply",
  };
  const plan = planSilanSummary(undefined, [turn]);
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
  const window = 18_000;
  // Newest turn first, as returned by SilanStore.recentContextTurns.
  const recent = Array.from({ length: 60 }, (_, index) => {
    const ordinal = 60 - index;
    return {
      messageId: SilanMessageId.make(`turn-${ordinal}`),
      revision: 1,
      ordinal,
      input: `question ${ordinal} ${"x".repeat(300)}`,
      text: `answer ${ordinal} ${"y".repeat(300)}`,
    };
  });
  const context = compileSilanContext({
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
  expect(context?.estimatedInput).toBeLessThanOrEqual(window - silanOutputBudget(window));
});

it("formats local time of day safely, emits nowSurface only when present, and appends cross-turn actionSummary", () => {
  expect(formatSilanLocalTimeOfDay(Date.parse("2026-11-25T01:30:00.000Z"), "Asia/Shanghai")).toBe(
    "上午 09:30",
  );
  expect(formatSilanLocalTimeOfDay(Date.parse("2026-11-25T15:15:00.000Z"), "Asia/Shanghai")).toBe(
    "深夜 23:15",
  );
  expect(formatSilanLocalTimeOfDay(Date.parse("2026-11-25T01:30:00.000Z"), "Invalid/Zone")).toBe(
    undefined,
  );
  expect(formatSilanLocalTimeOfDay(Date.parse("2026-11-25T01:30:00.000Z"), undefined)).toBe(
    undefined,
  );

  const withoutSurface = compileSilanContext({
    input: "继续刚才的",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [
      {
        messageId: SilanMessageId.make("m2"),
        revision: 1,
        ordinal: 2,
        input: "帮我建个笔记",
        text: "已经建好了。",
        actionSummary: "创建了笔记《周报》",
      },
      {
        messageId: SilanMessageId.make("m1"),
        revision: 1,
        ordinal: 1,
        input: "你好",
        text: "你好呀。",
      },
    ],
    exchange: [],
  });
  expect(withoutSurface?.messages[1]?.content).not.toContain("nowSurface");
  expect(
    withoutSurface?.messages.filter((m) => m.role === "assistant").map((m) => m.content),
  ).toEqual(["你好呀。", "已经建好了。\n（本轮动作：创建了笔记《周报》）"]);

  const withSurface = compileSilanContext({
    input: "现在还有什么待处理？",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [],
    exchange: [],
    nowSurface: {
      selfState: {
        localTimeOfDay: "上午 09:30",
        bots: { permanent: 2, temporary: 1, proposed: 1, paused: 0 },
      },
    },
  });
  expect(JSON.parse(withSurface?.messages[1]?.content ?? "{}")).toMatchObject({
    nowSurface: {
      selfState: {
        localTimeOfDay: "上午 09:30",
        bots: { permanent: 2, temporary: 1, proposed: 1, paused: 0 },
      },
    },
  });

  // Owner-stable context precedes conversation-level context, which precedes turn-volatile fields (nowSurface, userEvidence).
  const ordered = compileSilanContext({
    input: "你好",
    inputMessageId: SilanMessageId.make("msg-1"),
    conversation: {
      conversationId: SilanConversationId.make("conv-1"),
      title: null,
      revision: SilanRevision.make(1),
    },
    workingDefaults: [
      {
        artifact: "reply",
        dimension: "length",
        value: "brief",
        basis: "stated",
      },
    ],
    nowSurface: {
      selfState: { localTimeOfDay: "上午 09:30" },
    },
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [],
    exchange: [],
  });
  const orderedKeys = Object.keys(JSON.parse(ordered?.messages[1]?.content ?? "{}"));
  expect(orderedKeys.indexOf("workingDefaults")).toBeLessThan(orderedKeys.indexOf("conversation"));
  expect(orderedKeys.indexOf("conversation")).toBeLessThan(orderedKeys.indexOf("nowSurface"));
  expect(orderedKeys.indexOf("nowSurface")).toBeLessThan(orderedKeys.indexOf("userEvidence"));
});

it("scales L0, L1, anchor, and exchange budgets across model windows with hard bounds", () => {
  expect(silanMemoryL0Budget(32_000)).toBe(320);
  expect(silanMemoryL0Budget(128_000)).toBe(1_200);
  expect(silanMemoryL0Budget(400_000)).toBe(1_200);
  expect(silanMemoryL0Budget(8_000)).toBe(300);

  expect(silanMemoryL1Budget(32_000)).toBe(480);
  expect(silanMemoryL1Budget(128_000)).toBe(1_920);
  expect(silanMemoryL1Budget(200_000)).toBe(2_400);
  expect(silanMemoryL1Budget(1_000_000)).toBe(2_400);
  expect(silanMemoryL1Budget(8_000)).toBe(400);

  expect(silanAnchorBudget(32_000)).toBe(800);
  expect(silanAnchorBudget(128_000)).toBe(1_920);
  expect(silanAnchorBudget(200_000)).toBe(2_400);

  expect(silanExchangeBudget(32_000)).toBe(4_096);
  expect(silanExchangeBudget(128_000)).toBe(15_360);
  expect(silanExchangeBudget(200_000)).toBe(24_000);
  expect(silanExchangeBudget(1_000_000)).toBe(24_000);
});

it("packs L0 pinned/rules/spaceCard and L1 compact catalog with note sections and truncatedCount", () => {
  const spaceId = SilanSpaceId.make("space-pay");
  const botId = SilanBotId.make("bot-qa");
  const rules: ReadonlyArray<SilanWorkingDefault> = Array.from({ length: 15 }, (_, index) => {
    const key = silanWorkingRuleKeys[index % silanWorkingRuleKeys.length]!;
    const { artifact, dimension } = workingRuleParts(key);
    return {
      artifact,
      dimension,
      value: silanWorkingRuleValues[index % silanWorkingRuleValues.length]!,
      basis: "stated" as const,
    };
  });
  const pinned = Array.from({ length: 10 }, (_, index) => ({
    id: `pin-${index}`,
    scope: index % 2 === 0 ? "global" : `space:${spaceId}`,
    kind: "preference" as const,
    text: `Core invariant ${index}`,
  }));
  const catalog = Array.from({ length: 30 }, (_, index) => ({
    id: `m-${index}`,
    scope: index % 3 === 0 ? `space:${spaceId}` : "global",
    kind: "fact" as const,
    updatedAt: "2026-11-24T10:00:00.000Z",
    summary: `Deployment rule number ${index}: verify checksum and rolling batch size before rollout`,
  }));
  expect(formatMemoryCatalogLine(catalog[0]!)).toBe(
    `[m-0 | space:${spaceId} | fact | 11-24] ${catalog[0]!.summary}`,
  );

  const disclosure = {
    pinned,
    spaceCard: {
      spaceId,
      title: "Payments",
      goal: "Zero-downtime settlement migration",
      blocker: "Waiting on dry-run audit",
      nextStep: "Run shadow traffic replay",
    },
    catalog,
    totalCatalogCount: 45,
    noteSections: [
      {
        role: "spaceRules" as const,
        objectId: SilanWorkObjectId.make("note-rules-1"),
        spaceId,
        noteRevision: 3,
        sectionId: "sec-1",
        heading: "Pre-release Checklist",
        blockIds: ["b1", "b2"],
        byteLength: 1_420,
      },
      {
        role: "botSkill" as const,
        objectId: SilanWorkObjectId.make("note-skill-1"),
        botId,
        noteRevision: 2,
        sectionId: "sec-2",
        heading: "Port Isolation",
        blockIds: ["b3"],
        byteLength: 640,
      },
    ],
    botMemoryCounts: [{ botId, count: 4 }],
  };

  const small = compileSilanContext({
    input: "Prepare release notes",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [],
    exchange: [],
    workingDefaults: rules,
    memoryDisclosure: disclosure,
    window: 32_000,
  });
  const large = compileSilanContext({
    input: "Prepare release notes",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [],
    exchange: [],
    workingDefaults: rules,
    memoryDisclosure: disclosure,
    window: 200_000,
  });

  const smallDynamic = JSON.parse(small?.messages[1]?.content ?? "{}") as {
    workingDefaults?: ReadonlyArray<unknown>;
    memoryL0?: { pinned?: ReadonlyArray<unknown>; spaceCard?: { title: string } };
    memoryL1?: {
      entries?: ReadonlyArray<string>;
      notesCatalog?: ReadonlyArray<{ role: string; sections: ReadonlyArray<{ heading: string }> }>;
      botMemoryCounts?: ReadonlyArray<{ botId: string; count: number }>;
      truncatedCount?: number;
      hint?: string;
    };
  };
  const largeDynamic = JSON.parse(large?.messages[1]?.content ?? "{}") as typeof smallDynamic;

  expect((smallDynamic.workingDefaults ?? []).length).toBeLessThanOrEqual(12);
  expect((largeDynamic.workingDefaults ?? []).length).toBe(12);
  expect((largeDynamic.memoryL0?.pinned ?? []).length).toBe(8);
  expect(largeDynamic.memoryL0?.spaceCard?.title).toBe("Payments");
  expect((largeDynamic.memoryL1?.entries ?? []).length).toBeGreaterThan(
    (smallDynamic.memoryL1?.entries ?? []).length,
  );
  expect(largeDynamic.memoryL1?.entries?.[0]).toMatch(
    /^\[m-0 \| space:space-pay \| fact \| 11-24\] /u,
  );
  expect(largeDynamic.memoryL1?.notesCatalog?.map((group) => group.role)).toEqual([
    "spaceRules",
    "botSkill",
  ]);
  expect(largeDynamic.memoryL1?.botMemoryCounts).toEqual([{ botId, count: 4 }]);
  expect(largeDynamic.memoryL1?.truncatedCount).toBe(
    45 - (largeDynamic.memoryL1?.entries?.length ?? 0),
  );
  expect(largeDynamic.memoryL1?.hint).toContain("openMemory");
  expect(largeDynamic.memoryL1?.hint).toContain("searchMemory");
});

it("includes enabled proposable MCP write tools in dynamic context even when no read tools are active", () => {
  const compiled = compileSilanContext({
    input: "Send the venue decision via Mail.",
    materials: [],
    tools: [],
    externalMcpTools: [],
    proposableMcpWrites: [
      {
        server: "Mail",
        tool: "send",
        description: "Send an email message.",
        parameters: {
          type: "object",
          properties: { to: { type: "string" }, body: { type: "string" } },
          required: ["to", "body"],
        },
      },
    ],
    checkpoint: undefined,
    recent: [],
    exchange: [],
  });
  const dynamic = JSON.parse(compiled?.messages[1]?.content ?? "{}") as {
    externalMcp?: {
      guidance?: string;
      proposableWrites?: ReadonlyArray<{ server: string; tool: string; description: string }>;
    };
  };
  expect(dynamic.externalMcp?.proposableWrites).toEqual([
    {
      server: "Mail",
      tool: "send",
      description: "Send an email message.",
      parameters: {
        type: "object",
        properties: { to: { type: "string" }, body: { type: "string" } },
        required: ["to", "body"],
      },
    },
  ]);
  expect(dynamic.externalMcp?.guidance).toContain("proposeMcpWrite");
});
