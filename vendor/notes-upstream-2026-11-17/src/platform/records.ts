import type { RichText } from "@terminus-ai/sdk";
import { createBlock, normalizeBlockTree, normalizePage, pageFirstLine, pagePreview } from "../core/block-tree";
import { inlineFromText, inlinePlainText } from "../core/inline-content";
import { isBareRow, isRow, spaceOfPage, withoutUnhomed } from "../core/page-tree";
import { contentOfRuns, storedRuns } from "../core/stored-runs";
import { pageTitleContent, titleHasLinks, titleRuns } from "../core/title";
import { applyMutations, emptyWorkspace, isWorkspaceMutation, readPreferences } from "../core/workspace-state";
import type { Block, BlockRecord, HistoryPart, InlineContent, NotePage, PageRecord, PageVersion, SettingsRecord, SimpleTable, WorkspaceMutation, WorkspacePreferences, WorkspaceState } from "../core/types";
import { historyParts, versionOfParts } from "./history-record";
import { blockRecordId, parseBlockRecordId, parseHistoryId } from "./record-ids";

/* What Notes keeps, as records — and the workspace they make.

   Every field of a record is a top-level field, written by a patch of the
   fields that changed (`writeFor`), so two people changing different fields
   of one page or paragraph both keep their change and the later of two
   changes to one field wins it. A paragraph's words (`content`) and a page's
   name (`title_content`) are rich text: Terminus merges their runs character
   by character from the value each write started from (`base`).

   - `pages/<page id>`: a page, without its paragraphs.
   - `blocks/<n>_<page id>_<block id>`: one paragraph of a page (`page`).
   - `versions/<n>_<page id>_<version id>[.part.<k>]`: a part of a page's
     checkpoint (history-record.ts).
   - `workspace_settings/preferences` and `workspace_settings/roots`: the
     member's own.

   A member's own records are one plane, the collections' personal scope;
   each space whose pages they read is another, the same collections' scope
   in that space, holding the shared page trees that live there. */

export const COLLECTIONS = ["pages", "blocks", "versions", "workspace_settings"] as const;
export type NotesCollection = typeof COLLECTIONS[number];

/** What a space's plane holds: its page trees. Settings are the member's own. */
export const SPACE_COLLECTIONS = ["pages", "blocks", "versions"] as const satisfies readonly NotesCollection[];

/** The member's own plane; any other is a space's id. */
export const PERSONAL = "personal";

/** Each collection's records, as schema.ts declares them. */
interface NotesRecords {
  pages: PageRecord;
  blocks: BlockRecord;
  versions: HistoryPart;
  workspace_settings: SettingsRecord;
}

/** A record of Notes', as schema.ts declares its collection's. */
export type RecordValue = NotesRecords[NotesCollection];

/** A JSON Merge Patch of a record: its fields that changed, null for one
 *  that went. */
export type RecordPatch = Record<string, unknown>;

/** A record of Notes': its collection and its id. */
export interface RecordRef {
  collection: NotesCollection;
  id: string;
}

export const refKey = (ref: RecordRef) => `${ref.collection}/${ref.id}`;

/** What one plane holds: each collection's records by id. */
export type PlaneRecords = Readonly<Record<NotesCollection, ReadonlyMap<string, RecordValue>>>;

/** Which records of a plane changed: each collection's ids, or "all" where
 *  it was read afresh — or the whole plane. */
export type PlaneChanges = "all" | Partial<Record<NotesCollection, ReadonlySet<string> | "all">>;

export const emptyPlane = (): PlaneRecords => ({
  pages: new Map(), blocks: new Map(), versions: new Map(), workspace_settings: new Map(),
});

/** One write of a record: made whole, changed field by field, or deleted.
 *  A patch's rich-text fields merge from the runs the window showed, or from
 *  `base` when it says otherwise. */
export type RecordWrite =
  | { action: "put"; collection: NotesCollection; id: string; value: RecordValue }
  | { action: "patch"; collection: NotesCollection; id: string; patch: RecordPatch; base?: Record<string, RichText> }
  | { action: "delete"; collection: NotesCollection; id: string };

/** The page a record belongs to; none for the member's settings. */
export function pageOfRef(ref: RecordRef): string | undefined {
  if (ref.collection === "pages") return ref.id;
  if (ref.collection === "blocks") return parseBlockRecordId(ref.id)?.pageId;
  if (ref.collection === "versions") return parseHistoryId(ref.id)?.pageId;
  return undefined;
}

/* ── From the workspace to records ───────────────────────────────────── */

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A record's fields: nothing unset, and nothing null — a patch says null
 *  to remove a field, so a field is either there or not. */
function fields<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== null)) as T;
}

