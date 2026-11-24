import { describe, expect, it } from "vite-plus/test";
import {
  describeSilanRunFailure,
  detectSilanComposerTrigger,
  extractSilanPreSpeechHint,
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
  const entries = [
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
    { kind: "recovery" as const, recovered: { ...recovered, retried: 0 } },
    { kind: "recovery" as const, recovered },
  ];
  expect(projectSilanActivity(entries)).toEqual({
    outcomes: [title, failure, change, memory, matter, plan, budget, subtask],
    inspected: ["notes.md"],
    details: [lookup, metadata, page, nextPage],
    recovered,
  });
  expect(projectSilanActivity(entries, { hideBudgetOutcome: true }).outcomes).toEqual([
    title,
    failure,
    change,
    memory,
    matter,
    plan,
    subtask,
  ]);
});

it("chooses failure explanations and recovery actions from run status and activity", () => {
  const ready = { isLatest: true, busy: false, modelConfigured: true, canSubmit: true };
  expect(
    describeSilanRunFailure(
      {
        status: "failed",
        failure: "modelTimeout",
        usage: {
          modelCalls: 1,
          inputTokens: 0,
          outputTokens: 0,
          durationMs: 180_000,
        },
      },
      ready,
    ),
  ).toEqual({
    kind: "modelTimeout",
    waitedSeconds: 180,
    actions: ["retry", "settings"],
  });

  expect(
    describeSilanRunFailure(
      {
        status: "failed",
        failure: "rateLimited",
        // Non-retry-safe side effect already committed: manual retry is withheld.
        activity: [{ kind: "memory", action: "record", memoryKind: "practical" }],
      },
      ready,
    ),
  ).toEqual({
    kind: "rateLimited",
    actions: ["settings"],
  });

  expect(
    describeSilanRunFailure(
      {
        status: "failed",
        failure: "budgetExceeded",
        activity: [{ kind: "budget", limit: "wallClock" }],
        usage: {
          modelCalls: 2,
          inputTokens: 100,
          outputTokens: 50,
          durationMs: 300_000,
          wallClockBudgetMs: 360_000,
        },
      },
      ready,
    ),
  ).toEqual({
    kind: "budgetExceeded",
    budgetLimit: "wallClock",
    wallClockMinutes: 6,
    actions: ["continueNewTurn", "raiseLimit"],
  });

  expect(describeSilanRunFailure({ status: "failed", failure: "accessChanged" }, ready)).toEqual({
    kind: "accessChanged",
    actions: ["resend"],
  });

  expect(describeSilanRunFailure({ status: "interrupted", failure: null }, ready)).toEqual({
    kind: "interrupted",
    actions: ["continue"],
  });
});

it("detects @mention and leading /slash composer triggers and pre-speech activity hints", () => {
  expect(detectSilanComposerTrigger("Check @eng now", 10)).toEqual({
    mode: "mention",
    query: "eng",
    replaceStart: 6,
    replaceEnd: 10,
  });
  expect(detectSilanComposerTrigger("email@example.com", 17)).toBeNull();
  expect(detectSilanComposerTrigger("/new", 4)).toEqual({
    mode: "slash",
    query: "new",
    replaceStart: 0,
    replaceEnd: 4,
  });
  expect(detectSilanComposerTrigger("mid /new", 8)).toBeNull();

  expect(
    extractSilanPreSpeechHint([
      { kind: "inspection", name: "119_memories_idx.ts", range: { start: 0, end: 120 } },
    ]),
  ).toEqual({
    kind: "inspect",
    label: "119_memories_idx.ts",
  });
  expect(
    extractSilanPreSpeechHint([
      {
        kind: "plan",
        steps: [
          { step: "Read migration logs", status: "done" },
          { step: "Verify index order", status: "in_progress" },
        ],
      },
    ]),
  ).toEqual({
    kind: "step",
    label: "Verify index order",
  });
});
