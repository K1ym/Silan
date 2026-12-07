import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanPrincipalId,
  SilanRevision,
  SilanScopeContextEpoch,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMutateNotesInput, SilanMutateNotesResult } from "@t3tools/contracts/silan/notes";
import { newPageWrites, pagePatchWrites } from "@t3tools/notes/model/actions";
import { expect, it } from "vite-plus/test";

import { SilanNotesEditor, type SilanNotesEditorTransport } from "./silanNotesEditor.ts";

const objectId = SilanWorkObjectId.make("field-notes");
const date = "2026-11-18T12:00:00.000Z";
const owner = SilanPrincipalId.make("owner");
const client = { principalId: owner, actor: "client" } as const;
const silan = { principalId: owner, actor: "silan" } as const;
const environmentId = EnvironmentId.make("env");
const ownerScope = SilanScopeId.make("owner");
const revision = SilanRevision.make;
const titlePath = ["pages", objectId, "title"];
const rootPath = ["pages", objectId, "block_tree", "by_id", "root"];

function page(
  number: number,
  title: string,
  remoteText = "before",
  author = client as typeof client | typeof silan,
) {
  return {
    page: {
      id: objectId,
      kind: "note",
      title,
      environmentId,
      ownerScope,
      lifecycle: "active",
      revision: revision(number),
      readOnly: false,
      createdAt: date,
      updatedAt: date,
      createdBy: client,
      updatedBy: author,
      participants: [client, author],
    },
    blocks: new Map([
      [
        "root",
        {
          id: "root",
          data: {
            id: "root",
            parent_id: null,
            order: 1,
            kind: "text",
            content: [{ text: remoteText }],
          },
          revision: revision(number),
          createdBy: client,
          updatedBy: author,
        },
      ],
    ]),
    history: [
      {
        revision: revision(number),
        createdAt: date,
        author,
        action: "edit",
        partCount: 1,
        removedBlockIds: [],
      },
    ],
  } satisfies Awaited<ReturnType<SilanNotesEditorTransport["read"]>>;
}

function receipt(input: SilanMutateNotesInput, number: number): SilanMutateNotesResult {
  return {
    receipt: {
      commandId: input.commandId,
      operation: "mutateNotes",
      environmentId,
      principalId: owner,
      targetScope: ownerScope,
      revision: revision(number),
      committedAt: date,
    },
    changes: [{ objectId, revision: revision(number), lifecycle: "active" }],
    scopeContextEpoch: SilanScopeContextEpoch.make(1),
  };
}

function fixture(mutate: SilanNotesEditorTransport["mutate"]) {
  let remote = page(1, "Initial");
  const editor = new SilanNotesEditor({
    mutate,
    list: async () => ({ pages: [remote.page], nextCursor: null }),
    read: async () => remote,
  });
  return {
    editor,
    update: (next: typeof remote) => {
      remote = next;
    },
  };
}

it("acknowledges only the submitted text and retries an interrupted receipt with the same command", async () => {
  const commands: SilanMutateNotesInput[] = [];
  const inFlight = Promise.withResolvers<SilanMutateNotesResult>();
  const { editor } = fixture((command) => {
    commands.push(command);
    return commands.length === 1
      ? inFlight.promise
      : Promise.resolve(receipt(command, commands.length));
  });
  await editor.refresh(objectId);
  editor.commit([{ type: "set", path: titlePath, value: "第一稿" }]);
  expect(editor.getSnapshot().status).toBe("dirty");
  const saving = editor.save();
  expect(editor.getSnapshot().status).toBe("saving");
  editor.commit([{ type: "set", path: titlePath, value: "第二稿" }]);
  inFlight.reject(new Error("socket closed"));
  await saving;

  expect(editor.getSnapshot().status).toBe("error");
  expect(editor.getState().pages[objectId]?.title).toBe("第二稿");
  await editor.save();
  expect(commands[1]).toEqual(commands[0]);
  expect(editor.getSnapshot().status).toBe("dirty");

  await editor.save();
  expect(commands[2]?.commandId).not.toBe(commands[0]?.commandId);
  expect(commands[2]?.mutations).toEqual([
    { action: "edit", objectId, expectedRevision: 2, title: "第二稿" },
  ]);
  expect(editor.getSnapshot().status).toBe("saved");
});