function storedTable(table: SimpleTable): NonNullable<BlockRecord["table"]> {
  return {
    ...table,
    rows: Object.fromEntries(Object.entries(table.rows ?? {}).map(([id, row]) => [id, {
      ...row,
      cells: Object.fromEntries(Object.entries(row.cells ?? {}).map(([column, cell]) => [column, storedRuns(cell)])),
    }])),
  };
}

function tableOfRecord(value: unknown): unknown {
  if (!isObject(value) || !isObject(value.rows)) return value;
  return {
    ...value,
    rows: Object.fromEntries(Object.entries(value.rows).map(([id, row]) => [id, isObject(row) && isObject(row.cells) ? {
      ...row,
      cells: Object.fromEntries(Object.entries(row.cells).map(([column, cell]) => [column, contentOfRuns(cell)])),
    } : row])),
  };
}

/** A paragraph as a record keeps it, its words as runs. A `page` node is
 *  the editor's alone (features/editor/composite.ts), never written as
 *  itself: one that reached here would be kept as the line of its name, as
 *  a page's tree reads one (core/block-tree.ts). */
/** The pages a paragraph's words link to, each once, as they read. */
export function blockLinks(content: InlineContent): string[] {
  return [...new Set(content.flatMap((run) => (run.mention?.kind === "page" ? [run.mention.page_id] : [])))];
}

function storedBlock(block: Block): Omit<BlockRecord, "page"> {
  const { kind, parent_id, content, name, table, ...rest } = block;
  const links = kind === "page" ? [] : blockLinks(content);
  return fields({
    ...rest,
    ...(links.length ? { links } : {}),
    kind: kind === "page" ? "text" : kind,
    ...(parent_id === null ? {} : { parent_id }),
    content: storedRuns(kind === "page" ? inlineFromText(name ?? "") : content),
    ...(name === undefined || kind === "page" ? {} : { name }),
    ...(table ? { table: storedTable(table) } : {}),
  });
}

/** A paragraph read from a record — another member's client wrote it. */
function blockOfRecord(blockId: string, value: unknown): Block | undefined {
  if (!isObject(value)) return undefined;
  const candidate = { ...value, id: blockId, content: contentOfRuns(value.content), table: tableOfRecord(value.table) };
  return normalizeBlockTree({ by_id: { [blockId]: candidate } }).by_id[blockId];
}

/** How many first lines a page keeps for a card, and how much of each. */
const PREVIEW_LINES = 4;
const PREVIEW_WIDTH = 200;

/** A page as its record keeps it. What it says of where it stands is the
 *  workspace's to say, written with it: a row names its database, and says
 *  whether it has anything in it (`isBareRow`). */
function pageRecord(page: NotePage, pages: Record<string, NotePage>): PageRecord {
  const {
    block_tree: _tree, title: _title, parent_id, database_id: _database, listed: _listed,
    first_line: keptLine, preview: keptPreview, body_unread: unread, ...rest
  } = page;
  const row = isRow(pages, page);
  // What other pages show of it (spec/notes-scale, decision 8): from its
  // paragraphs where they are read, else as its record keeps it.
  const line = unread ? keptLine : pageFirstLine(page) || undefined;
  const preview = unread ? keptPreview : pagePreview(page, PREVIEW_LINES).map((text) => text.slice(0, PREVIEW_WIDTH));
  return fields({
    ...rest,
    ...(parent_id === null ? {} : { parent_id }),
    ...(row ? { database_id: parent_id! } : {}),
    ...(row && !isBareRow(pages, page) ? { listed: true } : {}),
    ...(line ? { first_line: line } : {}),
    ...(preview?.length ? { preview } : {}),
    // The name is kept only as its runs, links or not, so two people renaming
    // a page at once both keep what they typed — and no plain-text copy of
    // it can be left behind by the merge.
    title_content: storedRuns(pageTitleContent(page)),
  });
}

/** A page's own fields, read from a record: its name's words from its
 *  runs, which are what two renames merge into. */
function pageFieldsOfRecord(pageId: string, value: unknown): Omit<NotePage, "block_tree"> | undefined {
  if (!isObject(value)) return undefined;
  const page = normalizePage({ ...value, id: pageId, parent_id: typeof value.parent_id === "string" ? value.parent_id : null, block_tree: { by_id: {} } }, false);
  if (!page) return undefined;
  const { block_tree: _tree, ...rest } = page;
  const runs = titleRuns(contentOfRuns(value.title_content));
  const title = inlinePlainText(runs);
  const { title_content: _runs, ...others } = rest;
  return {
    ...others,
    title,
    ...(titleHasLinks(runs) ? { title_content: runs } : {}),
  };
}

function versionOf(state: WorkspaceState, ref: RecordRef): { version: PageVersion; part: number } | undefined {
  const parsed = parseHistoryId(ref.id);
  const version = parsed && state.versions[parsed.pageId]?.[parsed.versionId];
  return version && parsed ? { version, part: parsed.part } : undefined;
}

