import { EnvironmentId, IsoDateTime } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanMessageId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
  type SilanConversationMessage,
  type SilanMemory,
} from "@t3tools/contracts/silan/domain";
import type { SilanRunMemoryUse } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import { describe, expect, it } from "vite-plus/test";

import { resolveTurnCitations } from "./citations.logic";

const envId = EnvironmentId.make("env-cit");
const scopeId = SilanScopeId.make("owner");
const convId = SilanConversationId.make("conv-1");
const spaceBId = SilanSpaceId.make("space-billing");

const baseMessage: SilanConversationMessage = {
  id: SilanMessageId.make("msg-1"),
  environmentId: envId,
  ownerScope: scopeId,
  conversationId: convId,
  authorPrincipalId: SilanPrincipalId.make("user-1"),
  ordinal: 1,
  lifecycle: "active",
  revision: SilanRevision.make(1),
  content: "Compare checkout latency with billing error codes.",
  createdAt: IsoDateTime.make("2026-12-01T10:00:00.000Z"),
  updatedAt: IsoDateTime.make("2026-12-01T10:00:00.000Z"),
};

function makeRun(memoryUses?: ReadonlyArray<SilanRunMemoryUse>): SilanRunSummary {
  return {
    id: SilanRunId.make("run-1"),
    inputMessageId: baseMessage.id,
    status: "completed",
    failure: null,
    materialNames: [],
    ...(memoryUses !== undefined ? { memoryUses } : {}),
  };
}

function makeLegacyMemory(
  id: string,
  text: string,
  overrides: Partial<SilanMemory> = {},
): SilanMemory {
  return {
    id: SilanMemoryId.make(id),
    environmentId: envId,
    ownerScope: scopeId,
    conversationId: convId,
    authorPrincipalId: SilanPrincipalId.make("user-1"),
    revision: SilanRevision.make(1),
    text,
    kind: "practical",
    origin: "userStated",
    status: "active",
    source: null,
    reference: null,
    supersededBy: null,
    createdAt: IsoDateTime.make("2026-11-30T09:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-11-30T09:00:00.000Z"),
    ...overrides,
  };
}