it("reconciles local changes against a newer revision and keeps Silan edits identifiable", async () => {
  const commands: SilanMutateNotesInput[] = [];
  const { editor, update } = fixture(async (command) => {
    commands.push(command);
    if (commands.length === 1) throw { _tag: "SilanRevisionConflictError" };
    return receipt(command, 4);
  });
  await editor.refresh(objectId);
  update(page(2, "Initial", "Silan edit", silan));
  await editor.refresh(objectId);
  expect(editor.history.undoActor()).toBe("silan");
  const undo = editor.history.undo(editor.getState());
  expect(undo?.mutations).toMatchObject([
    { path: rootPath, value: { content: [{ text: "before" }] } },
  ]);
  const redo = editor.history.redo({
    ...editor.getState(),
    pages: {
      [objectId]: {
        ...editor.getState().pages[objectId]!,
        block_tree: {
          by_id: {
            root: {
              ...editor.getState().pages[objectId]!.block_tree.by_id.root!,
              content: [{ text: "before" }],
            },
          },
        },
      },
    },
  });
  expect(redo?.mutations).toMatchObject([
    { path: rootPath, value: { content: [{ text: "Silan edit" }] } },
  ]);

  editor.commit([{ type: "set", path: titlePath, value: "Local title" }]);
  await editor.save();
  expect(editor.getSnapshot().status).toBe("conflict");
  update(page(3, "Remote title", "Remote body"));
  await editor.refresh(objectId);
  expect(editor.getState().pages[objectId]?.title).toBe("Local title");
  await editor.reconcile();

  expect(commands[1]?.commandId).not.toBe(commands[0]?.commandId);
  expect(commands[1]?.mutations).toEqual([
    { action: "edit", objectId, expectedRevision: 3, title: "Local title" },
  ]);
  expect(editor.getState().pages[objectId]?.block_tree.by_id.root?.content).toEqual([
    { text: "Remote body" },
  ]);
  expect(editor.getSnapshot().status).toBe("saved");
});

it("waits for composition and keeps newer input through a late reload and mismatched receipt", async () => {
  const reload = Promise.withResolvers<ReturnType<typeof page>>();
  let reading = 0;
  const commands: SilanMutateNotesInput[] = [];
  const editor = new SilanNotesEditor({
    list: async () => ({ pages: [], nextCursor: null }),
    read: () => (reading++ === 0 ? Promise.resolve(page(1, "Initial")) : reload.promise),
    mutate: async (command) => {
      commands.push(command);
      return receipt(command, commands.length === 1 ? 1 : 2);
    },
  });
  await editor.refresh(objectId);
  const refreshing = editor.refresh(objectId);
  expect(editor.pageLoadStatus(objectId)).toBe("loading");

  editor.setComposing(true);
  editor.commit([{ type: "set", path: titlePath, value: "中文草稿" }]);
  await editor.save();
  expect(commands).toEqual([]);
  expect(editor.getSnapshot().status).toBe("dirty");
  reload.resolve(page(1, "Initial"));
  await refreshing;
  expect(editor.getState().pages[objectId]?.title).toBe("中文草稿");

  editor.setComposing(false);
  await editor.save();
  expect(editor.getSnapshot().status).toBe("error");
  expect(editor.getState().pages[objectId]?.title).toBe("中文草稿");
  await editor.save();
  expect(commands[1]).toEqual(commands[0]);
  expect(editor.getSnapshot().status).toBe("saved");
});

it("refreshes clean Notes revisions, preserves dirty edits, and ignores its own receipt", async () => {
  const pending = Promise.withResolvers<void>();
  const { editor, update } = fixture(async (command) => {
    await pending.promise;
    return receipt(command, 3);
  });
  const change = (number: number) => ({
    objectId,
    revision: revision(number),
    lifecycle: "active" as const,
  });
  await editor.refresh(objectId);
  update(page(2, "Changed remotely", "New body", silan));
  await editor.observeChanges([change(2)]);
  expect(editor.getState().pages[objectId]?.title).toBe("Changed remotely");

  editor.commit([{ type: "set", path: titlePath, value: "Just saved" }]);
  const saving = editor.save();
  await editor.observeChanges([change(3)]);
  expect(editor.getSnapshot().status).toBe("saving");
  pending.resolve();
  await saving;
  expect(editor.getSnapshot().status).toBe("saved");
  editor.commit([{ type: "set", path: titlePath, value: "Keep this draft" }]);
  await editor.observeChanges([change(3)]);
  expect(editor.getSnapshot().status).toBe("dirty");

  update(page(4, "Another remote edit"));
  await editor.observeChanges([change(4)]);
  expect(editor.getSnapshot().status).toBe("conflict");
  expect(editor.getState().pages[objectId]?.title).toBe("Keep this draft");
});