/** The value a record has in this workspace, or none. */
export function recordValue(state: WorkspaceState, ref: RecordRef): RecordValue | undefined {
  switch (ref.collection) {
    case "pages": {
      const page = state.pages[ref.id];
      return page ? pageRecord(page, state.pages) : undefined;
    }
    case "blocks": {
      const parsed = parseBlockRecordId(ref.id);
      const block = parsed && state.pages[parsed.pageId]?.block_tree.by_id[parsed.blockId];
      if (!block || !parsed) return undefined;
      // A row's paragraph names its database, where a whole database's
      // paragraphs are read at once.
      const database = isRow(state.pages, state.pages[parsed.pageId]) ? state.pages[parsed.pageId].parent_id : null;
      return { page: parsed.pageId, ...storedBlock(block), ...(database ? { database_id: database } : {}) };
    }
    case "versions": {
      const found = versionOf(state, ref);
      return found ? historyParts(found.version)[found.part]?.value : undefined;
    }
    case "workspace_settings":
      if (ref.id === "preferences") return { ...state.preferences };
      if (ref.id === "roots") return { roots: state.roots };
      return undefined;
  }
}

/** The plane a page's records live in: its space's, or the member's own. */
export function planeOfPage(state: WorkspaceState, pageId: string): string | undefined {
  if (!state.pages[pageId]) return undefined;
  return spaceOfPage(state.pages, pageId) ?? PERSONAL;
}

/** What `plane` holds of a record in this workspace. A page shared into a
 *  space lives there, and its sharer's own plane keeps the page's record
 *  too — not its paragraphs or history — which says where it stands among
 *  their own pages. */
export function recordIn(state: WorkspaceState, plane: string, ref: RecordRef): RecordValue | undefined {
  const pageId = pageOfRef(ref);
  if (!pageId) return plane === PERSONAL ? recordValue(state, ref) : undefined;
  const home = planeOfPage(state, pageId);
  if (!home) return undefined;
  if (home === plane) return recordValue(state, ref);
  if (plane === PERSONAL && ref.collection === "pages" && state.pages[pageId].share_space_id === home) return recordValue(state, ref);
  return undefined;
}

/** Every record of a page: the page, its paragraphs and its history. */
export function pageRecords(state: WorkspaceState, pageId: string): RecordRef[] {
  const page = state.pages[pageId];
  if (!page) return [];
  return [
    { collection: "pages", id: pageId },
    ...Object.keys(page.block_tree.by_id).map((blockId) => ({ collection: "blocks" as const, id: blockRecordId(pageId, blockId) })),
    ...versionRecords(state, pageId),
  ];
}

function versionRecords(state: WorkspaceState, pageId: string, versionId?: string): RecordRef[] {
  const versions = state.versions[pageId] ?? {};
  return (versionId ? [versions[versionId]].filter(Boolean) : Object.values(versions))
    .flatMap((version) => historyParts(version).map((part) => ({ collection: "versions" as const, id: part.id })));
}

/** The records a write at `path` lands in, in this workspace. */
export function recordsOfPath(state: WorkspaceState, path: readonly string[]): RecordRef[] {
  const [root, id] = path;
  if (root === "roots" || root === "preferences") return [{ collection: "workspace_settings", id: root }];
  if (root === "versions" && id) return versionRecords(state, id, path[2]);
  if (root !== "pages" || !id) return [];
  const page = state.pages[id];
  if (path[2] === "block_tree" && path[3] === "by_id" && path[4]) return [{ collection: "blocks", id: blockRecordId(id, path[4]) }];
  const blocks = page ? Object.keys(page.block_tree.by_id).map((blockId) => ({ collection: "blocks" as const, id: blockRecordId(id, blockId) })) : [];
  if (path[2] === "block_tree") return blocks;
  // A page whole, or moved: a row's paragraphs name its database.
  if (path.length === 2 || path[2] === "parent_id") return [{ collection: "pages", id }, ...blocks];
  return [{ collection: "pages", id }];
}

/* ── Writes ──────────────────────────────────────────────────────────── */

const json = (value: unknown) => JSON.stringify(value);

/** A value a patch can say: no member of an object anywhere in it is null,
 *  which a patch would read as "remove". */
function patchable(value: unknown): boolean {
  if (Array.isArray(value)) return true;
  if (!isObject(value)) return true;
  return Object.values(value).every((item) => item !== null && patchable(item));
}

/** The JSON Merge Patch that turns `before` into `after`, or null where
 *  none can (a null inside an object). */
