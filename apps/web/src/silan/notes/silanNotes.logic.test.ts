import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { createBlock, newPage } from "@t3tools/notes/core/block-tree";
import { describe, expect, it } from "vite-plus/test";

import {
  buildNoteBreadcrumbSegments,
  buildSilanNotesSidebarModel,
  computeSiblingDropOrder,
  extractNoteTocEntries,
  resolveSilanNoteAuthorship,
  rewriteNoteSelectionText,
  searchSilanNotePages,
  SILAN_DEFAULT_SECTION_ID,
  SILAN_NOTE_CATEGORY_PROP,
  SILAN_NOTE_PINNED_PROP,
} from "./silanNotes.logic";

function makeNote(
  id: string,
  title: string,
  opts: {
    parentId?: string | null;
    pinned?: boolean;
    category?: string;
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
    properties: {
      ...(opts.pinned ? { [SILAN_NOTE_PINNED_PROP]: "true" } : {}),
      ...(opts.category ? { [SILAN_NOTE_CATEGORY_PROP]: opts.category } : {}),
    },
  };
}

describe("silanNotes.logic", () => {
  it("organizes pinned, categorized, and nested subpages without duplicating any note", () => {
    const pages = {
      pinned1: makeNote("pinned1", "Silan 产品方向", { pinned: true, category: "工作" }),
      work1: makeNote("work1", "分享准备", { category: "工作", rowOrder: 1000 }),
      meetings: makeNote("meetings", "会议记录", { category: "工作", rowOrder: 2000 }),
      m1: makeNote("m1", "11/14 周会", { parentId: "meetings", rowOrder: 1000 }),
      m2: makeNote("m2", "11/21 周会", { parentId: "meetings", rowOrder: 2000 }),
      m2sub: makeNote("m2sub", "迁移专项纪要", { parentId: "m2", rowOrder: 1000 }),
      reading1: makeNote("reading1", "设计心理学", { category: "读书" }),
    };

    const expanded = buildSilanNotesSidebarModel({
      pages,
      customCategories: ["工作", "读书"],
      collapsedSectionIds: new Set(["cat:读书"]),
      collapsedPageIds: new Set(),
      pinnedLabel: "置顶",
      defaultCategoryLabel: "笔记",
      untitledLabel: "无标题",
    });

    expect(expanded.sections.map((section) => [section.label, section.totalNoteCount])).toEqual([
      ["置顶", 1],
      ["工作", 5],
      ["读书", 1],
    ]);
    // Collapsed category hides its rows while reporting total note count.
    expect(expanded.sections[2]?.rows).toHaveLength(0);
    // Pinned note appears once in 置顶 and not again in 工作.
    expect(expanded.visibleRowIds).toEqual(["pinned1", "work1", "meetings", "m1", "m2", "m2sub"]);
    expect(expanded.sections[1]?.rows.map((row) => [row.id, row.depth])).toEqual([
      ["work1", 0],
      ["meetings", 0],
      ["m1", 1],
      ["m2", 1],
      ["m2sub", 2],
    ]);

    // Folding `meetings` hides m1/m2/m2sub and keeps descendantCount = 3.
    const foldedMeetings = buildSilanNotesSidebarModel({
      pages,
      customCategories: ["工作", "读书"],
      collapsedSectionIds: new Set(),
      collapsedPageIds: new Set(["meetings"]),
      pinnedLabel: "置顶",
      defaultCategoryLabel: "笔记",
      untitledLabel: "无标题",
    });
    const meetingsNode = foldedMeetings.sections[1]?.rows.find((row) => row.id === "meetings");
    expect(meetingsNode).toMatchObject({ collapsed: true, descendantCount: 3 });
    expect(foldedMeetings.sections[1]?.rows.map((row) => row.id)).toEqual(["work1", "meetings"]);

    // Search returns breadcrumb path and highlight offsets.
    const hits = searchSilanNotePages({
      pages,
      query: "周会",
      pinnedLabel: "置顶",
      defaultCategoryLabel: "笔记",
      untitledLabel: "无标题",
    });
    expect(hits).toEqual([
      expect.objectContaining({
        id: "m1",
        title: "11/14 周会",
        pathLabel: "工作 / 会议记录",
      }),
      expect.objectContaining({
        id: "m2",
        title: "11/21 周会",
        pathLabel: "工作 / 会议记录",
      }),
    ]);

    const crumbs = buildNoteBreadcrumbSegments({
      pages,
      pageId: "m2sub",
      pinnedLabel: "置顶",
      defaultCategoryLabel: "笔记",
      untitledLabel: "无标题",
    });
    expect(crumbs.prefix.map((item) => item.label)).toEqual(["工作", "会议记录", "11/21 周会"]);
    expect(crumbs.currentTitle).toBe("迁移专项纪要");
    expect(SILAN_DEFAULT_SECTION_ID).toBe("__default__");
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
  });

  it("rewrites Chinese and English selections concisely and converts to to-do lists on request", () => {
    const tightened = rewriteNoteSelectionText({
      original:
        "为了防止回滚的时候因为外键或者索引残留报错，我们需要在执行删表语句之前先把联合索引卸掉，跑完以后再重新跑一遍空库正反向迁移单测！",
      preset: "tighten",
      instruction: "精简成一句结论",
    });
    expect(tightened).not.toContain("！");
    expect(tightened.length).toBeLessThan(64);
    expect(tightened).toContain("为防回滚");

    const todos = rewriteNoteSelectionText({
      original: "核对 119 外键顺序；补齐 120 回滚脚本",
      preset: "tighten",
      instruction: "转成待办清单",
    });
    expect(todos).toBe("- [ ] 核对 119 外键顺序\n- [ ] 补齐 120 回滚脚本");
  });
});
