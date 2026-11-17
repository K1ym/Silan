import type { PublishedFile, PublishedSelection } from "@terminus-ai/sdk";
import { pageName } from "./block-tree";
import { pageTitleContent } from "./title";
import type { InlineContent, NotePage, StoredFile } from "./types";

/* What a page's publication covers (spec/notes-publish): the page's own
   record, its paragraphs — every record of `blocks` whose `page` is it —
   and the files they show; and each database the page holds, published
   with it: its record, its rows (every page whose parent it is, so a row
   added later is there at once), the rows' paragraphs and their pictures.
   Sub-pages and the pages it links to are records of their own, published
   only once published themselves: the publication keeps their names. */

/** The bucket a shared page's files live in (platform/client.ts). */
const SHARED_FILES_BUCKET = "page_files";

/** The most values a selection's `in` takes, and the most selections a
 *  publication makes (Terminus's bounds): the rows past what the rest
 *  leave room for are carried without their pages. */
const IN_MOST = 32;
const SELECTIONS_MOST = 32;

/** A page the publication links to or holds and does not carry, as it
 *  reads there: its name and icon, and whether it is a database. */
export type PublishedName = NonNullable<NonNullable<NotePage["publication"]>["names"]>[number];

/** The databases `page` holds, published with it, and their rows: none in
 *  the trash. */
export function heldBy(page: NotePage, pages: Record<string, NotePage>): { databases: NotePage[]; rows: NotePage[] } {
  const all = Object.values(pages).filter((item) => !item.archived);
  const databases = all.filter((item) => item.parent_id === page.id && item.kind === "database");
  const ids = new Set(databases.map((database) => database.id));
  const rows = all.filter((item) => item.parent_id !== undefined && item.parent_id !== null && ids.has(item.parent_id));
  return { databases, rows };
}

const sortedIds = (items: readonly NotePage[]) => items.map((item) => item.id).toSorted();

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
}

/** What Terminus is asked to cover for `page`, and what the page keeps of
 *  it: the databases and rows it carries (`covers`) and the names of the
 *  pages it links to or holds and does not carry. */
export function grantOf(page: NotePage, pages: Record<string, NotePage>) {
  const { databases, rows } = heldBy(page, pages);
  const databaseIds = sortedIds(databases);
  const rowSelections = chunks(databaseIds, IN_MOST).map((ids) => ({ collection: "pages", where: { parent_id: { in: ids } } }));
  // Each row's paragraphs, as many rows as the selections left allow.
  const room = SELECTIONS_MOST - 1 - rowSelections.length;
  const rowIds = sortedIds(rows).slice(0, room * IN_MOST);
  const where: PublishedSelection[] = [
    { collection: "blocks", where: { page: page.id } },
    ...rowSelections,
    ...chunks(rowIds, IN_MOST).map((ids) => ({ collection: "blocks", where: { page: { in: ids } } })),
  ];
  return {
    records: [page.id, ...databaseIds].map((id) => ({ collection: "pages", id })),
    where,
    files: filesOf([page, ...databases, ...rows]),
    covers: [...databaseIds, ...rowIds],
    names: namesOf([page, ...rows], new Set([page.id, ...databaseIds, ...sortedIds(rows)]), pages),
  };
}

/** A stored file as a publication names it: the member's own, or the
 *  shared bucket's of its space. */
function published(file: StoredFile): PublishedFile {
  return file.space ? { path: file.path, bucket: SHARED_FILES_BUCKET } : { path: file.path };
}

/** Every file the pages show — a cover, a file paragraph's, a picture among
 *  words, a row's pictures, with the smaller copy drawn of each — once
 *  each, in order. */
export function filesOf(pages: readonly NotePage[]): PublishedFile[] {
  const seen = new Map<string, PublishedFile>();
  const add = (file: StoredFile | undefined | null) => {
    if (!file) return;
    for (const path of [file.path, file.preview].filter((path): path is string => Boolean(path))) {
      const entry = published({ ...file, path });
      seen.set(`${entry.bucket ?? ""}\n${entry.path}`, entry);
    }
  };
  for (const page of pages) {
    add(page.cover_image);
    for (const pictures of Object.values(page.property_files ?? {})) pictures.forEach(add);
    for (const block of Object.values(page.block_tree.by_id)) {
      add(block.file);
      for (const run of block.content) {
        if (run.mention?.kind === "image") add(run.mention.file);
      }
    }
  }
  return [...seen.values()].sort((left, right) => `${left.bucket ?? ""}\n${left.path}`.localeCompare(`${right.bucket ?? ""}\n${right.path}`));
}

/** The pages `from` link to — in their words or their names — that are
 *  not `carried`, each by its name and icon as the member reads it now. */
function namesOf(from: readonly NotePage[], carried: ReadonlySet<string>, pages: Record<string, NotePage>): PublishedName[] {
  const linked = new Set<string>();
  const scan = (content: InlineContent) => {
    for (const run of content) if (run.mention?.kind === "page" && !carried.has(run.mention.page_id)) linked.add(run.mention.page_id);
  };
  for (const page of from) {
    scan(pageTitleContent(page));
    for (const block of Object.values(page.block_tree.by_id)) scan(block.content);
  }
  return [...linked].toSorted().flatMap((id) => {
    const page = pages[id];
    if (!page || page.archived) return [];
    return [{ id, name: pageName(page), ...(page.icon ? { icon: page.icon } : {}), ...(page.kind === "database" ? { database: true } : {}) }];
  });
}

/** The name a publication keeps for a page it does not carry, if one of
 *  the pages read keeps it. */
export function publishedName(pages: Record<string, NotePage>, pageId: string): PublishedName | undefined {
  for (const page of Object.values(pages)) {
    const named = page.publication?.names?.find((name) => name.id === pageId);
    if (named) return named;
  }
  return undefined;
}

/** Whether two lists of files name the same ones. */
export function sameFiles(left: readonly PublishedFile[], right: readonly PublishedFile[]): boolean {
  return left.length === right.length && left.every((file, index) => file.path === right[index].path && (file.bucket ?? "") === (right[index].bucket ?? ""));
}
