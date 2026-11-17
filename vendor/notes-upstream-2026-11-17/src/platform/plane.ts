import { db, LIMITS, type CollectionHandle, type LiveCollection, type OpenPublication, type RecordPatch, type Where } from "@terminus-ai/sdk";
import app from "../../schema";
import { COLLECTIONS, emptyPlane, SPACE_COLLECTIONS, type NotesCollection, type PlaneChanges, type PlaneRecords, type RecordRef, type RecordValue, type RecordWrite } from "./records";

/** Every collection Notes keeps, by name: the handles schema.ts answers. */
const HANDLES: Readonly<Record<NotesCollection, CollectionHandle<RecordValue>>> = {
  pages: app.pages,
  blocks: app.blocks,
  versions: app.versions,
  workspace_settings: app.workspace_settings,
};

const isObject = (value: unknown): value is RecordValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** One plane of Notes' records — the member's own, or a space's — as the
 *  SDK's live collections hold it: what Terminus has, with this window's
 *  writes over it until they land. A write goes to its collection, which
 *  shows it at once, queues it behind any write of that record still on its
 *  way, sends it, and tries again while it cannot be sent; a rich-text field
 *  it sets merges with whatever anyone else typed since the runs the window
 *  showed. Nothing is merged or kept here. */
/** The key a database's rows are read under (`openPages`). */
export const rowsKey = (databaseId: string): string => `rows:${databaseId}`;
/** The key a page's paragraphs are read under (`openQuery`). */
export const bodyKey = (pageId: string): string => `body:${pageId}`;
/** The key a page's history is read under (`openQuery`). */
export const historyKey = (pageId: string): string => `history:${pageId}`;

export class Plane {
  private constructor(
    private readonly live: ReadonlyMap<NotesCollection, LiveCollection<RecordValue>>,
    /** The collections themselves, which take writes as transactions; none
     *  through a publication. */
    private readonly handles: ReadonlyMap<NotesCollection, CollectionHandle<RecordValue>> | null,
  ) {}

  /** The member's own records, or a space's (`spaceId`): settings are the
   *  member's own alone. */
  static async open(spaceId?: string): Promise<Plane> {
    const names: readonly NotesCollection[] = spaceId ? SPACE_COLLECTIONS : COLLECTIONS;
    const handles = new Map(names.map((name) => [name, spaceId ? HANDLES[name].in(spaceId) : HANDLES[name]]));
    // A database's rows are read only while it is open, a page's paragraphs
    // and history only while it is shown (`openQuery`).
    const read = names.filter((name) => name !== "blocks" && name !== "versions");
    const settled = await Promise.allSettled(read.map((name) => (name === "pages"
      ? handles.get(name)!.live({ where: { database_id: { exists: false } } })
      : handles.get(name)!.live())));
    const opened = settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
    const refused = settled.find((result) => result.status === "rejected");
    if (refused) {
      await Promise.all(opened.map((live) => live.close().catch(() => undefined)));
      throw refused.reason;
    }
    return new Plane(new Map(read.map((name, index) => [name, opened[index]])), handles);
  }

  /** A published page's records (spec/notes-publish): its page and its
   *  paragraphs, live through its publication, which its visitor writes
   *  where it lets them. */
  static async ofPublication(open: OpenPublication): Promise<Plane> {
    const names = ["pages", "blocks"] as const satisfies readonly NotesCollection[];
    const opened = await Promise.all(names.map((name) => open.live<RecordValue>(name)));
    return new Plane(new Map(names.map((name, index) => [name, opened[index]])), null);
  }

  /** Queries beside the plane's own (`openQuery`), by key: a database's
   *  rows, the rows the page list shows of one, a page read by its id, a
   *  page's paragraphs, the paragraphs that link to one. */
  private readonly sources = new Map<string, { collection: NotesCollection; live: LiveCollection<RecordValue> }>();
  /** The queries on their way (`openQuery`), by key. */
  private readonly opening = new Map<string, Promise<void>>();
  /** The last of the writes held until the queries on their way open, once
   *  it is handed to its collection; none while no write is held. */
  private queue: Promise<void> | null = null;
  /** The records the plane shows, and who hears of them (`watch`). */
  private held: Map<NotesCollection, Map<string, RecordValue>> | null = null;
  private listener: ((records: PlaneRecords, changed: PlaneChanges) => void) | null = null;
  private readonly stops: Array<() => void> = [];

  private current(): PlaneRecords {
    return { ...emptyPlane(), ...Object.fromEntries(this.held ?? []) };
  }

  /** Where a collection's records are shown: its own query, and those
   *  beside it. */
  private sourcesOf(collection: NotesCollection): LiveCollection<RecordValue>[] {
    const own = this.live.get(collection);
    const beside = [...this.sources.values()].filter((source) => source.collection === collection).map((source) => source.live);
    return own ? [own, ...beside] : beside;
  }

