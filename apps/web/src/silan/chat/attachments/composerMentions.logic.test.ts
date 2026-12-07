import { IsoDateTime, ProviderInstanceId } from "@t3tools/contracts";
import { SilanBotId } from "@t3tools/contracts/silan/bots";
import {
  SilanMemoryId,
  SilanNoteBlockId,
  SilanRevision,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { describe, expect, it } from "vite-plus/test";
import { buildComposerMentionMenuData, extractMentionedBotIds } from "./composerMentions.logic";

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

function makeBot(index: number, name = `Bot ${index}`, light = false) {
  return {
    id: SilanBotId.make(`bot-${index}`),
    lifecycle: "active" as const,
    name,
    summary: `Summary for ${name}`,
    avatar: { seed: `seed-${index}` },
    defaultRunner: light
      ? ({ kind: "silanModel" } as const)
      : ({
          kind: "codingCli",
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5",
        } as const),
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

  it("extracts deduplicated mentioned botIds up to 3 in order and supports silanModel bots", () => {
    const lightMenu = buildComposerMentionMenuData({
      query: "writer",
      notes: [],
      bots: [makeBot(1, "Writer", true)],
      memories: [],
      labels: LABELS,
    });
    const botOpt = lightMenu.options[0];
    expect(botOpt?.kind).toBe("bot");
    if (botOpt?.kind === "bot") {
      expect(botOpt.botId).toBe(SilanBotId.make("bot-1"));
      expect(botOpt.avatar.runnerInstanceId).toBeUndefined();
    }

    const b1 = SilanBotId.make("bot-1");
    const b2 = SilanBotId.make("bot-2");
    const b3 = SilanBotId.make("bot-3");
    const b4 = SilanBotId.make("bot-4");
    const extracted = extractMentionedBotIds("@Writer @Translator @Secretary @Extra please check", [
      { key: "bot:1", label: "@Writer", token: "@Writer", botId: b1 },
      { key: "bot:1-dup", label: "@Writer", token: "@Writer", botId: b1 },
      { key: "bot:removed", label: "@Ghost", token: "@Ghost", botId: SilanBotId.make("bot-ghost") },
      { key: "bot:2", label: "@Translator", token: "@Translator", botId: b2 },
      { key: "bot:3", label: "@Secretary", token: "@Secretary", botId: b3 },
      { key: "bot:4", label: "@Extra", token: "@Extra", botId: b4 },
    ]);
    expect(extracted).toEqual([b1, b2, b3]);
  });

  it("merges server FTS5 note matches beyond 32 local pages and deduplicates by pageId", () => {
    const localNotes = Array.from({ length: 32 }, (_, idx) =>
      makeNote(idx + 1, idx === 0 ? "Quorum Overview" : `General Note ${idx + 1}`),
    );
    const page33Id = SilanWorkObjectId.make("note-33-body-match");
    const result = buildComposerMentionMenuData({
      query: "quorum",
      notes: localNotes,
      ftsNotes: [
        {
          objectId: SilanWorkObjectId.make("note-1"),
          revision: SilanRevision.make(1),
          title: "Quorum Overview",
        },
        {
          objectId: page33Id,
          revision: SilanRevision.make(2),
          title: "Distributed Locks",
          match: {
            blockId: SilanNoteBlockId.make("blk-33"),
            snippet: "quorum lease renewal window",
          },
        },
      ],
      bots: [],
      memories: [],
      labels: LABELS,
    });

    const noteOptions = result.options.filter((option) => option.kind === "note");
    expect(noteOptions.map((option) => option.pageId)).toEqual([
      SilanWorkObjectId.make("note-1"),
      page33Id,
    ]);
  });
});
