import { emptyWorkspace } from "../core/workspace-state";
import { LIMITS, type OpenPublication } from "@terminus-ai/sdk";
import { inlinePlainText, MENTION_CHAR } from "../core/inline-content";
import { contentOfRuns } from "../core/stored-runs";
import type { BlockKind, SpaceSummary, WorkspaceMutation, WorkspaceState } from "../core/types";
import type { PlatformClient } from "./client";
import { descendantPageIds } from "../core/page-tree";
import { bodyKey, historyKey, Plane, rowsKey } from "./plane";
import { blockRecordId } from "./record-ids";
import { pageOfRef, PERSONAL, planeOfPage, Projector, recordIn, recordWrites, type NotesCollection, type PlaneChanges, type PlaneRecords, type RecordWrite } from "./records";

export type { WorkspaceMutation } from "../core/types";

/** How often a page's "last edited" is written while someone keeps writing
 *  in it. */
export const STAMP_INTERVAL_MS = 30_000;
/** How long `flush` waits for writes still on their way before it says they
 *  are not saved yet. */
const FLUSH_WAIT_MS = 10_000;
/** The workspace is made again at most once a frame, whatever arrived in it. */
const FRAME_MS = 16;
/** How long rows nothing shows any more are kept read, so going back to a
 *  database a moment later reads nothing again. */
const LET_GO_MS = 15_000;
/** Pages read while something shows them (`WorkspaceDocument.openRows`):
 *  once read, and a release; the last release lets them go. */
/** A page a search found, and the words of a paragraph of it that hold
 *  the search's. */
export interface Found {
  pageId: string;
  excerpt?: string;
}

/** A paragraph found by its words: its page, its id, its kind and its words. */
export interface FoundLine {
  pageId: string;
  blockId: string;
  kind: BlockKind;
  text: string;
}

export interface Reading {
  /** Settles once the workspace holds what is read. */
  ready: Promise<void>;
  release(): void;
}

/** Two sets of changes to one plane as one. */
function mergeChanges(left: PlaneChanges | undefined, right: PlaneChanges): PlaneChanges {
  if (left === undefined) return right;
  if (left === "all" || right === "all") return "all";
  const merged: Partial<Record<NotesCollection, ReadonlySet<string> | "all">> = { ...left };
  for (const [collection, ids] of Object.entries(right) as Array<[NotesCollection, ReadonlySet<string> | "all"]>) {
    const held = merged[collection];
    merged[collection] = held === "all" || ids === "all" ? "all" : new Set([...(held ?? []), ...ids]);
  }
  return merged;
}

const stampField = (mutation: WorkspaceMutation): "updated_at" | "updated_by" | null => (
  mutation.path.length === 3 && mutation.path[0] === "pages" && (mutation.path[2] === "updated_at" || mutation.path[2] === "updated_by")
    ? mutation.path[2]
    : null
);

/** The writes without the "last edited" stamps that would say nothing new:
 *  a page written in again by the same person within STAMP_INTERVAL_MS
 *  keeps the stamp it has. */
export function withoutFreshStamps(state: WorkspaceState, mutations: readonly WorkspaceMutation[]): WorkspaceMutation[] {
  const fresh = new Set<string>();
  for (const mutation of mutations) {
    if (mutation.type !== "set" || stampField(mutation) !== "updated_at" || typeof mutation.value !== "string") continue;
    const pageId = mutation.path[1];
    const page = state.pages[pageId];
    const by = mutations.find((other) => other.type === "set" && stampField(other) === "updated_by" && other.path[1] === pageId)?.value;
    const since = page ? Date.parse(mutation.value) - Date.parse(page.updated_at) : Number.NaN;
    if (page && page.updated_by === by && since >= 0 && since < STAMP_INTERVAL_MS) fresh.add(pageId);
  }
  if (!fresh.size) return [...mutations];
  return mutations.filter((mutation) => !(stampField(mutation) && fresh.has(mutation.path[1])));
}

/** Where this window's writes are: all stored, some on their way, waiting
 *  for the connection, or some refused for good (too large to store, not a
 *  shape the platform takes, a change to a record someone else deleted) and
 *  taken back, so the rest are saved. */
export type SyncStatus = "saved" | "saving" | "offline" | "refused";

/** A change that was not kept: the page it was to (when it was to one), and
 *  why — too large for a record, or refused by Terminus for its own reason,
 *  which it says. */
