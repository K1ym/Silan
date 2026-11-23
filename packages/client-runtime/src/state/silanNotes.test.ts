import {
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { EnvironmentId } from "@t3tools/contracts";
import type { SilanGetNoteResult, SilanNotePage } from "@t3tools/contracts/silan/notes";
import { AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import {
  silanNoteAtom,
  silanNoteRefreshInput,
  mergeSilanNotePage,
  observeSilanNoteChange,
  observeSilanNoteConflict,
} from "./silanNotes.ts";

it("shares paged note blocks across readers and ignores stale reads after conflicts and deletion", () => {
  const registry = AtomRegistry.make();
  const environmentId = EnvironmentId.make("environment");
  const objectId = SilanWorkObjectId.make("note");
  const pageAtom = silanNoteAtom(environmentId, objectId);
  const by = { principalId: SilanPrincipalId.make("local-owner"), actor: "client" } as const;
  const page: SilanNotePage = {
    id: objectId,
    environmentId,
    ownerScope: SilanScopeId.make("personal:local-owner"),
    kind: "note",
    revision: SilanRevision.make(1),
    lifecycle: "active",
    title: "Original",
    readOnly: false,
    createdAt: "2026-11-18T12:00:00.000Z",
    updatedAt: "2026-11-18T12:00:00.000Z",
    createdBy: by,
    updatedBy: by,
    participants: [by],
  };
  const block = (id: string, revision: SilanRevision, text: string) =>
    ({
      id,
      revision,
      data: { id, kind: "text", order: 1, parent_id: null, content: [{ text }] },
      createdBy: by,
      updatedBy: by,
    }) as const;
  const first: SilanGetNoteResult = {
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
  const release = registry.subscribe(silanNoteAtom(environmentId, objectId), view);
  try {
    const empty = registry.get(pageAtom);
    registry.set(pageAtom, mergeSilanNotePage(empty, { objectId }, first));
    expect(view).toHaveBeenCalled();
    const loaded = mergeSilanNotePage(
      registry.get(pageAtom),
      { objectId, cursor: first.nextCursor! },
      {
        ...first,
        blocks: [block("second", page.revision, "saved")],
        nextCursor: null,
      },
    );
    expect([...loaded.blocks.keys()]).toEqual(["first", "second"]);
    expect(mergeSilanNotePage(loaded, { objectId }, first)).toBe(loaded);
    expect(registry.get(silanNoteAtom(EnvironmentId.make("other"), objectId)).page).toBeNull();

    const actualRevision = SilanRevision.make(3);
    const conflict = observeSilanNoteConflict(loaded, {
      expectedRevision: page.revision,
      actualRevision,
    });
    expect(conflict.blocks).toBe(loaded.blocks);
    expect(conflict.conflict).toEqual({ expectedRevision: page.revision, actualRevision });
    expect(mergeSilanNotePage(conflict, { objectId }, first)).toBe(conflict);
    expect(
      observeSilanNoteChange(conflict, {
        objectId,
        revision: SilanRevision.make(2),
        lifecycle: "active",
      }),
    ).toBe(conflict);

    const refresh = silanNoteRefreshInput(objectId, conflict);
    expect(refresh.sinceRevision).toBe(page.revision);
    const fresh = mergeSilanNotePage(conflict, refresh, {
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

    const deleted = observeSilanNoteChange(fresh, {
      objectId,
      revision: SilanRevision.make(4),
      lifecycle: null,
    });
    expect(deleted.blocks.size).toBe(0);
    expect(deleted.page).toBeNull();
    expect(mergeSilanNotePage(deleted, { objectId }, first)).toBe(deleted);
  } finally {
    release();
  }
});