it("clears Silan block authorship on local edits and supports archive, trash, restore, and delete lifecycles", async () => {
  const archivedId = SilanWorkObjectId.make("archived-note");
  const trashedId = SilanWorkObjectId.make("trashed-note");
  const commands: SilanMutateNotesInput[] = [];
  let currentRemote = page(2, "Release note", "Silan wrote this section", silan);

  const editor = new SilanNotesEditor({
    list: async (_after, lifecycle = "active") => {
      if (lifecycle === "archived") {
        return {
          pages: [
            {
              ...currentRemote.page,
              id: archivedId,
              title: "Old spec",
              lifecycle: "archived",
              revision: revision(3),
            },
          ],
          nextCursor: null,
        };
      }
      if (lifecycle === "trashed") {
        return {
          pages: [
            {
              ...currentRemote.page,
              id: trashedId,
              title: "Scratch draft",
              lifecycle: "trashed",
              revision: revision(4),
            },
          ],
          nextCursor: null,
        };
      }
      return { pages: [currentRemote.page], nextCursor: null };
    },
    read: async (id) => ({
      ...currentRemote,
      page: { ...currentRemote.page, id },
    }),
    mutate: async (command) => {
      commands.push(command);
      return {
        receipt: {
          commandId: command.commandId,
          operation: "mutateNotes",
          environmentId,
          principalId: owner,
          targetScope: ownerScope,
          revision: revision(10 + commands.length),
          committedAt: date,
        },
        changes: command.mutations.map((item) => ({
          objectId: item.objectId,
          revision: revision(("expectedRevision" in item ? item.expectedRevision : 0) + 1),
          lifecycle:
            item.action === "archive"
              ? ("archived" as const)
              : item.action === "trash"
                ? ("trashed" as const)
                : item.action === "permanentlyDelete"
                  ? null
                  : ("active" as const),
        })),
        scopeContextEpoch: SilanScopeContextEpoch.make(1),
      };
    },
  });

  await editor.listAllLifecycles();
  expect(editor.getSnapshot().summaries.get(objectId)?.lifecycle).toBe("active");
  expect(editor.getSnapshot().summaries.get(archivedId)?.lifecycle).toBe("archived");
  expect(editor.getSnapshot().summaries.get(trashedId)?.lifecycle).toBe("trashed");
  expect(Object.keys(editor.getState().pages).sort()).toEqual(
    [archivedId, objectId, trashedId].sort(),
  );

  await editor.refresh(objectId);
  expect(editor.getSnapshot().blockAuthors.get(objectId)?.get("root")?.updatedBy.actor).toBe(
    "silan",
  );

  // Editing a Silan-authored block clears its Silan authorship immediately before save completes.
  editor.commit([
    {
      type: "set",
      path: rootPath,
      value: {
        ...editor.getState().pages[objectId]!.block_tree.by_id.root!,
        content: [{ text: "User revised this section" }],
      },
    },
  ]);
  expect(editor.getSnapshot().blockAuthors.get(objectId)?.get("root")?.updatedBy.actor).toBe(
    "client",
  );
  await editor.save();

  await editor.archivePages([objectId]);
  expect(editor.getSnapshot().summaries.get(objectId)?.lifecycle).toBe("archived");
  expect(editor.getState().pages[objectId]?.archived).toBe(true);

  await editor.restorePages([archivedId]);
  expect(editor.getSnapshot().summaries.get(archivedId)?.lifecycle).toBe("active");
  expect(editor.getState().pages[archivedId]?.archived).toBeUndefined();

  await editor.permanentlyDeletePages([trashedId]);
  expect(editor.getSnapshot().summaries.has(trashedId)).toBe(false);
  expect(editor.getState().pages[trashedId]).toBeUndefined();
});

