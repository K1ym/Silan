import { db, LIMITS, ready, type CollectionHandle, type RichText } from "@terminus-ai/sdk";
import type { ServiceContext } from "@terminus-ai/sdk/service";
import app from "../../schema";
import { lineLink } from "../core/block-tree";
import type { PageRecord, WorkspaceMutation, WorkspaceState } from "../core/types";
import { HISTORY_COALESCE_MS, versionList, versionWrites } from "../core/versions";
import { emptyWorkspace } from "../core/workspace-state";
import { pageVersion, type Author } from "../model/actions";
import { refuse, type Model } from "../model/operations";
import {
  emptyPlane,
  PERSONAL,
  Projector,
  recordIn,
  recordWrites,
  refKey,
  writeFor,
  type NotesCollection,
  type RecordRef,
  type RecordValue,
  type RecordWrite,
} from "../platform/records";

/* The part of a person's Notes one server call works on: the records it
   read, made into a workspace as the window makes its own (records.ts
   `Projector`), and the changes the call makes, written back when it ends.

   A call works in one plane: the person's own records, or the space an
   agent chose (`ctx.spaceId`), as the window keeps each. It reads what an
   operation needs and no more — a page and every page above it (a page
   whose parents cannot be read has no home, and is not there), its
   paragraphs, the pages drawn in place in it, the pages its words link to
   — since the window holds the whole workspace and a call could not.

   How it could go wrong, and what it does about it:
   - A page asked for that is not in this plane (another space's, a
     private page asked for in a space): it is not read, and the operation
     answers `not_found`.
   - A write the space refuses (Can view): `read_only`, nothing more
     written.
   - A change that would reach another plane (sharing, moving a page out of
     its space): refused before anything is written; no operation here
     makes one.
   - A record written twice by one call: one write, from what was read to
     what the call left, its rich text merged from the runs it started
     from. */

/** Every collection Notes keeps, by name: the handles schema.ts answers. */
const HANDLES: Readonly<Record<NotesCollection, CollectionHandle<RecordValue>>> = {
  pages: app.pages,
  blocks: app.blocks,
  versions: app.versions,
  workspace_settings: app.workspace_settings,
};

/** Where a write lands first: a page before its paragraphs, so a page
 *  never shows paragraphs it does not have yet. */
const ORDER: readonly NotesCollection[] = ["pages", "blocks", "versions", "workspace_settings"];


export class Slice implements Model {
  readonly selectedPageId = "";
  state: WorkspaceState = emptyWorkspace();

  /** What this plane holds, as read. */
  private readonly read = emptyMaps();
  /** Pages whose paragraphs, and whose history, have been read. */
  private readonly bodies = new Set<string>();
  private readonly histories = new Set<string>();
  /** The records changed, by key. */
  private readonly changed = new Map<string, RecordRef>();

  private constructor(
    readonly author: Author,
    /** The space the call works in; null for the person's own. */
    private readonly spaceId: string | null,
  ) {}

  /** The slice of the person's Notes a call is for: theirs, or the space's
   *  their agent chose. A call that writes stamps what it changes with the
   *  person's name, as their window does. */
  static async open(ctx: ServiceContext, options: { write?: boolean } = {}): Promise<Slice> {
    if (ctx.caller.kind !== "person" || !ctx.caller.userId) refuse("no_person", "Notes works on a person's pages: this call is for nobody.");
    const name = options.write ? (await ready()).user?.displayName ?? "" : "";
    return new Slice({ id: ctx.caller.userId, name }, ctx.spaceId);
  }

  private get plane(): string {
    return this.spaceId ?? PERSONAL;
  }

  private handle(collection: NotesCollection) {
    return this.spaceId ? HANDLES[collection].in(this.spaceId) : HANDLES[collection];
  }

  canEdit(): boolean {
    // A space where the person can only view refuses the write itself.
    return true;
  }

  /* ── Reading ─────────────────────────────────────────────────────────── */

  /** Pages by id, with every page above each: up to the top of the person's
   *  own pages, or to the page shared into the space. */
  async readPages(ids: Iterable<string>): Promise<void> {
    let wanted = [...new Set(ids)].filter((id) => !this.read.pages.has(id));
    const missing = new Set<string>();
    while (wanted.length) {
      const values = await Promise.all(wanted.map((id) => this.handle("pages").get(id)));
      const above = new Set<string>();
      wanted.forEach((id, index) => {
        const value = values[index] as PageRecord | undefined;
        if (!value) {
          missing.add(id);
          return;
        }
        this.read.pages.set(id, value);
        const parent = value.parent_id;
        const top = this.spaceId ? value.share_space_id === this.spaceId : !parent;
        if (!top && parent && !this.read.pages.has(parent) && !missing.has(parent)) above.add(parent);
      });
      wanted = [...above];
    }
    this.project();
  }

  /** Every page of the plane, without its paragraphs. */
  async readAllPages(): Promise<void> {
    for await (const record of this.handle("pages").scan({})) this.read.pages.set(record.id, record.value);
    this.project();
  }

  /** A page's paragraphs, the pages drawn in place in it with theirs, and
   *  the pages its words link to. */
  async readBody(pageId: string): Promise<void> {
    if (this.bodies.has(pageId)) return;
    this.bodies.add(pageId);
    await this.readPages([pageId]);
    for await (const record of this.handle("blocks").scan({ page: pageId })) this.read.blocks.set(record.id, record.value);
    this.project();
    const page = this.state.pages[pageId];
    if (!page) return;
    const linked = new Set<string>();
    const inPlace: string[] = [];
    for (const block of Object.values(page.block_tree.by_id)) {
      for (const run of block.content) if (run.mention?.kind === "page") linked.add(run.mention.page_id);
      const link = lineLink(block);
      if (link?.expanded && !link.locked) inPlace.push(link.page_id);
    }
    await this.readPages(linked);
    for (const id of inPlace) if (this.state.pages[id]?.parent_id === pageId) await this.readBody(id);
  }