export interface Refusal {
  pageId: string | undefined;
  reason: "too_large" | "refused";
  message: string;
}

const encoder = new TextEncoder();

/** Notes' workspace in this window, made from the records of the member's
 *  own plane and of every space whose pages they read (records.ts).

 *  A change is made here at once and handed, record by record, to the
 *  plane's live collections (plane.ts): the fields that changed, each a
 *  top-level field of its record, as a patch — a paragraph's words and a
 *  page's name with the runs the window showed as their base, so Terminus
 *  merges them with whatever anyone else typed meanwhile. The collections
 *  show the write until it lands, then the record as Terminus merged it. */
export class WorkspaceDocument {
  readonly platform: PlatformClient;
  state: WorkspaceState = emptyWorkspace();

  private readonly projector: Projector;
  /** The planes being read, by key: PERSONAL, or a space's id. */
  private readonly planes = new Map<string, Plane>();
  /** What each plane holds, as its live records say. */
  private readonly held = new Map<string, PlaneRecords>();
  private readonly stops = new Map<string, () => void>();
  /** Spaces being opened, so one is never read twice: each one's opening,
   *  which every caller waits for. */
  private readonly opening = new Map<string, Promise<void>>();
  private readonly listeners = new Set<(state: WorkspaceState) => void>();
  private readonly syncListeners = new Set<(status: SyncStatus) => void>();
  private readonly refusalListeners = new Set<(refusal: Refusal) => void>();
  private syncStatus: SyncStatus = "saved";
  /** Writes handed to a plane and not yet settled. */
  private readonly writing = new Set<Promise<void>>();
  /** How many records they write. */
  private inFlight = 0;
  /** Writes the platform refused for good in this window. */
  private refusals = 0;
  /** Spaces this member may only read (Can view): nothing is sent there. */
  private readonly readOnly = new Set<string>();
  private loading = true;
  /** What changed in each plane since the workspace was last made. */
  private changes = new Map<string, PlaneChanges>();
  /** Whether the next projection must be whole: a plane added or let go. */
  private whole = true;
  private projection: ReturnType<typeof setTimeout> | null = null;
  private projectedAt = 0;
  /** Those waiting for the next projection (`projected`). */
  private awaitingProjection: (() => void)[] = [];
  private closed = false;
  /** What is read beside the workspace's own pages, by plane and key: how
   *  many hold it, once read, and its letting go once nothing does. */
  private readonly readings = new Map<string, { plane: string; key: string; count: number; ready: Promise<void>; letGo: ReturnType<typeof setTimeout> | null }>();
  /** The pages whose paragraphs are read, each by how many readings. */
  private readonly bodies = new Map<string, number>();

  private constructor(platform: PlatformClient, published = false) {
    this.platform = platform;
    this.projector = new Projector(published);
  }

  static async open(platform: PlatformClient): Promise<WorkspaceDocument> {
    const document = new WorkspaceDocument(platform);
    const spaceIds = await document.discoverSpaces();
    await document.watch(PERSONAL);
    await Promise.all(spaceIds.map((spaceId) => document.watchSpace(spaceId)));
    document.loading = false;
    document.reproject(false);
    return document;
  }

  /** The spaces this member's Notes can read: every page tree shared with
   *  them, and every one they shared. Empty when the platform cannot say. */
  private async discoverSpaces(): Promise<string[]> {
    try {
      const installations = await this.platform.spaces.installations();
      return [...new Set(installations.map((installation) => installation.spaceId).filter(Boolean))];
    } catch {
      return [];
    }
  }

  /** A published page's workspace (spec/notes-publish): its records alone,
   *  live through its publication, in the plane they are kept in — their
   *  person's own, or the space's the page is shared in. */
  static async openPublication(platform: PlatformClient, open: OpenPublication): Promise<WorkspaceDocument> {
    const document = new WorkspaceDocument(platform, true);
    document.adopt(open.spaceId ?? PERSONAL, await Plane.ofPublication(open));
    document.loading = false;
    document.reproject(false);
    return document;
  }

  private async watch(key: string): Promise<void> {
    const plane = await Plane.open(key === PERSONAL ? undefined : key);
    if (this.closed || (key !== PERSONAL && !this.opening.has(key))) {
      void plane.close();
      return;
    }
    this.adopt(key, plane);
  }

