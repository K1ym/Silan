import {
  SilanConversationId,
  SilanMessageId,
  SilanRunId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { describe, expect, it } from "vite-plus/test";

import { resolveSilanForkOriginState, resolveSilanForkSidebarHint } from "./forkOrigin.logic";

const SPACE_A = SilanSpaceId.make("space-pricing");
const SPACE_B = SilanSpaceId.make("space-roadmap");
const SPACE_MISSING = SilanSpaceId.make("space-abandoned");
const SRC_CONV = SilanConversationId.make("conv-src");
const MSG_2 = SilanMessageId.make("msg-2");
const RUN_2 = SilanRunId.make("run-2");

const spacesById = new Map([
  [SPACE_A, { title: "Pricing" }],
  [SPACE_B, { title: "Roadmap" }],
]);

describe("resolveSilanForkOriginState", () => {
  it("returns null for non-forked or missing conversations", () => {
    expect(
      resolveSilanForkOriginState({
        conversation: null,
        spacesById,
      }),
    ).toBeNull();
    expect(
      resolveSilanForkOriginState({
        conversation: { spaceId: SPACE_A, forkedFrom: null },
        spacesById,
      }),
    ).toBeNull();
  });

  it("projects same-space active source without repeating the space name", () => {
    const view = resolveSilanForkOriginState({
      conversation: {
        spaceId: SPACE_A,
        forkedFrom: { conversationId: SRC_CONV, messageId: MSG_2, runId: RUN_2 },
        forkOriginSummary: { status: "active", title: "Q4 Pricing Review", spaceId: SPACE_A },
      },
      spacesById,
    });
    expect(view).toEqual({
      kind: "active",
      origin: { conversationId: SRC_CONV, messageId: MSG_2, runId: RUN_2 },
      clickable: true,
      title: "Q4 Pricing Review",
      sameSpace: true,
      sourceSpaceId: SPACE_A,
      sourceSpaceLabel: null,
    });
  });

  it("projects cross-space source with the origin space title or Other topics", () => {
    const fromOtherSpace = resolveSilanForkOriginState({
      conversation: {
        spaceId: SPACE_A,
        forkedFrom: { conversationId: SRC_CONV, messageId: MSG_2 },
        forkOriginSummary: { status: "active", title: "v1.2 Release Plan", spaceId: SPACE_B },
      },
      spacesById,
    });
    expect(fromOtherSpace).toMatchObject({
      kind: "active",
      clickable: true,
      title: "v1.2 Release Plan",
      sameSpace: false,
      sourceSpaceId: SPACE_B,
      sourceSpaceLabel: { kind: "space", spaceId: SPACE_B, title: "Roadmap" },
    });

    const fromLooseTopic = resolveSilanForkOriginState({
      conversation: {
        spaceId: SPACE_A,
        forkedFrom: { conversationId: SRC_CONV, messageId: MSG_2 },
        forkOriginSummary: { status: "active", title: "Quick Notes", spaceId: null },
      },
      spacesById,
    });
    expect(fromLooseTopic).toMatchObject({
      kind: "active",
      sameSpace: false,
      sourceSpaceId: null,
      sourceSpaceLabel: { kind: "otherTopics" },
    });

    const fromUnknownSpace = resolveSilanForkOriginState({
      conversation: {
        spaceId: SPACE_A,
        forkedFrom: { conversationId: SRC_CONV, messageId: MSG_2 },
        forkOriginSummary: { status: "active", title: "Old Topic", spaceId: SPACE_MISSING },
      },
      spacesById,
    });
    expect(fromUnknownSpace).toMatchObject({
      kind: "active",
      sameSpace: false,
      sourceSpaceId: SPACE_MISSING,
      sourceSpaceLabel: null,
    });
  });

  it("keeps archived sources clickable while marking archived state", () => {
    const view = resolveSilanForkOriginState({
      conversation: {
        spaceId: SPACE_A,
        forkedFrom: { conversationId: SRC_CONV, messageId: MSG_2 },
        forkOriginSummary: { status: "archived", title: "Q3 Rebates", spaceId: SPACE_B },
      },
      spacesById,
    });
    expect(view).toMatchObject({
      kind: "archived",
      clickable: true,
      title: "Q3 Rebates",
      sameSpace: false,
      sourceSpaceLabel: { kind: "space", spaceId: SPACE_B, title: "Roadmap" },
    });
  });

  it("marks deleted and inaccessible sources as non-clickable and ignores stale cached titles", () => {
    const staleCache = {
      id: SRC_CONV,
      title: "Secret Source Title",
      spaceId: SPACE_A,
      lifecycle: "active" as const,
    };

    const deleted = resolveSilanForkOriginState({
      conversation: {
        spaceId: SPACE_A,
        forkedFrom: { conversationId: SRC_CONV, messageId: MSG_2 },
        forkOriginSummary: { status: "deleted", title: null, spaceId: null },
      },
      cachedSourceConversation: staleCache,
      spacesById,
    });
    expect(deleted).toEqual({
      kind: "deleted",
      origin: { conversationId: SRC_CONV, messageId: MSG_2 },
      clickable: false,
    });

    const inaccessible = resolveSilanForkOriginState({
      conversation: {
        spaceId: SPACE_A,
        forkedFrom: { conversationId: SRC_CONV, messageId: MSG_2 },
        forkOriginSummary: { status: "inaccessible", title: null, spaceId: null },
      },
      cachedSourceConversation: staleCache,
      spacesById,
    });
    expect(inaccessible).toEqual({
      kind: "inaccessible",
      origin: { conversationId: SRC_CONV, messageId: MSG_2 },
      clickable: false,
    });
  });

  it("prefers live cached source metadata for renames and falls back gracefully when summary is absent", () => {
    const renamed = resolveSilanForkOriginState({
      conversation: {
        spaceId: SPACE_A,
        forkedFrom: { conversationId: SRC_CONV, messageId: MSG_2 },
        forkOriginSummary: { status: "active", title: "Old Title", spaceId: SPACE_A },
      },
      cachedSourceConversation: {
        id: SRC_CONV,
        title: "Renamed Title",
        spaceId: SPACE_B,
        lifecycle: "active",
      },
      spacesById,
    });
    expect(renamed).toMatchObject({
      kind: "active",
      title: "Renamed Title",
      sameSpace: false,
      sourceSpaceLabel: { kind: "space", spaceId: SPACE_B, title: "Roadmap" },
    });

    const fallback = resolveSilanForkOriginState({
      conversation: {
        spaceId: SPACE_A,
        forkedFrom: { conversationId: SRC_CONV, messageId: MSG_2 },
      },
      spacesById,
    });
    expect(fallback).toEqual({
      kind: "fallback",
      origin: { conversationId: SRC_CONV, messageId: MSG_2 },
      clickable: true,
    });
  });
});

describe("resolveSilanForkSidebarHint", () => {
  it("projects sidebar tooltip hints across all origin states", () => {
    expect(resolveSilanForkSidebarHint({ forkedFrom: null })).toBeNull();
    expect(
      resolveSilanForkSidebarHint({
        forkedFrom: { conversationId: SRC_CONV },
        forkOriginSummary: { status: "deleted", title: null, spaceId: null },
      }),
    ).toEqual({ kind: "deleted" });
    expect(
      resolveSilanForkSidebarHint({
        forkedFrom: { conversationId: SRC_CONV },
        forkOriginSummary: { status: "inaccessible", title: null, spaceId: null },
      }),
    ).toEqual({ kind: "inaccessible" });
    expect(
      resolveSilanForkSidebarHint(
        {
          forkedFrom: { conversationId: SRC_CONV },
          forkOriginSummary: { status: "active", title: "Stale Title", spaceId: null },
        },
        { title: "Fresh Title" },
      ),
    ).toEqual({ kind: "title", title: "Fresh Title" });
    expect(
      resolveSilanForkSidebarHint({
        forkedFrom: { conversationId: SRC_CONV },
        forkOriginSummary: { status: "archived", title: null, spaceId: null },
      }),
    ).toEqual({ kind: "title", title: null });
    expect(
      resolveSilanForkSidebarHint({
        forkedFrom: { conversationId: SRC_CONV },
      }),
    ).toEqual({ kind: "fallback" });
  });
});
