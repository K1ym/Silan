import {
  SilanPrincipalId,
  SilanRevision,
  SilanWorkObjectId,
  SilanNoteBlockId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNoteHistoryEntry } from "@t3tools/contracts/silan/notes";
import { createBlock, newPage } from "@t3tools/notes/core/block-tree";
import type { NotePage } from "@t3tools/notes/core/types";
import { WorkspaceHistory } from "@t3tools/notes/core/workspace-history";
import { applyMutations, emptyWorkspace } from "@t3tools/notes/core/workspace-state";
import { pageVersion } from "@t3tools/notes/model/actions";
import { historyParts } from "@t3tools/notes/platform/history-record";
import { describe, expect, it } from "vite-plus/test";

import {
  buildHistoryRestoreWrites,
  isDatabaseRowPage,
  reconstructHistorySnapshot,
  type HistoryRevisionRecord,
} from "./silanDatabaseAndHistory.logic";

const principal = SilanPrincipalId.make("owner");
const author = { principalId: principal, actor: "client" } as const;
const stamp = { now: "2026-12-06T10:00:00.000Z", author: "owner" };

function makeHistoryRecord(
  revision: number,
  snapshot: NotePage,
  removedBlockIds: string[] = [],
  delta = true,
): HistoryRevisionRecord {
  const version = {
    ...pageVersion(snapshot, { id: "owner", name: "owner", now: stamp.now }, "edit"),
    ...(delta ? { delta: true as const } : {}),
  };
  const parts = historyParts(version).map((part) => part.value);
  const entry: SilanNoteHistoryEntry = {
    revision: SilanRevision.make(revision),
    author,
    createdAt: stamp.now,
    action: revision === 1 ? "create" : "edit",
    partCount: parts.length,
    removedBlockIds: removedBlockIds.map((id) => SilanNoteBlockId.make(id)),
  };
  return { entry, parts };
}