  private adopt(key: string, plane: Plane): void {
    this.planes.set(key, plane);
    this.stops.set(key, plane.watch((records, changed) => this.heard(key, records, changed)));
  }

  /** Reads a space, or waits for the reading of it already under way: a
   *  page shared into a space just made (whose live list may already be
   *  opening it) is written there only once its plane is open, or the write
   *  would find no plane and the page would stay where it was. */
  private watchSpace(spaceId: string): Promise<void> {
    if (this.closed || this.planes.has(spaceId)) return Promise.resolve();
    let opening = this.opening.get(spaceId);
    if (!opening) {
      opening = this.watch(spaceId)
        // A space that cannot be read now is read again when it is next added.
        .catch(() => undefined)
        .finally(() => this.opening.delete(spaceId));
      this.opening.set(spaceId, opening);
    }
    return opening;
  }

  /** What a plane holds now, this window's writes included, and what
   *  changed in it. */
  private heard(key: string, records: PlaneRecords, changed: PlaneChanges): void {
    if (this.closed) return;
    if (!this.held.has(key)) this.whole = true;
    this.held.set(key, records);
    this.changes.set(key, mergeChanges(this.changes.get(key), changed));
    this.scheduleProjection();
  }

  /** Makes the workspace again once this frame's changes are in: a burst of
   *  them — someone else's paste, a large import — is one projection. */
  private scheduleProjection(): void {
    if (this.loading || this.projection) return;
    const wait = Math.max(0, this.projectedAt + FRAME_MS - performance.now());
    this.projection = setTimeout(() => {
      this.projection = null;
      if (!this.closed) this.reproject();
    }, wait);
  }

  /** The workspace made again from what the planes hold: only the pages
   *  that changed, where it can be (`Projector.update`), else whole. Views
   *  hear of it only when it differs from what they show. */
  private reproject(notify = true): void {
    const changes = this.changes;
    this.changes = new Map();
    this.projectedAt = performance.now();
    const before = this.state;
    const updated = this.whole ? null : this.projector.update(this.held, changes, before, this.bodies);
    this.state = updated ?? this.projector.project(this.held, this.bodies);
    this.whole = false;
    if (notify && this.state !== before) this.notify();
    for (const settle of this.awaitingProjection.splice(0)) settle();
  }

  /** Settles once the workspace holds every change made so far: at once, or
   *  after the projection this frame's changes wait for. */
  private projected(): Promise<void> {
    return this.projection ? new Promise((resolve) => this.awaitingProjection.push(resolve)) : Promise.resolve();
  }

  /** Reads pages `where` finds, in `plane`, under `key`, for as long as a
   *  holder keeps its reading. */
  private reading(
    plane: string,
    collection: NotesCollection,
    key: string,
    where: Parameters<Plane["openQuery"]>[2],
    read: { opened(): void; closed(): void } | null = null,
  ): Reading {
    const id = `${plane}|${key}`;
    let held = this.readings.get(id);
    if (!held) {
      const opened = this.planes.get(plane);
      const ready = (opened ? opened.openQuery(collection, key, where).catch(() => undefined) : Promise.resolve())
        .then(() => read?.opened())
        .then(() => this.projected());
      held = { plane, key, count: 0, ready, letGo: null };
      this.readings.set(id, held);
    }
    const entry = held;
    if (entry.letGo) clearTimeout(entry.letGo);
    entry.letGo = null;
    entry.count += 1;
    let released = false;
    return {
      ready: entry.ready,
      release: () => {
        if (released) return;
        released = true;
        entry.count -= 1;
        if (entry.count > 0) return;
        entry.letGo = setTimeout(() => {
          if (entry.count > 0 || this.readings.get(id) !== entry) return;
          this.readings.delete(id);
          this.planes.get(plane)?.closeQuery(key);
          read?.closed();
        }, LET_GO_MS);
      },
    };
  }

  /** A database's rows, read while something shows it: the workspace holds
   *  no rows of its own (`Plane.open`). */
  openRows(databaseId: string): Reading {
    return this.reading(planeOfPage(this.state, databaseId) ?? PERSONAL, "pages", rowsKey(databaseId), { database_id: databaseId });
  }

  /** The rows of a database the page list shows under it: those with
   *  anything in them (`listed`). */
  openListedRows(databaseId: string): Reading {
    return this.reading(planeOfPage(this.state, databaseId) ?? PERSONAL, "pages", `listed:${databaseId}`, { database_id: databaseId, listed: true });
  }

