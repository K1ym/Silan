import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanPrincipalId,
  SilanRevision,
  SilanScopeContextEpoch,
  SilanScopeId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMutateNotesInput, SilanMutateNotesResult } from "@t3tools/contracts/silan/notes";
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
