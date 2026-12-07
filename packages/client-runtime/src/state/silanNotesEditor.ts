// @effect-diagnostics globalTimers:off cryptoRandomUUID:off -- The shared client editor uses native debounce and command identifiers.
import { CommandId } from "@t3tools/contracts";
import {
  SilanRevision,
  SilanWorkObjectId,
  type SilanNoteChange,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanMutateNotesInput,
  SilanNotePageFields,
  type SilanGetNoteResult,
  type SilanListNotesResult,
  type SilanMutateNotesResult,
  type SilanNoteBlock,
  type SilanNoteHistoryEntry,
  type SilanNoteMutation,
  type SilanNotePage,
} from "@t3tools/contracts/silan/notes";
import { newPage, normalizeBlockTree } from "@t3tools/notes/core/block-tree";
import { descendantPageIds } from "@t3tools/notes/core/page-tree";
import type { NotePage, WorkspaceMutation, WorkspacePreferences } from "@t3tools/notes/core/types";
import { sameValue, WorkspaceHistory } from "@t3tools/notes/core/workspace-history";
import { applyMutations, emptyWorkspace } from "@t3tools/notes/core/workspace-state";
import { pageChanges } from "@t3tools/notes/platform/records";
import * as Schema from "effect/Schema";

import type { SilanNotesSaveStatus } from "./silanNotes.ts";

export type SilanNoteLiveBlock = Exclude<SilanNoteBlock, { data: null }>;
type LiveBlock = SilanNoteLiveBlock;
type ConfirmedPage = {
  readonly page: NotePage;
  readonly revision: SilanRevision;
  readonly lifecycle: SilanNotePage["lifecycle"];
};
type LoadedPage = {
  readonly page: SilanGetNoteResult["page"];
  readonly blocks: ReadonlyMap<string, LiveBlock>;
  readonly history: readonly SilanNoteHistoryEntry[];
};

export interface SilanNotesEditorTransport {
  readonly read: (id: SilanWorkObjectId) => Promise<LoadedPage>;
  readonly list: (
    after: SilanWorkObjectId | null,
    lifecycle?: SilanNotePage["lifecycle"],
  ) => Promise<SilanListNotesResult>;
  readonly mutate: (input: SilanMutateNotesInput) => Promise<SilanMutateNotesResult>;
}

const validChange = Schema.is(SilanMutateNotesInput);
const validId = Schema.is(SilanWorkObjectId);
const fields = new Set(Object.keys(SilanNotePageFields.fields));
const localPath = new Set(["roots", "preferences", "versions"]);
const maxBatchMutations = 64;
const maxAutoListPages = 64;

type NoteBlockChange = NonNullable<
  Extract<SilanNoteMutation, { action: "edit" }>["blocks"]
>[number];

function summaryFieldsOf(page: NotePage): SilanNotePageFields {
  const record = page as Record<string, unknown>;
  return Object.fromEntries(
    [...fields].flatMap((name) => {
      const value = record[name];
      if (value === undefined) return [];
      return [[name, JSON.parse(JSON.stringify(value))]];
    }),
  ) as SilanNotePageFields;
}

function withSubmittedBlocks(
  baseTree: NotePage["block_tree"],
  localPage: NotePage,
  submittedBlocks: readonly NoteBlockChange[],
): NotePage {
  const byId = { ...baseTree.by_id };
  for (const change of submittedBlocks) {
    if (change.action === "delete") delete byId[change.blockId];
    else {
      const localBlock = localPage.block_tree.by_id[change.block.id];
      if (localBlock) byId[change.block.id] = localBlock;
    }
  }
  return { ...localPage, block_tree: { by_id: byId } };
}