  /** A page by its id, read for as long as it is shown: one the workspace
   *  does not hold of its own — a row, opened by its link or from its
   *  database, which outlives the database's own reading. */
  openPage(pageId: string): Reading {
    const page = this.state.pages[pageId];
    if (page && !page.database_id && !(page.parent_id && this.state.pages[page.parent_id]?.kind === "database")) {
      return { ready: Promise.resolve(), release: () => {} };
    }
    const planes = page ? [planeOfPage(this.state, pageId) ?? PERSONAL] : [...this.planes.keys()];
    const readings = planes.map((plane) => this.reading(plane, "pages", `page:${pageId}`, { id: pageId }));
    return {
      ready: Promise.all(readings.map((reading) => reading.ready)).then(() => this.settle()),
      release: () => readings.forEach((reading) => reading.release()),
    };
  }

  /** When a paragraph was last written, and by whom (a user id), as its
   *  record says: none for one not yet saved. */
  blockStamp(pageId: string, blockId: string): { at: string; by: string | null } | null {
    return this.planes.get(planeOfPage(this.state, pageId) ?? PERSONAL)?.stampOf("blocks", blockRecordId(pageId, blockId)) ?? null;
  }

  /** A page's paragraphs, read while it is shown: until then its body is
   *  none of the workspace's (`body_unread`), and nothing is written in it. */
  openBody(pageId: string): Reading {
    const plane = planeOfPage(this.state, pageId) ?? PERSONAL;
    return this.reading(plane, "blocks", bodyKey(pageId), { page: pageId }, this.bodyRead(plane, [pageId]));
  }

  /** A page's history, read while the page is shown or its history is. */
  openHistory(pageId: string): Reading {
    const plane = planeOfPage(this.state, pageId) ?? PERSONAL;
    return this.reading(plane, "versions", historyKey(pageId), { page: pageId });
  }

  /** The paragraphs of a database's rows, read at once. */
  private openRowBodies(databaseId: string): Reading {
    const plane = planeOfPage(this.state, databaseId) ?? PERSONAL;
    const rows = () => descendantPageIds(this.state.pages, databaseId).filter((id) => this.state.pages[id]?.parent_id === databaseId);
    let read: string[] = [];
    return this.reading(plane, "blocks", `bodies:${databaseId}`, { database_id: databaseId }, {
      opened: () => this.bodyRead(plane, read = rows()).opened(),
      closed: () => this.bodyRead(plane, read).closed(),
    });
  }

  /** What reading `pageIds`' paragraphs does to the workspace: their bodies
   *  are its, then not. */
  private bodyRead(plane: string, pageIds: readonly string[]): { opened(): void; closed(): void } {
    const mark = (read: boolean) => {
      for (const id of pageIds) {
        if (read) this.bodies.set(id, (this.bodies.get(id) ?? 0) + 1);
        else if ((this.bodies.get(id) ?? 0) > 1) this.bodies.set(id, this.bodies.get(id)! - 1);
        else this.bodies.delete(id);
      }
      this.changes.set(plane, mergeChanges(this.changes.get(plane), { pages: new Set(pageIds) }));
      this.scheduleProjection();
    };
    return { opened: () => mark(true), closed: () => mark(false) };
  }

  /** Every page under `pageId` whole — the rows of every database among
   *  them, and every page's paragraphs and history — read before something
   *  acts on all of them: deleting the page, copying it, carrying it to a
   *  space, publishing it. Answers the release. */
  async loadSubtree(pageId: string): Promise<() => void> {
    const releases: Array<() => void> = [];
    const read = new Set<string>();
    for (;;) {
      const pages = [pageId, ...descendantPageIds(this.state.pages, pageId)].filter((id) => !read.has(id));
      if (!pages.length) break;
      const readings = pages.flatMap((id) => {
        read.add(id);
        const page = this.state.pages[id];
        const history = this.openHistory(id);
        if (page?.kind === "database") return [this.openRows(id), history];
        // A row's paragraphs come with its database's, below.
        return page && read.has(page.parent_id ?? "") && this.state.pages[page.parent_id!]?.kind === "database" ? [history] : [this.openBody(id), history];
      });
      releases.push(...readings.map((reading) => reading.release));
      await Promise.all(readings.map((reading) => reading.ready));
      this.settle();
      // The rows are here: their paragraphs, a database at a time.
      const bodies = pages.filter((id) => this.state.pages[id]?.kind === "database").map((id) => this.openRowBodies(id));
      releases.push(...bodies.map((reading) => reading.release));
      await Promise.all(bodies.map((reading) => reading.ready));
      this.settle();
    }
    return () => releases.forEach((release) => release());
  }

