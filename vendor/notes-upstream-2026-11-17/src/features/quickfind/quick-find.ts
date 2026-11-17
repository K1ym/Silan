import { blocksInOrder, pageName } from "../../core/block-tree";
import { inlinePlainText, inlineReadableText } from "../../core/inline-content";
import { pageAncestry } from "../../core/page-tree";
import { tableCells, tableGrid } from "../../core/simple-table";
import type { NotePage } from "../../core/types";
import type { Found } from "../../platform/workspace-document";
import { readableDescriber } from "../editor/mentions";

export interface Hit {
  page: NotePage;
  crumb: string;
  excerpt?: string;
}

/** What ⌘K finds for `query`: names that start with it, then names that
 *  hold it, then pages a line of which holds it (that line, shortened) — of
 *  those the window holds, and those Terminus found by the query's words
 *  (`found`) — at most 12, each with the pages above it. Without words, the
 *  eight pages changed last. Pages in the trash are never found. The
 *  window's agents find pages with it too (`findPages`). */
export function quickFind(allPages: Record<string, NotePage>, query: string, found: readonly Found[] = []): Hit[] {
  const normalized = query.trim().toLowerCase();
  const pages = Object.values(allPages).filter((page) => !page.archived);
  const describe = (page: NotePage): string => pageAncestry(allPages, page.id)
    .slice(0, -1)
    .map((item) => pageName(item))
    .join(" / ");

  if (!normalized) {
    return pages
      .toSorted((left, right) => right.updated_at.localeCompare(left.updated_at))
      .slice(0, 8)
      .map((page) => ({ page, crumb: describe(page) }));
  }

  const scored: Array<{ hit: Hit; rank: number }> = [];
  // A mention is found — and shown — by the title it reads as.
  const readable = readableDescriber((pageId) => {
    const target = allPages[pageId];
    return target ? pageName(target) : "";
  });
  for (const page of pages) {
    // A page is found by its name — or, unnamed, its first line.
    const title = pageName(page).toLowerCase();
    if (title.startsWith(normalized)) {
      scored.push({ hit: { page, crumb: describe(page) }, rank: 0 });
      continue;
    }
    if (title.includes(normalized)) {
      scored.push({ hit: { page, crumb: describe(page) }, rank: 1 });
      continue;
    }
    // Every line, a group's and a list's nested ones too.
    const match = [...blocksInOrder(page.block_tree)]
      // A table's words are its cells'; a group's, its name.
      .map((block) => (block.kind === "table"
        ? tableCells(tableGrid(block.table)).flat().map(inlinePlainText).filter(Boolean).join(" · ")
        : block.kind === "group" ? block.name ?? ""
        : inlineReadableText(block.content, readable)))
      .find((text) => text.toLowerCase().includes(normalized));
    if (match) {
      scored.push({ hit: { page, crumb: describe(page), excerpt: match.slice(0, 90) }, rank: 2 });
    }
  }
  const scoredIds = new Set(scored.map((entry) => entry.hit.page.id));
  for (const { pageId, excerpt } of found) {
    const page = allPages[pageId];
    if (!page || page.archived || scoredIds.has(pageId)) continue;
    scored.push({ hit: { page, crumb: describe(page), ...(excerpt ? { excerpt: excerpt.slice(0, 90) } : {}) }, rank: 2 });
  }
  return scored.toSorted((left, right) => left.rank - right.rank).slice(0, 12).map((entry) => entry.hit);
}
