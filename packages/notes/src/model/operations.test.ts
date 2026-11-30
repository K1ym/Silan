import { expect, it } from "vite-plus/test";
import { orderedBlocks } from "../core/block-tree.ts";
import type { WorkspaceMutation } from "../core/types.ts";
import { applyMutations, emptyWorkspace } from "../core/workspace-state.ts";
import { versionOfParts } from "../platform/history-record.ts";
import {
  archivePage,
  createBlock,
  createPage,
  deleteBlocks,
  deletePage,
  exportMarkdown,
  moveBlocks,
  movePage,
  restorePage,
  setFavorite,
  updateBlocks,
  updatePage,
  type Model,
} from "./operations.ts";

function testModel() {
  let state = emptyWorkspace();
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
  return {
    model,
    mutations,
    get state() {
      return state;
    },
  };
}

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

it("updates page fields, moves pages between parents and refuses cyclic moves", () => {
  const env = testModel();
  const { model, mutations } = env;
  const parent = createPage(model, { kind: "document", title: "父页" }).page.id;
  const child = createPage(model, {
    kind: "document",
    title: "子页",
    parent_id: parent,
  }).page.id;
  const grandchild = createPage(model, {
    kind: "document",
    title: "孙页",
    parent_id: child,
  }).page.id;

  updatePage(model, { page_id: child, title: "改名", icon: "📌", favorite: true });
  expect(env.state.pages[child]).toMatchObject({ title: "改名", icon: "📌" });
  expect(env.state.preferences.favorites).toEqual([child]);
  expect(() => updatePage(model, { page_id: child, title: "改名" })).toThrow(
    expect.objectContaining({ code: "bad_request" }),
  );

  setFavorite(model, { page_id: child, favorite: true });
  expect(env.state.preferences.favorites).toEqual([child]);
  setFavorite(model, { page_id: child, favorite: false });
  expect(env.state.preferences.favorites).toEqual([]);

  movePage(model, { page_id: grandchild, parent_id: null, row_order: 0 });
  expect(env.state.pages[grandchild]?.parent_id).toBeNull();
  expect(env.state.roots.at(-1)).toBe(grandchild);
  movePage(model, { page_id: grandchild, parent_id: parent });
  expect(env.state.pages[grandchild]?.parent_id).toBe(parent);
  expect(env.state.roots).toEqual([parent]);

  expect(() => movePage(model, { page_id: parent, parent_id: grandchild })).toThrow(
    expect.objectContaining({ code: "bad_request" }),
  );
  expect(() => movePage(model, { page_id: parent, parent_id: parent })).toThrow(
    expect.objectContaining({ code: "bad_request" }),
  );
  expect(env.state.pages[parent]?.parent_id).toBeNull();

  archivePage(model, { page_id: child });
  expect(env.state.pages[child]?.archived).toBe(true);
  restorePage(model, { page_id: child });
  expect(env.state.pages[child]?.archived).toBeUndefined();

  deletePage(model, { page_id: grandchild });
  expect(env.state.pages[grandchild]).toBeUndefined();
  expect(() => movePage(model, { page_id: grandchild, parent_id: parent })).toThrow(
    expect.objectContaining({ code: "not_found" }),
  );
  expect(mutations.length).toBeGreaterThan(0);
});

it("rewrites blocks in place, deletes subtrees and refuses cyclic block moves", () => {
  const env = testModel();
  const { model } = env;
  const page = createPage(model, { kind: "document", title: "页", text: "开头" }).page.id;
  const first = orderedBlocks(env.state.pages[page]!.block_tree)[0]!.id;
  const parent = createBlock(model, { page_id: page, text: "父" }).block_id;
  const child = createBlock(model, { page_id: page, text: "子", parent_block_id: parent }).block_id;
  const grandchild = createBlock(model, {
    page_id: page,
    text: "孙",
    parent_block_id: child,
  }).block_id;

  const updated = updateBlocks(model, {
    page_id: page,
    blocks: [
      { block_id: first, text: "改写", kind: "todo", checked: true },
      { block_id: child, markdown: "## 标题" },
    ],
  });
  expect(updated.block_ids).toEqual([first, child]);
  expect(env.state.pages[page]!.block_tree.by_id[first]).toMatchObject({
    id: first,
    kind: "todo",
    checked: true,
    content: [{ text: "改写" }],
  });
  expect(env.state.pages[page]!.block_tree.by_id[child]).toMatchObject({
    id: child,
    kind: "heading2",
  });
  expect(env.state.pages[page]!.block_tree.by_id[parent]).toMatchObject({
    content: [{ text: "父" }],
  });
  expect(env.state.pages[page]!.block_tree.by_id[grandchild]).toBeDefined();
  expect(() =>
    updateBlocks(model, { page_id: page, blocks: [{ block_id: first, markdown: "一\n\n二" }] }),
  ).toThrow(expect.objectContaining({ code: "bad_request" }));
  expect(() =>
    updateBlocks(model, { page_id: page, blocks: [{ block_id: "missing", text: "x" }] }),
  ).toThrow(expect.objectContaining({ code: "not_found" }));

  expect(() =>
    moveBlocks(model, { page_id: page, block_ids: [parent], parent_block_id: grandchild }),
  ).toThrow(expect.objectContaining({ code: "bad_request" }));

  const last = createBlock(model, { page_id: page, text: "尾" }).block_id;
  moveBlocks(model, { page_id: page, block_ids: [last], before_id: parent });
  expect(orderedBlocks(env.state.pages[page]!.block_tree).map(({ id }) => id)).toEqual([
    first,
    last,
    parent,
  ]);

  deleteBlocks(model, { page_id: page, block_ids: [parent] });
  const tree = env.state.pages[page]!.block_tree;
  expect(tree.by_id[parent]).toBeUndefined();
  expect(tree.by_id[child]).toBeUndefined();
  expect(tree.by_id[grandchild]).toBeUndefined();
  expect(tree.by_id[first]).toBeDefined();
  expect(tree.by_id[last]).toBeDefined();
});