function project(page: SilanNotePage, blocks?: LoadedPage["blocks"]): NotePage {
  const { id, title, createdAt, updatedAt, createdBy, updatedBy } = page;
  const initial = newPage(
    id,
    "document",
    null,
    {
      now: createdAt,
      author: createdBy.actor === "silan" ? "Silan" : createdBy.principalId,
    },
    `block_${id}_root`,
  );
  return {
    ...initial,
    ...Object.fromEntries(Object.entries(page.fields ?? {}).filter(([, value]) => value !== null)),
    title,
    updated_at: updatedAt,
    updated_by: updatedBy.actor === "silan" ? "Silan" : updatedBy.principalId,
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
  objectId: SilanWorkObjectId,
  before: ConfirmedPage | undefined,
  summary: SilanNotePage | undefined,
  local: NotePage | undefined,
  pendingSpaceId?: SilanSpaceId | null,
): SilanNoteMutation | null {
  const baseline: ConfirmedPage | undefined =
    before ??
    (summary
      ? { page: project(summary), revision: summary.revision, lifecycle: summary.lifecycle }
      : undefined);
  const exists = local && !local.archived;
  if (!baseline && !exists) return null;
  if (baseline && !exists) {
    return baseline.lifecycle === "active"
      ? { action: "trash", objectId, expectedRevision: baseline.revision }
      : null;
  }
  if (baseline?.lifecycle !== undefined && baseline.lifecycle !== "active") {
    return { action: "restore", objectId, expectedRevision: baseline.revision };
  }
  const { block_tree: tree, title } = local!;
  const summaryOnly = !before && Boolean(summary) && Boolean(local?.body_unread);
  const old = baseline?.page.block_tree.by_id ?? {};
  const blocks: NoteBlockChange[] = [];
  if (!summaryOnly) {
    for (const [id, block] of Object.entries(tree.by_id)) {
      if (block !== old[id] && !sameValue(block, old[id])) {
        // Workspace values can have optional properties explicitly set to undefined.
        blocks.push({ action: "put", block: JSON.parse(JSON.stringify(block)) });
      }
    }
    for (const id of Object.keys(old)) {
      if (!tree.by_id[id]) blocks.push({ action: "delete", blockId: id });
    }
  }
  const patch = Object.fromEntries(
    [...fields].flatMap((name) => {
      const key = name as keyof NotePage;
      const value = local![key];
      return sameValue(baseline?.page[key], value) ? [] : [[key, value ?? null]];
    }),
  );
  const explicitSpace =
    pendingSpaceId !== undefined && !local!.parent_id ? { spaceId: pendingSpaceId } : {};
  const changes = {
    ...explicitSpace,
    ...(Object.keys(patch).length ? { fields: JSON.parse(JSON.stringify(patch)) } : {}),
    ...(blocks.length ? { blocks } : {}),
  };
  if (!baseline) return { action: "create", objectId, title, ...changes };
  const renamed = baseline.page.title !== title;
  return renamed || blocks.length || changes.fields || explicitSpace.spaceId !== undefined
    ? {
        action: "edit",
        objectId,
        expectedRevision: baseline.revision,
        ...(renamed ? { title } : {}),
        ...changes,
      }
    : null;
}

function errorTag(error: unknown) {
  return typeof error === "object" && error !== null && "_tag" in error ? error._tag : null;
}

interface PendingSave {
  readonly input: SilanMutateNotesInput;
  readonly pages: ReadonlyMap<SilanWorkObjectId, NotePage | undefined>;
}

export class SilanNotesEditor {
  readonly history = new WorkspaceHistory();
  private readonly listeners = new Set<() => void>();
  private readonly confirmed = new Map<SilanWorkObjectId, ConfirmedPage>();
  private readonly summaries = new Map<SilanWorkObjectId, SilanNotePage>();
  private readonly blockAuthors = new Map<SilanWorkObjectId, LoadedPage["blocks"]>();
  private readonly pendingSpaces = new Map<SilanWorkObjectId, SilanSpaceId | null>();
  private readonly dirty = new Set<SilanWorkObjectId>();
  private readonly deferredChanges = new Map<SilanWorkObjectId, SilanNoteChange>();
  private readonly deleted = new Set<SilanWorkObjectId>();
  private readonly reads = new Map<SilanWorkObjectId, Promise<void>>();
  private readonly activeListLifecycles = new Set<SilanNotePage["lifecycle"]>();
  private workspace = emptyWorkspace();
  private pending: PendingSave | null = null;
  private composing = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private snapshot = {
    status: "saved" as SilanNotesSaveStatus,
    nextCursor: null as SilanWorkObjectId | null,
    nextCursors: {
      active: null,
      archived: null,
      trashed: null,
    } as Readonly<Record<SilanNotePage["lifecycle"], SilanWorkObjectId | null>>,
    listing: false,
    listError: false,
    loads: new Map<SilanWorkObjectId, "loading" | "error">() as ReadonlyMap<
      SilanWorkObjectId,
      "loading" | "error"
    >,
    history: new Map<SilanWorkObjectId, LoadedPage["history"]>() as ReadonlyMap<
      SilanWorkObjectId,
      LoadedPage["history"]
    >,
    summaries: new Map<SilanWorkObjectId, SilanNotePage>() as ReadonlyMap<
      SilanWorkObjectId,
      SilanNotePage
    >,
    blockAuthors: new Map<SilanWorkObjectId, LoadedPage["blocks"]>() as ReadonlyMap<
      SilanWorkObjectId,
      LoadedPage["blocks"]
    >,
    pendingSpaces: new Map<SilanWorkObjectId, SilanSpaceId | null>() as ReadonlyMap<
      SilanWorkObjectId,
      SilanSpaceId | null
    >,
  };

  private readonly transport: SilanNotesEditorTransport;

  constructor(transport: SilanNotesEditorTransport) {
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
    if (!page || page.archived || header?.readOnly) return false;
    if (page.body_unread) return Boolean(header && header.lifecycle === "active");
    return true;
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
          by: block.updatedBy.actor === "silan" ? "Silan" : block.updatedBy.principalId,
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

  readonly setPendingPageSpace = (id: SilanWorkObjectId, spaceId: SilanSpaceId | null) => {
    if (!validId(id)) return;
    const currentConfirmed = this.summaries.get(id)?.spaceId ?? null;
    if (this.confirmed.has(id) && currentConfirmed === spaceId) {
      if (!this.pendingSpaces.has(id)) return;
      this.pendingSpaces.delete(id);
      this.publish({ pendingSpaces: new Map(this.pendingSpaces) });
      return;
    }
    this.pendingSpaces.set(id, spaceId);
    this.dirty.add(id);
    const { status } = this.snapshot;
    if (status === "saved" || status === "dirty" || status === "invalid") {
      this.publish({ status: "dirty", pendingSpaces: new Map(this.pendingSpaces) });
      this.schedule();
    } else {
      this.publish({ pendingSpaces: new Map(this.pendingSpaces) });
    }
  };

  private propagateDescendantSpaceLocally(
    rootId: SilanWorkObjectId,
    nextSpaceId: SilanSpaceId | null,
    committedAt: string,
  ) {
    const descendants = descendantPageIds(this.workspace.pages, rootId);
    for (const rawDescId of descendants) {
      if (!validId(rawDescId)) continue;
      const descSummary = this.summaries.get(rawDescId);
      if (descSummary && descSummary.lifecycle !== "active" && !this.workspace.pages[rawDescId]) {
        continue;
      }
      if (descSummary) {
        const bumpedRev = SilanRevision.make(descSummary.revision + 1);
        this.summaries.set(rawDescId, {
          ...descSummary,
          spaceId: nextSpaceId,
          revision: bumpedRev,
          updatedAt: committedAt,
        });
      }
      const descConfirmed = this.confirmed.get(rawDescId);
      if (descConfirmed) {
        this.confirmed.set(rawDescId, {
          ...descConfirmed,
          revision: SilanRevision.make(descConfirmed.revision + 1),
        });
      }
    }
  }

  // Roots and per-client preferences can change without writing a work object.
  readonly commit = (writes: WorkspaceMutation[], record = true) => {
    const ids = new Set<SilanWorkObjectId>();
    for (const { path } of writes) {
      if (localPath.has(path[0]!)) continue;
      const id = path[1];
      if (path[0] !== "pages" || !validId(id)) return;
      const header = this.summaries.get(id);
      if (header?.readOnly) return;
      if (this.workspace.pages[id]?.body_unread) {
        const field = path[2];
        if (
          !header ||
          header.lifecycle !== "active" ||
          field === undefined ||
          field === "block_tree"
        ) {
          return;
        }
      }
      ids.add(id);
    }
    const before = this.workspace;
    this.workspace = applyMutations(before, writes);
    if (this.workspace === before) return;
    if (record) this.history.record(before, this.workspace, writes);

    let authorsChanged = false;
    if (record) {
      for (const write of writes) {
        const pageId = write.path[1];
        const blockId = write.path[4];
        if (
          write.path[0] === "pages" &&
          validId(pageId) &&
          write.path[2] === "block_tree" &&
          write.path[3] === "by_id" &&
          typeof blockId === "string"
        ) {
          const pageBlocks = this.blockAuthors.get(pageId);
          const existing = pageBlocks?.get(blockId);
          if (!existing) continue;
          const afterBlock = this.workspace.pages[pageId]?.block_tree.by_id[blockId];
          const beforeBlock = before.pages[pageId]?.block_tree.by_id[blockId];
          if (sameValue(beforeBlock, afterBlock)) continue;
          const nextMap = new Map(pageBlocks);
          if (!afterBlock) {
            nextMap.delete(blockId);
          } else {
            const { botAuthorId: _clearedBot, ...rest } = existing;
            nextMap.set(blockId, {
              ...rest,
              updatedBy: { ...existing.updatedBy, actor: "client" },
            });
          }
          this.blockAuthors.set(pageId, nextMap);
          authorsChanged = true;
        }
      }
    }

    for (const id of ids) this.dirty.add(id);
    const { status } = this.snapshot;
    const metaPatch = authorsChanged ? { blockAuthors: new Map(this.blockAuthors) } : undefined;
    if (ids.size && (status === "saved" || status === "dirty" || status === "invalid")) {
      this.publish({ ...metaPatch, status: "dirty" });
      this.schedule();
    } else this.publish(metaPatch);
  };

  private schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.save();
    }, 450);
  }

  async list(
    after: SilanWorkObjectId | null = null,
    lifecycle: SilanNotePage["lifecycle"] = "active",
  ) {
    if (this.activeListLifecycles.has(lifecycle)) return;
    this.activeListLifecycles.add(lifecycle);
    if (lifecycle === "active") {
      this.publish({ listing: true, listError: false });
    }
    try {
      let cursor: SilanWorkObjectId | null = after;
      const seenCursors = new Set<string>();
      const maxPages = after === null ? maxAutoListPages : 1;

      for (let pageIdx = 0; pageIdx < maxPages; pageIdx += 1) {
        const result = await this.transport.list(cursor, lifecycle);
        const pages = { ...this.workspace.pages };
        for (const header of result.pages) {
          if (this.deleted.has(header.id)) continue;
          const previous = this.summaries.get(header.id);
          if (previous && previous.revision > header.revision) continue;
          this.summaries.set(header.id, header);
          if (!pages[header.id] || (pages[header.id]?.body_unread && !this.dirty.has(header.id))) {
            pages[header.id] = project(header);
          } else if (Boolean(pages[header.id]?.archived) !== (header.lifecycle !== "active")) {
            const current = pages[header.id]!;
            if (header.lifecycle === "active") {
              const { archived: _archived, ...activePage } = current;
              pages[header.id] = activePage;
            } else {
              pages[header.id] = { ...current, archived: true };
            }
          }
        }
        this.workspace = { ...this.workspace, pages };
        cursor = result.nextCursor;
        if (cursor === null || seenCursors.has(cursor) || result.pages.length === 0) {
          break;
        }
        seenCursors.add(cursor);
      }

      const nextCursors = { ...this.snapshot.nextCursors, [lifecycle]: cursor };
      this.publish({
        ...(lifecycle === "active" ? { listing: false, nextCursor: cursor } : {}),
        nextCursors,
        summaries: new Map(this.summaries),
      });
    } catch {
      this.publish(lifecycle === "active" ? { listing: false, listError: true } : undefined);
    } finally {
      this.activeListLifecycles.delete(lifecycle);
    }
  }

  async listAllLifecycles() {
    await Promise.all([
      this.list(null, "active"),
      this.list(null, "archived"),
      this.list(null, "trashed"),
    ]);
  }

  readonly archivePages = (ids: readonly SilanWorkObjectId[]) =>
    this.mutateLifecycle("archive", ids);

  readonly trashPages = (ids: readonly SilanWorkObjectId[]) => this.mutateLifecycle("trash", ids);

  readonly restorePages = (ids: readonly SilanWorkObjectId[]) =>
    this.mutateLifecycle("restore", ids);

  readonly permanentlyDeletePages = (ids: readonly SilanWorkObjectId[]) =>
    this.mutateLifecycle("permanentlyDelete", ids);

  readonly movePagesToSpace = async (
    rawIds: readonly SilanWorkObjectId[],
    spaceId: SilanSpaceId | null,
  ): Promise<boolean> => {
    const uniqueIds = [...new Set(rawIds.filter(validId))];
    if (uniqueIds.length === 0) return true;
    if (this.dirty.size > 0) {
      await this.save();
    }

    const selectedSet = new Set<string>(uniqueIds);
    const hasSelectedAncestor = (id: SilanWorkObjectId): boolean => {
      const visited = new Set<string>([id]);
      let cursor = this.workspace.pages[id]?.parent_id ?? null;
      while (cursor && !visited.has(cursor)) {
        if (selectedSet.has(cursor)) return true;
        visited.add(cursor);
        cursor = this.workspace.pages[cursor]?.parent_id ?? null;
      }
      return false;
    };

    let pendingChanged = false;
    const actionable: Array<{
      readonly mutation: Extract<SilanNoteMutation, { readonly action: "edit" }>;
      readonly detachedFromParent: boolean;
    }> = [];

    for (const objectId of uniqueIds) {
      const expectedRevision =
        this.confirmed.get(objectId)?.revision ?? this.summaries.get(objectId)?.revision;
      if (expectedRevision === undefined) {
        if (this.workspace.pages[objectId]) {
          this.pendingSpaces.set(objectId, spaceId);
          this.dirty.add(objectId);
          pendingChanged = true;
        }
        continue;
      }
      if (hasSelectedAncestor(objectId)) {
        // Moving an ancestor propagates `spaceId` to its entire subtree on the server.
        continue;
      }
      const summary = this.summaries.get(objectId);
      if (summary && summary.lifecycle !== "active") continue;
      const localPage = this.workspace.pages[objectId];
      const hasParent = Boolean(localPage?.parent_id);
      const currentSpaceId = summary?.spaceId ?? null;
      if (!hasParent && currentSpaceId === spaceId) continue;

      actionable.push({
        detachedFromParent: hasParent,
        mutation: {
          action: "edit",
          objectId,
          expectedRevision,
          spaceId,
          ...(hasParent ? { fields: { parent_id: null } } : {}),
        },
      });
    }

    if (pendingChanged) {
      this.publish({ status: "dirty", pendingSpaces: new Map(this.pendingSpaces) });
      this.schedule();
    }
    if (actionable.length === 0) return true;

    let ok = true;
    for (let offset = 0; offset < actionable.length; offset += maxBatchMutations) {
      const slice = actionable.slice(offset, offset + maxBatchMutations);
      if (slice.length === 0) continue;
      const mutations = slice.map((entry) => entry.mutation);
      const input: SilanMutateNotesInput = {
        commandId: CommandId.make(crypto.randomUUID()),
        mutations: [mutations[0]!, ...mutations.slice(1)],
      };
      try {
        const result = await this.transport.mutate(input);
        const pages = { ...this.workspace.pages };
        const detachedSet = new Set(
          slice.filter((item) => item.detachedFromParent).map((item) => item.mutation.objectId),
        );
        for (const change of result.changes) {
          const { objectId: id, revision, lifecycle } = change;
          if (!lifecycle) continue;
          this.pendingSpaces.delete(id);
          const prevSummary = this.summaries.get(id);
          const prevSpaceId = prevSummary?.spaceId ?? null;
          if (prevSummary) {
            this.summaries.set(id, {
              ...prevSummary,
              spaceId,
              revision,
              lifecycle,
              updatedAt: result.receipt.committedAt,
              ...(detachedSet.has(id)
                ? { fields: { ...prevSummary.fields, parent_id: null } }
                : {}),
            });
          }
          if (detachedSet.has(id) && pages[id]) {
            pages[id] = { ...pages[id]!, parent_id: null, updated_at: result.receipt.committedAt };
          }
          const confirmed = this.confirmed.get(id);
          if (confirmed) {
            this.confirmed.set(id, {
              page: detachedSet.has(id)
                ? { ...confirmed.page, parent_id: null, updated_at: result.receipt.committedAt }
                : confirmed.page,
              revision,
              lifecycle,
            });
          }
          if (prevSpaceId !== spaceId) {
            this.propagateDescendantSpaceLocally(id, spaceId, result.receipt.committedAt);
          }
        }
        this.workspace = { ...this.workspace, pages };
        this.publish({
          summaries: new Map(this.summaries),
          pendingSpaces: new Map(this.pendingSpaces),
        });
      } catch {
        ok = false;
        await Promise.all(slice.map(({ mutation }) => this.refresh(mutation.objectId)));
      }
    }
    return ok;
  };

  readonly setPageReadOnly = async (id: SilanWorkObjectId, readOnly: boolean) => {
    if (!validId(id)) return false;
    if (this.dirty.has(id)) await this.save();
    const expectedRevision = this.confirmed.get(id)?.revision ?? this.summaries.get(id)?.revision;
    if (expectedRevision === undefined) return false;
    try {
      const result = await this.transport.mutate({
        commandId: CommandId.make(crypto.randomUUID()),
        mutations: [{ action: "setReadOnly", objectId: id, expectedRevision, readOnly }],
      });
      const change = result.changes.find((item) => item.objectId === id);
      if (!change?.lifecycle) return false;
      const summary = this.summaries.get(id);
      if (summary) {
        this.summaries.set(id, {
          ...summary,
          revision: change.revision,
          lifecycle: change.lifecycle,
          readOnly,
        });
      }
      const confirmed = this.confirmed.get(id);
      if (confirmed) {
        this.confirmed.set(id, {
          ...confirmed,
          revision: change.revision,
          lifecycle: change.lifecycle,
        });
      }
      this.publish({ summaries: new Map(this.summaries) });
      return true;
    } catch {
      await this.refresh(id);
      return false;
    }
  };

  private async mutateLifecycle(
    action: "archive" | "trash" | "restore" | "permanentlyDelete",
    rawIds: readonly SilanWorkObjectId[],
  ): Promise<boolean> {
    const uniqueIds = [...new Set(rawIds.filter(validId))];
    if (uniqueIds.length === 0) return true;
    if (uniqueIds.some((id) => this.dirty.has(id))) {
      await this.save();
    }

    const actionable = uniqueIds.flatMap((objectId) => {
      const currentLifecycle =
        this.confirmed.get(objectId)?.lifecycle ?? this.summaries.get(objectId)?.lifecycle;
      const expectedRevision =
        this.confirmed.get(objectId)?.revision ?? this.summaries.get(objectId)?.revision;
      if (expectedRevision === undefined) return [];
      if (action === "archive" && currentLifecycle === "archived") return [];
      if (action === "trash" && currentLifecycle === "trashed") return [];
      if (action === "restore" && currentLifecycle === "active") return [];
      return [{ action, objectId, expectedRevision } satisfies SilanNoteMutation];
    });
    if (actionable.length === 0) return true;

    let ok = true;
    for (let offset = 0; offset < actionable.length; offset += maxBatchMutations) {
      const slice = actionable.slice(offset, offset + maxBatchMutations);
      if (slice.length === 0) continue;
      const input: SilanMutateNotesInput = {
        commandId: CommandId.make(crypto.randomUUID()),
        mutations: [slice[0]!, ...slice.slice(1)],
      };
      try {
        const result = await this.transport.mutate(input);
        const pages = { ...this.workspace.pages };
        const toRefresh: SilanWorkObjectId[] = [];
        for (const change of result.changes) {
          const { objectId: id, revision, lifecycle } = change;
          this.dirty.delete(id);
          if (lifecycle === null) {
            this.deleted.add(id);
            this.confirmed.delete(id);
            this.summaries.delete(id);
            this.blockAuthors.delete(id);
            this.pendingSpaces.delete(id);
            delete pages[id];
            continue;
          }
          const summary = this.summaries.get(id);
          if (summary) {
            this.summaries.set(id, { ...summary, revision, lifecycle });
          }
          const confirmed = this.confirmed.get(id);
          const currentLocal = pages[id];
          if (lifecycle === "active") {
            if (currentLocal) {
              const { archived: _archived, ...restored } = currentLocal;
              pages[id] = restored;
            } else if (summary) {
              pages[id] = project({ ...summary, revision, lifecycle });
            }
            if (confirmed) {
              const { archived: _archived, ...restoredConfirmed } = confirmed.page;
              this.confirmed.set(id, { page: restoredConfirmed, revision, lifecycle });
            } else {
              toRefresh.push(id);
            }
            if (pages[id]?.body_unread) {
              toRefresh.push(id);
            }
          } else {
            if (currentLocal) {
              pages[id] = { ...currentLocal, archived: true };
            }
            if (confirmed) {
              this.confirmed.set(id, {
                page: { ...confirmed.page, archived: true },
                revision,
                lifecycle,
              });
            }
          }
        }
        this.workspace = { ...this.workspace, pages };
        this.publish({
          summaries: new Map(this.summaries),
          blockAuthors: new Map(this.blockAuthors),
          pendingSpaces: new Map(this.pendingSpaces),
        });
        for (const id of toRefresh) {
          void this.refresh(id);
        }
      } catch {
        ok = false;
        await Promise.all(slice.map(({ objectId }) => this.refresh(objectId)));
      }
    }
    return ok;
  }

  async observeChanges(changes: readonly SilanNoteChange[]) {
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
          this.pendingSpaces.delete(id);
          this.workspace = applyMutations(this.workspace, [
            { type: "delete", path: ["pages", id] },
          ]);
          const history = new Map(this.snapshot.history);
          history.delete(id);
          this.publish({
            history,
            summaries: new Map(this.summaries),
            blockAuthors: new Map(this.blockAuthors),
            pendingSpaces: new Map(this.pendingSpaces),
          });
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

  private flagConflict(change: SilanNoteChange) {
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

  pageLoadStatus(id: SilanWorkObjectId) {
    return this.snapshot.loads.get(id) ?? "idle";
  }

  hasCurrentPage(id: SilanWorkObjectId) {
    const confirmed = this.confirmed.get(id);
    const summary = this.summaries.get(id);
    return confirmed !== undefined && (!summary || summary.revision <= confirmed.revision);
  }

  readonly readPage = (id: string) => {
    if (!validId(id)) return Promise.resolve();
    return this.refresh(id, false);
  };

  refresh(id: SilanWorkObjectId, force = true): Promise<void> {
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
          errorTag(error) === "SilanNoteError" &&
          error &&
          typeof error === "object" &&
          "reason" in error &&
          error.reason === "notFound"
        ) {
          this.confirmed.delete(id);
          this.summaries.delete(id);
          this.blockAuthors.delete(id);
          this.pendingSpaces.delete(id);
          this.workspace = applyMutations(this.workspace, [
            { type: "delete", path: ["pages", id] },
          ]);
          this.snapshot = {
            ...this.snapshot,
            summaries: new Map(this.summaries),
            blockAuthors: new Map(this.blockAuthors),
            pendingSpaces: new Map(this.pendingSpaces),
          };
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
    if (changes.length || !this.workspace.pages[id]) {
      this.workspace = { ...this.workspace, pages: { ...this.workspace.pages, [id]: remote } };
      const newer = loaded.history.filter(
        ({ revision }) => before && revision > before.revision && revision <= loaded.page.revision,
      );
      if (
        before &&
        loaded.page.revision === before.revision + 1 &&
        newer[0]?.author.actor === "silan" &&
        newer[0].action === "edit"
      ) {
        this.history.boundary({ view: id, focus: null });
        this.history.record(
          { ...previous, pages: { ...previous.pages, [id]: before.page } },
          this.workspace,
          changes,
          "silan",
        );
        this.history.checkpoint();
      }
    }
    this.snapshot = {
      ...this.snapshot,
      history,
      summaries: new Map(this.summaries),
      blockAuthors: new Map(this.blockAuthors),
    };
  }

  private buildNextPendingSave():
    | { readonly pending: PendingSave; readonly hasMoreChunks: boolean }
    | "empty"
    | "invalid" {
    const batch: SilanNoteMutation[] = [];
    const submittedPages = new Map<SilanWorkObjectId, NotePage | undefined>();
    let batchBlocks = 0;
    let hasMoreChunks = false;

    for (const id of this.dirty) {
      const confirmed = this.confirmed.get(id);
      const summary = this.summaries.get(id);
      const local = this.workspace.pages[id];
      const mutation = mutationFor(id, confirmed, summary, local, this.pendingSpaces.get(id));
      if (!mutation) {
        this.dirty.delete(id);
        continue;
      }
      const blockChanges = "blocks" in mutation ? mutation.blocks : undefined;
      const blockCount = blockChanges?.length ?? 0;

      if (
        blockCount > maxBatchMutations &&
        (mutation.action === "edit" || mutation.action === "create") &&
        blockChanges &&
        local
      ) {
        hasMoreChunks = true;
        if (batch.length > 0) break;
        const slice = blockChanges.slice(0, maxBatchMutations);
        const slicedMutation: SilanNoteMutation = { ...mutation, blocks: slice };
        batch.push(slicedMutation);
        const baseTree = confirmed?.page.block_tree ?? { by_id: {} };
        submittedPages.set(id, withSubmittedBlocks(baseTree, local, slice));
        break;
      }

      if (
        batch.length >= maxBatchMutations ||
        (batch.length > 0 && batchBlocks + blockCount > maxBatchMutations)
      ) {
        hasMoreChunks = true;
        break;
      }

      batch.push(mutation);
      batchBlocks += blockCount;
      submittedPages.set(id, local);
    }

    if (!batch.length) return "empty";
    const input = { commandId: CommandId.make(crypto.randomUUID()), mutations: batch };
    if (!validChange(input)) return "invalid";
    return { pending: { input, pages: submittedPages }, hasMoreChunks };
  }

  readonly save = async () => {
    const { status } = this.snapshot;
    if (this.composing || status === "saving" || status === "conflict") return;
    clearTimeout(this.timer);

    try {
      while (true) {
        let hasMoreChunks = false;
        if (!this.pending) {
          const next = this.buildNextPendingSave();
          if (next === "empty") {
            this.publish({ status: "saved" });
            return;
          }
          if (next === "invalid") {
            this.publish({ status: "invalid" });
            return;
          }
          this.pending = next.pending;
          hasMoreChunks = next.hasMoreChunks;
        }

        const pending = this.pending;
        this.publish({ status: "saving" });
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

        const resolveSpaceForParent = (
          parentId: string | null | undefined,
        ): SilanSpaceId | null => {
          if (!parentId || !validId(parentId)) return null;
          return this.summaries.get(parentId)?.spaceId ?? this.pendingSpaces.get(parentId) ?? null;
        };

        for (const mutation of pending.input.mutations) {
          const { objectId: id, action } = mutation;
          const { revision, lifecycle } = returned.get(id)!;
          const page =
            action === "trash" || action === "restore"
              ? (this.confirmed.get(id)?.page ?? pending.pages.get(id))
              : pending.pages.get(id);
          if (!page || !lifecycle) continue;
          if (!page.body_unread || this.confirmed.has(id)) {
            this.confirmed.set(id, { page, revision, lifecycle });
          }
          const existingSummary = this.summaries.get(id);
          const prevSpaceId = existingSummary?.spaceId ?? null;
          const nextSpaceId =
            action === "create"
              ? page.parent_id
                ? resolveSpaceForParent(page.parent_id)
                : (mutation.spaceId ?? null)
              : action === "edit"
                ? page.parent_id
                  ? resolveSpaceForParent(page.parent_id)
                  : mutation.spaceId !== undefined
                    ? mutation.spaceId
                    : prevSpaceId
                : prevSpaceId;

          if (
            (action === "create" || action === "edit") &&
            this.pendingSpaces.get(id) === (mutation.spaceId ?? this.pendingSpaces.get(id))
          ) {
            this.pendingSpaces.delete(id);
          }

          const nextSummaryFields =
            action === "create" || action === "edit"
              ? summaryFieldsOf(page)
              : existingSummary?.fields;

          if (existingSummary) {
            this.summaries.set(id, {
              ...existingSummary,
              spaceId: nextSpaceId,
              title: page.title,
              revision,
              lifecycle,
              updatedAt: result.receipt.committedAt,
              ...(nextSummaryFields ? { fields: nextSummaryFields } : {}),
            });
            if (action === "edit" && prevSpaceId !== nextSpaceId) {
              this.propagateDescendantSpaceLocally(id, nextSpaceId, result.receipt.committedAt);
            }
          } else if (action === "create") {
            this.summaries.set(id, {
              id,
              kind: "note",
              environmentId: result.receipt.environmentId,
              ownerScope: result.receipt.targetScope,
              spaceId: nextSpaceId,
              revision,
              lifecycle,
              readOnly: false,
              title: page.title,
              ...(nextSummaryFields ? { fields: nextSummaryFields } : {}),
              createdAt: result.receipt.committedAt,
              updatedAt: result.receipt.committedAt,
              createdBy: { principalId: result.receipt.principalId, actor: "client" },
              updatedBy: { principalId: result.receipt.principalId, actor: "client" },
              participants: [{ principalId: result.receipt.principalId, actor: "client" }],
            });
          }
          if (
            !mutationFor(
              id,
              this.confirmed.get(id),
              this.summaries.get(id),
              this.workspace.pages[id],
              this.pendingSpaces.get(id),
            )
          )
            this.dirty.delete(id);
        }
        this.pending = null;
        if (hasMoreChunks && this.dirty.size > 0 && !this.composing) {
          this.publish({
            status: "saving",
            summaries: new Map(this.summaries),
            pendingSpaces: new Map(this.pendingSpaces),
          });
          continue;
        }
        this.publish({
          status: this.dirty.size ? "dirty" : "saved",
          summaries: new Map(this.summaries),
          pendingSpaces: new Map(this.pendingSpaces),
        });
        if (this.dirty.size) this.schedule();
        break;
      }
    } catch (error) {
      const tag = errorTag(error);
      if (tag === "SilanRevisionConflictError") {
        this.pending = null;
        this.publish({ status: "conflict" });
      } else if (
        tag === "SilanNoteError" ||
        tag === "SilanCommandConflictError" ||
        tag === "SilanAccessDeniedError"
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
        [...this.dirty]
          .filter((id) => this.confirmed.has(id) || this.summaries.has(id))
          .map((id) => this.transport.read(id)),
      );
      if (loaded.some(({ page }) => page.readOnly || page.lifecycle !== "active")) {
        this.publish({ status: "conflict" });
        return;
      }
      for (const remote of loaded) {
        const id = remote.page.id;
        const local = this.workspace.pages[id];
        const summary = this.summaries.get(id);
        const beforePage = this.confirmed.get(id)?.page ?? (summary ? project(summary) : undefined);
        const rawIntent = pageChanges(id, beforePage, local);
        const intent = local?.body_unread
          ? rawIntent.filter((write) => write.path[2] !== "block_tree")
          : rawIntent;
        this.accept(remote);
        this.workspace = applyMutations(this.workspace, intent);
      }
      this.publish({ status: "dirty" });
      await this.save();
    } catch {
      this.publish({ status: "conflict" });
    }
  };
}
