import { IsoDateTime, ProviderInstanceId } from "@t3tools/contracts";
import { SilanBotId } from "@t3tools/contracts/silan/bots";
import { SilanMemoryId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { describe, expect, it } from "vite-plus/test";
import { buildComposerMentionMenuData } from "./composerMentions.logic";

const LABELS = {
  noteKind: "Note",
  botKind: "Bot",
  memoryKind: "Memory",
  notesHeading: "Notes",
  botsHeading: "Bots",
  memoriesHeading: "Memories",
};

function makeNote(index: number, title = `Note ${index}`) {
  return {
    id: SilanWorkObjectId.make(`note-${index}`),
    title,
  };
}

function makeBot(index: number, name = `Bot ${index}`) {
  return {
    id: SilanBotId.make(`bot-${index}`),
    lifecycle: "active" as const,
    name,
    summary: `Summary for ${name}`,
    avatar: { seed: `seed-${index}` },
    defaultRunner: { instanceId: ProviderInstanceId.make("codex") },
  };
}

function makeMemory(index: number, body = `Memory fact ${index}`) {
  return {
    id: SilanMemoryId.make(`mem-${index}`),
    status: "active" as const,
    body,
    createdAt: IsoDateTime.make("2026-11-24T08:00:00.000Z"),
  };
}

describe("composerMentions.logic", () => {
  it("groups @ mention candidates by Note, Bot, and Memory with guaranteed per-group slots so memories are never squeezed out", () => {
    const result = buildComposerMentionMenuData({
      query: "",
      notes: [makeNote(1), makeNote(2), makeNote(3), makeNote(4), makeNote(5)],
      bots: [makeBot(1), makeBot(2), makeBot(3), makeBot(4)],
      memories: [makeMemory(1), makeMemory(2), makeMemory(3), makeMemory(4)],
      labels: LABELS,
    });

    expect(result.groups.map((g) => g.kind)).toEqual(["note", "bot", "memory"]);
    expect(result.groups.map((g) => g.options.length)).toEqual([3, 3, 3]);
    expect(result.options.filter((o) => o.kind === "memory")).toHaveLength(3);
    expect(result.options.map((o) => o.id)).toEqual(
      result.groups.flatMap((g) => g.options.map((o) => o.id)),
    );
  });

  it("preserves grouped matches across all categories when filtering with a query", () => {
    const result = buildComposerMentionMenuData({
      query: "release",
      notes: [
        makeNote(1, "Release checklist"),
        makeNote(2, "Release notes"),
        makeNote(3, "Release QA"),
        makeNote(4, "Release cutover"),
      ],
      bots: [makeBot(1, "Release bot"), makeBot(2, "Release auditor")],
      memories: [makeMemory(1, "Always tag release builds cleanly")],
      labels: LABELS,
    });

    expect(result.groups.map((g) => g.kind)).toEqual(["note", "bot", "memory"]);
    expect(result.options.some((o) => o.kind === "memory")).toBe(true);
  });
});
