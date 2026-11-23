// @effect-diagnostics globalTimers:off cryptoRandomUUID:off -- The shared client editor uses native debounce and command identifiers.
import { CommandId } from "@t3tools/contracts";
import {
  AliceWorkObjectId,
  type AliceNoteChange,
  type AliceRevision,
} from "@t3tools/contracts/alice/domain";
import {
  AliceMutateNotesInput,
  AliceNotePageFields,
  type AliceGetNoteResult,
  type AliceListNotesResult,
  type AliceMutateNotesResult,
  type AliceNoteBlock,
  type AliceNoteHistoryEntry,
  type AliceNoteMutation,
  type AliceNotePage,
} from "@t3tools/contracts/alice/notes";
import { newPage, normalizeBlockTree } from "@t3tools/notes/core/block-tree";
import type { NotePage, WorkspaceMutation, WorkspacePreferences } from "@t3tools/notes/core/types";
import { sameValue, WorkspaceHistory } from "@t3tools/notes/core/workspace-history";
import { applyMutations, emptyWorkspace } from "@t3tools/notes/core/workspace-state";
import { pageChanges } from "@t3tools/notes/platform/records";
import * as Schema from "effect/Schema";

import type { AliceNotesSaveStatus } from "./aliceNotes.ts";

type LiveBlock = Exclude<AliceNoteBlock, { data: null }>;
type ConfirmedPage = {
  readonly page: NotePage;
  readonly revision: AliceRevision;
  readonly lifecycle: AliceNotePage["lifecycle"];
};
type LoadedPage = {
  readonly page: AliceGetNoteResult["page"];
  readonly blocks: ReadonlyMap<string, LiveBlock>;
  readonly history: readonly AliceNoteHistoryEntry[];
};

export interface AliceNotesEditorTransport {
  readonly read: (id: AliceWorkObjectId) => Promise<LoadedPage>;
  readonly list: (after: AliceWorkObjectId | null) => Promise<AliceListNotesResult>;
  readonly mutate: (input: AliceMutateNotesInput) => Promise<AliceMutateNotesResult>;
}

const validChange = Schema.is(AliceMutateNotesInput);
const validId = Schema.is(AliceWorkObjectId);
const fields = new Set(Object.keys(AliceNotePageFields.fields));
const localPath = new Set(["roots", "preferences", "versions"]);

function project(page: AliceNotePage, blocks?: LoadedPage["blocks"]): NotePage {
  const { id, title, createdAt, updatedAt, createdBy, updatedBy } = page;
  const initial = newPage(
    id,
    "document",
    null,
    {
      now: createdAt,
      author: createdBy.actor === "alice" ? "Silan" : createdBy.principalId,
    },
    `block_${id}_root`,
  );
  return {
    ...initial,
    ...Object.fromEntries(Object.entries(page.fields ?? {}).filter(([, value]) => value !== null)),
    title,
    updated_at: updatedAt,
    updated_by: updatedBy.actor === "alice" ? "Silan" : updatedBy.principalId,
    ...(page.lifecycle === "active" ? {} : { archived: true }),
    block_tree: blocks
      ? normalizeBlockTree({
          by_id: Object.fromEntries([...blocks].map(([id, { data }]) => [id, data])),
        })
      : { by_id: {} },
    ...(blocks ? {} : { body_unread: true }),
  };
}

function mutationFor(
  objectId: AliceWorkObjectId,
  before: ConfirmedPage | undefined,
  local: NotePage | undefined,
): AliceNoteMutation | null {
  const exists = local && !local.archived;
  if (!before && !exists) return null;
  if (before && !exists) {
    return before.lifecycle === "active"
      ? { action: "trash", objectId, expectedRevision: before.revision }
      : null;
  }
  if (before?.lifecycle !== undefined && before.lifecycle !== "active") {
    return { action: "restore", objectId, expectedRevision: before.revision };
  }
  const { block_tree: tree, title } = local!;
  const old = before?.page.block_tree.by_id ?? {};
  const blocks: NonNullable<Extract<AliceNoteMutation, { action: "edit" }>["blocks"]>[number][] =
    [];
  for (const [id, block] of Object.entries(tree.by_id)) {
    if (block !== old[id] && !sameValue(block, old[id])) {
      // Workspace values can have optional properties explicitly set to undefined.
      blocks.push({ action: "put", block: JSON.parse(JSON.stringify(block)) });
    }
  }
  for (const id of Object.keys(old)) {
    if (!tree.by_id[id]) blocks.push({ action: "delete", blockId: id });
  }
  const patch = Object.fromEntries(
    [...fields].flatMap((name) => {
      const key = name as keyof NotePage;
      const value = local![key];
      return sameValue(before?.page[key], value) ? [] : [[key, value ?? null]];
    }),
  );
  const changes = {
    ...(Object.keys(patch).length ? { fields: JSON.parse(JSON.stringify(patch)) } : {}),
    ...(blocks.length ? { blocks } : {}),
  };
  if (!before) return { action: "create", objectId, title, ...changes };
  const renamed = before.page.title !== title;
  return renamed || blocks.length || changes.fields
    ? {
        action: "edit",
        objectId,
        expectedRevision: before.revision,
        ...(renamed ? { title } : {}),
        ...changes,
      }
    : null;
}

