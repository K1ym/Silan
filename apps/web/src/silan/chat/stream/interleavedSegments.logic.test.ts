import { SilanRevision, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { SilanRunActivity } from "@t3tools/contracts/silan/protocol";
import { describe, expect, it } from "vite-plus/test";

import { buildInterleavedReplySegments, clampUtf16Boundary } from "./interleavedSegments.logic";

describe("interleavedSegments.logic", () => {
  it("keeps single-segment and legacy offset-0 replies non-interleaved with zero extra segments", () => {
    const activity: ReadonlyArray<SilanRunActivity> = [
      { kind: "reasoning", round: 1, text: "先分析问题。" },
      { kind: "tool", tool: "readNote", target: "会议纪要", durationMs: 120 },
    ];
    const plan = buildInterleavedReplySegments({
      text: "这是最终回答。",
      activity,
    });
    expect(plan.isInterleaved).toBe(false);
    expect(plan.segments).toEqual([
      {
        kind: "trace",
        key: "trace-0",
        offset: 0,
        activity,
        isActiveTail: true,
        hasVisibleTextAfter: true,
      },
      {
        kind: "text",
        key: "text-0",
        start: 0,
        end: "这是最终回答。".length,
        text: "这是最终回答。",
        isLast: true,
      },
    ]);
  });

  it("interleaves multi-round reasoning/tools and text identically across live streaming and persisted reload", () => {
    const part1 = "我先查下这篇笔记和近期日程：\n\n";
    const part2 = "查完了，下周二下午三点有评审。";
    const fullText = part1 + part2;
    const k1 = part1.length;

    const round1Reasoning: SilanRunActivity = {
      kind: "reasoning",
      round: 1,
      text: "先给用户一句引导，再读取笔记。",
      durationMs: 420,
      textOffset: 0,
    };
    const round1Tool: SilanRunActivity = {
      kind: "tool",
      tool: "readNote",
      target: "评审清单",
      durationMs: 180,
      textOffset: k1,
    };
    const round2Reasoning: SilanRunActivity = {
      kind: "reasoning",
      round: 2,
      text: "笔记里提到下周二，再查日程确认时间。",
      durationMs: 360,
      textOffset: k1,
    };
    const round2Tool: SilanRunActivity = {
      kind: "tool",
      tool: "listAgenda",
      durationMs: 90,
      textOffset: k1,
    };

    // Live streaming midway: round 1 text + readNote done, round 2 reasoning + listAgenda running live at k1.
    const livePlan = buildInterleavedReplySegments({
      text: part1,
      activity: [round1Reasoning, round1Tool],
      liveReasoning: {
        round: 2,
        text: round2Reasoning.text,
        textOffset: k1,
      },
      liveTools: [
        {
          id: "call-agenda",
          tool: "listAgenda",
          status: "running",
          textOffset: k1,
        },
      ],
    });
    expect(livePlan.isInterleaved).toBe(true);
    expect(livePlan.segments.map((segment) => segment.kind)).toEqual(["trace", "text", "trace"]);
    expect(livePlan.segments[0]).toMatchObject({
      kind: "trace",
      offset: 0,
      isActiveTail: false,
      hasVisibleTextAfter: true,
      activity: [round1Reasoning],
    });
    expect(livePlan.segments[1]).toMatchObject({
      kind: "text",
      start: 0,
      end: k1,
      text: part1,
      isLast: true,
    });
    // Adjacent tools + reasoning at the same textOffset k1 cluster into one inline trace segment.
    expect(livePlan.segments[2]).toMatchObject({
      kind: "trace",
      offset: k1,
      isActiveTail: true,
      hasVisibleTextAfter: false,
      activity: [round1Tool],
      liveReasoning: { round: 2, text: round2Reasoning.text, textOffset: k1 },
      liveTools: [{ id: "call-agenda", tool: "listAgenda", status: "running" }],
    });

    // Persisted reload after completion (plus post-turn auto-title without textOffset) restores the exact same split.
    const persistedPlan = buildInterleavedReplySegments({
      text: fullText,
      activity: [
        round1Reasoning,
        round1Tool,
        round2Reasoning,
        round2Tool,
        {
          kind: "note",
          tool: "appendToNote",
          objectId: SilanWorkObjectId.make("note-1"),
          revision: SilanRevision.make(2),
          title: "评审清单",
        },
        { kind: "title", title: "下周评审安排" },
      ],
    });
    expect(persistedPlan.isInterleaved).toBe(true);
    expect(persistedPlan.segments.map((segment) => segment.kind)).toEqual([
      "trace",
      "text",
      "trace",
      "text",
    ]);
    expect(persistedPlan.segments[0]).toMatchObject({
      kind: "trace",
      offset: 0,
      isActiveTail: false,
      activity: [round1Reasoning, { kind: "title", title: "下周评审安排" }],
    });
    expect(persistedPlan.segments[1]).toMatchObject({
      kind: "text",
      text: part1,
      isLast: false,
    });
    // Note activity without explicit textOffset inherits cursor k1 instead of jumping back to 0.
    expect(persistedPlan.segments[2]).toMatchObject({
      kind: "trace",
      offset: k1,
      isActiveTail: true,
      hasVisibleTextAfter: true,
      activity: [
        round1Tool,
        round2Reasoning,
        round2Tool,
        {
          kind: "note",
          tool: "appendToNote",
          objectId: SilanWorkObjectId.make("note-1"),
          revision: SilanRevision.make(2),
          title: "评审清单",
        },
      ],
    });
    expect(persistedPlan.segments[3]).toMatchObject({
      kind: "text",
      start: k1,
      end: fullText.length,
      text: part2,
      isLast: true,
    });
  });

  it("never splits UTF-16 surrogate pairs when clamping interleaved offsets", () => {
    const text = "花朵🌸继续回答";
    // "花朵" = 2 code units, "🌸" = indices 2..4 (high surrogate at 2, low surrogate at 3).
    expect(clampUtf16Boundary(text, 3)).toBe(4);
    expect(clampUtf16Boundary(text, 2)).toBe(2);
    expect(clampUtf16Boundary(text, -5)).toBe(0);
    expect(clampUtf16Boundary(text, 999)).toBe(text.length);

    const plan = buildInterleavedReplySegments({
      text,
      activity: [{ kind: "tool", tool: "webSearch", target: "勿忘我", textOffset: 3 }],
    });
    expect(plan.isInterleaved).toBe(true);
    expect(plan.segments).toEqual([
      {
        kind: "text",
        key: "text-0-4",
        start: 0,
        end: 4,
        text: "花朵🌸",
        isLast: false,
      },
      {
        kind: "trace",
        key: "trace-4",
        offset: 4,
        activity: [{ kind: "tool", tool: "webSearch", target: "勿忘我", textOffset: 3 }],
        isActiveTail: true,
        hasVisibleTextAfter: true,
      },
      {
        kind: "text",
        key: "text-4-8",
        start: 4,
        end: 8,
        text: "继续回答",
        isLast: true,
      },
    ]);
  });
});
