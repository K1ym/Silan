import type { SilanNoteHistoryEntry } from "@t3tools/contracts/silan/notes";
import { normalizeBlockTree } from "@t3tools/notes/core/block-tree";
import type {
  Block,
  BlockMutation,
  HistoryPart,
  NotePage,
  WorkspaceMutation,
} from "@t3tools/notes/core/types";
import { restoredPage } from "@t3tools/notes/core/versions";
import { sameValue } from "@t3tools/notes/core/workspace-history";
import { emptyWorkspace } from "@t3tools/notes/core/workspace-state";
import {
  blockWrites,
  pagePatchWrites,
  type Author,
  type PagePatch,
} from "@t3tools/notes/model/actions";
import { versionOfParts } from "@t3tools/notes/platform/history-record";

export interface HistoryRevisionRecord {
  readonly entry: SilanNoteHistoryEntry;
  readonly parts: readonly HistoryPart[];
}

const RESTORABLE_PAGE_KEYS = [
  "title",
  "title_content",
  "icon",
  "kind",
  "cover",
  "cover_image",
  "font",
  "full_width",
  "layout",
  "properties",
  "property_files",
  "database",
] as const;

export function reconstructHistorySnapshot(
  records: readonly HistoryRevisionRecord[],
  targetRevision: number,
): NotePage | null {
  const ordered = records
    .filter((record) => record.entry.revision <= targetRevision)
    .toSorted((left, right) => left.entry.revision - right.entry.revision);
  if (ordered.length === 0) return null;

  let blocksById: Record<string, Block> = {};
  let targetSnapshot: NotePage | null = null;

  for (const record of ordered) {
    const version = versionOfParts(record.parts.map((part) => [String(part.part), part] as const));
    if (!version) {
      if (record.entry.revision === targetRevision) return null;
      continue;
    }

    if (!version.delta) {
      blocksById = structuredClone(version.snapshot.block_tree.by_id);
    } else {
      for (const removedId of record.entry.removedBlockIds) {
        delete blocksById[removedId];
      }
      for (const [blockId, block] of Object.entries(version.snapshot.block_tree.by_id)) {
        blocksById[blockId] = structuredClone(block);
      }
    }

    if (record.entry.revision === targetRevision) {
      targetSnapshot = structuredClone(version.snapshot);
    }
  }

  if (!targetSnapshot) return null;
  return {
    ...targetSnapshot,
    block_tree: normalizeBlockTree({ by_id: structuredClone(blocksById) }),
  };
}

export function buildHistoryRestoreWrites(
  currentPage: NotePage,
  snapshot: NotePage,
  author: Author,
): WorkspaceMutation[] {
  const target = restoredPage(snapshot, currentPage);
  const patch: Record<string, unknown> = {};
  for (const key of RESTORABLE_PAGE_KEYS) {
    const nextValue = target[key];
    const currentValue = currentPage[key];
    if (!sameValue(currentValue, nextValue)) {
      patch[key] = nextValue === undefined ? undefined : structuredClone(nextValue);
    }
  }

  const state = { ...emptyWorkspace(), pages: { [currentPage.id]: currentPage } };
  const fieldMutations = pagePatchWrites(state, currentPage.id, patch as PagePatch, author);

  const currentBlocks = currentPage.block_tree.by_id;
  const targetBlocks = target.block_tree.by_id;
  const blockChanges: BlockMutation[] = [];

  for (const [blockId, block] of Object.entries(targetBlocks)) {
    if (!sameValue(currentBlocks[blockId], block)) {
      blockChanges.push({ action: "put", block: structuredClone(block) });
    }
  }
  for (const blockId of Object.keys(currentBlocks)) {
    if (!(blockId in targetBlocks)) {
      blockChanges.push({ action: "delete", blockId });
    }
  }

  const blockMutations = blockWrites(currentPage.id, blockChanges, author);
  if (fieldMutations.length === 0) return blockMutations;
  if (blockMutations.length === 0) return fieldMutations;

  // Avoid duplicate timestamp writes when both fields and blocks changed.
  const withoutFieldStamps = fieldMutations.filter(
    (write) => write.path[2] !== "updated_at" && write.path[2] !== "updated_by",
  );
  return [...withoutFieldStamps, ...blockMutations];
}

export function isDatabaseRowPage(
  pages: Readonly<Record<string, NotePage>>,
  page: NotePage | undefined,
): boolean {
  if (!page?.parent_id) return false;
  return pages[page.parent_id]?.kind === "database";
}
