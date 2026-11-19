import { describe, expect, it } from "vite-plus/test";
import {
  aliceShortcutSearch,
  isAliceEntryPath,
  projectAliceActivity,
  readAliceTextAttachment,
  validateAliceSearch,
} from "./AliceConversation.logic";

describe("Alice routes", () => {
  it("reopens a conversation on its selected environment and drops unrelated search fields", () => {
    expect(
      validateAliceSearch({
        environmentId: "remote",
        conversationId: "conversation-1",
        extra: true,
      }),
    ).toEqual({ environmentId: "remote", conversationId: "conversation-1" });
    expect(validateAliceSearch({ environmentId: "remote" })).toEqual({ environmentId: "remote" });
    expect(validateAliceSearch({ environmentId: 123, conversationId: ["bad"] })).toEqual({});
  });

  it("opens the same Alice conversation or starts a draft on its selected environment", () => {
    const search = { environmentId: "remote", conversationId: "conversation-1" };
    expect(aliceShortcutSearch({ pathname: "/alice", search }, "open")).toEqual(search);
    expect(aliceShortcutSearch({ pathname: "/", search }, "new")).toEqual({
      environmentId: "remote",
    });
    expect(aliceShortcutSearch({ pathname: "/remote/thread", search }, "open")).toEqual({});
  });

  it("allows the home and Alice routes through the first-run gate", () => {
    for (const path of ["/", "/alice", "/alice/"]) expect(isAliceEntryPath(path)).toBe(true);
    for (const path of ["/welcome", "/pair", "/settings", "/alice/thread"]) {
      expect(isAliceEntryPath(path)).toBe(false);
    }
  });
});

it("preserves UTF-8 file contents and rejects binary or oversized input", async () => {
  const text = "\uFEFFMira 🎉 opens the meeting.\r\n";
  expect(await readAliceTextAttachment(new File([text], "agenda.md"))).toEqual({
    name: "agenda.md",
    text,
  });
  for (const contents of [new Uint8Array([0xff]), "abc\0", "中".repeat(11_000)]) {
    expect(await readAliceTextAttachment(new File([contents], "invalid.txt"))).toBeNull();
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
    projectAliceActivity([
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