function errorTag(error: unknown) {
  return typeof error === "object" && error !== null && "_tag" in error ? error._tag : null;
}

interface PendingSave {
  readonly input: AliceMutateNotesInput;
  readonly pages: ReadonlyMap<AliceWorkObjectId, NotePage | undefined>;
}

export class AliceNotesEditor {
  readonly history = new WorkspaceHistory();
  private readonly listeners = new Set<() => void>();
  private readonly confirmed = new Map<AliceWorkObjectId, ConfirmedPage>();
  private readonly summaries = new Map<AliceWorkObjectId, AliceNotePage>();
  private readonly blockAuthors = new Map<AliceWorkObjectId, LoadedPage["blocks"]>();
  private readonly dirty = new Set<AliceWorkObjectId>();
  private readonly deferredChanges = new Map<AliceWorkObjectId, AliceNoteChange>();
  private readonly deleted = new Set<AliceWorkObjectId>();
  private readonly reads = new Map<AliceWorkObjectId, Promise<void>>();
  private workspace = emptyWorkspace();
  private pending: PendingSave | null = null;
  private composing = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private snapshot = {
    status: "saved" as AliceNotesSaveStatus,
    nextCursor: null as AliceWorkObjectId | null,
    listing: false,
    listError: false,
    loads: new Map<AliceWorkObjectId, "loading" | "error">() as ReadonlyMap<
      AliceWorkObjectId,
      "loading" | "error"
    >,
    history: new Map<AliceWorkObjectId, LoadedPage["history"]>() as ReadonlyMap<
      AliceWorkObjectId,
      LoadedPage["history"]
    >,
  };

  private readonly transport: AliceNotesEditorTransport;