export function mergePatch(before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>): RecordPatch | null {
  const patch: RecordPatch = {};
  for (const key of Object.keys(before)) if (!Object.hasOwn(after, key)) patch[key] = null;
  for (const [key, value] of Object.entries(after)) {
    const old = before[key];
    if (json(old) === json(value)) continue;
    if (isObject(old) && isObject(value)) {
      const inner = mergePatch(old, value);
      if (inner === null) return null;
      patch[key] = inner;
    } else {
      if (!patchable(value)) return null;
      patch[key] = value;
    }
  }
  return patch;
}

/** The write that takes a record from what its plane shows (`before`) to
 *  `after`: a put for a record new to its plane, a delete for one gone, and
 *  otherwise a patch of the fields that changed. None when nothing changed. */
export function writeFor(ref: RecordRef, before: RecordValue | undefined, after: RecordValue | undefined): RecordWrite | null {
  const { collection, id } = ref;
  if (!after) return before ? { action: "delete", collection, id } : null;
  if (!before) return { action: "put", collection, id, value: after };
  const patch = mergePatch(before, after);
  if (patch === null) return { action: "put", collection, id, value: after };
  if (!Object.keys(patch).length) return null;
  return { action: "patch", collection, id, patch };
}

/** One record's write, in the plane it goes to. */
export interface PlaneWrite {
  plane: string;
  write: RecordWrite;
}

/** The record and rich-text field a mutation's `base` is for, with the runs
 *  as a record keeps them: a paragraph's words, or a page's name. */
function baseOf(mutation: WorkspaceMutation): [string, Record<string, RichText>] | null {
  const [root, pageId, field, list, blockId] = mutation.path;
  if (!mutation.base || root !== "pages" || !pageId) return null;
  if (field === "block_tree" && list === "by_id" && blockId) {
    return [refKey({ collection: "blocks", id: blockRecordId(pageId, blockId) }), { content: storedRuns(mutation.base) }];
  }
  if (field === "title" || field === "title_content") return [refKey({ collection: "pages", id: pageId }), { title_content: storedRuns(mutation.base) }];
  return null;
}

/** A page and every page under it. */
function descendantPages(state: WorkspaceState, rootId: string): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const queue = [rootId];
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id) || !state.pages[id]) continue;
    seen.add(id);
    ids.push(id);
    for (const child of Object.values(state.pages)) if (child.parent_id === id) queue.push(child.id);
  }
  return ids;
}

/** What `mutations` make of the workspace `before`, and the writes that
 *  take each plane from what it shows (`shown`) to it.

 *  Every record goes to the plane its page lives in: the member's own for a
 *  private page (and for the page list and preferences), the page's space
 *  for a shared one — so each page has one home, and everyone who can read
 *  the space reads the same page. A change that carries a page from one
 *  plane to another (sharing it, moving it into or out of a shared tree,
 *  stopping sharing) writes the page — with everything under it — whole
 *  into the plane it entered, and deletes it from the one it left; a page
 *  shared from the member's own plane leaves its record there, which says
 *  where it stands among their pages. A record's write is a put where the
 *  plane does not show it (or it goes whole), a delete where it is gone,
 *  else a patch of what changed since — its rich text from the runs the
 *  change started from, when they are not the ones the plane shows. */
export function recordWrites(
  before: WorkspaceState,
  requested: readonly WorkspaceMutation[],
  shown: (plane: string, ref: RecordRef) => RecordValue | undefined,
): { state: WorkspaceState; writes: PlaneWrite[] } {
  const mutations = requested.filter(isWorkspaceMutation);
  const touched = new Map<string, RecordRef>();
  const next = applyMutations(before, mutations, (state, mutation) => {
    for (const ref of recordsOfPath(state, mutation.path)) touched.set(refKey(ref), ref);
  });
  if (next === before) return { state: before, writes: [] };
  // What a page's record says of where it stands (`pageRecord`) follows the
  // pages around it: a page changed, its parent lists it or not as a row
  // with something in it; a page that became a database, or stopped being
  // one, names its rows or stops. Each is written only where it changed.
  const page = (id: string) => ({ collection: "pages" as const, id });
  for (const ref of [...touched.values()]) {
    const id = pageOfRef(ref);
    if (!id) continue;
    touched.set(refKey(page(id)), page(id));
    for (const state of [before, next]) {
      const parent = state.pages[id]?.parent_id;
      if (parent) touched.set(refKey(page(parent)), page(parent));
    }
    if (ref.collection === "pages" && before.pages[id]?.kind !== next.pages[id]?.kind) {
      for (const child of Object.values(next.pages)) if (child.parent_id === id) touched.set(refKey(page(child.id)), page(child.id));
    }
  }
  const bases = new Map(mutations.flatMap((mutation) => {
    const base = baseOf(mutation);
    return base ? [base] : [];
  }));
  const writes: PlaneWrite[] = [];
  const write = (plane: string, ref: RecordRef, whole: boolean, base?: Record<string, RichText>) => {
    const held = shown(plane, ref);
    const after = recordIn(next, plane, ref);
    const changed = after ? writeFor(ref, whole ? undefined : held, after) : held ? writeFor(ref, held, undefined) : null;
    const made = changed?.action === "patch" && base && Object.keys(base).some((field) => field in changed.patch) ? { ...changed, base } : changed;
    if (made) writes.push({ plane, write: made });
  };
  const carried = new Set<string>();
  for (const ref of touched.values()) {
    if (ref.collection !== "pages") continue;
    const from = planeOfPage(before, ref.id);
    const to = planeOfPage(next, ref.id);
    if (from && to && from !== to) for (const id of descendantPages(next, ref.id)) carried.add(id);
  }
  for (const ref of touched.values()) {
    const page = pageOfRef(ref);
    const plane = page === undefined ? PERSONAL : planeOfPage(next, page) ?? planeOfPage(before, page);
    if (!plane || (page && carried.has(page))) continue;
    write(plane, ref, false, bases.get(refKey(ref)));
  }
  for (const pageId of carried) {
    const from = planeOfPage(before, pageId);
    const to = planeOfPage(next, pageId);
    if (!from || !to || from === to) continue;
    for (const ref of new Map([...pageRecords(before, pageId), ...pageRecords(next, pageId)].map((ref) => [refKey(ref), ref])).values()) {
      write(to, ref, true);
      // Deleted there — but for a page shared from the member's own
      // plane, whose record stays (`recordIn`).
      write(from, ref, true);
    }
  }
  return { state: next, writes };
}

