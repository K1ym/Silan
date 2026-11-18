import { EnvironmentId } from "@t3tools/contracts";
import {
  AlicePrincipalId,
  AliceRevision,
  AliceScopeContextEpoch,
  AliceScopeId,
  AliceWorkObjectId,
} from "@t3tools/contracts/alice/domain";
import type { AliceMutateNotesInput, AliceMutateNotesResult } from "@t3tools/contracts/alice/notes";
import { expect, it } from "vite-plus/test";

import { AliceNotesEditor, type AliceNotesEditorTransport } from "./aliceNotesEditor.ts";

const objectId = AliceWorkObjectId.make("field-notes");
const date = "2026-11-18T12:00:00.000Z";
const owner = AlicePrincipalId.make("owner");
const client = { principalId: owner, actor: "client" } as const;
const alice = { principalId: owner, actor: "alice" } as const;
const environmentId = EnvironmentId.make("env");
const ownerScope = AliceScopeId.make("owner");
const revision = AliceRevision.make;
const titlePath = ["pages", objectId, "title"];
const rootPath = ["pages", objectId, "block_tree", "by_id", "root"];

function page(
  number: number,
  title: string,
  remoteText = "before",
  author = client as typeof client | typeof alice,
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
  } satisfies Awaited<ReturnType<AliceNotesEditorTransport["read"]>>;
}

function receipt(input: AliceMutateNotesInput, number: number): AliceMutateNotesResult {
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
    scopeContextEpoch: AliceScopeContextEpoch.make(1),
  };
}

function fixture(mutate: AliceNotesEditorTransport["mutate"]) {
  let remote = page(1, "Initial");
  const editor = new AliceNotesEditor({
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
  const commands: AliceMutateNotesInput[] = [];
  const inFlight = Promise.withResolvers<AliceMutateNotesResult>();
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

it("reconciles local changes against a newer revision and keeps Alice edits identifiable", async () => {
  const commands: AliceMutateNotesInput[] = [];
  const { editor, update } = fixture(async (command) => {
    commands.push(command);
    if (commands.length === 1) throw { _tag: "AliceRevisionConflictError" };
    return receipt(command, 4);
  });
  await editor.refresh(objectId);
  update(page(2, "Initial", "Alice edit", alice));
  await editor.refresh(objectId);
  expect(editor.history.undoActor()).toBe("alice");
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
    { path: rootPath, value: { content: [{ text: "Alice edit" }] } },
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
  const commands: AliceMutateNotesInput[] = [];
  const editor = new AliceNotesEditor({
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
  update(page(2, "Changed remotely", "New body", alice));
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
