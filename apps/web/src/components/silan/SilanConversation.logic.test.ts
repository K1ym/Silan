import { describe, expect, it } from "vite-plus/test";
import {
  silanComposerAction,
  silanShortcutSearch,
  isSilanEntryPath,
  projectSilanActivity,
  readSilanTextAttachment,
  validateSilanSearch,
} from "./SilanConversation.logic";

describe("Silan routes", () => {
  it("reopens a conversation on its selected environment and drops unrelated search fields", () => {
    expect(
      validateSilanSearch({
        environmentId: "remote",
        conversationId: "conversation-1",
        extra: true,
      }),
    ).toEqual({ environmentId: "remote", conversationId: "conversation-1" });
    expect(validateSilanSearch({ environmentId: "remote" })).toEqual({ environmentId: "remote" });
    expect(validateSilanSearch({ environmentId: 123, conversationId: ["bad"] })).toEqual({});
  });

  it("opens the same Silan conversation or starts a draft on its selected environment", () => {
    const search = { environmentId: "remote", conversationId: "conversation-1" };
    expect(silanShortcutSearch({ pathname: "/silan", search }, "open")).toEqual(search);
    expect(silanShortcutSearch({ pathname: "/", search }, "new")).toEqual({
      environmentId: "remote",
    });
    expect(silanShortcutSearch({ pathname: "/remote/thread", search }, "open")).toEqual({});
  });

  it("turns the send key into Stop only while she replies with nothing typed", () => {
    expect(silanComposerAction({ replying: true, pending: false, text: "" })).toBe("stop");
    expect(silanComposerAction({ replying: true, pending: false, text: "  " })).toBe("stop");
    // Typing mid-reply sends the words to her instead of stopping her.
    expect(silanComposerAction({ replying: true, pending: false, text: "also" })).toBe("send");
    expect(silanComposerAction({ replying: true, pending: true, text: "" })).toBe("send");
    expect(silanComposerAction({ replying: false, pending: false, text: "" })).toBe("send");
  });

  it("allows the home and Silan routes through the first-run gate", () => {
    for (const path of ["/", "/silan", "/silan/"]) expect(isSilanEntryPath(path)).toBe(true);
    for (const path of ["/welcome", "/pair", "/settings", "/silan/thread"]) {
      expect(isSilanEntryPath(path)).toBe(false);
    }
  });
});

it("preserves UTF-8 file contents and rejects binary or oversized input", async () => {
  const text = "\uFEFFMira 🎉 opens the meeting.\r\n";
  expect(await readSilanTextAttachment(new File([text], "agenda.md"))).toEqual({
    name: "agenda.md",
    text,
  });
  for (const contents of [new Uint8Array([0xff]), "abc\0", "中".repeat(11_000)]) {
    expect(await readSilanTextAttachment(new File([contents], "invalid.txt"))).toBeNull();
  }
});

it("keeps outcomes and failures visible while folding lookups and inspection pages", () => {
  const title = { kind: "title", title: "Workshop decision" } as const;
  const change = { kind: "understanding", action: "revise" } as const;
  const memory = { kind: "memory", action: "record", memoryKind: "commemorative" } as const;
  const matter = { kind: "matter", action: "reopen", title: "Workshop", status: "active" } as const;
  const failure = { kind: "tool", tool: "inspectMaterial", error: "materialNotFound" } as const;
  const plan = { kind: "plan", steps: [{ step: "Read the note", status: "done" }] } as const;
  const budget = { kind: "budget", limit: "tokens" } as const;
  const subtask = { kind: "subtask", status: "completed" } as const;
  const recovered = { committed: 1, retried: 1, unknown: 1 };
  const lookup = { kind: "tool", tool: "listUnderstanding" } as const;
  const metadata = { kind: "inspection", name: "other.md" } as const;
  const page = { kind: "inspection", name: "notes.md", range: { start: 0, end: 26 } } as const;
  const nextPage = { ...page, range: { start: 26, end: 42 } };
  expect(
    projectSilanActivity([
      lookup,
      title,
      metadata,
      page,
      failure,
      nextPage,
      change,
      memory,
      matter,
      plan,
      budget,
      subtask,
      { kind: "recovery", recovered: { ...recovered, retried: 0 } },
      { kind: "recovery", recovered },
    ]),
  ).toEqual({
    outcomes: [title, failure, change, memory, matter, plan, budget, subtask],
    inspected: ["notes.md"],
    details: [lookup, metadata, page, nextPage],
    recovered,
  });
});