  constructor(transport: AliceNotesEditorTransport) {
    this.transport = transport;
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  readonly getSnapshot = () => this.snapshot;
  readonly getState = () => this.workspace;

  readonly canEdit = (pageId: string) => {
    if (!validId(pageId)) return false;
    const page = this.workspace.pages[pageId];
    const header = this.summaries.get(pageId);
    return Boolean(page && !page.body_unread && !page.archived && !header?.readOnly);
  };

  readonly blockStamp = (pageId: string, blockId: string) => {
    if (!validId(pageId)) return null;
    const block = this.blockAuthors.get(pageId)?.get(blockId);
    const entry = this.snapshot.history
      .get(pageId)
      ?.find(({ revision }) => revision === block?.revision);
    return block && entry
      ? {
          at: entry.createdAt,
          by: block.updatedBy.actor === "alice" ? "Silan" : block.updatedBy.principalId,
        }
      : null;
  };

  private publish(patch?: Partial<typeof this.snapshot>) {
    if (patch) this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  readonly setComposing = (composing: boolean) => {
    if (this.composing === composing) return;
    this.composing = composing;
    if (!composing && this.snapshot.status === "dirty") this.schedule();
  };

  readonly setPreference = <K extends keyof WorkspacePreferences>(
    key: K,
    value: WorkspacePreferences[K],
  ) => {
    this.workspace = {
      ...this.workspace,
      preferences: { ...this.workspace.preferences, [key]: value },
    };
    this.publish();
  };

  // Roots and per-client preferences can change without writing a work object.
  readonly commit = (writes: WorkspaceMutation[], record = true) => {
    const ids = new Set<AliceWorkObjectId>();
    for (const { path } of writes) {
      if (localPath.has(path[0]!)) continue;
      const id = path[1];
      if (path[0] !== "pages" || !validId(id)) return;
      const header = this.summaries.get(id);
      if (header?.readOnly || this.workspace.pages[id]?.body_unread) return;
      ids.add(id);
    }
    const before = this.workspace;
    this.workspace = applyMutations(before, writes);
    if (this.workspace === before) return;
    if (record) this.history.record(before, this.workspace, writes);
    for (const id of ids) this.dirty.add(id);
    const { status } = this.snapshot;
    if (ids.size && (status === "saved" || status === "dirty" || status === "invalid")) {
      this.publish({ status: "dirty" });
      this.schedule();
    } else this.publish();
  };

  private schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.save();
    }, 450);
  }

  async list(after: AliceWorkObjectId | null = null) {
    if (this.snapshot.listing) return;
    this.publish({ listing: true, listError: false });
    try {
      const result = await this.transport.list(after);
      const pages = { ...this.workspace.pages };
      for (const header of result.pages) {
        if (this.deleted.has(header.id)) continue;
        const previous = this.summaries.get(header.id);
        if (previous && previous.revision > header.revision) continue;
        this.summaries.set(header.id, header);
        if (!pages[header.id] || pages[header.id]?.body_unread) pages[header.id] = project(header);
      }
      this.workspace = { ...this.workspace, pages };
      this.publish({ listing: false, nextCursor: result.nextCursor });
    } catch {
      this.publish({ listing: false, listError: true });
    }
  }

  async observeChanges(changes: readonly AliceNoteChange[]) {
    await Promise.all(
      changes.map(async (change) => {
        const { objectId: id, revision, lifecycle } = change;
        if (this.deleted.has(id) || (this.confirmed.get(id)?.revision ?? 0) >= revision) return;
        if (this.dirty.has(id)) {
          this.flagConflict(change);
          return;
        }
        if (lifecycle === null) {
          this.deleted.add(id);
          this.confirmed.delete(id);
          this.summaries.delete(id);
          this.blockAuthors.delete(id);
          this.workspace = applyMutations(this.workspace, [
            { type: "delete", path: ["pages", id] },
          ]);
          const history = new Map(this.snapshot.history);
          history.delete(id);
          this.publish({ history });
          return;
        }
        const inFlight = this.reads.has(id);
        await this.refresh(id);
        if (inFlight && (this.confirmed.get(id)?.revision ?? 0) < revision) await this.refresh(id);
        if (this.dirty.has(id) && (this.confirmed.get(id)?.revision ?? 0) < revision) {
          this.flagConflict(change);
        }
      }),
    );
  }

  private flagConflict(change: AliceNoteChange) {
    if (this.snapshot.status === "saving" || this.pending?.pages.has(change.objectId)) {
      const previous = this.deferredChanges.get(change.objectId);
      if (!previous || previous.revision < change.revision) {
        this.deferredChanges.set(change.objectId, change);
      }
      return;
    }
    clearTimeout(this.timer);
    this.publish({ status: "conflict" });
  }

  private async applyDeferredChanges() {
    if (this.pending || !this.deferredChanges.size) return;
    const changes = [...this.deferredChanges.values()];
    this.deferredChanges.clear();
    await this.observeChanges(changes);
  }

  pageLoadStatus(id: AliceWorkObjectId) {
    return this.snapshot.loads.get(id) ?? "idle";
  }

  hasCurrentPage(id: AliceWorkObjectId) {
    const confirmed = this.confirmed.get(id);
    const summary = this.summaries.get(id);
    return confirmed !== undefined && (!summary || summary.revision <= confirmed.revision);
  }

  readonly readPage = (id: string) => {
    if (!validId(id)) return Promise.resolve();
    return this.refresh(id, false);
  };

  refresh(id: AliceWorkObjectId, force = true): Promise<void> {
    if (this.deleted.has(id) || this.dirty.has(id) || (!force && this.confirmed.has(id))) {
      return Promise.resolve();
    }
    const reading = this.reads.get(id);
    if (reading) return reading;
    const load = this.transport
      .read(id)
      .then((loaded) => {
        if (!this.deleted.has(id) && !this.dirty.has(id)) this.accept(loaded);
        const loads = new Map(this.snapshot.loads);
        loads.delete(id);
        this.snapshot = { ...this.snapshot, loads };
      })
      .catch((error: unknown) => {
        if (
          !this.dirty.has(id) &&
          errorTag(error) === "AliceNoteError" &&
          error &&
          typeof error === "object" &&
          "reason" in error &&
          error.reason === "notFound"
        ) {
          this.confirmed.delete(id);
          this.summaries.delete(id);
          this.blockAuthors.delete(id);
          this.workspace = applyMutations(this.workspace, [
            { type: "delete", path: ["pages", id] },
          ]);
        }
        this.snapshot = { ...this.snapshot, loads: new Map(this.snapshot.loads).set(id, "error") };
      })
      .finally(() => {
        this.reads.delete(id);
        this.publish();
      });
    this.reads.set(id, load);
    this.publish({ loads: new Map(this.snapshot.loads).set(id, "loading") });
    return load;
  }

  private accept(loaded: LoadedPage) {
    const id = loaded.page.id;
    const before = this.confirmed.get(id);
    if (before && before.revision > loaded.page.revision) return;
    const remote = project(loaded.page, loaded.blocks);
    const changes = pageChanges(id, before?.page, remote);
    const previous = this.workspace;
    const historical = this.snapshot.history.get(id);
    const history = new Map(this.snapshot.history).set(
      id,
      loaded.history.length ? loaded.history : (historical ?? []),
    );
    this.summaries.set(id, loaded.page);
    this.blockAuthors.set(id, loaded.blocks);
    this.confirmed.set(id, {
      revision: loaded.page.revision,
      lifecycle: loaded.page.lifecycle,
      page: remote,
    });
    if (changes.length) {
      this.workspace = { ...this.workspace, pages: { ...this.workspace.pages, [id]: remote } };
      const newer = loaded.history.filter(
        ({ revision }) => before && revision > before.revision && revision <= loaded.page.revision,
      );
      if (
        before &&
        loaded.page.revision === before.revision + 1 &&
        newer[0]?.author.actor === "alice" &&
        newer[0].action === "edit"
      ) {
        this.history.boundary({ view: id, focus: null });
        this.history.record(
          { ...previous, pages: { ...previous.pages, [id]: before.page } },
          this.workspace,
          changes,
          "alice",
        );
        this.history.checkpoint();
      }
    }
    this.snapshot = { ...this.snapshot, history };
  }

  readonly save = async () => {
    const { status } = this.snapshot;
    if (this.composing || status === "saving" || status === "conflict") return;
    clearTimeout(this.timer);
    if (!this.pending) {
      const changes = [...this.dirty].flatMap((id) => {
        const mutation = mutationFor(id, this.confirmed.get(id), this.workspace.pages[id]);
        if (mutation) return [mutation];
        this.dirty.delete(id);
        return [];
      });
      if (!changes.length) {
        this.publish({ status: "saved" });
        return;
      }
      const input = { commandId: CommandId.make(crypto.randomUUID()), mutations: changes };
      if (!validChange(input)) {
        this.publish({ status: "invalid" });
        return;
      }
      this.pending = {
        input,
        pages: new Map(changes.map(({ objectId }) => [objectId, this.workspace.pages[objectId]])),
      };
    }

    const pending = this.pending;
    this.publish({ status: "saving" });
    try {
      const result = await this.transport.mutate(pending.input);
      const returned = new Map(result.changes.map((change) => [change.objectId, change]));
      if (
        result.receipt.commandId !== pending.input.commandId ||
        result.receipt.operation !== "mutateNotes" ||
        returned.size !== pending.input.mutations.length ||
        pending.input.mutations.some((mutation) => {
          const change = returned.get(mutation.objectId);
          const expected = "expectedRevision" in mutation ? mutation.expectedRevision + 1 : 1;
          return !change?.lifecycle || change.revision !== expected;
        })
      )
        throw new Error("The Notes receipt did not match the submitted command.");

      for (const mutation of pending.input.mutations) {
        const { objectId: id, action } = mutation;
        const { revision, lifecycle } = returned.get(id)!;
        const page =
          action === "trash" || action === "restore"
            ? this.confirmed.get(id)?.page
            : pending.pages.get(id);
        if (!page || !lifecycle) continue;
        this.confirmed.set(id, { page, revision, lifecycle });
        if (!mutationFor(id, this.confirmed.get(id), this.workspace.pages[id]))
          this.dirty.delete(id);
      }
      this.pending = null;
      this.publish({ status: this.dirty.size ? "dirty" : "saved" });
      if (this.dirty.size) this.schedule();
    } catch (error) {
      const tag = errorTag(error);
      if (tag === "AliceRevisionConflictError") {
        this.pending = null;
        this.publish({ status: "conflict" });
      } else if (
        tag === "AliceNoteError" ||
        tag === "AliceCommandConflictError" ||
        tag === "AliceAccessDeniedError"
      ) {
        this.pending = null;
        this.publish({ status: "invalid" });
      } else {
        // An interrupted RPC can have committed. Retry the same command before sending another.
        this.publish({ status: "error" });
      }
    } finally {
      await this.applyDeferredChanges();
    }
  };

  readonly reconcile = async () => {
    if (this.snapshot.status !== "conflict") return;
    this.publish({ status: "saving" });
    try {
      const loaded = await Promise.all(
        [...this.dirty].filter((id) => this.confirmed.has(id)).map((id) => this.transport.read(id)),
      );
      if (loaded.some(({ page }) => page.readOnly || page.lifecycle !== "active")) {
        this.publish({ status: "conflict" });
        return;
      }
      for (const remote of loaded) {
        const id = remote.page.id;
        const local = this.workspace.pages[id];
        const intent = pageChanges(id, this.confirmed.get(id)?.page, local);
        this.accept(remote);
        this.workspace = applyMutations(this.workspace, intent);
      }
      this.publish({ status: "dirty" });
      await this.save();
    } catch {
      this.publish({ status: "conflict" });
    } finally {
      await this.applyDeferredChanges();
    }
  };
}