  /** A record as the plane shows it: from whichever query holds it. */
  private shown(collection: NotesCollection, id: string): RecordValue | undefined {
    for (const live of this.sourcesOf(collection)) {
      const value = live.get(id);
      if (isObject(value)) return value;
    }
    return undefined;
  }

  /** When a record was last written, and by whom, as the platform stamped
   *  it: none for one not yet written there, or not shown. */
  stampOf(collection: NotesCollection, id: string): { at: string; by: string | null } | null {
    for (const live of this.sourcesOf(collection)) {
      const row = live.records.find((record) => record.id === id);
      if (row?.updatedAt) return { at: row.updatedAt, by: row.updatedByUserId };
    }
    return null;
  }

  private readAll(collection: NotesCollection): Map<string, RecordValue> {
    const read = new Map<string, RecordValue>();
    for (const live of this.sourcesOf(collection)) {
      for (const row of live.records) if (isObject(row.value) && !read.has(row.id)) read.set(row.id, row.value);
    }
    return read;
  }

  /** Hears one live collection's events as the records they change. */
  private follow(collection: NotesCollection, live: LiveCollection<RecordValue>): () => void {
    return live.subscribe((_records, event) => {
      const id = event.type === "change" ? (event.change.operation === "reset" ? null : event.change.recordId)
        : event.type === "optimistic" || event.type === "rollback" ? event.id
        : event.type === "snapshot" ? null
        : undefined;
      if (id === undefined || !this.held) return;
      if (id === null) {
        this.held.set(collection, this.readAll(collection));
        this.listener?.(this.current(), { [collection]: "all" });
        return;
      }
      this.reread(collection, [id]);
    }, { immediate: false });
  }

  private reread(collection: NotesCollection, ids: Iterable<string>): void {
    const records = this.held?.get(collection);
    if (!records) return;
    const changed = new Set<string>();
    for (const id of ids) {
      const value = this.shown(collection, id);
      if (value === records.get(id)) continue;
      if (value) records.set(id, value);
      else records.delete(id);
      changed.add(id);
    }
    if (changed.size) this.listener?.(this.current(), { [collection]: changed });
  }

  /** What the plane holds now, this window's writes over it; then again,
   *  each time a collection changes, with the records that changed: the one
   *  record an event names, or the whole collection, read afresh, after a
   *  snapshot or a reset. A page is shown from whichever of the plane's
   *  queries holds it. */
  watch(listener: (records: PlaneRecords, changed: PlaneChanges) => void): () => void {
    const names = new Set<NotesCollection>([...this.live.keys(), ...(this.handles?.keys() ?? [])]);
    this.held = new Map([...names].map((name) => [name, this.readAll(name)]));
    this.listener = listener;
    listener(this.current(), "all");
    for (const [name, live] of this.live) this.stops.push(this.follow(name, live));
    for (const { collection, live } of this.sources.values()) this.stops.push(this.follow(collection, live));
    return () => {
      this.listener = null;
      for (const stop of this.stops.splice(0)) stop();
    };
  }

  /** Reads more of a collection, beside the plane's own: the records
   *  `where` finds, kept live under `key` until `closeQuery`. What it brings
   *  is heard of as changed. */
  openQuery(collection: NotesCollection, key: string, where: Where): Promise<void> {
    const handle = this.handles?.get(collection);
    if (!handle) return Promise.reject(new Error("This plane reads only what it holds"));
    if (this.sources.has(key)) return Promise.resolve();
    const pending = this.opening.get(key);
    if (pending) return pending;
    const opened = handle.live({ where }).then((live) => {
      this.sources.set(key, { collection, live });
      if (this.listener) this.stops.push(this.follow(collection, live));
      this.reread(collection, live.records.map((row) => row.id));
    }).finally(() => this.opening.delete(key));
    this.opening.set(key, opened);
    return opened;
  }

  /** Stops reading what `openQuery` read under `key`: a record no other
   *  query holds leaves the plane. */
  closeQuery(key: string): void {
    const source = this.sources.get(key);
    if (!source) return;
    this.sources.delete(key);
    const ids = source.live.records.map((row) => row.id);
    void source.live.close();
    this.reread(source.collection, ids);
  }

  /** A record as the plane shows it now: what the next write is made over. */
  get(ref: RecordRef): RecordValue | undefined {
    return this.shown(ref.collection, ref.id);
  }