it("creates notes in a space, moves root+descendant subtrees together without revision conflicts, and detaches moved subpages", async () => {
  const spaceA = SilanSpaceId.make("space-a");
  const spaceB = SilanSpaceId.make("space-b");
  const parentId = SilanWorkObjectId.make("parent-note");
  const childId = SilanWorkObjectId.make("child-note");
  const commands: SilanMutateNotesInput[] = [];

  const editor = new SilanNotesEditor({
    list: async (_after, lifecycle = "active") => {
      if (lifecycle !== "active") return { pages: [], nextCursor: null };
      return {
        pages: [
          {
            ...page(1, "Parent").page,
            id: parentId,
            spaceId: spaceA,
            revision: revision(2),
          },
          {
            ...page(1, "Child").page,
            id: childId,
            spaceId: spaceA,
            revision: revision(3),
            fields: { parent_id: parentId },
          },
        ],
        nextCursor: null,
      };
    },
    read: async (id) => ({
      ...page(id === childId ? 3 : 2, id === childId ? "Child" : "Parent"),
      page: {
        ...page(id === childId ? 3 : 2, id === childId ? "Child" : "Parent").page,
        id,
        spaceId: spaceA,
        ...(id === childId ? { fields: { parent_id: parentId } } : {}),
      },
    }),
    mutate: async (command) => {
      commands.push(command);
      return {
        receipt: {
          commandId: command.commandId,
          operation: "mutateNotes",
          environmentId,
          principalId: owner,
          targetScope: ownerScope,
          revision: revision(20 + commands.length),
          committedAt: date,
        },
        changes: command.mutations.map((item) => ({
          objectId: item.objectId,
          revision: revision(("expectedRevision" in item ? item.expectedRevision : 0) + 1),
          lifecycle: "active" as const,
        })),
        scopeContextEpoch: SilanScopeContextEpoch.make(1),
      };
    },
  });

  await editor.list(null, "active");
  await editor.refresh(parentId);
  await editor.refresh(childId);

  // Creating a root note with pending space sends `spaceId` in `create`.
  const created = newPageWrites(
    editor.getState(),
    { kind: "document", parentId: null, title: "Space B spec", block: false },
    { id: "owner", name: "owner" },
  );
  const createdId = SilanWorkObjectId.make(created.id);
  editor.commit(created.mutations);
  editor.setPendingPageSpace(createdId, spaceB);
  expect(editor.getSnapshot().pendingSpaces.get(createdId)).toBe(spaceB);
  await editor.save();
  expect(commands[0]?.mutations[0]).toMatchObject({
    action: "create",
    objectId: createdId,
    spaceId: spaceB,
    title: "Space B spec",
  });
  expect(editor.getSnapshot().summaries.get(createdId)?.spaceId).toBe(spaceB);

  // Batch moving both parent and child sends one mutation for the parent and propagates space+revision locally to the child.
  await editor.movePagesToSpace([parentId, childId], spaceB);
  expect(commands[1]?.mutations).toEqual([
    { action: "edit", objectId: parentId, expectedRevision: 2, spaceId: spaceB },
  ]);
  expect(editor.getSnapshot().summaries.get(parentId)?.spaceId).toBe(spaceB);
  expect(editor.getSnapshot().summaries.get(childId)?.spaceId).toBe(spaceB);
  expect(editor.getSnapshot().summaries.get(childId)?.revision).toBe(4);

  // Moving only the subpage to Other (`null`) detaches `parent_id` using the propagated revision (4).
  await editor.movePagesToSpace([childId], null);
  expect(commands[2]?.mutations).toEqual([
    {
      action: "edit",
      objectId: childId,
      expectedRevision: 4,
      spaceId: null,
      fields: { parent_id: null },
    },
  ]);
  expect(editor.getSnapshot().summaries.get(childId)?.spaceId).toBeNull();
  expect(editor.getState().pages[childId]?.parent_id).toBeNull();

  // Subsequent local edit on childId uses the clean revision 5 without conflict.
  editor.commit(
    pagePatchWrites(
      editor.getState(),
      childId,
      { title: "Detached child" },
      { id: "owner", name: "owner" },
    ),
  );
  await editor.save();
  expect(commands[3]?.mutations).toEqual([
    { action: "edit", objectId: childId, expectedRevision: 5, title: "Detached child" },
  ]);
});

