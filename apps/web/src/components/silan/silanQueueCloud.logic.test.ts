import { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { describe, expect, it } from "vite-plus/test";
import {
  INITIAL_SILAN_QUEUE_CLOUD_STATE,
  SILAN_QUEUE_MAX_ITEMS,
  beginEditCloudItem,
  buildServerUndoMergeChanges,
  cancelEditCloudItem,
  computeReorderBeforeQueuedMessageId,
  dequeueCloudItem,
  enqueueCloudItem,
  extractSilanQueueFailureMessage,
  formatMergedQueueContent,
  formatSilanQueueErrorMessage,
  fromServerQueuedMessage,
  markCloudItemStatus,
  mergeCloudItems,
  mergeWithdrawnQueueItemIntoDraft,
  reorderCloudItem,
  saveEditCloudItem,
  selectCloudItem,
  shouldAutoDrainQueueOnRunTransition,
  splitLeadingMentionForCloud,
  toggleCloudExpanded,
  undoMergeCloudItems,
  updateEditCloudDraft,
  withdrawCloudItem,
} from "./silanQueueCloud.logic";

describe("silanQueueCloud.logic", () => {
  it("enqueues, toggles selection at rest, expands, and collapses cleanly", () => {
    let state = INITIAL_SILAN_QUEUE_CLOUD_STATE;
    state = enqueueCloudItem(state, {
      id: "q1",
      content: "First message",
      createdAt: "2026-11-26T00:00:01Z",
    });
    expect(state.items).toHaveLength(1);
    expect(state.selectedId).toBeNull();
    expect(state.expanded).toBe(false);

    // Tapping a single cloud toggles its action strip
    state = selectCloudItem(state, "q1");
    expect(state.selectedId).toBe("q1");
    state = selectCloudItem(state, "q1");
    expect(state.selectedId).toBeNull();

    // Adding a second cloud keeps stack collapsed until user expands
    state = enqueueCloudItem(state, {
      id: "q2",
      content: "Second message",
      createdAt: "2026-11-26T00:00:02Z",
    });
    expect(state.expanded).toBe(false);

    state = toggleCloudExpanded(state, true);
    expect(state.expanded).toBe(true);
    expect(state.selectedId).toBe("q1");

    state = toggleCloudExpanded(state, false);
    expect(state.expanded).toBe(false);
    expect(state.selectedId).toBeNull();
  });

  it("edits a queued cloud in place while preserving queue position and ignoring blank saves", () => {
    let state = INITIAL_SILAN_QUEUE_CLOUD_STATE;
    state = enqueueCloudItem(state, {
      id: "q1",
      content: "One",
      createdAt: "2026-11-26T00:00:01Z",
    });
    state = enqueueCloudItem(state, {
      id: "q2",
      content: "Two",
      createdAt: "2026-11-26T00:00:02Z",
    });

    state = beginEditCloudItem(state, "q2");
    expect(state.expanded).toBe(true);
    expect(state.editingId).toBe("q2");
    expect(state.editDraft).toBe("Two");

    // Blank draft cannot save
    state = updateEditCloudDraft(state, "   ");
    const unchanged = saveEditCloudItem(state);
    expect(unchanged.editingId).toBe("q2");
    expect(unchanged.items[1]?.content).toBe("Two");

    // Valid edit saves at same position #2
    state = updateEditCloudDraft(state, "Two (updated)");
    state = saveEditCloudItem(state);
    expect(state.editingId).toBeNull();
    expect(state.items.map((item) => [item.id, item.content])).toEqual([
      ["q1", "One"],
      ["q2", "Two (updated)"],
    ]);

    // Cancel discards draft
    state = beginEditCloudItem(state, "q1");
    state = updateEditCloudDraft(state, "Discarded");
    state = cancelEditCloudItem(state);
    expect(state.editingId).toBeNull();
    expect(state.items[0]?.content).toBe("One");
  });

  it("reorders within bounds and withdraws cleanly", () => {
    let state = INITIAL_SILAN_QUEUE_CLOUD_STATE;
    state = enqueueCloudItem(state, { id: "q1", content: "A", createdAt: "t1" });
    state = enqueueCloudItem(state, { id: "q2", content: "B", createdAt: "t2" });
    state = enqueueCloudItem(state, { id: "q3", content: "C", createdAt: "t3" });

    // Top item cannot move up; bottom cannot move down
    expect(reorderCloudItem(state, "q1", "up").items.map((i) => i.id)).toEqual(["q1", "q2", "q3"]);
    expect(reorderCloudItem(state, "q3", "down").items.map((i) => i.id)).toEqual([
      "q1",
      "q2",
      "q3",
    ]);

    state = reorderCloudItem(state, "q2", "up");
    expect(state.items.map((i) => i.id)).toEqual(["q2", "q1", "q3"]);

    state = toggleCloudExpanded(state, true);
    state = withdrawCloudItem(state, "q2");
    expect(state.items.map((i) => i.id)).toEqual(["q1", "q3"]);
    expect(state.expanded).toBe(true);

    // Dropping below 2 collapses automatically
    state = withdrawCloudItem(state, "q3");
    expect(state.items.map((i) => i.id)).toEqual(["q1"]);
    expect(state.expanded).toBe(false);
  });

  it("merges queued items into one numbered cloud (preserving @mentions in group mode) and supports undo", () => {
    let state = INITIAL_SILAN_QUEUE_CLOUD_STATE;
    state = enqueueCloudItem(state, {
      id: "g1",
      content: "@测试 补一条空库回滚回归用例。",
      createdAt: "t1",
      target: { kind: "bot", label: "@测试", name: "测试", botId: "b1", avatarSeed: "qa" },
    });
    state = enqueueCloudItem(state, {
      id: "g2",
      content: "把约束同步写进走查清单。",
      createdAt: "t2",
      target: { kind: "silan", label: "@Silan", name: "Silan" },
    });

    expect(formatMergedQueueContent(state.items)).toBe(
      "@测试 补一条空库回滚回归用例。\n\n@Silan 把约束同步写进走查清单。",
    );

    state = mergeCloudItems(state, "merged-1", "t3");
    expect(state.items).toHaveLength(1);
    expect(state.items[0]?.id).toBe("merged-1");
    expect(state.items[0]?.content).toContain("@测试");
    expect(state.items[0]?.content).toContain("@Silan");
    expect(state.mergedUndoSnapshot).toHaveLength(2);

    state = undoMergeCloudItems(state);
    expect(state.items.map((i) => i.id)).toEqual(["g1", "g2"]);
    expect(state.expanded).toBe(true);
    expect(state.mergedUndoSnapshot).toBeNull();
  });

  it("splits leading @mention tokens accurately for group cloud chips", () => {
    expect(splitLeadingMentionForCloud("@测试 补回归用例", ["工程师", "测试", "Silan"])).toEqual({
      mentionName: "测试",
      body: "补回归用例",
    });
    expect(splitLeadingMentionForCloud("@Silan 更新清单", ["Silan"])).toEqual({
      mentionName: "Silan",
      body: "更新清单",
    });
    expect(splitLeadingMentionForCloud("普通群消息", ["Silan", "测试"])).toEqual({
      mentionName: null,
      body: "普通群消息",
    });
  });

  it("auto-drains only after normal run completion, and pauses when manually interrupted or editing", () => {
    expect(
      shouldAutoDrainQueueOnRunTransition({
        previousActive: true,
        nextActive: false,
        latestRunStatus: "completed",
        queuedCount: 2,
        isEditing: false,
        isSending: false,
      }),
    ).toBe(true);

    // Manual Stop and run failure both pause queue so user decides
    expect(
      shouldAutoDrainQueueOnRunTransition({
        previousActive: true,
        nextActive: false,
        latestRunStatus: "interrupted",
        queuedCount: 2,
        isEditing: false,
        isSending: false,
      }),
    ).toBe(false);
    expect(
      shouldAutoDrainQueueOnRunTransition({
        previousActive: true,
        nextActive: false,
        latestRunStatus: "failed",
        queuedCount: 2,
        isEditing: false,
        isSending: false,
      }),
    ).toBe(false);

    // Reorder target ID aligns with server `beforeQueuedMessageId` (`null` = tail)
    const three = [{ id: "q1" }, { id: "q2" }, { id: "q3" }];
    expect(computeReorderBeforeQueuedMessageId(three, "q1", "up")).toBeUndefined();
    expect(computeReorderBeforeQueuedMessageId(three, "q2", "up")).toBe("q1");
    expect(computeReorderBeforeQueuedMessageId(three, "q1", "down")).toBe("q3");
    expect(computeReorderBeforeQueuedMessageId(three, "q2", "down")).toBeNull();
    expect(computeReorderBeforeQueuedMessageId(three, "q3", "down")).toBeUndefined();

    // Inline editing holds auto-drain until saved or cancelled
    expect(
      shouldAutoDrainQueueOnRunTransition({
        previousActive: true,
        nextActive: false,
        latestRunStatus: "completed",
        queuedCount: 1,
        isEditing: true,
        isSending: false,
      }),
    ).toBe(false);

    // Dequeue & status transition clear selected/editing on the leaving item
    let state = enqueueCloudItem(INITIAL_SILAN_QUEUE_CLOUD_STATE, {
      id: "q1",
      content: "Send me",
      createdAt: "t1",
    });
    state = selectCloudItem(state, "q1");
    state = markCloudItemStatus(state, "q1", "sending");
    expect(state.selectedId).toBeNull();
    const { removed, nextState } = dequeueCloudItem(state, "q1");
    expect(removed?.id).toBe("q1");
    expect(nextState.items).toHaveLength(0);
  });

  it("enforces SILAN_QUEUE_MAX_ITEMS (8), keeps 1-based positions, maps server items, and formats all SilanQueueError reasons", () => {
    let state = INITIAL_SILAN_QUEUE_CLOUD_STATE;
    for (let i = 1; i <= SILAN_QUEUE_MAX_ITEMS + 2; i += 1) {
      state = enqueueCloudItem(state, { id: `q${i}`, content: `msg ${i}`, createdAt: `t${i}` });
    }
    expect(state.items).toHaveLength(SILAN_QUEUE_MAX_ITEMS);
    expect(state.items.map((item) => item.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

    // Edit increments revision while keeping position
    state = beginEditCloudItem(state, "q2");
    state = updateEditCloudDraft(state, "msg 2 edited");
    state = saveEditCloudItem(state);
    expect(state.items[1]).toMatchObject({ id: "q2", position: 2, revision: 2 });

    // Server record maps cleanly into cloud view model
    const mapped = fromServerQueuedMessage({
      id: "srv-1",
      position: 1,
      revision: 3,
      content: "From server",
      materialNames: ["notes.md"],
      model: "gemini-2.5-pro",
      reasoningEffort: "high",
      createdAt: "2026-11-26T00:00:00Z",
      updatedAt: "2026-11-26T00:00:05Z",
    });
    expect(mapped).toMatchObject({
      id: "srv-1",
      position: 1,
      revision: 3,
      status: "queued",
      materialNames: ["notes.md"],
      runOverrides: { model: "gemini-2.5-pro", reasoningEffort: "high" },
    });

    const id = (s: string) => s;
    expect(formatSilanQueueErrorMessage("queueFull", id)).toContain("8");
    expect(formatSilanQueueErrorMessage("itemNotFound", id)).toBeTruthy();
    expect(formatSilanQueueErrorMessage("cannotMerge", id)).toBeTruthy();
    expect(formatSilanQueueErrorMessage("tooManyAttachments", id)).toBeTruthy();
    expect(formatSilanQueueErrorMessage("tooManyMaterials", id)).toBeTruthy();
    expect(formatSilanQueueErrorMessage("invalidChange", id)).toBeTruthy();
    expect(
      extractSilanQueueFailureMessage({ _tag: "SilanQueueError", reason: "queueFull" }, id),
    ).toContain("8");
    expect(
      extractSilanQueueFailureMessage({ _tag: "SilanRevisionConflictError" }, id),
    ).toBeTruthy();
    expect(extractSilanQueueFailureMessage({ _tag: "OtherError" }, id)).toBeNull();
  });

  it("restores withdrawn item into composer draft and preserves metadata when undoing a server merge", () => {
    const noteId1 = SilanWorkObjectId.make("note-1");
    const noteId2 = SilanWorkObjectId.make("note-2");
    const att1 = {
      type: "file" as const,
      id: "att-1",
      name: "a.pdf",
      mimeType: "application/pdf",
      sizeBytes: 100,
    };
    const att2 = {
      type: "image" as const,
      id: "att-2",
      name: "b.png",
      mimeType: "image/png",
      sizeBytes: 200,
    };

    // fromServerQueuedMessage maps clientMetadata.noteReference without server revision
    const fromServer = fromServerQueuedMessage({
      id: "srv-note",
      position: 1,
      revision: 1,
      content: "Check note",
      attachments: [att1],
      clientMetadata: {
        noteReference: { kind: "note", objectId: noteId1, blockIds: ["b1"] },
      },
      materialNames: [],
      model: "claude-opus-4-6",
      reasoningEffort: "high",
      createdAt: "2026-11-26T00:00:00Z",
      updatedAt: "2026-11-26T00:00:00Z",
    });
    expect(fromServer.noteReference).toEqual({
      kind: "note",
      objectId: noteId1,
      blockIds: ["b1"],
    });

    // Withdrawing restores text, attachments, materials, and noteReference into empty or dirty draft
    expect(
      mergeWithdrawnQueueItemIntoDraft({
        draftText: "",
        draftAttachments: [],
        draftMaterials: [],
        draftNoteReference: null,
        item: {
          ...fromServer,
          materials: [{ name: "notes.txt", text: "hello" }],
        },
      }),
    ).toEqual({
      nextText: "Check note",
      nextAttachments: [att1],
      nextMaterials: [{ name: "notes.txt", text: "hello" }],
      nextNoteReference: { kind: "note", objectId: noteId1, blockIds: ["b1"] },
    });

    expect(
      mergeWithdrawnQueueItemIntoDraft({
        draftText: "Already typing",
        draftAttachments: [att1],
        draftMaterials: [],
        draftNoteReference: null,
        item: {
          id: "q2",
          position: 1,
          revision: 1,
          content: "Withdrawn note",
          createdAt: "t2",
          status: "queued",
          attachments: [att1, att2],
        },
      }),
    ).toEqual({
      nextText: "Already typing\n\nWithdrawn note",
      nextAttachments: [att1, att2],
      nextMaterials: [],
      nextNoteReference: null,
    });

    // Undoing a server merge restores head attachments (explicit []) and all metadata on tail items
    const undo = buildServerUndoMergeChanges({
      mergedHead: { id: "m1", revision: 3 },
      snapshot: [
        {
          id: "m1",
          position: 1,
          revision: 1,
          content: "First",
          createdAt: "t1",
          status: "queued",
        },
        {
          id: "m2",
          position: 2,
          revision: 1,
          content: "Second",
          createdAt: "t2",
          status: "queued",
          attachments: [att2],
          materials: [{ name: "spec.md", text: "body" }],
          noteReference: { kind: "note", objectId: noteId2 },
          runOverrides: { model: "gpt-6", reasoningEffort: "medium" },
        },
      ],
      modelConfigured: true,
      surface: "web",
      timeZone: "UTC",
    });

    expect(undo.editHead.attachments).toEqual([]);
    expect(undo.enqueueTail).toEqual([
      {
        action: "enqueue",
        content: "Second",
        attachments: [att2],
        clientMetadata: { surface: "web", timeZone: "UTC" },
        noteReference: { kind: "note", objectId: noteId2 },
        runRequest: {
          materials: [{ name: "spec.md", text: "body" }],
          model: "gpt-6",
          reasoningEffort: "medium",
        },
        mode: "queue",
      },
    ]);
  });
});
