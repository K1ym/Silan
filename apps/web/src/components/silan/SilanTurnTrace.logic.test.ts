import { SilanBotId } from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanRunId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { describe, expect, it } from "vite-plus/test";

import {
  computeSilanFlowerSettleAngles,
  projectSilanTurnTrace,
  sliceSilanCodePoints,
  stepSilanStreamBuffer,
} from "./SilanTurnTrace.logic";

describe("SilanTurnTrace.logic", () => {
  it("transitions flower stages across pre-speech, streaming, buffer tail, and settled", () => {
    const baseInput = {
      conversationId: SilanConversationId.make("conv-stage"),
      messageCreatedAt: "2026-11-25T08:00:00.000Z",
      combinedText: "",
      notes: [],
      memories: [],
      understandings: [],
      bots: [],
      conversationTitles: new Map<SilanConversationId, string>(),
      canPauseMemory: true,
      canPauseUnderstanding: true,
    };
    const makeRun = (status: "queued" | "running" | "completed") => ({
      id: SilanRunId.make("run-stage"),
      status,
      failure: null,
      materialNames: [] as readonly string[],
    });

    expect(
      projectSilanTurnTrace({
        ...baseInput,
        run: makeRun("queued"),
        hasVisibleText: false,
        bufferDraining: false,
      }).stage,
    ).toBe("thinking");
    expect(
      projectSilanTurnTrace({
        ...baseInput,
        run: makeRun("running"),
        hasVisibleText: false,
        bufferDraining: false,
      }).stage,
    ).toBe("thinking");
    expect(
      projectSilanTurnTrace({
        ...baseInput,
        run: makeRun("running"),
        hasVisibleText: true,
        bufferDraining: true,
      }).stage,
    ).toBe("streaming");
    expect(
      projectSilanTurnTrace({
        ...baseInput,
        run: makeRun("completed"),
        hasVisibleText: true,
        bufferDraining: true,
      }).stage,
    ).toBe("streaming");
    expect(
      projectSilanTurnTrace({
        ...baseInput,
        run: makeRun("completed"),
        hasVisibleText: true,
        bufferDraining: false,
      }).stage,
    ).toBe("settled");
  });

  it("computes forward-gliding 72deg petal settle angles with trailing ochre alignment", () => {
    const midCycle = computeSilanFlowerSettleAngles({
      previousStage: "streaming",
      elapsedMs: 325,
    });
    expect(midCycle.targetDeg).toBe(72);
    expect(midCycle.primaryFromDeg).toBe(18);
    expect(midCycle.ochreFromDeg).toBeLessThan(midCycle.primaryFromDeg);

    const wrappedLag = computeSilanFlowerSettleAngles({
      previousStage: "thinking",
      elapsedMs: 950,
    });
    expect(wrappedLag.targetDeg).toBe(72);
    expect(wrappedLag.primaryFromDeg).toBeCloseTo(4, 1);
    expect(wrappedLag.ochreFromDeg).toBeLessThan(0);

    const nearRest = computeSilanFlowerSettleAngles({
      previousStage: "thinking",
      elapsedMs: 905,
    });
    expect(nearRest.targetDeg).toBe(0);
  });

  it("paces burst streaming smoothly and preserves emoji surrogate pairs", () => {
    const text = "你好 🌸 Silan";
    const codePoints = Array.from(text);
    expect(sliceSilanCodePoints(codePoints, text, 4)).toBe("你好 🌸");

    const step1 = stepSilanStreamBuffer({
      targetLength: 100,
      displayedLength: 0,
      carry: 0,
      deltaMs: 16,
      runActive: true,
    });
    expect(step1.displayedLength).toBeGreaterThan(0);
    expect(step1.displayedLength).toBeLessThan(20);
    expect(step1.draining).toBe(true);

    const reduced = stepSilanStreamBuffer({
      targetLength: 100,
      displayedLength: 0,
      carry: 0,
      deltaMs: 16,
      runActive: true,
      reducedMotion: true,
    });
    expect(reduced).toEqual({ displayedLength: 100, carry: 0, draining: false });
  });

  it("projects thinking + coalesced inspections + clickable note and bot capsules", () => {
    const noteId = SilanWorkObjectId.make("note-checklist");
    const botId = SilanBotId.make("bot-qa");
    const trace = projectSilanTurnTrace({
      run: {
        status: "completed",
        failure: null,
        materialNames: [],
        activity: [
          { kind: "tool", tool: "listUnderstanding" },
          {
            kind: "inspection",
            name: "migrations/0119_backfill.sql:L42",
            range: { start: 0, end: 40 },
          },
          {
            kind: "inspection",
            name: "migrations/0119_backfill.sql:L42",
            range: { start: 40, end: 88 },
          },
          { kind: "tool", tool: "readNote" },
          { kind: "bot", action: "propose", botId, name: "质量核查员" },
        ],
        usage: {
          modelCalls: 2,
          inputTokens: 800,
          outputTokens: 210,
          reasoningTokens: 340,
          firstTokenMs: 3200,
          durationMs: 4900,
        },
      },
      hasVisibleText: true,
      bufferDraining: false,
      combinedText: "请看《发布前走查清单》",
      notes: [
        {
          id: noteId,
          title: "发布前走查清单",
        },
      ],
      reasoningSegments: [
        { text: "先核对生产迁移约定，再读 0119 脚本。" },
        { text: "确认《发布前走查清单》后拟核查草案。", afterActivityIndex: 2 },
      ],
    });

    expect(trace.stage).toBe("settled");
    expect(trace.hasThinking).toBe(true);
    expect(trace.thinkingSeconds).toBe("3.2");
    expect(trace.isPureGreeting).toBe(false);
    expect(trace.canExpand).toBe(true);
    expect(trace.metrics.readCount).toBe(3);
    expect(trace.metrics.draftedBotName).toBe("质量核查员");

    expect(trace.items.map((item) => item.kind)).toEqual([
      "thought",
      "step",
      "step",
      "thought",
      "step",
      "step",
    ]);

    const fileStep = trace.items[2];
    expect(fileStep).toMatchObject({
      kind: "step",
      verb: "readFile",
      pill: {
        kind: "file",
        path: "migrations/0119_backfill.sql",
        line: 42,
        label: "migrations/0119_backfill.sql · L42",
        byteRange: { start: 0, end: 88 },
      },
    });

    const noteStep = trace.items[4];
    expect(noteStep).toMatchObject({
      kind: "step",
      verb: "readNote",
      pill: {
        kind: "note",
        objectId: noteId,
        label: "《发布前走查清单》",
      },
    });
  });

  it("omits thinking duration and thought section for models without thinking, and marks pure greetings", () => {
    const noThinkTools = projectSilanTurnTrace({
      run: {
        status: "completed",
        failure: null,
        materialNames: [],
        activity: [
          { kind: "inspection", name: "README.md", range: { start: 0, end: 120 } },
          { kind: "tool", tool: "findNotes" },
        ],
        usage: {
          modelCalls: 1,
          inputTokens: 200,
          outputTokens: 90,
          durationMs: 1200,
          firstTokenMs: 650,
        },
      },
      hasVisibleText: true,
      bufferDraining: false,
    });

    expect(noThinkTools.hasThinking).toBe(false);
    expect(noThinkTools.thinkingSeconds).toBeNull();
    expect(noThinkTools.totalSeconds).toBe("1.2");
    expect(noThinkTools.isPureGreeting).toBe(false);
    expect(noThinkTools.items.every((item) => item.kind !== "thought")).toBe(true);

    const pureGreeting = projectSilanTurnTrace({
      run: {
        status: "completed",
        failure: null,
        materialNames: [],
        activity: [],
        usage: {
          modelCalls: 1,
          inputTokens: 40,
          outputTokens: 18,
          durationMs: 420,
        },
      },
      hasVisibleText: true,
      bufferDraining: false,
    });
    expect(pureGreeting.isPureGreeting).toBe(true);
    expect(pureGreeting.canExpand).toBe(false);
  });
});
