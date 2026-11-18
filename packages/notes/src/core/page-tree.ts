import { inlinePlainText } from "./inline-content.ts";
import { derivedFromPages } from "./page-changes.ts";
import type { BlockTree, NotePage, WorkspaceState } from "./types.ts";

/** A page and the pages above it, from the top level down to it. Cycle-safe:
 *  a page whose parents loop (a damaged record) ends the walk up, as does a
 *  parent that is not here. */
export function pageAncestry(
  pages: Record<string, NotePage>,
  pageId: string | null | undefined,
): NotePage[] {
  const trail: NotePage[] = [];
  const seen = new Set<string>();
  let page: NotePage | undefined = pageId ? pages[pageId] : undefined;
  // Fields written to a page that is not here make no page.
  while (page?.id && !seen.has(page.id)) {
    seen.add(page.id);
    trail.unshift(page);
    page = page.parent_id ? pages[page.parent_id] : undefined;
  }
  return trail;
}

/** Whether a page is a database's row: a page its database holds. */
export function isRow(pages: Record<string, NotePage>, page: NotePage | undefined): boolean {
  return Boolean(page?.parent_id && pages[page.parent_id]?.kind === "database");
}

/** Whether a page's body holds anything: words, or a paragraph of another
 *  kind than words. Read once per body: a write makes a new one. */
const holding = new WeakMap<BlockTree, boolean>();
export function bodyHolds(tree: BlockTree): boolean {
  let holds = holding.get(tree);
  if (holds === undefined) {
    holds = Object.values(tree.by_id).some(
      (block) => block.kind !== "text" || Boolean(inlinePlainText(block.content)),
    );
    holding.set(tree, holds);
  }
  return holds;
}

/** The pages that hold a page not in the trash, kept per state of the
 *  workspace — the last one while no page moves or goes to the trash. */
export const pageHolders = derivedFromPages(
  (pages): ReadonlySet<string> => {
    const holders = new Set<string>();
    for (const page of Object.values(pages))
      if (page?.parent_id && !page.archived) holders.add(page.parent_id);
    return holders;
  },
  (holders, before, after, changed) =>
    changed.every(
      (id) =>
        before[id]?.parent_id === after[id]?.parent_id &&
        Boolean(before[id]?.archived) === Boolean(after[id]?.archived),
    )
      ? holders
      : null,
);

/** A row appears in the page list only while it has a body, children, an icon or a cover. */
export function isBareRow(pages: Record<string, NotePage>, page: NotePage | undefined): boolean {
  if (!page || !isRow(pages, page) || page.icon || page.cover || page.cover_image) return false;
  // A row whose paragraphs are not read holds what its record says it does.
  return (
    !pageHolders(pages).has(page.id) &&
    !(page.body_unread ? page.listed : bodyHolds(page.block_tree))
  );
}

/** Every database row that is its values alone (`isBareRow`), kept per
 *  state of the workspace — the last one while no row comes, goes or
 *  changes whether it is. */
export const bareRows = derivedFromPages(
  (pages): ReadonlySet<string> => {
    const out = new Set<string>();
    for (const page of Object.values(pages)) {
      if (page?.id && isBareRow(pages, page)) out.add(page.id);
    }
    return out;
  },
  (out, before, after, changed) =>
    pageHolders(before) === pageHolders(after) &&
    changed.every(
      (id) =>
        before[id]?.kind === after[id]?.kind &&
        isBareRow(before, before[id]) === isBareRow(after, after[id]),
    )
      ? out
      : null,
);

/** Every page under a page, nearest first — from one pass over the pages. */
export function descendantPageIds(pages: Record<string, NotePage>, rootId: string): string[] {
  const children = new Map<string, string[]>();
  for (const page of Object.values(pages)) {
    if (!page.parent_id) continue;
    const siblings = children.get(page.parent_id);
    if (siblings) siblings.push(page.id);
    else children.set(page.parent_id, [page.id]);
  }
  const ids: string[] = [];
  const seen = new Set<string>([rootId]);
  for (let queue = [rootId]; queue.length;) {
    const next: string[] = [];
    for (const id of queue) {
      for (const child of children.get(id) ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        ids.push(child);
        next.push(child);
      }
    }
    queue = next;
  }
  return ids;
}

/** The space a page lives in: its own share space, or its nearest shared
 *  ancestor's. None for a private page. */
export function spaceOfPage(
  pages: Record<string, NotePage>,
  pageId: string | null | undefined,
): string | undefined {
  return pageAncestry(pages, pageId).findLast((page) => page.share_space_id)?.share_space_id;
}

/** A missing ancestor leaves the page unhomed unless a shared page on the path establishes a visible root. */
export function isHomed(pages: Record<string, NotePage>, pageId: string): boolean {
  const trail = pageAncestry(pages, pageId);
  return trail.length > 0 && (!trail[0]?.parent_id || trail.some((page) => page.share_space_id));
}

/** The workspace without the pages that have no home in it (`isHomed`) —
 *  the same workspace when every page has one. */
export function withoutUnhomed(state: WorkspaceState): WorkspaceState {
  const lost = Object.keys(state.pages).filter((id) => !isHomed(state.pages, id));
  if (!lost.length) return state;
  const pages = { ...state.pages };
  for (const id of lost) delete pages[id];
  return { ...state, pages };
}

/** Drag and move commands share these rules. Leaving a shared tree removes the page for its other members. */
export function canMovePage(
  pages: Record<string, NotePage>,
  spaces: Record<string, { role?: string }>,
  pageId: string,
  targetId?: string | null,
): boolean {
  const editable = (id: string) => {
    const spaceId = spaceOfPage(pages, id);
    return !spaceId || spaces[spaceId]?.role !== "viewer";
  };
  const page = pages[pageId];
  if (!page || page.archived || page.share_space_id || !editable(pageId)) return false;
  if (targetId === undefined) return true;
  if ((page.parent_id ?? null) === targetId) return false;
  if (targetId) {
    const target = pages[targetId];
    if (!target || target.kind === "database" || !editable(targetId)) return false;
    // Never under its own descendant, which would cut the whole branch off.
    if (
      pageAncestry(pages, targetId).some((page) => page.id === pageId) ||
      inTrash(pages, targetId)
    )
      return false;
  }
  const from = spaceOfPage(pages, pageId);
  if (from && from !== (targetId ? spaceOfPage(pages, targetId) : undefined)) {
    const role = spaces[from]?.role;
    return role === "owner" || role === "admin";
  }
  return true;
}

/** Whether a member may move a page to the trash: anything they can edit,
 *  but a page shared into a space only with Full access — it is gone for
 *  everyone it is shared with. One rule for the window and for agents. */
export function canTrashPage(
  pages: Record<string, NotePage>,
  spaces: Record<string, { role?: string }>,
  pageId: string,
): boolean {
  const page = pages[pageId];
  if (!page || page.archived) return false;
  const spaceId = spaceOfPage(pages, pageId);
  const role = spaceId ? spaces[spaceId]?.role : "owner";
  if (role === "viewer") return false;
  return !page.share_space_id || role === "owner" || role === "admin";
}

/** Whether a page is in the trash, itself or with a parent. */
export function inTrash(pages: Record<string, NotePage>, pageId: string): boolean {
  return pageAncestry(pages, pageId).some((page) => page.archived);
}
