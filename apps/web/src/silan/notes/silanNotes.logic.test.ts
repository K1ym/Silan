import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { createBlock, newPage } from "@t3tools/notes/core/block-tree";
import { describe, expect, it } from "vite-plus/test";

import {
  buildNoteBreadcrumbSegments,
  buildRestoreSilanBlockMutations,
  buildSilanNotesSidebarModel,
  captureSilanBlockDeleteSnapshot,
  computeInPlaceWritebackBlockChanges,
  computeSelectionToolbarPosition,
  computeSiblingDropOrder,
  extractNoteTocEntries,
  isSilanRunTargetingNote,
  mergeRestoredSilanBlockAuthors,
  planSilanNoteLifecycleGuard,
  resolveNewNoteTargetSpaceId,
  resolveNoteEffectiveSpaceId,
  resolveSilanNoteAuthorship,
  resolveSilanNotesSearchKeyAction,
  resolveSilanNotesUrlSync,
  searchSilanNotePages,
  SILAN_NOTE_PINNED_PROP,
  SILAN_OTHER_SPACE_SECTION_ID,
} from "./silanNotes.logic";

function makeNote(
  id: string,
  title: string,
  opts: {
    parentId?: string | null;
    pinned?: boolean;
    rowOrder?: number;
    updatedAt?: string;
  } = {},
) {
  const base = newPage(
    id,
    "document",
    opts.parentId ?? null,
    {
      author: "owner",
      now: opts.updatedAt ?? "2026-11-24T10:00:00.000Z",
    },
    `root-${id}`,
  );
  return {
    ...base,
    title,
    parent_id: opts.parentId ?? null,
    updated_at: opts.updatedAt ?? "2026-11-24T10:00:00.000Z",
    ...(opts.rowOrder === undefined ? {} : { row_order: opts.rowOrder }),
    properties: opts.pinned ? { [SILAN_NOTE_PINNED_PROP]: "true" } : {},
  };
}