it("preserves cover_image across local edits, saves, and remote reloads", async () => {
  const commands: SilanMutateNotesInput[] = [];
  const coverImage = {
    path: "files/nf0123456789abcdef0123456789abcdef/cover.png",
    owner: "owner",
    name: "cover.png",
    size: 128,
    type: "image/png",
    width: 640,
    height: 360,
  };
  let remote: Awaited<ReturnType<SilanNotesEditorTransport["read"]>> = page(1, "Cover Note");
  const editor = new SilanNotesEditor({
    list: async () => ({ pages: [remote.page], nextCursor: null }),
    read: async () => remote,
    mutate: async (command) => {
      commands.push(command);
      return receipt(command, 2);
    },
  });

  await editor.refresh(objectId);
  editor.commit(
    pagePatchWrites(
      editor.getState(),
      objectId,
      { cover_image: coverImage, cover: undefined },
      { id: "owner", name: "owner" },
    ),
  );
  await editor.save();

  expect(commands[0]?.mutations).toEqual([
    {
      action: "edit",
      objectId,
      expectedRevision: 1,
      fields: { cover_image: coverImage },
    },
  ]);

  remote = {
    ...remote,
    page: {
      ...remote.page,
      revision: revision(2),
      fields: { cover_image: coverImage },
    },
  };
  await editor.refresh(objectId);
  expect(editor.getState().pages[objectId]?.cover_image).toEqual(coverImage);

  editor.commit(
    pagePatchWrites(
      editor.getState(),
      objectId,
      { cover_image: undefined },
      { id: "owner", name: "owner" },
    ),
  );
  await editor.save();
  expect(commands[1]?.mutations).toEqual([
    {
      action: "edit",
      objectId,
      expectedRevision: 2,
      fields: { cover_image: null },
    },
  ]);
});

it("edits properties and row_order on unread summary database rows without overwriting blocks or emitting create", async () => {
  const dbId = SilanWorkObjectId.make("db-board");
  const rowId = SilanWorkObjectId.make("row-card-1");
  const commands: SilanMutateNotesInput[] = [];
  const reads: SilanWorkObjectId[] = [];
  let rowRevision = 3;

  const summaryRow = {
    id: rowId,
    kind: "note" as const,
    title: "Card A",
    environmentId,
    ownerScope,
    lifecycle: "active" as const,
    revision: revision(rowRevision),
    readOnly: false,
    createdAt: date,
    updatedAt: date,
    createdBy: client,
    updatedBy: client,
    participants: [client],
    fields: {
      kind: "document" as const,
      parent_id: dbId,
      row_order: 10,
      properties: { status: "Not started" },
    },
  };

  const editor = new SilanNotesEditor({
    list: async () => ({ pages: [summaryRow], nextCursor: null }),
    read: async (id) => {
      reads.push(id);
      return {
        ...page(rowRevision, "Card A", "server body text"),
        page: { ...summaryRow, revision: revision(rowRevision) },
      };
    },
    mutate: async (command) => {
      commands.push(command);
      rowRevision += 1;
      return {
        receipt: {
          commandId: command.commandId,
          operation: "mutateNotes",
          environmentId,
          principalId: owner,
          targetScope: ownerScope,
          revision: revision(rowRevision),
          committedAt: date,
        },
        changes: command.mutations.map((m) => ({
          objectId: m.objectId,
          revision: revision(rowRevision),
          lifecycle: "active" as const,
        })),
        scopeContextEpoch: SilanScopeContextEpoch.make(1),
      };
    },
  });

  await editor.list();
  expect(editor.getState().pages[rowId]?.body_unread).toBe(true);
  expect(editor.canEdit(rowId)).toBe(true);
  expect(reads).toEqual([]);

  // Block-tree edits are still rejected while body_unread is true.
  editor.commit([{ type: "set", path: ["pages", rowId, "block_tree", "by_id", "b1"], value: {} }]);
  expect(editor.getState().pages[rowId]?.block_tree.by_id).toEqual({});

  // Property and row_order edits succeed without reading the row body.
  editor.commit([
    ...pagePatchWrites(
      editor.getState(),
      rowId,
      { properties: { status: "In progress" }, row_order: 25 },
      { id: "owner", name: "owner" },
    ),
  ]);
  await editor.save();

  expect(editor.getSnapshot().status).toBe("saved");
  expect(commands).toHaveLength(1);
  expect(commands[0]?.mutations).toEqual([
    {
      action: "edit",
      objectId: rowId,
      expectedRevision: 3,
      fields: {
        properties: { status: "In progress" },
        row_order: 25,
      },
    },
  ]);
  expect("blocks" in commands[0]!.mutations[0]!).toBe(false);
  expect(editor.getSnapshot().summaries.get(rowId)?.revision).toBe(4);
  expect(editor.getState().pages[rowId]?.body_unread).toBe(true);

  // Subsequent readPage still fetches the full server body because confirmed was not polluted.
  await editor.readPage(rowId);
  expect(reads).toEqual([rowId]);
  expect(editor.getState().pages[rowId]?.body_unread).toBeUndefined();
  expect(editor.getState().pages[rowId]?.block_tree.by_id.root?.content[0]?.text).toBe(
    "server body text",
  );
});

