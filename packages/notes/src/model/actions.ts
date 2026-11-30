// @effect-diagnostics globalDate:off -- Notes uses synchronous JavaScript calendar and timestamp operations.
import { linkIntoParent } from "../app/page-rows.ts";
import { newPage, pageLine } from "../core/block-tree.ts";
import { createId } from "../core/ids.ts";
import { renamedTitle } from "../core/title.ts";
import type {
  BlockMutation,
  DatabaseConfig,
  NotePage,
  PageVersion,
  WorkspaceMutation,
  WorkspaceState,
} from "../core/types.ts";
import { newDatabaseConfig } from "../features/database/database-model.ts";

/* What the workspace's actions write, as mutations of the workspace: the
   window's provider commits them (app/workspace-context.tsx), and so does
   Notes' server (src/server), on the records a call reads. Nothing here
   reads a window or a session: who writes, and when, is handed in. */

/** A page's own fields a change may set. */
type EditablePage = Omit<
  NotePage,
  "id" | "block_tree" | "created_at" | "created_by" | "updated_at" | "updated_by" | "title_content"
> & { title_content?: NotePage["title_content"] };

export type PagePatch = { [K in keyof EditablePage]?: EditablePage[K] | undefined };

/** Who makes a change: the name pages are stamped with, and a version's
 *  author. */
export interface Author {
  id: string;
  name: string;
  now?: string;
}

export interface NewPage {
  kind: NotePage["kind"];
  parentId: string | null;
  title?: string;
  database?: DatabaseConfig;
  /** A line linking to it goes last in its parent's body. */
  block?: boolean;
}

/** A page made empty, in its parent or at the top level. */
export function newPageWrites(
  state: WorkspaceState,
  page: NewPage,
  author: Author,
): { id: string; mutations: WorkspaceMutation[] } {
  const id = createId(page.kind === "database" ? "database" : "page");
  const blank: NotePage = {
    ...newPage(
      id,
      page.kind,
      page.parentId,
      { now: author.now ?? new Date().toISOString(), author: author.name },
      createId("block"),
    ),
    // A database starts as Notion's blank one: a table, and every row's name.
    ...(page.kind === "database"
      ? { database: newDatabaseConfig("table", createId("view"), () => createId("property")) }
      : {}),
  };
  const named = page.title ? { ...blank, title: page.title } : blank;
  const made =
    page.kind === "database" && page.database ? { ...named, database: page.database } : named;
  const mutations: WorkspaceMutation[] = [{ type: "set", path: ["pages", id], value: made }];
  if (!page.parentId) mutations.push({ type: "set", path: ["roots"], value: [...state.roots, id] });
  if (page.block)
    mutations.push(
      ...linkIntoParent(
        page.parentId ? state.pages[page.parentId] : null,
        pageLine(createId("block"), id),
      ),
    );
  return { id, mutations };
}

/** A page's fields changed, and its "last edited" stamped. A name renamed
 *  as plain words keeps its links on the words the rename did not touch. */
export function pagePatchWrites(
  state: WorkspaceState,
  pageId: string,
  patch: PagePatch,
  author: Author,
): WorkspaceMutation[] {
  const current = state.pages[pageId];
  if (!current) return [];
  const fields: PagePatch =
    patch.title !== undefined && !("title_content" in patch)
      ? { ...patch, ...renamedTitle(current, patch.title) }
      : patch;
  const mutations: WorkspaceMutation[] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (JSON.stringify(current[key as keyof NotePage]) === JSON.stringify(value)) continue;
    if (value === undefined) mutations.push({ type: "delete", path: ["pages", pageId, key] });
    else mutations.push({ type: "set", path: ["pages", pageId, key], value });
  }
  if (!mutations.length) return [];
  return [...mutations, ...stampWrites(pageId, author)];
}

/** Paragraphs of a page put or deleted, and the page stamped. */
export function blockWrites(
  pageId: string,
  mutations: BlockMutation[],
  author: Author,
): WorkspaceMutation[] {
  if (!mutations.length) return [];
  return [
    ...mutations.map((mutation): WorkspaceMutation =>
      mutation.action === "put"
        ? {
            type: "set",
            path: ["pages", pageId, "block_tree", "by_id", mutation.block.id],
            value: mutation.block,
          }
        : { type: "delete", path: ["pages", pageId, "block_tree", "by_id", mutation.blockId] },
    ),
    ...stampWrites(pageId, author),
  ];
}

function stampWrites(pageId: string, author: Author): WorkspaceMutation[] {
  return [
    {
      type: "set",
      path: ["pages", pageId, "updated_at"],
      value: author.now ?? new Date().toISOString(),
    },
    { type: "set", path: ["pages", pageId, "updated_by"], value: author.name },
  ];
}

/** A checkpoint of a page as it is now, for its history. */
export function pageVersion(
  page: NotePage,
  author: Author,
  summary: string,
  restored = false,
): PageVersion {
  return {
    ...(restored ? { restored } : {}),
    id: createId("version"),
    page_id: page.id,
    author_id: author.id,
    author_name: author.name,
    summary,
    created_at: author.now ?? new Date().toISOString(),
    snapshot: structuredClone(page),
  };
}