  /** Makes the workspace now from what has arrived, rather than at the next
   *  frame: what was just read is in it. */
  settle(): void {
    if (!this.projection) return;
    clearTimeout(this.projection);
    this.projection = null;
    if (!this.closed) this.reproject();
  }

  /** Starts reading a space: one this member just shared a page into, or one
   *  that has been shared with them since the window opened. */
  async addSpace(spaceId: string): Promise<void> {
    await this.watchSpace(spaceId);
  }

  /** Stops reading a space this member no longer belongs to — they left, or
   *  were removed. Everything that lives there leaves the workspace with it,
   *  their own writes to it too: those were stored in the space, and a
   *  window opened now would not have them either. */
  removeSpace(spaceId: string): void {
    const plane = this.planes.get(spaceId);
    if (!plane) return;
    this.planes.delete(spaceId);
    this.stops.get(spaceId)?.();
    this.stops.delete(spaceId);
    this.held.delete(spaceId);
    this.changes.delete(spaceId);
    this.whole = true;
    void plane.close();
    // The page leaves the space too: being in it says the member is looking
    // at it, and the space puts out a page whose member it no longer has.
    void this.platform.presence.release(spaceId);
    this.reproject();
  }

  /** Brings the spaces being read in line with the ones the member belongs
   *  to, and with what they may do in each — as given, or as the platform
   *  says now. False when the platform could not say. */
  async refreshSpaces(known?: readonly SpaceSummary[]): Promise<boolean> {
    if (this.closed) return false;
    let list = known;
    if (!list) {
      try {
        list = await this.platform.spaces.installations();
      } catch {
        return false;
      }
    }
    // Moved to Can view, this member writes nothing more there.
    this.readOnly.clear();
    for (const space of list) if (space.role === "viewer") this.readOnly.add(space.spaceId);
    const current = new Set(list.map((space) => space.spaceId));
    for (const spaceId of [...this.planes.keys()]) if (spaceId !== PERSONAL && !current.has(spaceId)) this.removeSpace(spaceId);
    for (const spaceId of current) await this.addSpace(spaceId);
    return true;
  }

  /* A change is made to the workspace at once, and each plane is handed
     the writes that bring it there (records.ts `recordWrites`): none to a
     plane this window is not reading, or one this member may only view. */
  transact(requested: WorkspaceMutation[]): void {
    if (this.closed) throw new Error("Workspace is closed");
    const mutations = withoutFreshStamps(this.state, requested);
    const { state, writes } = recordWrites(this.state, mutations, (key, ref) => this.planes.get(key)?.get(ref));
    if (state === this.state) return;
    // A record past what Terminus keeps of one would be refused once sent and
    // taken back then: the change is refused here, whole, and nothing of it
    // shows or is sent.
    for (const { plane, write } of writes) {
      if (write.action === "delete") continue;
      const value = recordIn(state, plane, write);
      if (value && encoder.encode(JSON.stringify(value)).length > LIMITS.recordValueBytes) {
        this.refuse({ pageId: pageOfRef(write), reason: "too_large", message: "it is too large" });
        return;
      }
    }
    this.state = state;
    const byPlane = new Map<string, RecordWrite[]>();
    for (const { plane, write } of writes) {
      const list = byPlane.get(plane);
      if (list) list.push(write);
      else byPlane.set(plane, [write]);
    }
    for (const [plane, list] of byPlane) {
      if (list.length > LIMITS.transactionOperations && this.planes.get(plane)?.transacts) this.writeMany(plane, list);
      else for (const write of list) this.write(plane, write);
    }
    this.notify();
  }

