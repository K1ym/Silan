import { describe, expect, it } from "vite-plus/test";
import {
  describeSilanRunFailure,
  detectSilanComposerTrigger,
  filterSilanTraceCoveredCitations,
  groupSilanTurnCitations,
  nextSilanScrollFollowState,
  resolveSilanPendingDisplay,
  silanComposerAction,
  silanShortcutSearch,
  isSilanEntryPath,
  validateSilanNotesSearch,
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
    expect(validateSilanNotesSearch({ environmentId: "remote", pageId: "note_1", x: 1 })).toEqual({
      environmentId: "remote",
      pageId: "note_1",
    });
    expect(validateSilanNotesSearch({ pageId: 42 })).toEqual({});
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
    // Typing or attaching mid-reply sends to her instead of stopping her.
    expect(silanComposerAction({ replying: true, pending: false, text: "also" })).toBe("send");
    expect(
      silanComposerAction({ replying: true, pending: false, text: "", hasAttachments: true }),
    ).toBe("send");
    expect(silanComposerAction({ replying: true, pending: true, text: "" })).toBe("send");
    expect(silanComposerAction({ replying: false, pending: false, text: "" })).toBe("send");
  });

  it("hides the pending confirmation banner while a send is in flight and shows it only after failure or reload", () => {
    expect(resolveSilanPendingDisplay({ hasPending: false, saving: false })).toEqual({
      showPendingBanner: false,
      showOptimisticMessage: false,
    });
    expect(resolveSilanPendingDisplay({ hasPending: true, saving: true })).toEqual({
      showPendingBanner: false,
      showOptimisticMessage: true,
    });
    expect(resolveSilanPendingDisplay({ hasPending: true, saving: false })).toEqual({
      showPendingBanner: true,
      showOptimisticMessage: false,
    });
  });

  it("allows the home and Silan routes through the first-run gate", () => {
    for (const path of ["/", "/silan", "/silan/"]) expect(isSilanEntryPath(path)).toBe(true);
    for (const path of ["/welcome", "/pair", "/settings", "/silan/thread"]) {
      expect(isSilanEntryPath(path)).toBe(false);
    }
  });
});

it("groups turn entities by action verb and filters tool entities already shown in SilanTurnTrace", () => {
  const grouped = groupSilanTurnCitations([
    { kind: "memory" as const, id: "m-1" },
    { kind: "bot" as const, id: "bot-qa", botReason: "draftedBot" as const },
    { kind: "note" as const, id: "n-ref", noteReason: "referencedNote" as const },
    { kind: "bot" as const, id: "bot-eng", botReason: "delegatedBot" as const },
    { kind: "note" as const, id: "n-new", noteReason: "createdNote" as const },
    { kind: "note" as const, id: "n-upd", noteReason: "updatedNote" as const },
    { kind: "bot" as const, id: "bot-sec", botReason: "mentionedBot" as const },
  ]);
  expect(grouped.map((g) => [g.kind, g.entities.map((e) => e.id)])).toEqual([
    ["draftedBot", ["bot-qa"]],
    ["delegatedBot", ["bot-eng"]],
    ["createdNote", ["n-new"]],
    ["updatedNote", ["n-upd"]],
    ["checkedNote", ["n-ref"]],
    ["used", ["m-1"]],
    ["mentionedBot", ["bot-sec"]],
  ]);

  const remaining = filterSilanTraceCoveredCitations(
    [
      { kind: "note" as const, objectId: "note-1", noteReason: "createdNote" as const },
      { kind: "note" as const, objectId: "note-2", noteReason: "referencedNote" as const },
      { kind: "bot" as const, botId: "bot-qa", botReason: "draftedBot" as const },
      { kind: "bot" as const, botId: "bot-eng", botReason: "delegatedBot" as const },
      { kind: "bot" as const, botId: "bot-sec", botReason: "mentionedBot" as const },
      { kind: "memory" as const, id: "m-1" },
      { kind: "understanding" as const, id: "u-1" },
    ],
    {
      activity: [
        { kind: "note", tool: "createNote", objectId: "note-1" as never, revision: 1 as never },
        { kind: "tool", tool: "readNote" },
        { kind: "bot", action: "propose", botId: "bot-qa" as never, name: "QA" },
        { kind: "tool", tool: "proposeWork" },
      ],
      anchoredWorks: [{ botId: "bot-eng" }],
    },
  );
  expect(remaining.map((entry) => entry.kind)).toEqual(["bot", "memory", "understanding"]);
  expect(remaining[0]).toMatchObject({ botId: "bot-sec" });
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

it("detects @mention and leading /slash composer triggers", () => {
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
});

it("follows streaming growth at bottom, stops on user scroll-up, and resumes back at bottom", () => {
  // Pinned at bottom during programmatic auto-scroll -> stays following
  expect(
    nextSilanScrollFollowState({
      currentlyFollowing: true,
      scrollTop: 900,
      prevScrollTop: 800,
      scrollHeight: 1400,
      clientHeight: 500,
      userInitiated: false,
    }),
  ).toBe(true);

  // User scrolls up even slightly (< 48px from bottom) -> immediately stops following
  expect(
    nextSilanScrollFollowState({
      currentlyFollowing: true,
      scrollTop: 880,
      prevScrollTop: 900,
      scrollHeight: 1400,
      clientHeight: 500,
      userInitiated: true,
    }),
  ).toBe(false);

  // While scrolled up and more content streams in -> remains not following
  expect(
    nextSilanScrollFollowState({
      currentlyFollowing: false,
      scrollTop: 880,
      prevScrollTop: 880,
      scrollHeight: 1700,
      clientHeight: 500,
      userInitiated: false,
    }),
  ).toBe(false);

  // User scrolls back down into the bottom band -> resumes following
  expect(
    nextSilanScrollFollowState({
      currentlyFollowing: false,
      scrollTop: 1180,
      prevScrollTop: 880,
      scrollHeight: 1700,
      clientHeight: 500,
      userInitiated: true,
    }),
  ).toBe(true);
});