  /** A page's checkpoints. */
  async readHistory(pageId: string): Promise<void> {
    if (this.histories.has(pageId)) return;
    this.histories.add(pageId);
    for await (const record of this.handle("versions").scan({ page: pageId })) this.read.versions.set(record.id, record.value);
    this.project();
  }

  /** The order of the person's top-level pages, which a page made there
   *  joins. */
  async readRoots(): Promise<void> {
    if (this.spaceId) return;
    const roots = await HANDLES.workspace_settings.get("roots");
    if (roots) this.read.workspace_settings.set("roots", roots);
    this.project();
  }

  /** The workspace the records read make. A page read without its
   *  paragraphs shows one blank line, as the window shows a page with none:
   *  an operation reads the body of every page it writes in. */
  private project(): void {
    const records = emptyMaps();
    for (const collection of ORDER) {
      for (const [id, value] of this.read[collection]) records[collection].set(id, value);
    }
    // A call reads all it needs before it changes anything: a read after a
    // change would lay what was read over the change.
    if (this.changed.size) throw new Error("Notes read its records after changing them");
    this.state = new Projector().project(new Map([[this.plane, records]]));
  }

  /* ── Changing ────────────────────────────────────────────────────────── */

  commit(mutations: WorkspaceMutation[]): void {
    const { state, writes } = recordWrites(this.state, mutations, (plane, ref) => (plane === this.plane ? this.held(ref) : undefined));
    for (const { plane, write } of writes) {
      if (plane !== this.plane) refuse("bad_request", "That change would carry a page out of where it lives: Notes does it in the window.");
      const ref = { collection: write.collection, id: write.id };
      this.changed.set(refKey(ref), ref);
    }
    this.state = state;
  }

  /** Keeps a page as it stands in its history, as leaving it in the window
   *  does, so History brings it back to before what this call changes. A
   *  page too large for its history keeps none. */
  checkpoint(pageId: string): void {
    if (!this.histories.has(pageId)) throw new Error("Notes checkpoints a page whose history it read");
    // A page that is not there is the operation's to refuse.
    const page = this.state.pages[pageId];
    if (!page) return;
    // An agent's changes in a row are one change: the page as it was before
    // the first of them is kept, never one in the middle of them.
    const latest = versionList(this.state.versions[pageId]).at(-1);
    if (latest?.by_agent && Date.now() - Date.parse(latest.created_at) < HISTORY_COALESCE_MS) return;
    const writes = versionWrites(pageId, this.state.versions[pageId], { ...pageVersion(page, this.author, "Before an agent's change"), by_agent: true });
    if (writes?.length) this.commit(writes);
  }

  /** A record as this call last left it: as read, or as it changed. */
  private held(ref: RecordRef): RecordValue | undefined {
    return this.changed.has(refKey(ref)) ? recordIn(this.state, this.plane, ref) : this.read[ref.collection].get(ref.id);
  }

  /** Writes what the call changed: each record once, from what was read to
   *  what it left — a paragraph's words and a page's name merged from the
   *  runs read, with whatever anyone typed in them since. It lands as one
   *  transaction, whole or not at all, unless it is more than one holds:
   *  then in transactions in turn, a page before its paragraphs. */
  async save(): Promise<void> {
    const writes: RecordWrite[] = [];
    for (const ref of this.changed.values()) {
      const before = this.read[ref.collection].get(ref.id);
      const made = writeFor(ref, before, recordIn(this.state, this.plane, ref));
      if (!made) continue;
      const base = made.action === "patch" ? baseOf(made.patch, before) : undefined;
      writes.push(made.action === "patch" && base ? { ...made, base } : made);
    }
    writes.sort((left, right) => ORDER.indexOf(left.collection) - ORDER.indexOf(right.collection));
    const described = writes.map((write) => {
      const handle = HANDLES[write.collection];
      if (write.action === "put") return handle.putWrite(write.id, write.value);
      if (write.action === "patch") return handle.patchWrite(write.id, write.patch, write.base ? { base: write.base } : {});
      return handle.deleteWrite(write.id);
    });
    try {
      for (let at = 0; at < described.length; at += LIMITS.transactionOperations) {
        await db.transact(described.slice(at, at + LIMITS.transactionOperations), this.spaceId ? { spaceId: this.spaceId } : {});
      }
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (this.spaceId && (code === "forbidden" || code === "permission_denied")) refuse("read_only", "This person can only view this space's pages.");
      throw error;
    }
  }
}

/** The rich-text fields a patch sets, as the record it changes held them. */
function baseOf(patch: Record<string, unknown>, before: RecordValue | undefined): Record<string, RichText> | undefined {
  const fields = RICH_TEXT.filter((field) => field in patch && before && field in before);
  return fields.length ? Object.fromEntries(fields.map((field) => [field, (before as Record<string, RichText>)[field]])) : undefined;
}

/** The fields Terminus merges character by character (schema.ts `t.richText()`). */
const RICH_TEXT = ["content", "title_content"] as const;

function emptyMaps(): Record<NotesCollection, Map<string, RecordValue>> {
  const plane = emptyPlane();
  return { pages: new Map(plane.pages), blocks: new Map(plane.blocks), versions: new Map(plane.versions), workspace_settings: new Map(plane.workspace_settings) };
}