  /** The pages whose name or paragraphs hold `text`'s words, from every
   *  plane the window reads, `limit` at most: each with the words of a
   *  paragraph found in it. Read once, nothing held. */
  async search(text: string, limit: number): Promise<Found[]> {
    const found = new Map<string, string | undefined>();
    await Promise.all([...this.planes.values()].map(async (plane) => {
      const [pages, lines] = await Promise.all([
        plane.search("pages", text, limit).catch(() => []),
        plane.search("blocks", text, limit * 4).catch(() => []),
      ]);
      for (const page of pages) if (!found.has(page.id)) found.set(page.id, undefined);
      for (const line of lines) {
        const { page, content, name } = line.value as { page?: unknown; content?: unknown; name?: unknown };
        if (typeof page !== "string" || found.get(page)) continue;
        const words = Array.isArray(content) ? content.map((run: { text?: unknown }) => (typeof run?.text === "string" ? run.text : " ")).join("").trim() : "";
        found.set(page, words || (typeof name === "string" ? name : undefined));
      }
    }));
    return [...found].slice(0, limit).map(([pageId, excerpt]) => ({ pageId, ...(excerpt ? { excerpt } : {}) }));
  }

  /** The paragraphs whose words hold `text`'s words, from every plane the
   *  window reads, `limit` at most from each. Read once, nothing held. */
  async searchLines(text: string, limit: number): Promise<FoundLine[]> {
    const found = await Promise.all([...this.planes.values()].map((plane) => plane.search("blocks", text, limit).catch(() => [])));
    return found.flat().flatMap(({ value }) => {
      const { page, id, kind, content, name } = value as { page?: unknown; id?: unknown; kind?: unknown; content?: unknown; name?: unknown };
      if (typeof page !== "string" || typeof id !== "string" || typeof kind !== "string") return [];
      const words = inlinePlainText(contentOfRuns(content)).replaceAll(MENTION_CHAR, "").trim() || (typeof name === "string" ? name : "");
      return words ? [{ pageId: page, blockId: id, kind: kind as BlockKind, text: words }] : [];
    });
  }

  /** The paragraphs that link to a page — its backlinks — read while it is
   *  open, from every plane the window reads. */
  openLinksTo(pageId: string): Reading {
    const readings = [...this.planes.keys()].map((plane) => this.reading(plane, "blocks", `links:${pageId}`, { links: [pageId] }));
    return { ready: Promise.all(readings.map((reading) => reading.ready)).then(() => this.settle()), release: () => readings.forEach((reading) => reading.release()) };
  }

  /** Every paragraph that links to a page, read while the graph is open. */
  openAllLinks(): Reading {
    const readings = [...this.planes.keys()].map((plane) => this.reading(plane, "blocks", "links:*", { links: { exists: true } }));
    return { ready: Promise.all(readings.map((reading) => reading.ready)).then(() => this.settle()), release: () => readings.forEach((reading) => reading.release()) };
  }

  /** Hands many writes to their plane as transactions (`Plane.writeMany`).
   *  One refused leaves the plane's records as they were, so the workspace
   *  is made again from them: what the change did is taken back there. */
  private writeMany(key: string, writes: readonly RecordWrite[]): void {
    const plane = this.planes.get(key);
    if (!plane || this.readOnly.has(key)) return;
    for (const { writes: chunk, settled } of plane.writeMany(writes)) {
      this.track(chunk.length, settled.then(
        () => undefined,
        (error: unknown) => {
          if (this.planes.get(key) !== plane || this.closed) return;
          this.refusals += chunk.length;
          const said = error instanceof Error && error.message ? error.message : "Terminus did not take it";
          for (const write of chunk) this.refuse({ pageId: pageOfRef(write), reason: "refused", message: said });
          this.whole = true;
          this.scheduleProjection();
        },
      ));
    }
  }

  /** Counts writes on their way until they settle. */
  private track(count: number, settling: Promise<void>): void {
    this.inFlight += count;
    const tracked: Promise<void> = settling.finally(() => {
      this.writing.delete(tracked);
      this.inFlight -= count;
      this.updateSyncStatus();
    });
    this.writing.add(tracked);
    this.updateSyncStatus();
  }