describe("resolveTurnCitations", () => {
  it("renders high-signal memoryUses (L2, cross-space, written, grantedToBot) and skips L0/L1 background noise", () => {
    const liveSpaceAMem = makeLegacyMemory("mem-space-a", "Checkout latency budget is 150ms p99");
    const noteId = SilanWorkObjectId.make("note-rules");
    const note: SilanNotePage = {
      id: noteId,
      environmentId: envId,
      ownerScope: scopeId,
      revision: SilanRevision.make(1),
      title: "Checkout Rules",
      lifecycle: "active",
      icon: null,
      cover: null,
      favorite: false,
      parentId: null,
      rowOrder: 0,
      spaceId: null,
      createdAt: IsoDateTime.make("2026-11-28T08:00:00.000Z"),
      updatedAt: IsoDateTime.make("2026-11-29T08:00:00.000Z"),
    };

    const run = makeRun([
      // Background L0 and L1 injections must not flood the reply citation strip.
      {
        memoryId: SilanMemoryId.make("mem-l0-rule"),
        memoryRevision: SilanRevision.make(1),
        layer: "L0",
        accessKind: "injected",
        summary: "Keep replies concise",
        origin: "userStated",
        kind: "workingRule",
      },
      {
        memoryId: SilanMemoryId.make("mem-l1-bg"),
        memoryRevision: SilanRevision.make(1),
        layer: "L1",
        accessKind: "injected",
        summary: "Background catalog entry",
        origin: "userStated",
        kind: "fact",
      },
      // L2 opened memory present in legacy memories list -> pauseable.
      {
        memoryId: liveSpaceAMem.id,
        memoryRevision: SilanRevision.make(1),
        layer: "L2",
        accessKind: "opened",
        summary: "Checkout latency budget is 150ms p99",
        quote: "Checkout latency budget is strictly 150ms p99",
        origin: "userStated",
        kind: "fact",
      },
      // Cross-space memory not in legacy memories list -> renders cleanly with space scope and canPause=false.
      {
        memoryId: SilanMemoryId.make("mem-cross-b"),
        memoryRevision: SilanRevision.make(2),
        layer: "L2",
        accessKind: "opened",
        summary: "Billing error code E4092 means duplicate invoice",
        quote: "Billing error code E4092 indicates a duplicate invoice idempotency hit.",
        origin: "userStated",
        kind: "fact",
        crossSpace: true,
        sourceSpaceId: spaceBId,
        sourceSpaceTitle: "Billing",
        createdAt: IsoDateTime.make("2026-11-25T12:00:00.000Z"),
      },
      // L2 opened note section -> surfaces note citation.
      {
        noteObjectId: noteId,
        noteSectionId: "sec-1",
        layer: "L2",
        accessKind: "opened",
      },
    ]);

    const entities = resolveTurnCitations({
      message: baseMessage,
      run,
      replyText: "Unrelated reply body that does not quote any memory text verbatim.",
      notes: [note],
      memories: [liveSpaceAMem],
      understandings: [],
      bots: [],
      conversationTitles: new Map([[convId, "Checkout audit"]]),
      spacesById: new Map([[spaceBId, { title: "Billing" }]]),
      activeNoteReference: null,
      isLatest: true,
      canPauseMemory: true,
      canPauseUnderstanding: true,
    });

    const memoryEntities = entities.filter((entity) => entity.kind === "memory");
    expect(memoryEntities.map((entity) => entity.memoryId)).toEqual([
      SilanMemoryId.make("mem-space-a"),
      SilanMemoryId.make("mem-cross-b"),
    ]);
    expect(memoryEntities[0]?.canPause).toBe(true);
    expect(memoryEntities[1]?.canPause).toBe(false);
    expect(memoryEntities[1]?.spaceScope).toEqual({
      kind: "space",
      spaceId: spaceBId,
      title: "Billing",
    });

    const noteEntities = entities.filter((entity) => entity.kind === "note");
    expect(noteEntities.map((entity) => entity.objectId)).toEqual([noteId]);
  });

  it("degrades gracefully on legacy runs without memoryUses and never guesses by substring matching", () => {
    const legacyMem = makeLegacyMemory(
      "mem-legacy-guess",
      "Deploy only on Tuesdays after QA signoff",
    );
    const pinnedNoteId = SilanWorkObjectId.make("note-pinned");
    const pinnedNote: SilanNotePage = {
      id: pinnedNoteId,
      environmentId: envId,
      ownerScope: scopeId,
      revision: SilanRevision.make(1),
      title: "Release Plan",
      lifecycle: "active",
      icon: null,
      cover: null,
      favorite: false,
      parentId: null,
      rowOrder: 0,
      spaceId: null,
      createdAt: IsoDateTime.make("2026-11-28T08:00:00.000Z"),
      updatedAt: IsoDateTime.make("2026-11-29T08:00:00.000Z"),
    };

    const entities = resolveTurnCitations({
      message: {
        ...baseMessage,
        clientMetadata: {
          noteReference: {
            kind: "note",
            objectId: pinnedNoteId,
            revision: SilanRevision.make(1),
          },
        },
      },
      run: makeRun(undefined),
      replyText: "Remember: @Deploy only on Tuesdays after QA signoff",
      notes: [pinnedNote],
      memories: [legacyMem],
      understandings: [],
      bots: [],
      conversationTitles: new Map(),
      spacesById: new Map(),
      activeNoteReference: null,
      isLatest: false,
      canPauseMemory: true,
      canPauseUnderstanding: true,
    });

    expect(entities.filter((entity) => entity.kind === "memory")).toEqual([]);
    expect(entities.filter((entity) => entity.kind === "note").map((e) => e.objectId)).toEqual([
      pinnedNoteId,
    ]);
  });
});
