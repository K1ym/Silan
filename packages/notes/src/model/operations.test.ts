import { expect, it } from "vite-plus/test";
import { orderedBlocks } from "../core/block-tree.ts";
import type { WorkspaceMutation } from "../core/types.ts";
import { applyMutations, emptyWorkspace } from "../core/workspace-state.ts";
import { versionOfParts } from "../platform/history-record.ts";
import { createBlock, createPage, exportMarkdown, type Model } from "./operations.ts";

it("collects replayable page and block mutations and routes edits to the child page", () => {
  const initial = emptyWorkspace();
  let state = initial;
  const mutations: WorkspaceMutation[] = [];
  const model: Model = {
    get state() {
      return state;
    },
    author: { id: "silan", name: "Silan" },
    selectedPageId: "",
    canEdit: () => true,
    commit(writes) {
      state = applyMutations(state, writes);
      mutations.push(...writes);
    },
  };
  const parent = createPage(model, { kind: "document", title: "父页", text: "正文" }).page.id;
  const child = createPage(model, {
    kind: "document",
    title: "子页",
    parent_id: parent,
    expanded: true,
  }).page.id;
  const { block_id } = createBlock(model, {
    page_id: parent,
    parent_block_id: child,
    kind: "todo",
    text: "任务",
    checked: true,
  });

  expect(state.roots).toEqual([parent]);
  expect(state.pages[child]?.parent_id).toBe(parent);
  expect(orderedBlocks(state.pages[child]!.block_tree).at(-1)).toMatchObject({
    id: block_id,
    parent_id: null,
    kind: "todo",
    checked: true,
    content: [{ text: "任务" }],
  });
  const emptyChildParagraphId = orderedBlocks(state.pages[child]!.block_tree)[0]!.id;
  expect(exportMarkdown(model, { page_id: parent })).toMatchObject({
    markdown: expect.stringContaining("- [x] 任务"),
    losses: [
      { block_id: child, reason: "embedded_page" },
      { block_id: emptyChildParagraphId, reason: "empty_block" },
    ],
  });
  expect(applyMutations(initial, mutations)).toEqual(state);
  expect(initial.pages).toEqual({});

  const before = state;
  expect(() => createBlock({ ...model, canEdit: () => false }, { page_id: child })).toThrow(
    expect.objectContaining({ code: "read_only" }),
  );
  expect(state).toBe(before);

  const database = createPage(model, { kind: "database", title: "项目", view: "board" }).page.id;
  expect(state.pages[database]?.database?.views[0]?.kind).toBe("board");
  expect(exportMarkdown(model, { page_id: database }).losses).toEqual([
    { page_id: database, reason: "database" },
  ]);
  expect(versionOfParts([["record", null]])).toBeNull();
});