  /** Hands a record's write to its plane. */
  private write(key: string, write: RecordWrite): void {
    const plane = this.planes.get(key);
    if (!plane || this.readOnly.has(key)) return;
    // A paragraph or a checkpoint of a page nothing reads yet — one just
    // made, before it is shown — goes through its page's reading, held
    // until the write settles.
    const pageId = plane.places(write) ? undefined : pageOfRef(write);
    const reading = pageId === undefined ? null : write.collection === "blocks" ? this.openBody(pageId) : write.collection === "versions" ? this.openHistory(pageId) : null;
    const sent = plane.write(write);
    if (reading) void sent.finally(reading.release).catch(() => undefined);
    this.track(1, sent.then(
      () => undefined,
      (error: unknown) => {
        // A plane let go of (a space left) drops what was on its way there;
        // anything else was refused for good, and its collection took it back.
        if (this.planes.get(key) !== plane || this.closed) return;
        this.refusals += 1;
        const said = error instanceof Error && error.message ? error.message : "Terminus did not take it";
        this.refuse({ pageId: pageOfRef(write), reason: "refused", message: said });
      },
    ));
  }

  onChange(listener: (state: WorkspaceState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) listener(this.state);
  }

  private updateSyncStatus(): void {
    const next: SyncStatus = this.writing.size
      ? (globalThis.navigator?.onLine === false ? "offline" : "saving")
      : this.refusals ? "refused" : "saved";
    if (next === this.syncStatus) return;
    this.syncStatus = next;
    for (const listener of this.syncListeners) listener(next);
  }

  /** Whether there are writes Terminus does not have yet. */
  get unsaved(): boolean {
    return this.writing.size > 0;
  }

  /** How many writes Terminus does not have yet. */
  get pending(): number {
    return this.inFlight;
  }

  /** Hears of each change that was not kept. */
  onRefusal(listener: (refusal: Refusal) => void): () => void {
    this.refusalListeners.add(listener);
    return () => this.refusalListeners.delete(listener);
  }

  private refuse(refusal: Refusal): void {
    for (const listener of this.refusalListeners) listener(refusal);
  }

  onSyncStatus(listener: (status: SyncStatus) => void): () => void {
    this.syncListeners.add(listener);
    listener(this.syncStatus);
    return () => this.syncListeners.delete(listener);
  }

  /** Resolves once every write so far is stored. Throws when one was refused
   *  meanwhile, or when some are still on their way after FLUSH_WAIT_MS: they
   *  go on trying. */
  async flush(): Promise<void> {
    const refused = this.refusals;
    const deadline = Date.now() + FLUSH_WAIT_MS;
    while (this.writing.size && Date.now() < deadline) {
      await Promise.race([
        Promise.all([...this.writing]),
        new Promise((resolve) => globalThis.setTimeout(resolve, Math.max(0, deadline - Date.now()))),
      ]);
    }
    if (this.refusals > refused) throw new Error("Terminus refused some of these changes: they were taken back.");
    if (this.writing.size) throw new Error("Some changes are not saved yet: they go on trying.");
  }

  /** Shares a page tree through a Terminus space: the space is read first,
   *  then the page's home becomes it, so it is copied in whole (see
   *  `transact`), and from then on every member of the space reads and
   *  writes it there. */
  async sharePageTree(pageId: string, spaceId: string): Promise<void> {
    if (!this.state.pages[pageId]) throw new Error("Page no longer exists");
    await this.addSpace(spaceId);
    // Copied in whole, rows and all: read first.
    const release = await this.loadSubtree(pageId);
    try {
      const page = this.state.pages[pageId];
      if (!page) throw new Error("Page no longer exists");
      if (page.share_space_id !== spaceId) this.transact([{ type: "set", path: ["pages", pageId, "share_space_id"], value: spaceId }]);
      await this.flush();
    } finally {
      release();
    }
  }

  /** Stops sharing a page tree: it comes back to the member's own plane, whole,
   *  and leaves the space, whose members lose it. */
  async stopSharing(pageId: string): Promise<void> {
    if (!this.state.pages[pageId]?.share_space_id) return;
    const release = await this.loadSubtree(pageId);
    try {
      this.transact([{ type: "delete", path: ["pages", pageId, "share_space_id"] }]);
      await this.flush();
    } finally {
      release();
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    try {
      await this.flush();
    } finally {
      // A last save that fails goes on trying in the collections' own queue
      // for as long as the page is open; a document nobody holds stops here.
      this.closed = true;
      if (this.projection) clearTimeout(this.projection);
      for (const { letGo } of this.readings.values()) if (letGo) clearTimeout(letGo);
      this.readings.clear();
      for (const stop of this.stops.values()) stop();
      this.stops.clear();
      for (const plane of this.planes.values()) void plane.close();
      this.planes.clear();
      this.listeners.clear();
      this.syncListeners.clear();
      this.refusalListeners.clear();
    }
  }
}
