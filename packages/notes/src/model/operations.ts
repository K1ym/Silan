// @effect-diagnostics globalDate:off -- Notes uses synchronous JavaScript calendar and timestamp operations.
import type {
  CreateBlockInput,
  CreatePageInput,
  ExportMarkdownInput,
  FindPagesInput,
  ImportMarkdownInput,
} from "../../schema.ts";
import {
  createBlock as blankBlock,
  linesFor,
  orderedBlocks,
  pageName,
  withLineLink,
} from "../core/block-tree.ts";
import { embedFromUrl } from "../core/embeds.ts";
import { createId } from "../core/ids.ts";
import {
  inlineFromText,
  isKeptLink,
  MENTION_CHAR,
  normalizeInlineContent,
  normalizeMention,
} from "../core/inline-content.ts";
import { inTrash, pageAncestry } from "../core/page-tree.ts";
import type {
  Block,
  BlockMutation,
  InlineContent,
  NotePage,
  StoredFile,
  WorkspaceMutation,
  WorkspaceState,
} from "../core/types.ts";
import { versionList } from "../core/versions.ts";
import { newDatabaseConfig } from "../features/database/database-model.ts";
import {
  blockTreeToMarkdown,
  markdownToBlockTree,
  type MarkdownBlockLoss,
} from "../features/editor/adapters.ts";
import {
  composeTree,
  routeTransaction,
  type Composite,
  type ShowInPlace,
} from "../features/editor/composite.ts";
import {
  appendFragment,
  deleteBlocks as deleteEditorBlocks,
  moveBlocks as moveEditorBlocks,
  ordersBetween,
  withoutEmptyPages,
  type EditorTransaction,
} from "../features/editor/editor-commands.ts";
import { quickFind } from "../features/quickfind/quick-find.ts";
import {
  blockWrites,
  newPageWrites,
  pagePatchWrites,
  type Author,
  type PagePatch,
} from "./actions.ts";

/** Operations validate against the current workspace and submit synchronous mutations. The caller owns persistence. */

/** A workspace operations read and change. */
export interface Model {
  /** The workspace as it stands: the window's, or the pages a call read. */
  readonly state: WorkspaceState;
  /** Who changes it. */
  readonly author: Author;
  /** The page an operation works on when it names none: the window's open
   *  page; none on the server. */
  readonly selectedPageId: string;
  /** Whether this person may change the page: not one of a space where they
   *  can only view. */
  canEdit(pageId: string): boolean;
  /** Makes a change; `state` holds it at once. */
  commit(mutations: WorkspaceMutation[]): void;
}

/** A refusal in the operation's own words: its `code`, which agents branch
 *  on, and its message. */
