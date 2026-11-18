import { expect, it } from "vite-plus/test";
import { createBlock, orderedBlocks } from "../../core/block-tree.ts";
import { MENTION_CHAR } from "../../core/inline-content.ts";
import { tableCells, tableGrid } from "../../core/simple-table.ts";
import type { BlockKind, BlockTree } from "../../core/types.ts";
import { blockTreeToMarkdown, markdownToBlockTree, type MarkdownBlockLoss } from "./adapters.ts";

const titleOf = (id: string) => (id === "starred" ? "含 **星号** 标题" : "研究笔记");

function parse(markdown: string) {
  let id = 0;
  return markdownToBlockTree(markdown, () => `id_${++id}`);
}

it("round-trips Chinese text, nested lists, todos, code, tables, links and mentions", () => {
  const markdown = [
    "# 研究",
    "记录 **重点** 与 [来源](https://example.com/Foo_(bar))",
    "- 课题",
    "  1. 子项",
    "    - [x] 已完成",
    "- [ ] 待办",
    "````ts",
    'const 标题 = "```";',
    "````",
    "> 第一段引用",
    "",
    "> 第二段引用",
    "| 项目 | 相关笔记 |",
    "| --- | --- |",
    "| 概要 | [研究笔记](#reference) |",
    "| 标签 | [[page:reference\\|研究笔记]] |",
    "",
    "| 独立管道行 | 非表格行 |",
    "**[[page:starred:paragraph|含 &#42;&#42;星号&#42;&#42; 标题]]** 与 \\[[page:literal|原文]] 和 [[date:2026-11-18]]",
  ].join("\n");
  const tree = parse(markdown);
  const roots = orderedBlocks(tree);
  expect(roots.map((block) => block.kind)).toEqual([
    "heading1",
    "text",
    "bullet",
    "todo",
    "code",
    "quote",
    "quote",
    "table",
    "text",
    "text",
  ]);
  const nested = orderedBlocks(tree, roots[2]!.id);
  expect(nested[0]).toMatchObject({ kind: "numbered" });
  expect(orderedBlocks(tree, nested[0]!.id)[0]).toMatchObject({ kind: "todo", checked: true });
  expect(roots[1]!.content).toContainEqual({
    text: "来源",
    marks: { link: "https://example.com/Foo_(bar)" },
  });
  expect(roots[4]).toMatchObject({ language: "ts", content: [{ text: 'const 标题 = "```";' }] });
  expect(tableCells(tableGrid(roots[7]!.table))[1]?.[1]).toEqual([
    { text: "研究笔记", marks: { link: "#reference" } },
  ]);
  expect(tableCells(tableGrid(roots[7]!.table))[2]?.[1]).toEqual([
    { text: "[[page:reference|研究笔记]]" },
  ]);
  expect(roots[8]!.content).toEqual([{ text: "| 独立管道行 | 非表格行 |" }]);
  expect(roots[9]!.content).toEqual([
    {
      text: MENTION_CHAR,
      marks: { bold: true },
      mention: { kind: "page", page_id: "starred", block_id: "paragraph" },
    },
    { text: " 与 [[page:literal|原文]] 和 " },
    { text: MENTION_CHAR, mention: { kind: "date", date: "2026-11-18" } },
  ]);
  const losses: MarkdownBlockLoss[] = [];
  const exported = blockTreeToMarkdown(tree, titleOf, (loss) => losses.push(loss));
  expect(losses).toEqual([]);
  expect(exported).toBe(markdown);
  expect(parse(exported)).toEqual(tree);
  expect(orderedBlocks(parse("[[date:2026-02-30]]"))[0]?.content).toEqual([
    { text: "[[date:2026-02-30]]" },
  ]);
});

it("keeps readable fallbacks and reports block and inline media loss", () => {
  const file = { path: "files/a.png", owner: "alice", name: "a.png", type: "image/png", size: 42 };
  const tree: BlockTree = {
    by_id: {
      group: createBlock("group", "group", { name: "一组", order: 1 }),
      file: createBlock("file", "file", { file, parent_id: "group", order: 1 }),
      image: createBlock("image", "text", {
        content: [{ text: MENTION_CHAR, mention: { kind: "image", file } }],
        order: 2,
      }),
      empty: createBlock("empty", "text", { content: [], order: 3 }),
      multiline: createBlock("multiline", "text", {
        content: [{ text: "第一行\n第二行" }],
        order: 4,
      }),
      unknown: createBlock("unknown", "future" as BlockKind, {
        content: [{ text: "保留下来" }],
        order: 5,
      }),
    },
  };
  const losses: MarkdownBlockLoss[] = [];
  expect(blockTreeToMarkdown(tree, titleOf, (loss) => losses.push(loss))).toBe(
    "**一组**\n[a.png](a.png)\n![a.png](a.png)\n\n第一行\n第二行\n保留下来",
  );
  expect(losses).toEqual([
    { block_id: "group", reason: "group" },
    { block_id: "file", reason: "file" },
    { block_id: "image", reason: "image" },
    { block_id: "empty", reason: "empty_block" },
    { block_id: "multiline", reason: "multiline_block" },
    { block_id: "unknown", reason: "unsupported_block" },
  ]);
});
