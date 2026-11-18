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
import { inTrash } from "../core/page-tree.ts";
import type {
  Block,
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
  ordersBetween,
  withoutEmptyPages,
  type EditorTransaction,
} from "../features/editor/editor-commands.ts";
import { quickFind } from "../features/quickfind/quick-find.ts";
import { blockWrites, newPageWrites, pagePatchWrites, type Author } from "./actions.ts";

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
  if (!pageId)
    refuse(
      "not_found",
      "No page is open in the window: name one with page_id (find_pages finds it).",
    );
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

export function importMarkdown(model: Model, input: ImportMarkdownInput) {
  const page = documentPage(model, input.page_id);
  const { tree } = composed(model, page);
  const fragment = markdownToBlockTree(input.markdown, () => createId("block"));
  if (!Object.keys(fragment.by_id).length) refuse("bad_request", "markdown holds nothing to add.");
  writeTree(model, page, { mutations: appendFragment(tree, fragment) });
  return { page_id: page.id, block_ids: orderedBlocks(fragment).map((block) => block.id) };
}