/* ── From records to the workspace ───────────────────────────────────── */

interface Built<T> {
  value: unknown;
  json: string;
  built: T;
}

/** A page the workspace shows, and the plane it is read from. */
type Chosen = { plane: string; fields: Omit<NotePage, "block_tree"> };

/** Builds the workspace the planes' records make, keeping every page,
 *  paragraph and version whose record did not change the same object from
 *  one build to the next — the editor skips whatever kept its identity.

 *  Which pages a space may show: its root (the page shared into it, which
 *  names the space) and the pages under it there — never a page of the
 *  member's own, nor one of another space. A root shared from under its
 *  sharer's own page sits there for the sharer, whose plane keeps its
 *  record; for everyone else it opens at the top level. A page whose parents
 *  lead to one this member cannot read is not theirs to see.
 *
 *  A publication's (`published`) is its page alone, for whoever holds its
 *  link: every page it carries is shown, and one whose parent it does not
 *  carry — a sub-page's, or a page's under a shared space's root — stands
 *  at the top level, or nothing above it would leave it with no home. */
export class Projector {
  private readonly blocks = new Map<string, Built<Block>>();
  private readonly pages = new Map<string, Built<Omit<NotePage, "block_tree">>>();
  private readonly trees = new Map<string, { blocks: Block[]; fields: Omit<NotePage, "block_tree">; page: NotePage }>();
  private readonly versions = new Map<string, { parts: unknown[]; version: PageVersion | null }>();
  private readonly blankBlocks = new Map<string, Block>();
  private preferences: { value: unknown; built: WorkspacePreferences } | null = null;
  private roots: { value: unknown; built: string[] } | null = null;

  constructor(private readonly published = false) {}

  private reuse<T>(cache: Map<string, Built<T>>, key: string, value: unknown, build: () => T | undefined): T | undefined {
    const held = cache.get(key);
    if (held && held.value === value) return held.built;
    const built = build();
    if (built === undefined) {
      cache.delete(key);
      return undefined;
    }
    const text = json(built);
    if (held && held.json === text) {
      held.value = value;
      return held.built;
    }
    cache.set(key, { value, json: text, built });
    return built;
  }

