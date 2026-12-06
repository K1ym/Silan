import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { newPage } from "@t3tools/notes/core/block-tree";
import type { NotePage } from "@t3tools/notes/core/types";
import { describe, expect, it } from "vite-plus/test";

import {
  formatWikiLinkShortDate,
  isWikiLinkCandidateVisibleInSpace,
  resolveWikiLinkCandidates,
  splitBacklinkExcerpt,
} from "./silanNoteBacklinks.logic";

const envId = EnvironmentId.make("env-test");
const owner = SilanPrincipalId.make("owner");
const scope = SilanScopeId.make("scope");
const spaceA = SilanSpaceId.make("space-a");
const spaceB = SilanSpaceId.make("space-b");
const author = { principalId: owner, actor: "client" as const };

function makeNote(input: {
  readonly id: string;
  readonly title: string;
  readonly spaceId: SilanSpaceId | null;
  readonly updatedAt: string;
  readonly lifecycle?: SilanNotePage["lifecycle"];
}): { readonly page: NotePage; readonly summary: SilanNotePage } {
  const objectId = SilanWorkObjectId.make(input.id);
  const lifecycle = input.lifecycle ?? "active";
  const page: NotePage = {
    ...newPage(
      input.id,
      "document",
      null,
      { now: input.updatedAt, author: "owner" },
      `block_${input.id}_root`,
    ),
    title: input.title,
    updated_at: input.updatedAt,
    ...(lifecycle === "active" ? {} : { archived: true }),
  };
  const summary: SilanNotePage = {
    id: objectId,
    kind: "note",
    environmentId: envId,
    ownerScope: scope,
    spaceId: input.spaceId,
    revision: SilanRevision.make(1),
    lifecycle,
    readOnly: false,
    title: input.title,
    createdAt: input.updatedAt,
    updatedAt: input.updatedAt,
    createdBy: author,
    updatedBy: author,
    participants: [author],
  };
  return { page, summary };
}

describe("silanNoteBacklinks.logic", () => {
  it("isolates wikilink candidates by space, puts same-space first, and hides redundant space names", () => {
    const now = new Date("2026-12-06T12:00:00.000Z");
    const items = [
      makeNote({
        id: "curr-a",
        title: "青禾咖啡秋季方案",
        spaceId: spaceA,
        updatedAt: "2026-12-06T10:00:00.000Z",
      }),
      makeNote({
        id: "same-a-older",
        title: "春季冷萃复盘",
        spaceId: spaceA,
        updatedAt: "2026-11-28T16:40:00.000Z",
      }),
      makeNote({
        id: "same-a-newer",
        title: "春季烘焙评估",
        spaceId: spaceA,
        updatedAt: "2026-12-05T15:40:00.000Z",
      }),
      makeNote({
        id: "unfiled-note",
        title: "春季书店随记",
        spaceId: null,
        updatedAt: "2026-12-06T08:45:00.000Z",
      }),
      makeNote({
        id: "other-space-b",
        title: "春季茶席机密",
        spaceId: spaceB,
        updatedAt: "2026-12-06T11:30:00.000Z",
      }),
      makeNote({
        id: "archived-a",
        title: "春季旧归档",
        spaceId: spaceA,
        updatedAt: "2026-12-06T11:50:00.000Z",
        lifecycle: "archived",
      }),
    ];
    const pages = Object.fromEntries(items.map((item) => [item.page.id, item.page]));
    const summaries = new Map(items.map((item) => [item.summary.id, item.summary]));

    const inSpaceA = resolveWikiLinkCandidates({
      query: "春",
      currentPageId: "curr-a",
      currentSpaceId: spaceA,
      pages,
      summaries,
      pendingSpaces: new Map(),
      untitledLabel: "Untitled",
      otherSpaceLabel: "其他",
      now,
    });

    // Excludes self, spaceB, and archived; puts same-space newer -> older ahead of unfiled.
    expect(inSpaceA.map((entry) => entry.page.id)).toEqual([
      "same-a-newer",
      "same-a-older",
      "unfiled-note",
    ]);
    // Same-space entries show only short date (no space label); unfiled shows "其他 · ...".
    expect(inSpaceA[0]?.meta).toBe("12/05");
    expect(inSpaceA[1]?.meta).toBe("11/28");
    expect(inSpaceA[2]?.meta).toMatch(/^其他 · /);

    // Unfiled current note MUST NOT see Space A or Space B notes.
    const inUnfiled = resolveWikiLinkCandidates({
      query: "春",
      currentPageId: "another-unfiled",
      currentSpaceId: null,
      pages,
      summaries,
      pendingSpaces: new Map(),
      untitledLabel: "Untitled",
      otherSpaceLabel: "其他",
      now,
    });
    expect(inUnfiled.map((entry) => entry.page.id)).toEqual(["unfiled-note"]);
    // Same unfiled scope does not repeat "其他".
    expect(inUnfiled[0]?.meta?.startsWith("其他")).toBe(false);
  });

  it("enforces isWikiLinkCandidateVisibleInSpace boundaries", () => {
    expect(isWikiLinkCandidateVisibleInSpace(spaceA, spaceA)).toBe(true);
    expect(isWikiLinkCandidateVisibleInSpace(spaceA, null)).toBe(true);
    expect(isWikiLinkCandidateVisibleInSpace(spaceA, spaceB)).toBe(false);
    expect(isWikiLinkCandidateVisibleInSpace(null, null)).toBe(true);
    expect(isWikiLinkCandidateVisibleInSpace(null, spaceA)).toBe(false);
  });

  it("formats short dates and splits highlighted backlink excerpts", () => {
    const now = new Date(2026, 11, 6, 12, 0, 0);
    const sameDay = new Date(2026, 11, 6, 9, 5, 0).toISOString();
    expect(formatWikiLinkShortDate(sameDay, now)).toBe("09:05");
    expect(formatWikiLinkShortDate("invalid", now)).toBeUndefined();

    expect(
      splitBacklinkExcerpt("华东试样将决定 青禾咖啡秋季方案 的定价。", "青禾咖啡秋季方案"),
    ).toEqual([
      { offset: 0, text: "华东试样将决定 ", highlight: false },
      { offset: 8, text: "青禾咖啡秋季方案", highlight: true },
      { offset: 16, text: " 的定价。", highlight: false },
    ]);
    expect(splitBacklinkExcerpt("", "Title")).toEqual([]);
  });
});
