import {
  AlicePrincipalId,
  AliceRevision,
  AliceScopeId,
  AliceWorkObjectId,
} from "@t3tools/contracts/alice/domain";
import { EnvironmentId } from "@t3tools/contracts";
import type { AliceGetNoteResult, AliceNotePage } from "@t3tools/contracts/alice/notes";
import { AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import {
  aliceNoteAtom,
  aliceNoteRefreshInput,
  mergeAliceNotePage,
  observeAliceNoteChange,
  observeAliceNoteConflict,
} from "./aliceNotes.ts";

it("shares paged note blocks across readers and ignores stale reads after conflicts and deletion", () => {
  const registry = AtomRegistry.make();
  const environmentId = EnvironmentId.make("environment");
  const objectId = AliceWorkObjectId.make("note");
  const pageAtom = aliceNoteAtom(environmentId, objectId);
  const by = { principalId: AlicePrincipalId.make("local-owner"), actor: "client" } as const;
  const page: AliceNotePage = {
    id: objectId,
    environmentId,
    ownerScope: AliceScopeId.make("personal:local-owner"),
    kind: "note",
    revision: AliceRevision.make(1),
    lifecycle: "active",
    title: "Original",
    readOnly: false,
    createdAt: "2026-11-18T12:00:00.000Z",
    updatedAt: "2026-11-18T12:00:00.000Z",
    createdBy: by,
    updatedBy: by,
    participants: [by],
  };
  const block = (id: string, revision: AliceRevision, text: string) =>
    ({
      id,
      revision,
      data: { id, kind: "text", order: 1, parent_id: null, content: [{ text }] },
      createdBy: by,
      updatedBy: by,
    }) as const;
  const first: AliceGetNoteResult = {
    page,
    sinceRevision: null,
    blocks: [block("first", page.revision, "old")],
    nextCursor: {
      objectId,
      pageRevision: page.revision,
      sinceRevision: null,
      after: { id: "first", revision: page.revision },
    },
  };
  const view = vi.fn();
  const release = registry.subscribe(aliceNoteAtom(environmentId, objectId), view);
  try {
    const empty = registry.get(pageAtom);
    registry.set(pageAtom, mergeAliceNotePage(empty, { objectId }, first));
    expect(view).toHaveBeenCalled();
    const loaded = mergeAliceNotePage(
      registry.get(pageAtom),
      { objectId, cursor: first.nextCursor! },
      {
        ...first,
        blocks: [block("second", page.revision, "saved")],
        nextCursor: null,
      },
    );
    expect([...loaded.blocks.keys()]).toEqual(["first", "second"]);
    expect(mergeAliceNotePage(loaded, { objectId }, first)).toBe(loaded);
    expect(registry.get(aliceNoteAtom(EnvironmentId.make("other"), objectId)).page).toBeNull();

    const actualRevision = AliceRevision.make(3);
    const conflict = observeAliceNoteConflict(loaded, {
      expectedRevision: page.revision,
      actualRevision,
    });
    expect(conflict.blocks).toBe(loaded.blocks);
    expect(conflict.conflict).toEqual({ expectedRevision: page.revision, actualRevision });
    expect(mergeAliceNotePage(conflict, { objectId }, first)).toBe(conflict);
    expect(
      observeAliceNoteChange(conflict, {
        objectId,
        revision: AliceRevision.make(2),
        lifecycle: "active",
      }),
    ).toBe(conflict);

    const refresh = aliceNoteRefreshInput(objectId, conflict);
    expect(refresh.sinceRevision).toBe(page.revision);
    const fresh = mergeAliceNotePage(conflict, refresh, {
      page: { ...page, title: "Updated", revision: actualRevision },
      sinceRevision: page.revision,
      nextCursor: null,
      blocks: [
        { id: "first", data: null, revision: actualRevision },
        block("second", actualRevision, "new"),
      ],
    });
    expect(fresh.page?.title).toBe("Updated");
    expect(fresh.blocks.has("first")).toBe(false);
    expect(fresh.blocks.get("second")?.data.content).toEqual([{ text: "new" }]);
    expect(fresh.conflict).toBeNull();

    const deleted = observeAliceNoteChange(fresh, {
      objectId,
      revision: AliceRevision.make(4),
      lifecycle: null,
    });
    expect(deleted.blocks.size).toBe(0);
    expect(deleted.page).toBeNull();
    expect(mergeAliceNotePage(deleted, { objectId }, first)).toBe(deleted);
  } finally {
    release();
  }
});
