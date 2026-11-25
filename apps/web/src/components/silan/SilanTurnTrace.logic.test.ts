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

  it("interleaves persisted W-28 reasoning rounds, tool targets/durations, live round deltas, and activeTools", () => {
    const noteId = SilanWorkObjectId.make("note-ops");
    const liveTurn = projectSilanTurnTrace({
      run: {
        status: "running",
        failure: null,
        materialNames: [],
        activity: [
          {
            kind: "reasoning",
            round: 1,
            text: "先查迁移脚本有没有锁表风险。",
            durationMs: 1100,
          },
          {
            kind: "tool",
            tool: "readWorkFile",
            target: "migrations/0119_backfill.sql:L1-L74",
            durationMs: 420,
          },
          {
            kind: "note",
            tool: "appendToNote",
            objectId: noteId,
            revision: 2 as never,
            title: "发布前走查清单",
            durationMs: 180,
          },
        ],
      },
      hasVisibleText: false,
      bufferDraining: false,
      reasoningText: "第 42 行缺 CONCURRENTLY，再搜下回滚脚本。",
      liveReasoningRound: 2,
      liveReasoningElapsedMs: 900,
      liveTools: [
        {
          id: "call-find-1",
          tool: "findNotes",
          targetLabel: "回滚脚本",
          status: "running",
        },
      ],
    });

    expect(liveTurn.stage).toBe("thinking");
    expect(liveTurn.hasThinking).toBe(true);
    // 1100ms persisted + 900ms live round = 2000ms ("2.0")
    expect(liveTurn.thinkingSeconds).toBe("2.0");
    expect(liveTurn.preSpeechHint).toEqual({
      kind: "verbTarget",
      verb: "searchingNotes",
      target: "回滚脚本",
    });
    expect(liveTurn.items).toEqual([
      {
        kind: "thought",
        key: "thought-act-0-r1",
        text: "先查迁移脚本有没有锁表风险。",
      },
      {
        kind: "step",
        key: "tool-1-readWorkFile",
        status: "done",
        verb: "readFile",
        pill: {
          kind: "file",
          path: "migrations/0119_backfill.sql",
          line: 1,
          label: "migrations/0119_backfill.sql · L1–74",
          isMaterialAttachment: false,
        },
        durationSeconds: "0.4",
      },
      {
        kind: "step",
        key: "note-2-note-ops",
        status: "done",
        verb: "updatedNote",
        pill: {
          kind: "note",
          objectId: noteId,
          label: "《发布前走查清单》",
        },
        durationSeconds: "0.2",
      },
      {
        kind: "thought",
        key: "thought-live-2",
        text: "第 42 行缺 CONCURRENTLY，再搜下回滚脚本。",
      },
      {
        kind: "step",
        key: "live-call-find-1",
        status: "running",
        verb: "searchingNotes",
        pill: {
          kind: "inline",
          drawerKey: "live-call-find-1",
          label: "回滚脚本",
          detailKind: "notes",
          toolName: "findNotes",
        },
      },
    ]);

    // Once activeTools clears and round 2 is still thinking, preSpeechHint returns null ("Thinking…")
    const thinkingRound2 = projectSilanTurnTrace({
      run: {
        status: "running",
        failure: null,
        materialNames: [],
        activity: [
          { kind: "reasoning", round: 1, text: "先查迁移脚本。", durationMs: 1100 },
          { kind: "tool", tool: "readNote", target: "发布前走查清单", durationMs: 250 },
        ],
      },
      hasVisibleText: false,
      bufferDraining: false,
      reasoningText: "确认完毕。",
      liveReasoningRound: 2,
      liveReasoningElapsedMs: 500,
    });
    expect(thinkingRound2.preSpeechHint).toBeNull();
    expect(thinkingRound2.thinkingSeconds).toBe("1.6");
    expect(thinkingRound2.items[1]).toMatchObject({
      kind: "step",
      verb: "readNote",
      durationSeconds: "0.3",
      pill: {
        kind: "note",
        label: "《发布前走查清单》",
      },
    });
  });
});