it("chunks save() automatically when more than 64 dirty pages or 64 block changes are queued", async () => {
  const dbId = SilanWorkObjectId.make("db-large");
  const rowIds = Array.from({ length: 70 }, (_, idx) => SilanWorkObjectId.make(`row-${idx + 1}`));
  const summaryRows = rowIds.map((id, idx) => ({
    id,
    kind: "note" as const,
    title: `Row ${idx + 1}`,
    environmentId,
    ownerScope,
    lifecycle: "active" as const,
    revision: revision(1),
    readOnly: false,
    createdAt: date,
    updatedAt: date,
    createdBy: client,
    updatedBy: client,
    participants: [client],
    fields: {
      kind: "document" as const,
      parent_id: dbId,
      row_order: idx + 1,
    },
  }));
  const revisions = new Map<SilanWorkObjectId, number>(rowIds.map((id) => [id, 1]));
  const batches: number[] = [];

  const editor = new SilanNotesEditor({
    list: async () => ({ pages: summaryRows, nextCursor: null }),
    read: async (id) => ({
      ...page(revisions.get(id) ?? 1, "Loaded"),
      page: { ...summaryRows[0]!, id, revision: revision(revisions.get(id) ?? 1) },
    }),
    mutate: async (command) => {
      batches.push(command.mutations.length);
      const changes = command.mutations.map((mutation) => {
        const nextRev = (revisions.get(mutation.objectId) ?? 0) + 1;
        revisions.set(mutation.objectId, nextRev);
        return {
          objectId: mutation.objectId,
          revision: revision(nextRev),
          lifecycle: "active" as const,
        };
      });
      return {
        receipt: {
          commandId: command.commandId,
          operation: "mutateNotes",
          environmentId,
          principalId: owner,
          targetScope: ownerScope,
          revision: revision(2),
          committedAt: date,
        },
        changes,
        scopeContextEpoch: SilanScopeContextEpoch.make(1),
      };
    },
  });

  await editor.list();
  editor.commit(
    rowIds.map((id, idx) => ({
      type: "set" as const,
      path: ["pages", id, "row_order"],
      value: 1000 + idx,
    })),
  );
  await editor.save();

  expect(editor.getSnapshot().status).toBe("saved");
  expect(batches).toEqual([64, 6]);

  // Also test > 64 block changes on a single loaded page (e.g. large version restore).
  const bigId = rowIds[0]!;
  await editor.readPage(bigId);
  const blockBatches: number[] = [];
  const bigEditor = new SilanNotesEditor({
    list: async () => ({ pages: [], nextCursor: null }),
    read: async () => page(1, "Big Note"),
    mutate: async (command) => {
      const m = command.mutations[0]!;
      const count = "blocks" in m ? (m.blocks?.length ?? 0) : 0;
      blockBatches.push(count);
      const nextRev = ("expectedRevision" in m ? m.expectedRevision : 0) + 1;
      return receipt(command, nextRev);
    },
  });
  await bigEditor.refresh(objectId);
  bigEditor.commit(
    Array.from({ length: 75 }, (_, idx) => ({
      type: "set" as const,
      path: ["pages", objectId, "block_tree", "by_id", `block_${idx}`],
      value: {
        id: `block_${idx}`,
        parent_id: null,
        order: idx + 2,
        kind: "text",
        content: [{ text: `Line ${idx}` }],
      },
    })),
  );
  await bigEditor.save();

  expect(bigEditor.getSnapshot().status).toBe("saved");
  expect(blockBatches).toEqual([64, 11]);
});