export function refuse(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

export const pagesOf = (model: Model) => model.state.pages;

export const describe = (page: NotePage) => `“${pageName(page) || "Untitled"}”`;

/** A page by id — the open page when none is given. */
export function pageOf(
  model: Model,
  id: string | undefined,
  options: { trash?: boolean } = {},
): NotePage {
  const pageId = id ?? model.selectedPageId;
  if (!pageId) refuse("not_found", "No page was selected.");
  const page = pagesOf(model)[pageId];
  if (!page) refuse("not_found", `There is no page ${pageId} in this person's Notes.`);
  if (!options.trash && inTrash(pagesOf(model), page.id)) {
    refuse("in_trash", `${describe(page)} is in the trash: restore_page brings it back first.`);
  }
  return page;
}

/** A page this person may change — not one of a space where they can only
 *  view. */
export function writablePage(
  model: Model,
  id: string | undefined,
  options: { trash?: boolean } = {},
): NotePage {
  const page = pageOf(model, id, options);
  if (!model.canEdit(page.id))
    refuse("read_only", `${describe(page)} is in a space where this person can only view.`);
  return page;
}

export function documentPage(model: Model, id: string | undefined): NotePage {
  const page = writablePage(model, id);
  if (page.kind !== "document")
    refuse(
      "bad_request",
      `${describe(page)} is a database: its rows are pages of their own, and its properties and views are changed with the database commands.`,
    );
  return page;
}

/** What a page is, in a few words agents can act on. */
export function summary(pages: Record<string, NotePage>, page: NotePage) {
  return {
    id: page.id,
    name: pageName(page),
    kind: page.kind,
    parent_id: page.parent_id,
    ...(page.icon ? { icon: page.icon } : {}),
    ...(inTrash(pages, page.id) ? { in_trash: true } : {}),
    updated_at: page.updated_at,
  };
}

/** What is drawn in place in a page — the blocks this person may write in,
 *  as the editor composes them for them. */
function showInPlaceFor(model: Model): ShowInPlace {
  return (_row, target) => model.canEdit(target.id);
}

/** A page's tree as the editor draws and edits it: its paragraphs, with the
 *  blocks shown in place among them (composite.ts). */
export function composed(
  model: Model,
  page: NotePage,
  showInPlace = showInPlaceFor(model),
): Composite {
  const pages = pagesOf(model);
  return composeTree(pages, pages[page.id] ?? page, showInPlace);
}

/** What the editor did to a page's tree, written to the pages holding each
 *  node — the editor's own write (DocumentEditor `write`). */
export function writeTree(
  model: Model,
  page: NotePage,
  edit: EditorTransaction | null,
  options: { extra?: WorkspaceMutation[] } = {},
): EditorTransaction {
  if (!edit) refuse("bad_request", "That change cannot be made to those paragraphs.");
  const pages = pagesOf(model);
  const current = composed(model, page);
  const transaction = withoutEmptyPages(current.tree, edit, () => createId("block"));
  model.commit([
    ...(options.extra ?? []),
    ...routeTransaction(current, pages, transaction, {
      author: model.author.name,
      now: new Date().toISOString(),
      newId: () => createId("block"),
    }),
  ]);
  return transaction;
}

export function blockIn(tree: Composite["tree"], id: string): Block {
  const block = Object.hasOwn(tree.by_id, id) ? tree.by_id[id] : undefined;
  if (!block)
    refuse("not_found", `There is no paragraph ${id} in this page (or a block shown in it).`);
  return block;
}

export function blockIds(tree: Composite["tree"], ids: string[]): string[] {
  if (!ids.length || new Set(ids).size !== ids.length)
    refuse("bad_request", "block_ids lists distinct paragraphs, at least one.");
  ids.forEach((id) => blockIn(tree, id));
  return ids;
}

/* ── Paragraphs as agents write them ───────────────────────────────────── */

/** What createBlock and updateBlock both take: a paragraph's words and
 *  fields (schema.ts `paragraph`). */
export type ParagraphInput = Omit<
  CreateBlockInput,
  "page_id" | "before_id" | "after_id" | "parent_block_id"
>;

/** Rich words from `text` or `content`: links only to the web or a page,
 *  mentions only of pages this person has. */
function richContent(model: Model, input: ParagraphInput): InlineContent | undefined {
  if (input.text !== undefined && input.content !== undefined)
    refuse("bad_request", "Give text or content, not both.");
  if (input.text !== undefined) return inlineFromText(input.text);
  if (input.content === undefined) return undefined;
  for (const run of input.content) {
    if (run.mention && !normalizeMention(run.mention))
      refuse(
        "bad_request",
        "A mention is a page's (kind page, page_id) or a day's (kind date, date YYYY-MM-DD).",
      );
    if (run.marks?.link && !isKeptLink(run.marks.link))
      refuse("bad_request", "A link goes to an http(s) address or a page (#<page id>).");
    if (run.mention?.kind === "page") pageOf(model, run.mention.page_id, { trash: true });
  }
  return normalizeInlineContent(input.content);
}

/** The bytes of a file paragraph this person has, or of the first picture
 *  among a paragraph's words, to use again. */
export function fileOf(model: Model, blockId: string): StoredFile {
  for (const page of Object.values(pagesOf(model))) {
    const block = page.block_tree.by_id[blockId];
    const picture = block?.content.find((run) => run.mention?.kind === "image")?.mention;
    const file = block?.file ?? (picture?.kind === "image" ? picture.file : undefined);
    if (file) return structuredClone(file);
  }
  return refuse(
    "not_found",
    "source_file_block_id names no file paragraph, nor a paragraph holding a picture, in this person's Notes: new bytes are added in Notes itself.",
  );
}

/** A paragraph with what an agent asked of it, held to what the editor can
 *  make: a page row needs its page, media its bytes, a card its address. */
export function shaped(model: Model, input: ParagraphInput, original: Block): Block {
  if (original.kind === "page")
    refuse(
      "bad_request",
      "That is a sub-page shown in place: its name and icon are its page's (update_page), and it folds with expanded.",
    );
  if (original.kind === "group")
    refuse("bad_request", "That is a group: groupBlocks names it, and its paragraphs are its own.");
  const next: Block = { ...original };
  const rich = richContent(model, input);
  if (rich !== undefined) next.content = rich;
  for (const key of ["kind", "checked", "language", "icon"] as const) {
    if (input[key] !== undefined) Object.assign(next, { [key]: input[key] });
  }
  if (input.color === "") delete next.color;
  else if (input.color !== undefined) next.color = input.color;
  // A to-do has its tick, ticked or not; nothing else has one (editor-commands
  // `convertBlock`).
  if (next.kind === "todo") next.checked = next.checked ?? false;
  else delete next.checked;
  // A link to a page goes at the end of the words: alone, the line stands
  // for the page.
  if (input.target_page_id !== undefined) {
    next.content = [
      ...next.content,
      {
        text: MENTION_CHAR,
        mention: { kind: "page", page_id: pageOf(model, input.target_page_id).id },
      },
    ];
  }
  if (input.source_file_block_id !== undefined) {
    const file = fileOf(model, input.source_file_block_id);
    // A file paragraph's bytes are the paragraph; a picture stands at the
    // end of any other's words.
    if (next.kind === "file") next.file = file;
    else if (file.type.startsWith("image/"))
      next.content = [...next.content, { text: MENTION_CHAR, mention: { kind: "image", file } }];
    else
      refuse("bad_request", "That is a file, not a picture: it goes in a paragraph of kind file.");
  }
  if (next.kind === "file" && !next.file)
    refuse(
      "bad_request",
      "A file paragraph reuses the bytes of one already in Notes: source_file_block_id.",
    );
  // A card is its link, a YouTube video or a post on X, standing at the end
  // of the words as a picture does. What it shows is read by the first editor
  // who sees it (editor/cards.tsx), not here.
  if (input.embed_url !== undefined) {
    const embed = embedFromUrl(input.embed_url);
    if (!embed) refuse("bad_request", "embed_url is a YouTube video or a post on X.");
    const card = normalizeMention({ kind: "card", embed, width: input.width });
    if (card) next.content = [...next.content, { text: MENTION_CHAR, mention: card }];
  } else if (input.width !== undefined) {
    refuse("bad_request", "width sizes the card embed_url places.");
  }
  return next;
}

/* ── The operations ────────────────────────────────────────────────────── */

export function findPages(model: Model, input: FindPagesInput) {
  const pages = pagesOf(model);
  return {
    pages: quickFind(pages, input.query ?? "").map((hit) => ({
      ...summary(pages, hit.page),
      place: hit.crumb,
      ...(hit.excerpt ? { excerpt: hit.excerpt } : {}),
    })),
  };
}

export function exportMarkdown(model: Model, input: ExportMarkdownInput) {
  const page = pageOf(model, input.page_id, { trash: true });
  let drawn = page;
  if (input.version_id !== undefined) {
    const version = versionList(model.state.versions[page.id]).find(
      (candidate) => candidate.id === input.version_id,
    );
    if (!version)
      refuse(
        "not_found",
        `${describe(page)} keeps no version ${input.version_id}: list_versions lists the ones it keeps.`,
      );
    drawn = version.snapshot;
  }
  // Read, a page shows every block in it, as a reader sees it.
  const pages = pagesOf(model);
  const tree = composeTree(pages, drawn, () => true).tree;
  const losses: Array<MarkdownBlockLoss | { page_id: string; reason: "database" }> = [];
  if (drawn.kind === "database") losses.push({ page_id: drawn.id, reason: "database" });
  const markdown = blockTreeToMarkdown(
    tree,
    (id) => pages[id]?.title ?? "",
    (loss) => losses.push(loss),
  );
  return {
    page: summary(pagesOf(model), page),
    ...(input.version_id !== undefined ? { version_id: input.version_id } : {}),
    markdown,
    ...(losses.length ? { losses } : {}),
  };
}

export function createPage(model: Model, input: CreatePageInput) {
  const parent = input.parent_id === undefined ? null : writablePage(model, input.parent_id);
  const { kind } = input;
  if (input.view !== undefined && kind !== "database")
    refuse("bad_request", "view is a database's first view: give kind database.");
  if (input.expanded !== undefined && parent?.kind !== "document")
    refuse(
      "bad_request",
      "expanded shows a page in place in the page that holds it: give parent_id, a document.",
    );
  const { id, mutations } = newPageWrites(
    model.state,
    {
      kind,
      parentId: parent?.id ?? null,
      block: parent?.kind === "document",
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(kind === "database"
        ? {
            database: newDatabaseConfig(input.view ?? "table", createId("view"), () =>
              createId("property"),
            ),
          }
        : {}),
    },
    model.author,
  );
  model.commit(mutations);
  if (input.icon)
    model.commit(pagePatchWrites(model.state, id, { icon: input.icon }, model.author));
  const made = pagesOf(model)[id];
  if (input.text && made) {
    const first = orderedBlocks(made.block_tree)[0];
    if (first)
      model.commit(
        blockWrites(
          id,
          [{ action: "put", block: { ...first, content: inlineFromText(input.text) } }],
          model.author,
        ),
      );
  }
  if (input.expanded && parent) {
    const row = linesFor(pagesOf(model)[parent.id]?.block_tree, id)[0];
    if (row)
      model.commit(
        blockWrites(
          parent.id,
          [{ action: "put", block: withLineLink(row, (link) => ({ ...link, expanded: true })) }],
          model.author,
        ),
      );
  }
  return { page: summary(pagesOf(model), pagesOf(model)[id]!) };
}

export function createBlock(model: Model, input: CreateBlockInput) {
  const page = documentPage(model, input.page_id);
  const { tree } = composed(model, page);
  const anchors = [input.before_id, input.after_id, input.parent_block_id].filter(
    (value) => value !== undefined,
  );
  if (anchors.length > 1)
    refuse(
      "bad_request",
      "Give one of before_id, after_id or parent_block_id, or none for the end of the page.",
    );
  let parentId: string | null = null;
  let order: number;
  const anchorId = input.before_id ?? input.after_id;
  if (anchorId !== undefined) {
    const anchor = blockIn(tree, anchorId);
    parentId = anchor.parent_id;
    const siblings = orderedBlocks(tree, parentId);
    const at = siblings.findIndex((block) => block.id === anchor.id);
    const left = input.before_id !== undefined ? siblings[at - 1]?.order : anchor.order;
    const right = input.before_id !== undefined ? anchor.order : siblings[at + 1]?.order;
    order = ordersBetween(left, right, 1)[0]!;
  } else {
    if (input.parent_block_id !== undefined) parentId = blockIn(tree, input.parent_block_id).id;
    order = ordersBetween(orderedBlocks(tree, parentId).at(-1)?.order, undefined, 1)[0]!;
  }
  const id = createId("block");
  const block = shaped(
    model,
    input,
    blankBlock(id, input.kind ?? "text", { parent_id: parentId, order }),
  );
  writeTree(model, page, { mutations: [{ action: "put", block }] });
  return { page_id: page.id, block_id: id };
}

export function importMarkdown(
  model: Model,
  input: ImportMarkdownInput,
  options?: { preserveBlank?: boolean },
) {
  const page = documentPage(model, input.page_id);
  const { tree } = composed(model, page);
  const fragment = markdownToBlockTree(input.markdown, () => createId("block"));
  if (!Object.keys(fragment.by_id).length) refuse("bad_request", "markdown holds nothing to add.");
  writeTree(model, page, { mutations: appendFragment(tree, fragment, options) });
  return { page_id: page.id, block_ids: orderedBlocks(fragment).map((block) => block.id) };
}

/* ── Page lifecycle without a window (S2.3c1) ──────────────────────────── */

export interface UpdatePageInput {
  page_id?: string;
  title?: string;
  /** "" clears the icon. */
  icon?: string;
  /** null clears the cover. */
  cover?: NotePage["cover"] | null;
  /** null clears the page font (the reader's own). */
  font?: NotePage["font"] | null;
  /** null clears full width. */
  full_width?: boolean | null;
  /** null clears the layout (the list default). */
  layout?: NotePage["layout"] | null;
  /** Adds or drops the page in this person's favorites. */
  favorite?: boolean;
}

/** A page's own fields — name, icon, cover, font, width, layout — and its
 *  place among this person's favorites. Structure is movePage's. */
export function updatePage(model: Model, input: UpdatePageInput) {
  const page = writablePage(model, input.page_id);
  const patch: PagePatch = {};
  if (input.title !== undefined) patch.title = input.title;
  if (input.icon !== undefined) patch.icon = input.icon;
  if (input.cover !== undefined) patch.cover = input.cover ?? undefined;
  if (input.font !== undefined) patch.font = input.font ?? undefined;
  if (input.full_width !== undefined)
    patch.full_width = input.full_width === null ? undefined : input.full_width;
  if (input.layout !== undefined) patch.layout = input.layout ?? undefined;
  const mutations = pagePatchWrites(model.state, page.id, patch, model.author);
  if (input.favorite !== undefined) {
    const favorites = model.state.preferences.favorites;
    if (input.favorite !== favorites.includes(page.id)) {
      mutations.push({
        type: "set",
        path: ["preferences", "favorites"],
        value: input.favorite ? [...favorites, page.id] : favorites.filter((id) => id !== page.id),
      });
    }
  }
  if (!mutations.length)
    refuse("bad_request", `${describe(page)} is already as given: nothing to update.`);
  model.commit(mutations);
  return { page: summary(pagesOf(model), pagesOf(model)[page.id]!) };
}

/** A page under another page, or at the top level with parent_id null —
 *  never under itself or its own descendant, which would cut the branch
 *  off. `row_order` is its place among its new siblings. */
export function movePage(
  model: Model,
  input: { page_id?: string; parent_id: string | null; row_order?: number },
) {
  const page = writablePage(model, input.page_id);
  const pages = pagesOf(model);
  if (input.parent_id === page.id)
    refuse("bad_request", `${describe(page)} cannot be its own parent.`);
  if (input.parent_id !== null) {
    const parent = writablePage(model, input.parent_id);
    if (parent.kind === "database")
      refuse(
        "bad_request",
        `${describe(parent)} is a database: its rows are made in it, not moved in.`,
      );
    if (pageAncestry(pages, parent.id).some((ancestor) => ancestor.id === page.id))
      refuse(
        "bad_request",
        `${describe(page)} cannot move inside ${describe(parent)}: that page is under it.`,
      );
  }
  const roots = model.state.roots;
  const mutations: WorkspaceMutation[] = pagePatchWrites(
    model.state,
    page.id,
    {
      parent_id: input.parent_id,
      ...(input.row_order === undefined ? {} : { row_order: input.row_order }),
    },
    model.author,
  );
  if (input.parent_id === null && !roots.includes(page.id))
    mutations.push({ type: "set", path: ["roots"], value: [...roots, page.id] });
  if (input.parent_id !== null && roots.includes(page.id))
    mutations.push({
      type: "set",
      path: ["roots"],
      value: roots.filter((id) => id !== page.id),
    });
  if (!mutations.length)
    refuse("bad_request", `${describe(page)} already stands where given: nothing to move.`);
  model.commit(mutations);
  return { page: summary(pagesOf(model), pagesOf(model)[page.id]!) };
}

/** A page to the trash — the links to it stay, and read as in the trash. */
export function archivePage(model: Model, input: { page_id?: string }) {
  const page = writablePage(model, input.page_id);
  const mutations = pagePatchWrites(
    model.state,
    page.id,
    { archived: true, archived_at: new Date().toISOString() },
    model.author,
  );
  if (!mutations.length) refuse("bad_request", `${describe(page)} is already in the trash.`);
  model.commit(mutations);
  return { page: summary(pagesOf(model), pagesOf(model)[page.id]!) };
}

/** A page back from the trash, where it stood before. */
export function restorePage(model: Model, input: { page_id?: string }) {
  const page = writablePage(model, input.page_id, { trash: true });
  const mutations = pagePatchWrites(
    model.state,
    page.id,
    { archived: undefined, archived_at: undefined },
    model.author,
  );
  if (!mutations.length) refuse("bad_request", `${describe(page)} is not in the trash.`);
  model.commit(mutations);
  return { page: summary(pagesOf(model), pagesOf(model)[page.id]!) };
}

/** A page and its history gone for good — the links to it dangle. */
export function deletePage(model: Model, input: { page_id?: string }) {
  const page = writablePage(model, input.page_id, { trash: true });
  const roots = model.state.roots;
  model.commit([
    { type: "delete", path: ["pages", page.id] },
    { type: "delete", path: ["versions", page.id] },
    ...(roots.includes(page.id)
      ? [
          {
            type: "set" as const,
            path: ["roots"],
            value: roots.filter((id) => id !== page.id),
          },
        ]
      : []),
  ]);
  return { page_id: page.id };
}

/** A page among this person's favorites, or off that list. */
export function setFavorite(model: Model, input: { page_id?: string; favorite: boolean }) {
  const page = pageOf(model, input.page_id, { trash: true });
  const favorites = model.state.preferences.favorites;
  if (input.favorite !== favorites.includes(page.id)) {
    model.commit([
      {
        type: "set",
        path: ["preferences", "favorites"],
        value: input.favorite ? [...favorites, page.id] : favorites.filter((id) => id !== page.id),
      },
    ]);
  }
  return { page_id: page.id, favorite: input.favorite };
}

/* ── Paragraphs edited where they stand (S2.3c2) ──────────────────────── */

export interface BlockPatchInput extends ParagraphInput {
  block_id: string;
  /** Rewrites the paragraph from one block of Markdown (a heading stays a
   *  heading, a to-do keeps its tick). Give text or markdown, not both. */
  markdown?: string;
}

/** Paragraphs rewritten in place, each keeping its id and its place — the
 *  block_ids given, in order. A sub-page shown in place is its page's
 *  (updatePage), not a paragraph to patch. */
export function updateBlocks(
  model: Model,
  input: { page_id?: string; blocks: ReadonlyArray<BlockPatchInput> },
) {
  const page = documentPage(model, input.page_id);
  const { tree } = composed(model, page);
  if (
    !input.blocks.length ||
    new Set(input.blocks.map(({ block_id }) => block_id)).size !== input.blocks.length
  )
    refuse("bad_request", "blocks names distinct paragraphs, at least one.");
  const mutations: BlockMutation[] = input.blocks.map(({ block_id, markdown, ...patch }) => {
    const original = blockIn(tree, block_id);
    if (markdown !== undefined) {
      const fragment = markdownToBlockTree(markdown, () => createId("block"));
      const roots = orderedBlocks(fragment);
      if (roots.length !== 1 || Object.keys(fragment.by_id).length !== 1)
        refuse("bad_request", "markdown rewriting a paragraph holds exactly one block.");
      const source = roots[0]!;
      const rewritten = shaped(
        model,
        { ...patch, kind: patch.kind ?? (source.kind as NonNullable<ParagraphInput["kind"]>) },
        original,
      );
      rewritten.content = source.content;
      return { action: "put" as const, block: rewritten };
    }
    return { action: "put" as const, block: shaped(model, patch, original) };
  });
  writeTree(model, page, { mutations });
  return { page_id: page.id, block_ids: input.blocks.map(({ block_id }) => block_id) };
}

/** Paragraphs out, with everything nested in them — the page keeps at
 *  least one empty paragraph to write in. */
export function deleteBlocks(
  model: Model,
  input: { page_id?: string; block_ids: ReadonlyArray<string> },
) {
  const page = documentPage(model, input.page_id);
  const { tree } = composed(model, page);
  const ids = blockIds(tree, [...input.block_ids]);
  if (ids.some((id) => tree.by_id[id]?.kind === "page"))
    refuse(
      "bad_request",
      "A sub-page shown in place is managed as a page (page ops), not deleted as a paragraph.",
    );
  const transaction = deleteEditorBlocks(tree, ids, createId("block"));
  writeTree(model, page, transaction);
  return { page_id: page.id, block_ids: ids };
}

/** Paragraphs moved together, in order — into a paragraph as its last
 *  children (parent_block_id), or above or below another paragraph —
 *  never inside themselves. */
export function moveBlocks(
  model: Model,
  input: {
    page_id?: string;
    block_ids: ReadonlyArray<string>;
    parent_block_id?: string;
    before_id?: string;
    after_id?: string;
  },
) {
  const page = documentPage(model, input.page_id);
  const { tree } = composed(model, page);
  const ids = blockIds(tree, [...input.block_ids]);
  const anchors = [input.parent_block_id, input.before_id, input.after_id].filter(
    (value) => value !== undefined,
  );
  if (anchors.length !== 1)
    refuse("bad_request", "Give exactly one of parent_block_id, before_id or after_id.");
  const target =
    input.parent_block_id !== undefined
      ? { id: input.parent_block_id, edge: "inside" as const }
      : input.before_id !== undefined
        ? { id: input.before_id, edge: "above" as const }
        : { id: input.after_id!, edge: "below" as const };
  const anchor = blockIn(tree, target.id);
  if (ids.some((id) => tree.by_id[id]?.kind === "page"))
    refuse(
      "bad_request",
      "A sub-page shown in place is managed as a page (movePage), not moved as a paragraph.",
    );
  if (anchor.kind === "page" && target.edge === "inside")
    refuse(
      "bad_request",
      "A sub-page shown in place holds its own paragraphs (page ops), not ones moved in here.",
    );
  const transaction = moveEditorBlocks(tree, ids, target);
  writeTree(model, page, transaction);
  return { page_id: page.id, block_ids: ids };
}