describe("silanNotes.logic", () => {
  it("groups and filters notes across All, individual Spaces, and Other while inheriting root spaceId on subpages", () => {
    const spaceSilan = SilanSpaceId.make("space-silan");
    const spaceEsp = SilanSpaceId.make("space-esp32");
    const spaceEmpty = SilanSpaceId.make("space-empty");

    const spaces = [
      { id: spaceSilan, title: "Silan 1 公开发布", monogram: "S" },
      { id: spaceEsp, title: "ESP32 桌面小墨水屏", monogram: "E" },
      { id: spaceEmpty, title: "纯研究空间", monogram: "研" },
    ];
    const spacesById = new Map(spaces.map((item) => [item.id, item]));

    const pages = {
      spec: makeNote("spec", "委派规范", { rowOrder: 2000 }),
      pinnedMigration: makeNote("pinnedMigration", "迁移排查", { pinned: true, rowOrder: 3000 }),
      meetings: makeNote("meetings", "会议记录", { rowOrder: 4000 }),
      m1: makeNote("m1", "11/14 周会", { parentId: "meetings", rowOrder: 1000 }),
      m2: makeNote("m2", "11/21 周会", { parentId: "meetings", rowOrder: 2000 }),
      m2sub: makeNote("m2sub", "迁移专项纪要", { parentId: "m2", rowOrder: 1000 }),
      espPower: makeNote("espPower", "深度休眠功耗实测", { rowOrder: 1000 }),
      hangzhou: makeNote("hangzhou", "周末去杭州路线", { rowOrder: 1000 }),
    };

    const summaries = new Map([
      [SilanWorkObjectId.make("spec"), { spaceId: spaceSilan }],
      [SilanWorkObjectId.make("pinnedMigration"), { spaceId: spaceSilan }],
      [SilanWorkObjectId.make("meetings"), { spaceId: spaceSilan }],
      [SilanWorkObjectId.make("espPower"), { spaceId: spaceEsp }],
      [SilanWorkObjectId.make("hangzhou"), { spaceId: null }],
    ]);

    const allView = buildSilanNotesSidebarModel({
      pages,
      summaries,
      spaces,
      spaceFilter: { kind: "all" },
      collapsedSectionIds: new Set([`space:${spaceEsp}`]),
      collapsedPageIds: new Set(),
      otherSectionLabel: "其他（随手笔记）",
      otherFilteredSectionLabel: "其他（不属于任何空间）",
      untitledLabel: "无标题",
    });

    expect(allView.totalActiveCount).toBe(8);
    expect(allView.otherActiveCount).toBe(1);
    expect(allView.countBySpaceId.get(spaceSilan)).toBe(6);
    expect(allView.countBySpaceId.get(spaceEsp)).toBe(1);
    expect(allView.countBySpaceId.get(spaceEmpty)).toBe(0);

    // Empty spaces stay out of the resting All tree unless dragging; pinned note sorts first inside its own space.
    expect(allView.sections.map((section) => [section.label, section.totalNoteCount])).toEqual([
      ["Silan 1 公开发布", 6],
      ["ESP32 桌面小墨水屏", 1],
      ["其他（随手笔记）", 1],
    ]);
    expect(allView.sections[1]?.rows).toHaveLength(0);
    expect(allView.sections[0]?.rows.map((row) => [row.id, row.depth, row.spaceId])).toEqual([
      ["pinnedMigration", 0, spaceSilan],
      ["spec", 0, spaceSilan],
      ["meetings", 0, spaceSilan],
      ["m1", 1, spaceSilan],
      ["m2", 1, spaceSilan],
      ["m2sub", 2, spaceSilan],
    ]);

    // Filtering by Other uses the dedicated label and still reports full global counts for the filter chips.
    const otherView = buildSilanNotesSidebarModel({
      pages,
      summaries,
      spaces,
      spaceFilter: { kind: "other" },
      collapsedSectionIds: new Set(),
      collapsedPageIds: new Set(),
      otherSectionLabel: "其他（随手笔记）",
      otherFilteredSectionLabel: "其他（不属于任何空间）",
      untitledLabel: "无标题",
    });
    expect(otherView.totalActiveCount).toBe(8);
    expect(otherView.sections).toMatchObject([
      {
        id: SILAN_OTHER_SPACE_SECTION_ID,
        label: "其他（不属于任何空间）",
        totalNoteCount: 1,
      },
    ]);
    expect(otherView.visibleRowIds).toEqual(["hangzhou"]);

    // Folding `meetings` hides m1/m2/m2sub and keeps descendantCount = 3.
    const spaceViewFolded = buildSilanNotesSidebarModel({
      pages,
      summaries,
      spaces,
      spaceFilter: { kind: "space", spaceId: spaceSilan },
      collapsedSectionIds: new Set(),
      collapsedPageIds: new Set(["meetings"]),
      otherSectionLabel: "其他（随手笔记）",
      untitledLabel: "无标题",
    });
    const meetingsNode = spaceViewFolded.sections[0]?.rows.find((row) => row.id === "meetings");
    expect(meetingsNode).toMatchObject({ collapsed: true, descendantCount: 3 });

    // Subpage resolves its ancestor root's spaceId and formats Space breadcrumbs & search hits.
    expect(
      resolveNoteEffectiveSpaceId({
        pageId: "m2sub",
        pages,
        summaries,
      }),
    ).toBe(spaceSilan);

    const hits = searchSilanNotePages({
      pages,
      summaries,
      spacesById,
      query: "周会",
      otherLabel: "其他",
      untitledLabel: "无标题",
    });
    expect(hits).toEqual([
      expect.objectContaining({
        id: "m1",
        title: "11/14 周会",
        pathLabel: "Silan 1 公开发布 / 会议记录",
        spaceId: spaceSilan,
      }),
      expect.objectContaining({
        id: "m2",
        title: "11/21 周会",
        pathLabel: "Silan 1 公开发布 / 会议记录",
        spaceId: spaceSilan,
      }),
    ]);

    const crumbs = buildNoteBreadcrumbSegments({
      pages,
      summaries,
      spacesById,
      pageId: "m2sub",
      otherLabel: "其他（随手笔记）",
      untitledLabel: "无标题",
    });
    expect(crumbs.space?.id).toBe(spaceSilan);
    expect(crumbs.prefix).toEqual([
      { id: null, spaceId: spaceSilan, label: "Silan 1 公开发布", monogram: "S" },
      { id: "meetings", label: "会议记录" },
      { id: "m2", label: "11/21 周会" },
    ]);
    expect(crumbs.currentTitle).toBe("迁移专项纪要");

    const unfiledCrumbs = buildNoteBreadcrumbSegments({
      pages,
      summaries,
      spacesById,
      pageId: "hangzhou",
      otherLabel: "其他（随手笔记）",
      untitledLabel: "无标题",
    });
    expect(unfiledCrumbs.space).toBeNull();
    expect(unfiledCrumbs.prefix).toEqual([{ id: null, label: "其他（随手笔记）" }]);
  });

  it("computes sibling drop row_order midpoints and extracts TOC + three-party authorship", () => {
    const siblings = [
      { id: "a", row_order: 1000 },
      { id: "b", row_order: 2000 },
    ];
    expect(computeSiblingDropOrder(siblings, "b", "before")).toBe(1500);
    expect(computeSiblingDropOrder(siblings, "a", "before")).toBe(0);
    expect(computeSiblingDropOrder(siblings, "b", "after")).toBe(3000);

    const doc = makeNote("doc1", "迁移排查");
    const blocks = [
      createBlock("p1", "text", { content: [{ text: "你写的背景" }], order: 1000 }),
      createBlock("h1", "heading2", { content: [{ text: "修复方案" }], order: 2000 }),
      createBlock("p2", "text", { content: [{ text: "Silan 补的修复记录" }], order: 3000 }),
      createBlock("p3", "text", { content: [{ text: "林墨补的 SQLite 说明" }], order: 4000 }),
    ];
    doc.block_tree = { by_id: Object.fromEntries(blocks.map((item) => [item.id, item])) };

    expect(extractNoteTocEntries(doc, "无标题")).toEqual([
      { id: "__title__", level: 0, text: "迁移排查" },
      { id: "h1", level: 2, text: "修复方案" },
    ]);

    const principal = SilanPrincipalId.make("owner");
    const botId = SilanBotId.make("bot-linmo");
    const blockAuthors = new Map([
      [
        "p1",
        {
          id: "p1",
          revision: SilanRevision.make(1),
          data: blocks[0]!,
          createdBy: { principalId: principal, actor: "client" as const },
          updatedBy: { principalId: principal, actor: "client" as const },
        },
      ],
      [
        "p2",
        {
          id: "p2",
          revision: SilanRevision.make(3),
          data: blocks[2]!,
          createdBy: { principalId: principal, actor: "silan" as const },
          updatedBy: { principalId: principal, actor: "silan" as const },
        },
      ],
      [
        "p3",
        {
          id: "p3",
          revision: SilanRevision.make(4),
          data: blocks[3]!,
          createdBy: { principalId: principal, actor: "silan" as const },
          updatedBy: { principalId: principal, actor: "silan" as const },
          botAuthorId: botId,
        },
      ],
    ]);

    const summary = {
      id: SilanWorkObjectId.make("doc1"),
      kind: "note" as const,
      environmentId: EnvironmentId.make("env-1"),
      ownerScope: SilanScopeId.make("owner"),
      revision: SilanRevision.make(4),
      lifecycle: "active" as const,
      readOnly: false,
      title: "迁移排查",
      createdAt: "2026-11-24T10:00:00.000Z",
      updatedAt: "2026-11-24T14:20:00.000Z",
      createdBy: { principalId: principal, actor: "client" as const },
      updatedBy: { principalId: principal, actor: "silan" as const },
      participants: [],
    };

    const unreviewed = resolveSilanNoteAuthorship({
      page: doc,
      summary,
      blockAuthors,
      reviewedByBlockId: {},
      botNamesById: new Map([[botId, "林墨"]]),
    });
    expect(unreviewed.unreviewedSilanBlockIds).toEqual(["p2"]);
    expect(unreviewed.byBlockId.get("p2")).toMatchObject({ kind: "silan", unreviewed: true });
    expect(unreviewed.byBlockId.get("p3")).toMatchObject({ kind: "bot", botName: "林墨" });

    // Once reviewed at revision >= 3, p2's ochre marker clears unless Silan edits it again.
    const reviewed = resolveSilanNoteAuthorship({
      page: doc,
      summary,
      blockAuthors,
      reviewedByBlockId: { p2: 3 },
      botNamesById: new Map([[botId, "林墨"]]),
    });
    expect(reviewed.unreviewedSilanBlockIds).toEqual([]);
    expect(reviewed.byBlockId.get("p2")?.unreviewed).toBe(false);

    // Notes newly created by Silan (e.g. Bot skill note via createPage rev 1 empty _root +
    // importMarkdown rev 2 body) must NOT treat their initial blocks as unreviewed edits.
    const skillDoc = makeNote("skill-qa", "质量核查员 · 它的本事");
    const emptyRootBlock = createBlock("root-skill-qa", "text", { content: [], order: 500 });
    const skillBlocks = [
      emptyRootBlock,
      createBlock("s1", "text", { content: [{ text: "负责回归检查与发布前核对" }], order: 1000 }),
      createBlock("s2", "text", { content: [{ text: "不直接改动生产配置" }], order: 2000 }),
    ];
    skillDoc.block_tree = {
      by_id: Object.fromEntries(skillBlocks.map((item) => [item.id, item])),
    };
    type BlockAuthorEntry = Parameters<
      typeof resolveSilanNoteAuthorship
    >[0]["blockAuthors"] extends ReadonlyMap<string, infer V> | undefined
      ? V
      : never;
    const skillAuthors = new Map<string, BlockAuthorEntry>([
      [
        "root-skill-qa",
        {
          revision: SilanRevision.make(1),
          createdBy: { principalId: principal, actor: "silan" as const },
          updatedBy: { principalId: principal, actor: "silan" as const },
        },
      ],
      [
        "s1",
        {
          revision: SilanRevision.make(2),
          createdBy: { principalId: principal, actor: "silan" as const },
          updatedBy: { principalId: principal, actor: "silan" as const },
        },
      ],
      [
        "s2",
        {
          revision: SilanRevision.make(2),
          createdBy: { principalId: principal, actor: "silan" as const },
          updatedBy: { principalId: principal, actor: "silan" as const },
        },
      ],
    ]);
    const skillSummary = {
      ...summary,
      id: SilanWorkObjectId.make("skill-qa"),
      title: "质量核查员 · 它的本事",
      revision: SilanRevision.make(2),
      createdBy: { principalId: principal, actor: "silan" as const },
      updatedBy: { principalId: principal, actor: "silan" as const },
      participants: [{ principalId: principal, actor: "silan" as const }],
    };

    const freshSilanNote = resolveSilanNoteAuthorship({
      page: skillDoc,
      summary: skillSummary,
      blockAuthors: skillAuthors,
      reviewedByBlockId: {},
      botNamesById: new Map(),
    });
    expect(freshSilanNote.unreviewedSilanBlockIds).toEqual([]);
    expect(freshSilanNote.byBlockId.get("s1")?.unreviewed).toBe(false);
    expect(freshSilanNote.byBlockId.get("s2")?.unreviewed).toBe(false);

    // After the user edits s1 (rev 3), untouched initial block s2 (rev 2) stays reviewed,
    // while a later Silan edit on s2 (rev 4) is flagged for review.
    const afterUserEditAuthors = new Map(skillAuthors);
    afterUserEditAuthors.set("s1", {
      ...skillAuthors.get("s1")!,
      revision: SilanRevision.make(3),
      updatedBy: { principalId: principal, actor: "client" as const },
    });
    const afterUserEditSummary = {
      ...skillSummary,
      revision: SilanRevision.make(3),
      updatedBy: { principalId: principal, actor: "client" as const },
      participants: [
        { principalId: principal, actor: "silan" as const },
        { principalId: principal, actor: "client" as const },
      ],
    };
    expect(
      resolveSilanNoteAuthorship({
        page: skillDoc,
        summary: afterUserEditSummary,
        blockAuthors: afterUserEditAuthors,
        reviewedByBlockId: {},
        botNamesById: new Map(),
      }).unreviewedSilanBlockIds,
    ).toEqual([]);

    const afterLaterSilanEditAuthors = new Map(afterUserEditAuthors);
    afterLaterSilanEditAuthors.set("s2", {
      ...skillAuthors.get("s2")!,
      revision: SilanRevision.make(4),
      updatedBy: { principalId: principal, actor: "silan" as const },
    });
    expect(
      resolveSilanNoteAuthorship({
        page: skillDoc,
        summary: { ...afterUserEditSummary, revision: SilanRevision.make(4) },
        blockAuthors: afterLaterSilanEditAuthors,
        reviewedByBlockId: {},
        botNamesById: new Map(),
      }).unreviewedSilanBlockIds,
    ).toEqual(["s2"]);
  });

  it("replaces an anchored excerpt in place and re-homes its children under the reply's last block", () => {
    const a = createBlock("a", "text", { order: 1, content: [{ text: "a" }] });
    const b = createBlock("b", "text", { order: 2, content: [{ text: "b" }] });
    const b1 = createBlock("b1", "text", {
      parent_id: "b",
      order: 1,
      content: [{ text: "child" }],
    });
    const c = createBlock("c", "text", { order: 3, content: [{ text: "c" }] });
    const x = createBlock("x", "text", { content: [{ text: "reply x" }] });
    const y = createBlock("y", "text", { content: [{ text: "reply y" }] });
    const y1 = createBlock("y1", "text", {
      parent_id: "y",
      content: [{ text: "reply child" }],
    });
    const changes = computeInPlaceWritebackBlockChanges({
      tree: { by_id: { a, b, b1, c } },
      blockIds: ["b"],
      fragment: { by_id: { x, y, y1 } },
    });
    expect(changes).not.toBeNull();
    expect(
      changes!.filter((change) => change.action === "delete").map((change) => change.blockId),
    ).toEqual(["b"]);
    const putById = new Map(
      changes!
        .filter((change) => change.action === "put")
        .map((change) => [change.block.id, change.block]),
    );
    expect(putById.has("a")).toBe(false);
    expect(putById.has("c")).toBe(false);
    const placedX = putById.get("x")!;
    const placedY = putById.get("y")!;
    expect(placedX.parent_id).toBeNull();
    expect(placedX.order).toBeGreaterThan(a.order);
    expect(placedY.order).toBeGreaterThan(placedX.order);
    expect(placedY.order).toBeLessThan(c.order);
    expect(putById.get("b1")!.parent_id).toBe("y");
    expect(putById.get("y1")!.parent_id).toBe("y");
  });

  it("keeps /notes?pageId= authoritative on load and Back/Forward without URL->store->URL loops", () => {
    const pageA = SilanWorkObjectId.make("note-a");
    const pageB = SilanWorkObjectId.make("note-b");

    // Initial deep link selects URL pageId over remembered store pageId.
    expect(
      resolveSilanNotesUrlSync({
        urlPageId: pageB,
        storePageId: pageA,
        lastSyncedUrlPageId: undefined,
        hasSyncedOnce: false,
      }),
    ).toEqual({ kind: "sync-store", pageId: pageB });

    // Bare /notes with a remembered page replaces URL so Back returns to it and links are shareable.
    expect(
      resolveSilanNotesUrlSync({
        urlPageId: undefined,
        storePageId: pageA,
        lastSyncedUrlPageId: undefined,
        hasSyncedOnce: false,
      }),
    ).toEqual({ kind: "replace-url", pageId: pageA });

    // Bare /notes with no page yet stays noop until auto-select fills storePageId.
    expect(
      resolveSilanNotesUrlSync({
        urlPageId: undefined,
        storePageId: null,
        lastSyncedUrlPageId: undefined,
        hasSyncedOnce: false,
      }),
    ).toEqual({ kind: "noop" });

    // Browser Back/Forward changes urlPageId -> syncs store without pushing URL again.
    expect(
      resolveSilanNotesUrlSync({
        urlPageId: pageA,
        storePageId: pageB,
        lastSyncedUrlPageId: pageB,
        hasSyncedOnce: true,
      }),
    ).toEqual({ kind: "sync-store", pageId: pageA });

    // In-flight sidebar click updates store to B before router commits urlPageId=B: do not clobber back to A.
    expect(
      resolveSilanNotesUrlSync({
        urlPageId: pageA,
        storePageId: pageB,
        lastSyncedUrlPageId: pageA,
        hasSyncedOnce: true,
      }),
    ).toEqual({ kind: "noop" });

    // Once router catches up to B, stay noop.
    expect(
      resolveSilanNotesUrlSync({
        urlPageId: pageB,
        storePageId: pageB,
        lastSyncedUrlPageId: pageA,
        hasSyncedOnce: true,
      }),
    ).toEqual({ kind: "noop" });
  });

  it("places the expanded selection rewrite card strictly above or below the selection so selected text stays visible", () => {
    const above = computeSelectionToolbarPosition({
      anchor: { left: 300, top: 500, bottom: 524 },
      width: 428,
      height: 180,
      viewportWidth: 1280,
      viewportHeight: 800,
    });
    expect(above.placement).toBe("above");
    expect(above.top + 180).toBeLessThanOrEqual(500 - 8);

    const below = computeSelectionToolbarPosition({
      anchor: { left: 300, top: 100, bottom: 124 },
      width: 428,
      height: 180,
      viewportWidth: 1280,
      viewportHeight: 800,
    });
    expect(below.placement).toBe("below");
    expect(below.top).toBeGreaterThanOrEqual(124 + 8);
  });

  it("reports Silan as writing only when an active run targets the current note pageId", () => {
    const pageA = SilanWorkObjectId.make("note-a");
    const pageB = SilanWorkObjectId.make("note-b");

    // Unrelated running conversation must not show "She's writing" on any note.
    expect(
      isSilanRunTargetingNote({
        pageId: pageA,
        run: { status: "running", activity: [] },
      }),
    ).toBe(false);

    // Running turn targeting a different note must not show on pageA.
    expect(
      isSilanRunTargetingNote({
        pageId: pageA,
        run: {
          status: "running",
          activity: [
            {
              kind: "note",
              tool: "appendToNote",
              objectId: pageB,
              revision: SilanRevision.make(2),
            },
          ],
        },
        inputMessageNoteObjectId: pageB,
      }),
    ).toBe(false);

    // Running turn with note activity for pageA -> true.
    expect(
      isSilanRunTargetingNote({
        pageId: pageA,
        run: {
          status: "running",
          activity: [
            {
              kind: "note",
              tool: "appendToNote",
              objectId: pageA,
              revision: SilanRevision.make(3),
            },
          ],
        },
      }),
    ).toBe(true);

    // Running turn whose input message references pageA -> true.
    expect(
      isSilanRunTargetingNote({
        pageId: pageA,
        run: { status: "running", activity: [] },
        inputMessageNoteObjectId: pageA,
      }),
    ).toBe(true);

    // Running turn with an in-flight note write tool targeting pageA -> true.
    expect(
      isSilanRunTargetingNote({
        pageId: pageA,
        run: { status: "running", activity: [] },
        activeTools: [{ tool: "appendToNote", target: pageA }],
      }),
    ).toBe(true);

    // Completed run targeting pageA -> false.
    expect(
      isSilanRunTargetingNote({
        pageId: pageA,
        run: {
          status: "completed",
          activity: [
            {
              kind: "note",
              tool: "appendToNote",
              objectId: pageA,
              revision: SilanRevision.make(3),
            },
          ],
        },
        inputMessageNoteObjectId: pageA,
      }),
    ).toBe(false);
  });

  it("resolves sidebar search keyboard actions across arrow highlight movement, Enter open, Cmd/Ctrl+Enter create, and IME composition", () => {
    const hitA = { id: SilanWorkObjectId.make("note-a") };
    const hitB = { id: SilanWorkObjectId.make("note-b") };
    const hitC = { id: SilanWorkObjectId.make("note-c") };
    const base = {
      metaKey: false,
      ctrlKey: false,
      isComposing: false,
      query: "周报",
      hits: [hitA, hitB, hitC],
      activeIndex: 0,
      canWrite: true,
    };

    // Plain Enter opens the highlighted match even when the query is a partial title match.
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Enter" })).toEqual({
      kind: "open",
      pageId: hitA.id,
    });
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Enter", activeIndex: 1 })).toEqual({
      kind: "open",
      pageId: hitB.id,
    });
    // Clamps stale activeIndex to the last hit when results shrink.
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Enter", activeIndex: 9 })).toEqual({
      kind: "open",
      pageId: hitC.id,
    });

    // ArrowDown and ArrowUp move and wrap through matching notes.
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "ArrowDown", activeIndex: 0 })).toEqual(
      { kind: "move", nextIndex: 1 },
    );
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "ArrowDown", activeIndex: 2 })).toEqual(
      { kind: "move", nextIndex: 0 },
    );
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "ArrowUp", activeIndex: 0 })).toEqual({
      kind: "move",
      nextIndex: 2,
    });
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "ArrowUp", activeIndex: 2 })).toEqual({
      kind: "move",
      nextIndex: 1,
    });

    // Cmd+Enter and Ctrl+Enter create a note with the trimmed query when writable.
    expect(
      resolveSilanNotesSearchKeyAction({
        ...base,
        key: "Enter",
        metaKey: true,
        query: "  周报  ",
      }),
    ).toEqual({ kind: "create", title: "周报" });
    expect(
      resolveSilanNotesSearchKeyAction({
        ...base,
        key: "Enter",
        ctrlKey: true,
        hits: [],
      }),
    ).toEqual({ kind: "create", title: "周报" });
    expect(
      resolveSilanNotesSearchKeyAction({
        ...base,
        key: "Enter",
        metaKey: true,
        canWrite: false,
      }),
    ).toEqual({ kind: "noop" });

    // With zero matches, plain Enter and arrows do nothing rather than creating a blank note.
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Enter", hits: [] })).toEqual({
      kind: "noop",
    });
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "ArrowDown", hits: [] })).toEqual({
      kind: "noop",
    });

    // IME-composing Enter or arrow keys must never act.
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Enter", isComposing: true })).toEqual({
      kind: "noop",
    });
    expect(
      resolveSilanNotesSearchKeyAction({
        ...base,
        key: "Enter",
        metaKey: true,
        isComposing: true,
      }),
    ).toEqual({ kind: "noop" });
    expect(
      resolveSilanNotesSearchKeyAction({ ...base, key: "ArrowDown", isComposing: true }),
    ).toEqual({ kind: "noop" });

    // Escape clears a non-empty query; empty query ignores navigation keys.
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Escape" })).toEqual({ kind: "clear" });
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Escape", query: "" })).toEqual({
      kind: "noop",
    });
    expect(resolveSilanNotesSearchKeyAction({ ...base, key: "Enter", query: "   " })).toEqual({
      kind: "noop",
    });
  });

  it("resolves new-note target space from the active sidebar filter with explicit overrides and missing-space fallback", () => {
    const spaceA = SilanSpaceId.make("space-a");
    const spaceB = SilanSpaceId.make("space-b");
    const deletedSpace = SilanSpaceId.make("space-deleted");
    const knownSpaceIds = new Set([spaceA, spaceB]);

    expect(
      resolveNewNoteTargetSpaceId({
        spaceFilter: { kind: "all" },
        knownSpaceIds,
      }),
    ).toBeNull();

    expect(
      resolveNewNoteTargetSpaceId({
        spaceFilter: { kind: "other" },
        knownSpaceIds,
      }),
    ).toBeNull();

    expect(
      resolveNewNoteTargetSpaceId({
        spaceFilter: { kind: "space", spaceId: spaceA },
        knownSpaceIds,
      }),
    ).toBe(spaceA);

    expect(
      resolveNewNoteTargetSpaceId({
        spaceFilter: { kind: "space", spaceId: deletedSpace },
        knownSpaceIds,
      }),
    ).toBeNull();

    expect(
      resolveNewNoteTargetSpaceId({
        spaceFilter: { kind: "space", spaceId: spaceA },
        knownSpaceIds,
        explicitSpaceId: spaceB,
      }),
    ).toBe(spaceB);

    expect(
      resolveNewNoteTargetSpaceId({
        spaceFilter: { kind: "space", spaceId: spaceA },
        knownSpaceIds,
        explicitSpaceId: null,
      }),
    ).toBeNull();
  });

  it("snapshots a Silan-authored block for delete or clear and restores its content, order, and authorship mark until edited or kept", () => {
    const doc = makeNote("doc-b04", "发布前检查清单");
    const first = createBlock("b1", "text", {
      content: [{ text: "核心路径回归需覆盖本地与远程连接两种模式。" }],
      order: 1000,
    });
    const silanBlock = createBlock("b2", "text", {
      content: [{ text: "灰度前先核对桌面与网页端协议版本一致。" }],
      order: 2000,
    });
    const last = createBlock("b3", "text", {
      content: [{ text: "数据库迁移验证由自动化测试覆盖。" }],
      order: 3000,
    });
    doc.block_tree = { by_id: { b1: first, b2: silanBlock, b3: last } };

    const principal = SilanPrincipalId.make("owner");
    const silanAuthor = { principalId: principal, actor: "silan" as const };
    const clientAuthor = { principalId: principal, actor: "client" as const };
    const originalAuthorRecord = {
      revision: SilanRevision.make(3),
      createdBy: silanAuthor,
      updatedBy: silanAuthor,
    };

    const snapshot = captureSilanBlockDeleteSnapshot({
      page: doc,
      blockId: "b2",
      blockAuthor: originalAuthorRecord,
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot!.strategy).toBe("delete");
    expect(snapshot!.deleteMutations).toEqual([{ action: "delete", blockId: "b2" }]);
    expect(snapshot!.block.order).toBe(2000);
    expect(snapshot!.block.parent_id).toBeNull();
    expect(snapshot!.authorRecord).toEqual(originalAuthorRecord);

    // Mutating the live block after snapshotting must not corrupt the snapshot.
    silanBlock.content = [{ text: "mutated" }];
    const restoreMutations = buildRestoreSilanBlockMutations(snapshot!);
    expect(restoreMutations).toEqual([
      {
        action: "put",
        block: expect.objectContaining({
          id: "b2",
          parent_id: null,
          order: 2000,
          content: [{ text: "灰度前先核对桌面与网页端协议版本一致。" }],
        }),
      },
    ]);

    // After client delete+re-insert, editor.blockAuthors loses b2 or marks it as client-updated.
    // Merging the restored authorship keeps the Silan ochre mark until the user edits or keeps it.
    const restoredBlock =
      restoreMutations[0]!.action === "put" ? restoreMutations[0]!.block : first;
    const restoredDoc = {
      ...doc,
      block_tree: { by_id: { b1: first, b2: restoredBlock, b3: last } },
    };
    const clientOnlyAuthors = new Map([
      ["b1", { revision: SilanRevision.make(1), createdBy: clientAuthor, updatedBy: clientAuthor }],
      ["b2", { revision: SilanRevision.make(4), createdBy: silanAuthor, updatedBy: clientAuthor }],
      ["b3", { revision: SilanRevision.make(1), createdBy: clientAuthor, updatedBy: clientAuthor }],
    ]);
    const restoredAuthorsMap = {
      b2: {
        contentSignature: snapshot!.contentSignature,
        authorRecord: snapshot!.authorRecord!,
      },
    };
    const mergedAuthors = mergeRestoredSilanBlockAuthors({
      page: restoredDoc,
      blockAuthors: clientOnlyAuthors,
      restoredAuthors: restoredAuthorsMap,
    });
    const summary = {
      id: SilanWorkObjectId.make("doc-b04"),
      kind: "note" as const,
      environmentId: EnvironmentId.make("env-1"),
      ownerScope: SilanScopeId.make("owner"),
      revision: SilanRevision.make(4),
      lifecycle: "active" as const,
      readOnly: false,
      title: "发布前检查清单",
      createdAt: "2026-11-24T10:00:00.000Z",
      updatedAt: "2026-11-24T14:20:00.000Z",
      createdBy: clientAuthor,
      updatedBy: clientAuthor,
      participants: [clientAuthor, silanAuthor],
    };
    const resolvedAfterUndo = resolveSilanNoteAuthorship({
      page: restoredDoc,
      summary,
      blockAuthors: mergedAuthors,
      reviewedByBlockId: {},
      botNamesById: new Map(),
    });
    expect(resolvedAfterUndo.unreviewedSilanBlockIds).toEqual(["b2"]);
    expect(resolvedAfterUndo.byBlockId.get("b2")).toMatchObject({
      kind: "silan",
      revision: 3,
      unreviewed: true,
    });

    // Editing the restored block clears the restored Silan authorship marker automatically.
    const userEditedDoc = {
      ...restoredDoc,
      block_tree: {
        by_id: {
          ...restoredDoc.block_tree.by_id,
          b2: { ...restoredBlock, content: [{ text: "用户手动修改了这段。" }] },
        },
      },
    };
    const mergedAfterEdit = mergeRestoredSilanBlockAuthors({
      page: userEditedDoc,
      blockAuthors: clientOnlyAuthors,
      restoredAuthors: restoredAuthorsMap,
    });
    expect(
      resolveSilanNoteAuthorship({
        page: userEditedDoc,
        summary,
        blockAuthors: mergedAfterEdit,
        reviewedByBlockId: {},
        botNamesById: new Map(),
      }).unreviewedSilanBlockIds,
    ).toEqual([]);

    // A block with children clears content instead of deleting the block so children stay attached,
    // and Undo restores the cleared content in place.
    const child = createBlock("b2-child", "text", {
      parent_id: "b2",
      content: [{ text: "子项" }],
      order: 1000,
    });
    const parentDoc = {
      ...restoredDoc,
      block_tree: { by_id: { b1: first, b2: restoredBlock, "b2-child": child } },
    };
    const parentSnapshot = captureSilanBlockDeleteSnapshot({
      page: parentDoc,
      blockId: "b2",
      blockAuthor: originalAuthorRecord,
    });
    expect(parentSnapshot?.strategy).toBe("clear");
    expect(parentSnapshot?.deleteMutations).toEqual([
      { action: "put", block: expect.objectContaining({ id: "b2", content: [] }) },
    ]);
    expect(buildRestoreSilanBlockMutations(parentSnapshot!)).toEqual([
      {
        action: "put",
        block: expect.objectContaining({
          id: "b2",
          content: [{ text: "灰度前先核对桌面与网页端协议版本一致。" }],
        }),
      },
    ]);
  });

  it("classifies note lifecycle actions into soft-undo vs confirm-dialog guards with exact undo payloads", () => {
    const activeId = SilanWorkObjectId.make("note-active");
    const activeId2 = SilanWorkObjectId.make("note-active-2");
    const archivedId = SilanWorkObjectId.make("note-archived");
    const trashedId = SilanWorkObjectId.make("note-trashed");

    const pages = {
      [activeId]: makeNote(activeId, "Q4 发布核对清单"),
      [activeId2]: makeNote(activeId2, ""),
      [archivedId]: { ...makeNote(archivedId, "旧版路线图"), archived: true },
      [trashedId]: { ...makeNote(trashedId, "旧版迁移方案草稿"), archived: true },
    };
    const summaries = new Map<
      SilanWorkObjectId,
      { readonly title: string; readonly lifecycle: "active" | "archived" | "trashed" }
    >([
      [activeId, { title: "Q4 发布核对清单", lifecycle: "active" }],
      [activeId2, { title: "", lifecycle: "active" }],
      [archivedId, { title: "旧版路线图", lifecycle: "archived" }],
      [trashedId, { title: "旧版迁移方案草稿", lifecycle: "trashed" }],
    ]);

    // Archive is reversible -> immediate + 5s undo toast restoring to active.
    expect(
      planSilanNoteLifecycleGuard({
        action: "archive",
        ids: [activeId, activeId, archivedId],
        pages,
        summaries,
        untitledLabel: "无标题",
      }),
    ).toEqual({
      action: "archive",
      guard: "soft-undo",
      ids: [activeId],
      titles: ["Q4 发布核对清单"],
      undoDurationMs: 5_000,
      undoBatches: [{ command: "restore", ids: [activeId] }],
    });

    // Move to recently deleted is reversible -> 5s undo toast restoring active notes to active
    // and archived notes back to archive.
    expect(
      planSilanNoteLifecycleGuard({
        action: "trash",
        ids: [activeId, activeId2, archivedId, trashedId],
        pages,
        summaries,
        untitledLabel: "无标题",
      }),
    ).toEqual({
      action: "trash",
      guard: "soft-undo",
      ids: [activeId, activeId2, archivedId],
      titles: ["Q4 发布核对清单", "无标题", "旧版路线图"],
      undoDurationMs: 5_000,
      undoBatches: [
        { command: "restore", ids: [activeId, activeId2] },
        { command: "archive", ids: [archivedId] },
      ],
    });

    // Permanent delete from trash is irreversible -> confirm dialog with no undo payload.
    expect(
      planSilanNoteLifecycleGuard({
        action: "permanentlyDelete",
        ids: [trashedId],
        pages,
        summaries,
        untitledLabel: "无标题",
      }),
    ).toEqual({
      action: "permanentlyDelete",
      guard: "confirm-dialog",
      ids: [trashedId],
      titles: ["旧版迁移方案草稿"],
      undoDurationMs: 0,
      undoBatches: [],
    });

    // No-op when all target notes are already in the destination lifecycle.
    expect(
      planSilanNoteLifecycleGuard({
        action: "archive",
        ids: [archivedId],
        pages,
        summaries,
        untitledLabel: "无标题",
      }),
    ).toBeNull();
  });
});