  /** The live collection a write goes through: the one showing the record;
   *  one made goes where it will be read — a row through its database's
   *  rows, a paragraph or a checkpoint through its page's. */
  private liveFor(write: RecordWrite): LiveCollection<RecordValue> | undefined {
    const holder = this.sourcesOf(write.collection).find((live) => isObject(live.get(write.id)));
    if (holder) return holder;
    const value = write.action === "put" ? write.value as { database_id?: unknown; page?: unknown } : {};
    const home = write.collection === "pages" && typeof value.database_id === "string" ? rowsKey(value.database_id)
      : write.collection === "blocks" && typeof value.page === "string" ? bodyKey(value.page)
      : write.collection === "versions" && typeof value.page === "string" ? historyKey(value.page)
      : null;
    return (home ? this.sources.get(home)?.live : undefined) ?? this.live.get(write.collection) ?? this.sourcesOf(write.collection)[0];
  }

  /** Whether a write has a collection to go through now: a paragraph of a
   *  page whose paragraphs nothing reads yet, in a plane that reads none,
   *  has none. */
  places(write: RecordWrite): boolean {
    return Boolean(this.liveFor(write));
  }

  /** Hands a write to its collection; settles once it is stored, or refused
   *  for good (and taken back off the screen). A write with no collection to
   *  go through while queries are on their way — a new page's first
   *  paragraph, made before its page's paragraphs are read — waits for them
   *  to open, and every write after it waits its turn, so each record's
   *  writes reach it in the order they were made. */
  write(write: RecordWrite): Promise<unknown> {
    const live = this.queue ? undefined : this.liveFor(write);
    if (live) return this.send(live, write);
    if (!this.queue && !this.opening.size) return Promise.reject(new Error(`This plane keeps no ${write.collection}`));
    let sent: Promise<unknown> = Promise.resolve();
    const turn = Promise.all([this.queue, ...this.opening.values()].map((before) => before?.catch(() => undefined))).then(() => {
      const opened = this.liveFor(write);
      sent = opened ? this.send(opened, write) : Promise.reject(new Error(`This plane keeps no ${write.collection}`));
    });
    this.queue = turn;
    void turn.then(() => {
      if (this.queue === turn) this.queue = null;
    });
    return turn.then(() => sent);
  }

  private send(live: LiveCollection<RecordValue>, write: RecordWrite): Promise<unknown> {
    if (write.action === "put") return live.put(write.id, write.value);
    if (write.action === "delete") return live.delete(write.id);
    return live.patch(write.id, write.patch as RecordPatch<RecordValue>, write.base ? { base: write.base } : {});
  }

  /** The records of a collection `where` finds, `limit` at most, read once
   *  from Terminus (or the device's copy): nothing the plane shows. */
  async find(collection: NotesCollection, where: Where, limit: number): Promise<RecordValue[]> {
    const handle = this.handles?.get(collection);
    if (!handle) return [];
    const page = await handle.find(where, { limit });
    return page.records.map((record) => record.value);
  }

  /** The records of a collection whose searched fields hold `text`'s
   *  words, `limit` at most, read once: nothing the plane shows. */
  async search(collection: NotesCollection, text: string, limit: number): Promise<Array<{ id: string; value: RecordValue }>> {
    const handle = this.handles?.get(collection);
    if (!handle) return [];
    const page = await handle.search(text, { limit });
    return page.records.map((record) => ({ id: record.id, value: record.value }));
  }

  /** Whether the plane takes many writes as transactions (`writeMany`). */
  get transacts(): boolean {
    return this.handles !== null;
  }

  /** Many writes at once — a database deleted, a long paste — as
   *  transactions of as many as Terminus takes in one, each a durable unit,
   *  all handed over now. One at a time through the live collections, each
   *  write would cost more the more of them are on their way; the
   *  collections hear these as Terminus stores them. Each transaction
   *  settles once stored, or refused for good, and its writes with it. */
  writeMany(writes: readonly RecordWrite[]): Array<{ writes: readonly RecordWrite[]; settled: Promise<unknown> }> {
    const handles = this.handles;
    if (!handles) throw new Error("This plane takes its writes one at a time");
    const chunks: RecordWrite[][] = [];
    for (let at = 0; at < writes.length; at += LIMITS.transactionOperations) chunks.push(writes.slice(at, at + LIMITS.transactionOperations));
    return chunks.map((chunk) => ({
      writes: chunk,
      settled: db.transact(chunk.map((write) => {
        const handle = handles.get(write.collection);
        if (!handle) throw new Error(`This plane keeps no ${write.collection}`);
        if (write.action === "put") return handle.putWrite(write.id, write.value);
        if (write.action === "delete") return handle.deleteWrite(write.id);
        return handle.patchWrite(write.id, write.patch as RecordPatch<RecordValue>, write.base ? { base: write.base } : {});
      })),
    }));
  }

  async close(): Promise<void> {
    await Promise.all([...this.live.values(), ...[...this.sources.values()].map((source) => source.live)].map((live) => live.close().catch(() => undefined)));
  }
}