describe("silanDatabaseAndHistory.logic", () => {
  it("reconstructs historical snapshots across multi-revision delta history parts", () => {
    const pageId = SilanWorkObjectId.make("note-history-1");
    const blockA = createBlock("block_a", "text", { content: [{ text: "Alpha" }], order: 1 });
    const blockB = createBlock("block_b", "text", { content: [{ text: "Beta" }], order: 2 });
    const blockBUpdated = createBlock("block_b", "text", {
      content: [{ text: "Beta v3" }],
      order: 2,
    });
    const blockC = createBlock("block_c", "heading2", { content: [{ text: "Gamma" }], order: 3 });

    const base = newPage(pageId, "document", null, stamp, "block_a");
    const rev1Page: NotePage = {
      ...base,
      title: "Draft v1",
      properties: { status: "Not started" },
      block_tree: { by_id: { block_a: blockA, block_b: blockB } },
    };
    const rev2Delta: NotePage = {
      ...base,
      title: "Draft v2",
      properties: { status: "In progress" },
      block_tree: { by_id: { block_c: blockC } },
    };
    const rev3Delta: NotePage = {
      ...base,
      title: "Draft v3",
      properties: { status: "Done" },
      block_tree: { by_id: { block_b: blockBUpdated } },
    };

    const records: HistoryRevisionRecord[] = [
      makeHistoryRecord(1, rev1Page),
      makeHistoryRecord(2, rev2Delta, ["block_a"]),
      makeHistoryRecord(3, rev3Delta, []),
    ];

    const restoredV1 = reconstructHistorySnapshot(records, 1);
    expect(restoredV1?.title).toBe("Draft v1");
    expect(Object.keys(restoredV1?.block_tree.by_id ?? {}).toSorted()).toEqual([
      "block_a",
      "block_b",
    ]);

    const restoredV2 = reconstructHistorySnapshot(records, 2);
    expect(restoredV2?.title).toBe("Draft v2");
    expect(restoredV2?.properties).toEqual({ status: "In progress" });
    expect(Object.keys(restoredV2?.block_tree.by_id ?? {}).toSorted()).toEqual([
      "block_b",
      "block_c",
    ]);
    expect(restoredV2?.block_tree.by_id.block_b?.content[0]?.text).toBe("Beta");

    const restoredV3 = reconstructHistorySnapshot(records, 3);
    expect(restoredV3?.title).toBe("Draft v3");
    expect(restoredV3?.block_tree.by_id.block_b?.content[0]?.text).toBe("Beta v3");
    expect(restoredV3?.block_tree.by_id.block_a).toBeUndefined();
    expect(restoredV3?.block_tree.by_id.block_c?.kind).toBe("heading2");
  });

  it("builds atomic restore writes that rollback fields and blocks, preserve row placement, and support undo", () => {
    const pageId = SilanWorkObjectId.make("row-page-1");
    const block1 = createBlock("b1", "text", { content: [{ text: "Original" }], order: 1 });
    const block2 = createBlock("b2", "text", { content: [{ text: "Extra" }], order: 2 });
    const block3 = createBlock("b3", "text", { content: [{ text: "Current only" }], order: 3 });

    const historicalSnapshot: NotePage = {
      ...newPage(pageId, "document", "old-parent", stamp, "b1"),
      title: "Old Title",
      row_order: 1,
      properties: { priority: "High" },
      block_tree: { by_id: { b1: block1, b2: block2 } },
    };

    const currentPage: NotePage = {
      ...newPage(pageId, "document", "db-current", stamp, "b1"),
      title: "Current Title",
      row_order: 42,
      cover: "moss",
      properties: { priority: "Low" },
      block_tree: {
        by_id: {
          b1: { ...block1, content: [{ text: "Edited" }] },
          b3: block3,
        },
      },
    };

    const writes = buildHistoryRestoreWrites(currentPage, historicalSnapshot, {
      id: "owner",
      name: "owner",
      now: "2026-12-06T12:00:00.000Z",
    });

    const initialState = { ...emptyWorkspace(), pages: { [pageId]: currentPage } };
    const history = new WorkspaceHistory();
    const afterRestore = applyMutations(initialState, writes);
    history.record(initialState, afterRestore, writes);

    const restored = afterRestore.pages[pageId]!;
    expect(restored.title).toBe("Old Title");
    expect(restored.properties).toEqual({ priority: "High" });
    expect(restored.cover).toBeUndefined();
    // Placement in its current database is preserved on restore.
    expect(restored.parent_id).toBe("db-current");
    expect(restored.row_order).toBe(42);
    expect(Object.keys(restored.block_tree.by_id).toSorted()).toEqual(["b1", "b2"]);
    expect(restored.block_tree.by_id.b1?.content[0]?.text).toBe("Original");
    expect(restored.block_tree.by_id.b3).toBeUndefined();

    const undoStep = history.undo(afterRestore);
    expect(undoStep).not.toBeNull();
    const afterUndo = applyMutations(afterRestore, undoStep!.mutations);
    expect(afterUndo.pages[pageId]?.title).toBe("Current Title");
    expect(afterUndo.pages[pageId]?.cover).toBe("moss");
    expect(Object.keys(afterUndo.pages[pageId]?.block_tree.by_id ?? {}).toSorted()).toEqual([
      "b1",
      "b3",
    ]);
    expect(afterUndo.pages[pageId]?.block_tree.by_id.b1?.content[0]?.text).toBe("Edited");
  });

  it("identifies whether a page is a child row of a database", () => {
    const db = newPage("db_1", "database", null, stamp, "b_db");
    const row = newPage("row_1", "document", "db_1", stamp, "b_row");
    const doc = newPage("doc_1", "document", null, stamp, "b_doc");
    const childDoc = newPage("doc_2", "document", "doc_1", stamp, "b_doc2");
    const pages = { db_1: db, row_1: row, doc_1: doc, doc_2: childDoc };

    expect(isDatabaseRowPage(pages, row)).toBe(true);
    expect(isDatabaseRowPage(pages, doc)).toBe(false);
    expect(isDatabaseRowPage(pages, childDoc)).toBe(false);
    expect(isDatabaseRowPage(pages, db)).toBe(false);
  });
});