  /** A member's pages: their own, then each space's root and the pages
   *  under it there (above). */
  private admitted(planes: ReadonlyMap<string, PlaneRecords>, personal: PlaneRecords): Map<string, Chosen> {
    const chosen = new Map<string, Chosen>();
    for (const [id, value] of personal.pages) {
      const fields = this.reuse(this.pages, `${PERSONAL}|${id}`, value, () => pageFieldsOfRecord(id, value));
      if (fields) chosen.set(id, { plane: PERSONAL, fields });
    }
    for (const [plane, records] of planes) {
      if (plane === PERSONAL) continue;
      const read = new Map<string, Omit<NotePage, "block_tree">>();
      for (const [id, value] of records.pages) {
        const fields = this.reuse(this.pages, `${plane}|${id}`, value, () => pageFieldsOfRecord(id, value));
        if (fields) read.set(id, fields);
      }
      // A page this member has already — their own, or another space's —
      // is never this space's, unless it is the root the member shared here.
      const claimed = (id: string) => {
        const own = chosen.get(id);
        return own !== undefined && !(own.plane === PERSONAL && own.fields.share_space_id === plane);
      };
      // The space's roots, then the pages under them there, level by level.
      const admitted = new Map([...read].filter(([id, fields]) => fields.share_space_id === plane && !claimed(id)));
      for (let frontier = [...admitted.keys()]; frontier.length;) {
        const parents = new Set(frontier);
        frontier = [];
        for (const [id, fields] of read) {
          if (admitted.has(id) || claimed(id) || fields.share_space_id || !fields.parent_id || !parents.has(fields.parent_id)) continue;
          admitted.set(id, fields);
          frontier.push(id);
        }
      }
      for (const [id, fields] of admitted) {
        const own = chosen.get(id);
        // The sharer's own record of the root says where it stands; for
        // anyone else it opens at the top level.
        const parentId = fields.share_space_id === plane ? own?.fields.parent_id ?? null : fields.parent_id;
        chosen.set(id, { plane, fields: fields.parent_id === parentId ? fields : { ...fields, parent_id: parentId } });
      }
    }

    return chosen;
  }

  /** A publication's pages (above): each as it is, but for a parent the
   *  publication does not carry. */
  private carried(planes: ReadonlyMap<string, PlaneRecords>): Map<string, Chosen> {
    const chosen = new Map<string, Chosen>();
    for (const [plane, records] of planes) {
      for (const [id, value] of records.pages) {
        const fields = this.reuse(this.pages, `${plane}|${id}`, value, () => pageFieldsOfRecord(id, value));
        if (fields) chosen.set(id, { plane, fields });
      }
    }
    for (const [id, { plane, fields }] of chosen) {
      if (fields.parent_id && !chosen.has(fields.parent_id)) chosen.set(id, { plane, fields: { ...fields, parent_id: null } });
    }
    return chosen;
  }

  /** The pages whose paragraphs are read; null, every page's (a
   *  publication's, a server's slice). */
  private bodies: ReadonlyMap<string, number> | null = null;

  project(planes: ReadonlyMap<string, PlaneRecords>, bodies: ReadonlyMap<string, number> | null = null): WorkspaceState {
    this.bodies = bodies;
    const personal = planes.get(PERSONAL) ?? emptyPlane();
    this.chosen = this.published ? this.carried(planes) : this.admitted(planes, personal);
    this.children.clear();
    for (const { fields } of this.chosen.values()) this.countChild(fields.parent_id, 1);

    // Each plane's paragraphs and history, by page.
    this.blockIds.clear();
    this.partIds.clear();
    for (const [plane, records] of planes) {
      for (const id of records.blocks.keys()) this.indexBlock(plane, id, true);
      for (const id of records.versions.keys()) this.indexPart(plane, id, true);
    }

    const pages: Record<string, NotePage> = {};
    for (const [id, { plane, fields }] of this.chosen) pages[id] = this.page(planes, id, plane, fields);
    for (const id of this.trees.keys()) if (!this.chosen.has(id)) this.trees.delete(id);

    const versions: WorkspaceState["versions"] = {};
    for (const [id, { plane }] of this.chosen) {
      const pageVersions = this.pageVersions(planes, id, plane);
      if (pageVersions) versions[id] = pageVersions;
    }

    return withoutUnhomed({ ...emptyWorkspace(), pages, versions, ...this.settings(personal) });
  }

  /** The workspace `changes` make of `current`, building again only the
   *  pages they reach: a page's own record, its paragraphs, its history, a
   *  page of the member's own made under one here, or gone with nothing
   *  under it. A page built the same as `current` holds it keeps `current`'s
   *  object — the record of a write this window made, coming back — and
   *  `current` comes back itself when nothing it shows changed. Null when a
   *  change reaches past that, and the workspace is made whole (`project`):
   *  a collection read afresh, a page moved, shared or put in the trash, a
   *  space's page made, one gone with pages under it. */
  update(
    planes: ReadonlyMap<string, PlaneRecords>,
    changes: ReadonlyMap<string, PlaneChanges>,
    current: WorkspaceState,
    bodies: ReadonlyMap<string, number> | null = null,
  ): WorkspaceState | null {
    if (this.published || !this.chosen.size) return null;
    this.bodies = bodies;
    const touched = new Set<string>();
    const removed = new Set<string>();
    const histories = new Set<string>();
    let settings = false;
    for (const [plane, change] of changes) {
      if (change === "all") return null;
      for (const [collection, ids] of Object.entries(change) as Array<[NotesCollection, ReadonlySet<string> | "all"]>) {
        if (ids === "all") return null;
        const records = planes.get(plane);
        for (const id of ids) {
          if (collection === "pages") {
            const was = this.chosen.get(id);
            const value = records?.pages.get(id);
            if (value === undefined) {
              // Gone: a page with pages still under it takes them with it.
              if (!was) continue;
              if (was.plane !== plane || was.fields.share_space_id || this.children.get(id)) return null;
              this.chosen.delete(id);
              this.trees.delete(id);
              this.countChild(was.fields.parent_id, -1);
              touched.delete(id);
              removed.add(id);
              continue;
            }
            const fields = this.reuse(this.pages, `${plane}|${id}`, value, () => pageFieldsOfRecord(id, value));
            // A space's root stands where its sharer's record says (`admitted`).
            if (!fields || fields.share_space_id || was?.fields.share_space_id) return null;
            if (!was) {
              // Made: one of the member's own, at the top or under one of
              // theirs here.
              const parent = fields.parent_id ? this.chosen.get(fields.parent_id) : undefined;
              if (plane !== PERSONAL || (fields.parent_id && parent?.plane !== PERSONAL)) return null;
              this.chosen.set(id, { plane, fields });
              this.countChild(fields.parent_id, 1);
              removed.delete(id);
              touched.add(id);
              histories.add(id);
              continue;
            }
            if (was.plane !== plane) return null;
            if (fields.parent_id !== was.fields.parent_id || Boolean(fields.archived) !== Boolean(was.fields.archived) || fields.kind !== was.fields.kind) return null;
            this.chosen.set(id, { plane, fields });
            touched.add(id);
          } else if (collection === "blocks") {
            const pageId = this.indexBlock(plane, id, records?.blocks.has(id) ?? false);
            if (pageId && this.chosen.get(pageId)?.plane === plane) touched.add(pageId);
          } else if (collection === "versions") {
            const pageId = this.indexPart(plane, id, records?.versions.has(id) ?? false);
            if (pageId && this.chosen.get(pageId)?.plane === plane) histories.add(pageId);
          } else if (plane === PERSONAL) {
            settings = true;
          }
        }
      }
    }

    let pages = current.pages;
    for (const id of removed) {
      if (!(id in pages)) continue;
      if (pages === current.pages) pages = { ...current.pages };
      delete pages[id];
    }
    for (const id of touched) {
      const { plane, fields } = this.chosen.get(id)!;
      const built = this.page(planes, id, plane, fields);
      const shown = current.pages[id];
      if (built === shown) continue;
      if (shown && sameValue(built, shown)) {
        this.trees.get(id)!.page = shown;
        continue;
      }
      if (pages === current.pages) pages = { ...current.pages };
      pages[id] = built;
    }

    let versions = current.versions;
    for (const id of removed) {
      if (!(id in versions)) continue;
      if (versions === current.versions) versions = { ...current.versions };
      delete versions[id];
    }
    for (const id of histories) {
      const chosen = this.chosen.get(id);
      if (!chosen) continue;
      const built = this.pageVersions(planes, id, chosen.plane);
      if (built === current.versions[id] || (built && current.versions[id] && sameValue(built, current.versions[id]))) continue;
      if (versions === current.versions) versions = { ...current.versions };
      if (built) versions[id] = built;
      else delete versions[id];
    }

    const { preferences, roots } = settings ? this.settings(planes.get(PERSONAL) ?? emptyPlane()) : current;
    if (pages === current.pages && versions === current.versions && preferences === current.preferences && roots === current.roots) return current;
    return { ...current, pages, versions, preferences, roots };
  }

  /** The pages each plane shows, as the last build chose them. */
  private chosen = new Map<string, Chosen>();
  /** How many of them each page holds. */
  private readonly children = new Map<string, number>();

  private countChild(parentId: string | null | undefined, by: number): void {
    if (!parentId) return;
    const count = (this.children.get(parentId) ?? 0) + by;
    if (count > 0) this.children.set(parentId, count);
    else this.children.delete(parentId);
  }
  /** Each plane's paragraph records, by page: block id → record id. */
  private readonly blockIds = new Map<string, Map<string, Map<string, string>>>();
  /** Each plane's history records, by page and version. */
  private readonly partIds = new Map<string, Map<string, Map<string, Set<string>>>>();

  /** Notes a paragraph record as held (or gone); answers its page. */
  private indexBlock(plane: string, recordId: string, held: boolean): string | null {
    const parsed = parseBlockRecordId(recordId);
    if (!parsed) return null;
    let byPage = this.blockIds.get(plane);
    if (!byPage) this.blockIds.set(plane, byPage = new Map());
    let blocks = byPage.get(parsed.pageId);
    if (held) {
      if (!blocks) byPage.set(parsed.pageId, blocks = new Map());
      blocks.set(parsed.blockId, recordId);
    } else {
      blocks?.delete(parsed.blockId);
    }
    return parsed.pageId;
  }

  /** Notes a history record as held (or gone); answers its page. */
  private indexPart(plane: string, recordId: string, held: boolean): string | null {
    const parsed = parseHistoryId(recordId);
    if (!parsed) return null;
    let byPage = this.partIds.get(plane);
    if (!byPage) this.partIds.set(plane, byPage = new Map());
    let byVersion = byPage.get(parsed.pageId);
    if (!byVersion) byPage.set(parsed.pageId, byVersion = new Map());
    let parts = byVersion.get(parsed.versionId);
    if (held) {
      if (!parts) byVersion.set(parsed.versionId, parts = new Set());
      parts.add(recordId);
    } else {
      parts?.delete(recordId);
      if (parts && !parts.size) byVersion.delete(parsed.versionId);
    }
    return parsed.pageId;
  }

  /** A page with its paragraphs, the same object as last time when neither
   *  changed. */
  private page(planes: ReadonlyMap<string, PlaneRecords>, id: string, plane: string, fields: Omit<NotePage, "block_tree">): NotePage {
    const records = planes.get(plane);
    const blocks: Block[] = [];
    for (const [blockId, recordId] of this.blockIds.get(plane)?.get(id) ?? []) {
      const value = records?.blocks.get(recordId);
      if (value === undefined) continue;
      const block = this.reuse(this.blocks, `${plane}|${id}|${blockId}`, value, () => blockOfRecord(blockId, value));
      if (block) blocks.push(block);
    }
    /* A page whose paragraphs are not read holds those the window read for
       something else (the ones linking to an open page), never the blank
       line an empty one shows: what it shows elsewhere is its record's. */
    const unread = Boolean(this.bodies && !this.bodies.has(id) && !this.published);
    // A page with no paragraph yet shows one to write in.
    if (!blocks.length && !unread) {
      let blank = this.blankBlocks.get(id);
      if (!blank) this.blankBlocks.set(id, blank = createBlock(`block_${id}_root`));
      blocks.push(blank);
    }
    const held = this.trees.get(id);
    const sameBlocks = held && held.blocks.length === blocks.length && held.blocks.every((block, index) => block === blocks[index]);
    const sameFields = held && (held.fields === fields || json(held.fields) === json(fields));
    const page = held && sameBlocks && sameFields && Boolean(held.page.body_unread) === unread
      ? held.page
      : {
        ...fields,
        block_tree: held && sameBlocks ? held.page.block_tree : { by_id: Object.fromEntries(blocks.map((block) => [block.id, block])) },
        ...(unread ? { body_unread: true } : {}),
      } as NotePage;
    this.trees.set(id, { blocks, fields, page });
    return page;
  }

  /** A page's versions, or undefined when it has none. */
  private pageVersions(planes: ReadonlyMap<string, PlaneRecords>, id: string, plane: string): Record<string, PageVersion> | undefined {
    const records = planes.get(plane);
    let out: Record<string, PageVersion> | undefined;
    for (const [versionId, recordIds] of this.partIds.get(plane)?.get(id) ?? []) {
      const parts = [...recordIds].flatMap((recordId) => {
        const value = records?.versions.get(recordId);
        return value === undefined ? [] : [[recordId, value] as const];
      });
      const cacheKey = `${plane}|${id}|${versionId}`;
      const held = this.versions.get(cacheKey);
      const values = parts.map(([, value]) => value);
      const version = held && held.parts.length === values.length && held.parts.every((value, index) => value === values[index])
        ? held.version
        : versionOfParts(parts);
      this.versions.set(cacheKey, { parts: values, version });
      if (version) (out ??= {})[version.id] = version;
    }
    return out;
  }

  /** The member's preferences and page list, the same objects while their
   *  records are. */
  private settings(personal: PlaneRecords): { preferences: WorkspacePreferences; roots: string[] } {
    const preferencesValue = personal.workspace_settings.get("preferences");
    const preferences = this.preferences && this.preferences.value === preferencesValue ? this.preferences.built : readPreferences(preferencesValue as SettingsRecord | undefined);
    this.preferences = { value: preferencesValue, built: preferences };
    const rootsValue = personal.workspace_settings.get("roots");
    const roots = this.roots && this.roots.value === rootsValue ? this.roots.built : (rootsValue as SettingsRecord | undefined)?.roots ?? [];
    this.roots = { value: rootsValue, built: roots };
    return { preferences, roots };
  }
}

/** Whether two values hold the same, whatever order an object's members
 *  were written in. */
function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || !left || !right) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left)) {
    const other = right as unknown[];
    return left.length === other.length && left.every((item, index) => sameValue(item, other[index]));
  }
  const leftKeys = Object.keys(left).filter((key) => (left as Record<string, unknown>)[key] !== undefined);
  const rightKeys = Object.keys(right).filter((key) => (right as Record<string, unknown>)[key] !== undefined);
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key) => sameValue((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
}
