import type { SilanBotId, SilanSpaceId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type {
  SilanNoteBlockChanges,
  SilanNoteBlockData,
  SilanNotePage,
} from "@t3tools/contracts/silan/notes";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanNoteLiveBlock } from "@t3tools/client-runtime/state/silanNotes";
import { inlinePlainText } from "@t3tools/notes/core/inline-content";
import { documentOrder, ordersBetween } from "@t3tools/notes/editor/editor-commands";
import { orderedBlocks, pageName } from "@t3tools/notes/core/block-tree";
import { descendantPageIds, pageAncestry } from "@t3tools/notes/core/page-tree";
import type { Block, BlockMutation, NotePage, PropertyValue } from "@t3tools/notes/core/types";

export const SILAN_NOTE_PINNED_PROP = "silan_pinned";
export const SILAN_OTHER_SPACE_SECTION_ID = "__other__";
const DEFAULT_NOTE_ORDER_STEP = 1000;

export type SilanNotesSpaceFilter =
  | { readonly kind: "all" }
  | { readonly kind: "space"; readonly spaceId: SilanSpaceId }
  | { readonly kind: "other" };

export interface SilanNotesSpaceDescriptor {
  readonly id: SilanSpaceId;
  readonly title: string;
  readonly monogram: string;
}

export interface SilanNotesTreeNode {
  readonly id: SilanWorkObjectId;
  readonly title: string;
  readonly depth: number;
  readonly parentId: string | null;
  readonly spaceId: SilanSpaceId | null;
  readonly pinned: boolean;
  readonly hasChildren: boolean;
  readonly collapsed: boolean;
  readonly descendantCount: number;
  readonly updatedAt: string;
  readonly rowOrder: number | null;
}

export interface SilanNotesSection {
  readonly id: string;
  readonly kind: "space" | "other";
  readonly spaceId: SilanSpaceId | null;
  readonly monogram: string | null;
  readonly label: string;
  readonly collapsed: boolean;
  readonly totalNoteCount: number;
  readonly rows: readonly SilanNotesTreeNode[];
}

export interface SilanNotesSearchHit {
  readonly id: SilanWorkObjectId;
  readonly title: string;
  readonly matchStart: number;
  readonly matchEnd: number;
  readonly pathLabel: string;
  readonly spaceId: SilanSpaceId | null;
}

export interface SilanNoteBlockAuthorship {
  readonly blockId: string;
  readonly kind: "client" | "silan" | "bot";
  readonly revision: number;
  readonly unreviewed: boolean;
  readonly botId?: SilanBotId;
  readonly botName?: string;
  readonly updatedAt?: string;
}

export interface SilanNoteTocEntry {
  readonly id: string;
  readonly level: 0 | 1 | 2 | 3;
  readonly text: string;
}

export function isNotePinned(page: Pick<NotePage, "properties"> | undefined): boolean {
  const raw = page?.properties?.[SILAN_NOTE_PINNED_PROP];
  return raw === "true";
}

export function withNotePropertyPatch(
  current: Record<string, PropertyValue> | undefined,
  updates: Record<string, string | null>,
): Record<string, PropertyValue> {
  const next: Record<string, PropertyValue> = { ...current };
  for (const [key, value] of Object.entries(updates)) {
    if (value === null || value === "") {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  return next;
}

export function resolveNoteEffectiveSpaceId(input: {
  readonly pageId: string;
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly summaries?: ReadonlyMap<SilanWorkObjectId, Pick<SilanNotePage, "spaceId">>;
  readonly pendingSpaces?: ReadonlyMap<SilanWorkObjectId, SilanSpaceId | null>;
}): SilanSpaceId | null {
  const activePages: Record<string, NotePage> = {};
  for (const [id, page] of Object.entries(input.pages)) {
    if (page && !page.archived) activePages[id] = page;
  }
  const trail = pageAncestry(activePages, input.pageId);
  const rootId = (trail[0]?.id ?? input.pageId) as SilanWorkObjectId;
  if (input.pendingSpaces?.has(rootId)) {
    return input.pendingSpaces.get(rootId) ?? null;
  }
  return input.summaries?.get(rootId)?.spaceId ?? null;
}

function compareNoteOrder(left: NotePage, right: NotePage, honorPin: boolean): number {
  if (honorPin) {
    const leftPin = isNotePinned(left);
    const rightPin = isNotePinned(right);
    if (leftPin !== rightPin) return leftPin ? -1 : 1;
  }
  const leftOrder = typeof left.row_order === "number" ? left.row_order : null;
  const rightOrder = typeof right.row_order === "number" ? right.row_order : null;
  if (leftOrder !== null && rightOrder !== null && leftOrder !== rightOrder) {
    return leftOrder - rightOrder;
  }
  if (leftOrder !== null && rightOrder === null) return -1;
  if (leftOrder === null && rightOrder !== null) return 1;
  const timeCmp = right.updated_at.localeCompare(left.updated_at);
  if (timeCmp !== 0) return timeCmp;
  return left.id.localeCompare(right.id);
}

/** Groups active notes by Space (`spaceId`) and `Other` (`null`), preserving subpages and global filter counts. */
export function buildSilanNotesSidebarModel(input: {
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly summaries?: ReadonlyMap<SilanWorkObjectId, Pick<SilanNotePage, "spaceId">>;
  readonly pendingSpaces?: ReadonlyMap<SilanWorkObjectId, SilanSpaceId | null>;
  readonly spaces: readonly SilanNotesSpaceDescriptor[];
  readonly spaceFilter: SilanNotesSpaceFilter;
  readonly collapsedSectionIds: ReadonlySet<string>;
  readonly collapsedPageIds: ReadonlySet<string>;
  readonly otherSectionLabel: string;
  readonly otherFilteredSectionLabel?: string;
  readonly untitledLabel: string;
  readonly includeEmptySpacesInAll?: boolean;
}): {
  readonly effectiveFilter: SilanNotesSpaceFilter;
  readonly sections: readonly SilanNotesSection[];
  readonly visibleRowIds: readonly SilanWorkObjectId[];
  readonly totalActiveCount: number;
  readonly otherActiveCount: number;
  readonly countBySpaceId: ReadonlyMap<SilanSpaceId, number>;
} {
  const activePages: Record<string, NotePage> = {};
  for (const [id, page] of Object.entries(input.pages)) {
    if (page && !page.archived) {
      activePages[id] = page;
    }
  }

  const childrenByParent = new Map<string | null, NotePage[]>();
  for (const page of Object.values(activePages)) {
    const trail = pageAncestry(activePages, page.id);
    const rawParent = page.parent_id && activePages[page.parent_id] ? page.parent_id : null;
    const isRoot = rawParent === null || trail[0]?.id === page.id;
    const parentKey = isRoot ? null : rawParent;
    const list = childrenByParent.get(parentKey);
    if (list) list.push(page);
    else childrenByParent.set(parentKey, [page]);
  }
  for (const [parentKey, siblings] of childrenByParent) {
    siblings.sort((left, right) => compareNoteOrder(left, right, parentKey === null));
  }

  const knownSpacesById = new Map<SilanSpaceId, SilanNotesSpaceDescriptor>();
  const orderedSpaceDescriptors: SilanNotesSpaceDescriptor[] = [];
  for (const space of input.spaces) {
    if (!knownSpacesById.has(space.id)) {
      knownSpacesById.set(space.id, space);
      orderedSpaceDescriptors.push(space);
    }
  }

  const rootsBySpace = new Map<SilanSpaceId, NotePage[]>();
  const otherRoots: NotePage[] = [];
  const rootPages = childrenByParent.get(null) ?? [];

  for (const root of rootPages) {
    const rootId = root.id as SilanWorkObjectId;
    const rawSpaceId = input.pendingSpaces?.has(rootId)
      ? (input.pendingSpaces.get(rootId) ?? null)
      : (input.summaries?.get(rootId)?.spaceId ?? null);

    // Notes referencing a missing/deleted space fall back into Other unless the space descriptor exists.
    if (rawSpaceId !== null && knownSpacesById.has(rawSpaceId)) {
      const list = rootsBySpace.get(rawSpaceId);
      if (list) list.push(root);
      else rootsBySpace.set(rawSpaceId, [root]);
    } else {
      otherRoots.push(root);
    }
  }

  const effectiveFilter: SilanNotesSpaceFilter =
    input.spaceFilter.kind === "space" && !knownSpacesById.has(input.spaceFilter.spaceId)
      ? { kind: "all" }
      : input.spaceFilter;

  const buildSubtree = (
    roots: readonly NotePage[],
    spaceId: SilanSpaceId | null,
    sectionCollapsed: boolean,
  ): { rows: SilanNotesTreeNode[]; totalCount: number } => {
    const rows: SilanNotesTreeNode[] = [];
    let totalCount = 0;

    const visit = (
      page: NotePage,
      depth: number,
      ancestorCollapsed: boolean,
      visited: Set<string>,
    ) => {
      if (visited.has(page.id)) return;
      const nextVisited = new Set(visited);
      nextVisited.add(page.id);
      totalCount += 1;

      const directChildren = childrenByParent.get(page.id) ?? [];
      const descendants = descendantPageIds(activePages, page.id);
      const collapsed = input.collapsedPageIds.has(page.id);

      if (!sectionCollapsed && !ancestorCollapsed) {
        rows.push({
          id: page.id as SilanWorkObjectId,
          title: pageName(page) || input.untitledLabel,
          depth,
          parentId: page.parent_id && activePages[page.parent_id] ? page.parent_id : null,
          spaceId,
          pinned: isNotePinned(page),
          hasChildren: directChildren.length > 0,
          collapsed,
          descendantCount: descendants.length,
          updatedAt: page.updated_at,
          rowOrder: typeof page.row_order === "number" ? page.row_order : null,
        });
      }

      for (const child of directChildren) {
        visit(child, depth + 1, ancestorCollapsed || collapsed, nextVisited);
      }
    };

    for (const root of roots) {
      visit(root, 0, false, new Set());
    }

    return { rows, totalCount };
  };

  const countBySpaceId = new Map<SilanSpaceId, number>();
  const builtSpaceSections = new Map<SilanSpaceId, SilanNotesSection>();

  for (const space of orderedSpaceDescriptors) {
    const sectionId = `space:${space.id}`;
    const collapsed = input.collapsedSectionIds.has(sectionId);
    const roots = rootsBySpace.get(space.id) ?? [];
    const { rows, totalCount } = buildSubtree(roots, space.id, collapsed);
    countBySpaceId.set(space.id, totalCount);
    builtSpaceSections.set(space.id, {
      id: sectionId,
      kind: "space",
      spaceId: space.id,
      monogram: space.monogram,
      label: space.title,
      collapsed,
      totalNoteCount: totalCount,
      rows,
    });
  }

  const otherCollapsed = input.collapsedSectionIds.has(SILAN_OTHER_SPACE_SECTION_ID);
  const builtOther = buildSubtree(otherRoots, null, otherCollapsed);
  const otherActiveCount = builtOther.totalCount;
  const totalActiveCount =
    [...countBySpaceId.values()].reduce((sum, count) => sum + count, 0) + otherActiveCount;

  const sections: SilanNotesSection[] = [];
  if (effectiveFilter.kind === "space") {
    const target = builtSpaceSections.get(effectiveFilter.spaceId);
    if (target) {
      sections.push(target);
    }
  } else if (effectiveFilter.kind === "other") {
    sections.push({
      id: SILAN_OTHER_SPACE_SECTION_ID,
      kind: "other",
      spaceId: null,
      monogram: null,
      label: input.otherFilteredSectionLabel ?? input.otherSectionLabel,
      collapsed: otherCollapsed,
      totalNoteCount: otherActiveCount,
      rows: builtOther.rows,
    });
  } else {
    for (const space of orderedSpaceDescriptors) {
      const section = builtSpaceSections.get(space.id)!;
      if (section.totalNoteCount > 0 || input.includeEmptySpacesInAll) {
        sections.push(section);
      }
    }
    if (otherActiveCount > 0 || sections.length === 0 || input.includeEmptySpacesInAll) {
      sections.push({
        id: SILAN_OTHER_SPACE_SECTION_ID,
        kind: "other",
        spaceId: null,
        monogram: null,
        label: input.otherSectionLabel,
        collapsed: otherCollapsed,
        totalNoteCount: otherActiveCount,
        rows: builtOther.rows,
      });
    }
  }

  const visibleRowIds = sections.flatMap((section) => section.rows.map((row) => row.id));
  return {
    effectiveFilter,
    sections,
    visibleRowIds,
    totalActiveCount,
    otherActiveCount,
    countBySpaceId,
  };
}

/**
 * Formats a note's breadcrumb trail (`Space | Other / Ancestor / ...`).
 */
export function buildNoteBreadcrumbSegments(input: {
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly summaries?: ReadonlyMap<SilanWorkObjectId, Pick<SilanNotePage, "spaceId">>;
  readonly pendingSpaces?: ReadonlyMap<SilanWorkObjectId, SilanSpaceId | null>;
  readonly spacesById?: ReadonlyMap<SilanSpaceId, SilanNotesSpaceDescriptor>;
  readonly pageId: string;
  readonly otherLabel: string;
  readonly untitledLabel: string;
}): {
  readonly space: SilanNotesSpaceDescriptor | null;
  readonly prefix: ReadonlyArray<{
    readonly id: string | null;
    readonly spaceId?: SilanSpaceId;
    readonly label: string;
    readonly monogram?: string;
  }>;
  readonly currentTitle: string;
} {
  const activePages: Record<string, NotePage> = {};
  for (const [id, item] of Object.entries(input.pages)) {
    if (item && !item.archived) activePages[id] = item;
  }
  const page = input.pages[input.pageId];
  if (!page) {
    return { space: null, prefix: [], currentTitle: input.untitledLabel };
  }
  const trail = pageAncestry(activePages, input.pageId);
  const effectiveSpaceId = resolveNoteEffectiveSpaceId({
    pageId: input.pageId,
    pages: input.pages,
    ...(input.summaries ? { summaries: input.summaries } : {}),
    ...(input.pendingSpaces ? { pendingSpaces: input.pendingSpaces } : {}),
  });
  const space =
    effectiveSpaceId !== null ? (input.spacesById?.get(effectiveSpaceId) ?? null) : null;

  const prefix: Array<{
    readonly id: string | null;
    readonly spaceId?: SilanSpaceId;
    readonly label: string;
    readonly monogram?: string;
  }> = [
    space
      ? { id: null, spaceId: space.id, label: space.title, monogram: space.monogram }
      : { id: null, label: input.otherLabel },
  ];
  for (const ancestor of trail.slice(0, -1)) {
    prefix.push({
      id: ancestor.id,
      label: pageName(ancestor) || input.untitledLabel,
    });
  }
  return {
    space,
    prefix,
    currentTitle: pageName(page) || input.untitledLabel,
  };
}

export function searchSilanNotePages(input: {
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly summaries?: ReadonlyMap<SilanWorkObjectId, Pick<SilanNotePage, "spaceId">>;
  readonly pendingSpaces?: ReadonlyMap<SilanWorkObjectId, SilanSpaceId | null>;
  readonly spacesById?: ReadonlyMap<SilanSpaceId, SilanNotesSpaceDescriptor>;
  readonly query: string;
  readonly otherLabel: string;
  readonly untitledLabel: string;
}): readonly SilanNotesSearchHit[] {
  const trimmed = input.query.trim();
  if (!trimmed) return [];
  const needle = trimmed.toLowerCase();
  const hits: Array<SilanNotesSearchHit & { readonly rank: number; readonly updatedAt: string }> =
    [];

  for (const page of Object.values(input.pages)) {
    if (!page || page.archived) continue;
    const title = pageName(page) || input.untitledLabel;
    const lower = title.toLowerCase();
    const index = lower.indexOf(needle);
    if (index < 0) continue;
    const { prefix, space } = buildNoteBreadcrumbSegments({
      pages: input.pages,
      ...(input.summaries ? { summaries: input.summaries } : {}),
      ...(input.pendingSpaces ? { pendingSpaces: input.pendingSpaces } : {}),
      ...(input.spacesById ? { spacesById: input.spacesById } : {}),
      pageId: page.id,
      otherLabel: input.otherLabel,
      untitledLabel: input.untitledLabel,
    });
    hits.push({
      id: page.id as SilanWorkObjectId,
      title,
      matchStart: index,
      matchEnd: index + trimmed.length,
      pathLabel: prefix.map((item) => item.label).join(" / "),
      spaceId: space?.id ?? null,
      rank: index === 0 ? 0 : 1,
      updatedAt: page.updated_at,
    });
  }

  return hits
    .toSorted((left, right) =>
      left.rank !== right.rank
        ? left.rank - right.rank
        : right.updatedAt.localeCompare(left.updatedAt),
    )
    .map(({ rank: _rank, updatedAt: _updatedAt, ...hit }) => hit);
}

type SilanNotesSearchKeyAction =
  | { readonly kind: "noop" }
  | { readonly kind: "move"; readonly nextIndex: number }
  | { readonly kind: "open"; readonly pageId: SilanWorkObjectId }
  | { readonly kind: "create"; readonly title: string }
  | { readonly kind: "clear" };

export function resolveSilanNotesSearchKeyAction(input: {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly isComposing: boolean;
  readonly query: string;
  readonly hits: ReadonlyArray<Pick<SilanNotesSearchHit, "id">>;
  readonly activeIndex: number;
  readonly canWrite: boolean;
}): SilanNotesSearchKeyAction {
  if (input.isComposing) return { kind: "noop" };
  if (input.key === "Escape") {
    return input.query.length > 0 ? { kind: "clear" } : { kind: "noop" };
  }
  const trimmed = input.query.trim();
  if (!trimmed) return { kind: "noop" };

  if (input.key === "ArrowDown" || input.key === "ArrowUp") {
    const count = input.hits.length;
    if (count === 0) return { kind: "noop" };
    const current = Math.max(0, Math.min(input.activeIndex, count - 1));
    const delta = input.key === "ArrowDown" ? 1 : -1;
    return { kind: "move", nextIndex: (current + delta + count) % count };
  }

  if (input.key === "Enter") {
    if (input.metaKey || input.ctrlKey) {
      return input.canWrite ? { kind: "create", title: trimmed } : { kind: "noop" };
    }
    if (input.hits.length === 0) return { kind: "noop" };
    const current = Math.max(0, Math.min(input.activeIndex, input.hits.length - 1));
    return { kind: "open", pageId: input.hits[current]!.id };
  }

  return { kind: "noop" };
}

export function resolveNewNoteTargetSpaceId(input: {
  readonly spaceFilter: SilanNotesSpaceFilter;
  readonly knownSpaceIds?: ReadonlySet<SilanSpaceId>;
  readonly explicitSpaceId?: SilanSpaceId | null | undefined;
}): SilanSpaceId | null {
  if (input.explicitSpaceId !== undefined) {
    if (input.explicitSpaceId === null) return null;
    if (input.knownSpaceIds && !input.knownSpaceIds.has(input.explicitSpaceId)) {
      return null;
    }
    return input.explicitSpaceId;
  }
  if (input.spaceFilter.kind === "space") {
    if (input.knownSpaceIds && !input.knownSpaceIds.has(input.spaceFilter.spaceId)) {
      return null;
    }
    return input.spaceFilter.spaceId;
  }
  return null;
}

export function computeSiblingDropOrder(
  siblings: readonly Pick<NotePage, "id" | "row_order">[],
  targetId: string,
  position: "before" | "after",
): number {
  const normalized = siblings.map((item, idx) => ({
    id: item.id,
    order:
      typeof item.row_order === "number" ? item.row_order : (idx + 1) * DEFAULT_NOTE_ORDER_STEP,
  }));
  const index = normalized.findIndex((item) => item.id === targetId);
  if (index < 0) {
    return (normalized.at(-1)?.order ?? 0) + DEFAULT_NOTE_ORDER_STEP;
  }
  if (position === "before") {
    const current = normalized[index]!.order;
    const prev = index > 0 ? normalized[index - 1]!.order : current - DEFAULT_NOTE_ORDER_STEP * 2;
    return (prev + current) / 2;
  }
  const current = normalized[index]!.order;
  const next =
    index + 1 < normalized.length
      ? normalized[index + 1]!.order
      : current + DEFAULT_NOTE_ORDER_STEP * 2;
  return (current + next) / 2;
}

export function extractNoteTocEntries(
  page: NotePage,
  untitledLabel: string,
): readonly SilanNoteTocEntry[] {
  const title = pageName(page) || untitledLabel;
  const headings: SilanNoteTocEntry[] = [];

  const walk = (parentId: string | null) => {
    for (const block of orderedBlocks(page.block_tree, parentId)) {
      if (block.kind === "heading1" || block.kind === "heading2" || block.kind === "heading3") {
        const text = inlinePlainText(block.content).trim();
        if (text) {
          headings.push({
            id: block.id,
            level: block.kind === "heading1" ? 1 : block.kind === "heading2" ? 2 : 3,
            text,
          });
        }
      }
      walk(block.id);
    }
  };
  walk(null);

  if (headings.length === 0) return [];
  return [{ id: "__title__", level: 0, text: title }, ...headings];
}

export type SilanNoteBlockAuthorRecord = Pick<
  SilanNoteLiveBlock,
  "revision" | "createdBy" | "updatedBy" | "botAuthorId"
>;

export interface SilanRestoredBlockAuthorEntry {
  readonly contentSignature: string;
  readonly authorRecord: SilanNoteBlockAuthorRecord;
}

interface SilanBlockDeleteSnapshot {
  readonly pageId: string;
  readonly blockId: string;
  readonly strategy: "delete" | "clear";
  readonly block: Block;
  readonly contentSignature: string;
  readonly authorRecord: SilanNoteBlockAuthorRecord | null;
  readonly deleteMutations: readonly BlockMutation[];
}

function cloneBlock(block: Block): Block {
  return JSON.parse(JSON.stringify(block)) as Block;
}

function computeSilanBlockContentSignature(block: Block): string {
  return JSON.stringify({
    kind: block.kind,
    content: block.content,
    checked: block.checked ?? null,
    language: block.language ?? null,
    table: block.table ?? null,
    file: block.file ?? null,
    icon: block.icon ?? null,
    color: block.color ?? null,
  });
}

export function captureSilanBlockDeleteSnapshot(input: {
  readonly page: NotePage;
  readonly blockId: string;
  readonly blockAuthor?: SilanNoteBlockAuthorRecord | undefined;
}): SilanBlockDeleteSnapshot | null {
  const target = input.page.block_tree.by_id[input.blockId];
  if (!target) return null;
  const cloned = cloneBlock(target);
  const hasChild = Object.values(input.page.block_tree.by_id).some(
    (candidate) => candidate.parent_id === input.blockId,
  );
  const strategy: "delete" | "clear" =
    !hasChild && Object.keys(input.page.block_tree.by_id).length > 1 ? "delete" : "clear";
  const deleteMutations: readonly BlockMutation[] =
    strategy === "delete"
      ? [{ action: "delete", blockId: input.blockId }]
      : [{ action: "put", block: { ...cloneBlock(target), content: [] } }];
  const authorRecord: SilanNoteBlockAuthorRecord | null = input.blockAuthor
    ? {
        revision: input.blockAuthor.revision,
        createdBy: { ...input.blockAuthor.createdBy },
        updatedBy: { ...input.blockAuthor.updatedBy },
        ...(input.blockAuthor.botAuthorId !== undefined
          ? { botAuthorId: input.blockAuthor.botAuthorId }
          : {}),
      }
    : null;
  return {
    pageId: input.page.id,
    blockId: input.blockId,
    strategy,
    block: cloned,
    contentSignature: computeSilanBlockContentSignature(cloned),
    authorRecord,
    deleteMutations,
  };
}

export function buildRestoreSilanBlockMutations(
  snapshot: SilanBlockDeleteSnapshot,
): readonly BlockMutation[] {
  return [{ action: "put", block: cloneBlock(snapshot.block) }];
}

export function mergeRestoredSilanBlockAuthors(input: {
  readonly page: NotePage | undefined;
  readonly blockAuthors: ReadonlyMap<string, SilanNoteBlockAuthorRecord> | undefined;
  readonly restoredAuthors: Readonly<Record<string, SilanRestoredBlockAuthorEntry>> | undefined;
}): ReadonlyMap<string, SilanNoteBlockAuthorRecord> | undefined {
  if (!input.page || !input.restoredAuthors) return input.blockAuthors;
  const entries = Object.entries(input.restoredAuthors);
  if (entries.length === 0) return input.blockAuthors;

  let merged: Map<string, SilanNoteBlockAuthorRecord> | null = null;
  for (const [blockId, restored] of entries) {
    const liveBlock = input.page.block_tree.by_id[blockId];
    if (!liveBlock) continue;
    if (computeSilanBlockContentSignature(liveBlock) !== restored.contentSignature) continue;
    const liveAuthor = input.blockAuthors?.get(blockId);
    if (
      liveAuthor &&
      liveAuthor.revision > restored.authorRecord.revision &&
      (liveAuthor.updatedBy.actor === "silan" || liveAuthor.botAuthorId !== undefined)
    ) {
      continue;
    }
    if (merged === null) {
      merged = new Map(input.blockAuthors);
    }
    merged.set(blockId, restored.authorRecord);
  }
  return merged ?? input.blockAuthors;
}

export function resolveSilanNoteAuthorship(input: {
  readonly page: NotePage | undefined;
  readonly summary: SilanNotePage | undefined;
  readonly blockAuthors: ReadonlyMap<string, SilanNoteBlockAuthorRecord> | undefined;
  readonly reviewedByBlockId: Readonly<Record<string, number>> | undefined;
  readonly botNamesById: ReadonlyMap<SilanBotId, string>;
}): {
  readonly byBlockId: ReadonlyMap<string, SilanNoteBlockAuthorship>;
  readonly unreviewedSilanBlockIds: readonly string[];
} {
  const byBlockId = new Map<string, SilanNoteBlockAuthorship>();
  const unreviewedSilanBlockIds: string[] = [];
  if (!input.page || !input.blockAuthors) {
    return { byBlockId, unreviewedSilanBlockIds };
  }

  const orderedIds: string[] = [];
  const collectOrder = (parentId: string | null) => {
    for (const block of orderedBlocks(input.page!.block_tree, parentId)) {
      orderedIds.push(block.id);
      collectOrder(block.id);
    }
  };
  collectOrder(null);

  const isSubstantiveBlock = (block: NotePage["block_tree"]["by_id"][string] | undefined) =>
    Boolean(
      block &&
      (block.kind === "divider" ||
        block.kind === "table" ||
        inlinePlainText(block.content).trim().length > 0),
    );

  let initialSilanRevision = 0;
  if (input.summary?.createdBy.actor === "silan") {
    let hasSubstantiveRev1Block = false;
    let hasRev2SilanCreatedBlock = false;
    for (const blockId of orderedIds) {
      const block = input.page.block_tree.by_id[blockId];
      const meta = input.blockAuthors.get(blockId);
      if (!isSubstantiveBlock(block) || !meta) continue;
      if (meta.revision === 1) hasSubstantiveRev1Block = true;
      if (meta.revision === 2 && meta.createdBy.actor === "silan") {
        hasRev2SilanCreatedBlock = true;
      }
    }
    initialSilanRevision =
      !hasSubstantiveRev1Block && (hasRev2SilanCreatedBlock || input.summary.revision === 2)
        ? 2
        : 1;
  }

  for (const blockId of orderedIds) {
    const block = input.page.block_tree.by_id[blockId];
    const meta = input.blockAuthors.get(blockId);
    if (!isSubstantiveBlock(block) || !meta) continue;

    if (meta.botAuthorId !== undefined) {
      const botName = input.botNamesById.get(meta.botAuthorId);
      byBlockId.set(blockId, {
        blockId,
        kind: "bot",
        revision: meta.revision,
        unreviewed: false,
        botId: meta.botAuthorId,
        ...(botName ? { botName } : {}),
        ...(input.summary ? { updatedAt: input.summary.updatedAt } : {}),
      });
      continue;
    }

    if (meta.updatedBy.actor === "silan") {
      const isInitialSilanContent =
        initialSilanRevision > 0 &&
        meta.createdBy.actor === "silan" &&
        meta.revision <= initialSilanRevision;
      const reviewedRev = input.reviewedByBlockId?.[blockId] ?? 0;
      const unreviewed = !isInitialSilanContent && meta.revision > reviewedRev;
      byBlockId.set(blockId, {
        blockId,
        kind: "silan",
        revision: meta.revision,
        unreviewed,
        ...(input.summary ? { updatedAt: input.summary.updatedAt } : {}),
      });
      if (unreviewed) {
        unreviewedSilanBlockIds.push(blockId);
      }
      continue;
    }

    byBlockId.set(blockId, {
      blockId,
      kind: "client",
      revision: meta.revision,
      unreviewed: false,
    });
  }

  return { byBlockId, unreviewedSilanBlockIds };
}

export type SilanNotesUrlSyncAction =
  | { readonly kind: "noop" }
  | { readonly kind: "sync-store"; readonly pageId: SilanWorkObjectId }
  | { readonly kind: "replace-url"; readonly pageId: SilanWorkObjectId };

/**
 * Keeps `/notes?pageId=` authoritative without URL -> store -> URL feedback loops:
 * - Syncs the store when the URL changes (deep link or Back/Forward).
 * - Replaces bare `/notes` with the current store pageId so Back and link sharing work.
 * - Ignores transient store diffs while an in-flight navigation updates the router.
 */
export function resolveSilanNotesUrlSync(input: {
  readonly urlPageId: SilanWorkObjectId | undefined;
  readonly storePageId: SilanWorkObjectId | null;
  readonly lastSyncedUrlPageId: SilanWorkObjectId | undefined;
  readonly hasSyncedOnce: boolean;
}): SilanNotesUrlSyncAction {
  const urlChanged = !input.hasSyncedOnce || input.urlPageId !== input.lastSyncedUrlPageId;
  if (input.urlPageId !== undefined) {
    if (urlChanged && input.urlPageId !== input.storePageId) {
      return { kind: "sync-store", pageId: input.urlPageId };
    }
    return { kind: "noop" };
  }
  if (input.storePageId !== null) {
    return { kind: "replace-url", pageId: input.storePageId };
  }
  return { kind: "noop" };
}

export function computeSelectionToolbarPosition(input: {
  readonly anchor: { readonly left: number; readonly top: number; readonly bottom: number };
  readonly width: number;
  readonly height: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly gap?: number;
  readonly margin?: number;
}): { readonly left: number; readonly top: number; readonly placement: "above" | "below" } {
  const gap = input.gap ?? 8;
  const margin = input.margin ?? 12;
  const left = Math.max(
    margin,
    Math.min(input.anchor.left, input.viewportWidth - input.width - margin),
  );
  const fitsAbove = input.anchor.top - input.height - gap >= margin;
  const fitsBelow = input.anchor.bottom + gap + input.height <= input.viewportHeight - margin;
  const spaceAbove = input.anchor.top - margin;
  const spaceBelow = input.viewportHeight - input.anchor.bottom - margin;
  const placement: "above" | "below" = fitsAbove
    ? "above"
    : fitsBelow
      ? "below"
      : spaceBelow >= spaceAbove
        ? "below"
        : "above";
  const top =
    placement === "below"
      ? Math.min(input.viewportHeight - input.height - margin, input.anchor.bottom + gap)
      : Math.max(margin, input.anchor.top - input.height - gap);
  return { left, top, placement };
}

const SILAN_NOTE_WRITE_TOOLS = new Set([
  "appendToNote",
  "replaceNoteMarkdown",
  "updateNote",
  "moveNote",
  "setNoteLifecycle",
  "updateNoteBlocks",
  "deleteNoteBlocks",
  "moveNoteBlocks",
]);

/**
 * True only when an active run is actually working on `pageId` (via its input note
 * reference, active note-write tool, recorded note activity, or a side chat bound to
 * this page), so unrelated chat runs never trigger "She's writing" on Notes.
 */
export function isSilanRunTargetingNote(input: {
  readonly pageId: SilanWorkObjectId | null;
  readonly run: Pick<SilanRunSummary, "status" | "steering" | "activity"> | undefined;
  readonly inputMessageNoteObjectId?: SilanWorkObjectId | null | undefined;
  readonly activeTools?:
    | ReadonlyArray<{ readonly tool: string; readonly target?: string }>
    | undefined;
  readonly boundToPage?: boolean | undefined;
}): boolean {
  if (!input.pageId || !input.run) return false;
  const active =
    input.run.status === "running" ||
    (input.run.status === "queued" && input.run.steering !== "pending");
  if (!active) return false;
  if (input.inputMessageNoteObjectId === input.pageId) return true;
  if (
    input.activeTools?.some(
      (tool) => SILAN_NOTE_WRITE_TOOLS.has(tool.tool) && tool.target === input.pageId,
    )
  ) {
    return true;
  }
  if (
    input.run.activity?.some(
      (entry) =>
        (entry.kind === "note" && entry.objectId === input.pageId) ||
        (entry.kind === "tool" &&
          SILAN_NOTE_WRITE_TOOLS.has(entry.tool) &&
          entry.target === input.pageId),
    )
  ) {
    return true;
  }
  return Boolean(input.boundToPage && input.inputMessageNoteObjectId == null);
}

export type SilanSelectionRewritePreset = "tighten" | "tone" | "custom";

/** Wire changes for a chat reply replacing its anchored excerpt in place:
 *  the anchored blocks are deleted, the reply blocks take the first anchored
 *  block's seat, and orphaned children re-home under the last inserted block. */
export function computeInPlaceWritebackBlockChanges(input: {
  readonly tree: NotePage["block_tree"];
  readonly blockIds: readonly string[];
  readonly fragment: NotePage["block_tree"];
}): SilanNoteBlockChanges | null {
  const doomed = new Set(input.blockIds);
  const ordered = documentOrder(input.tree).filter((block) => doomed.has(block.id));
  const firstDoomed = ordered[0];
  if (!firstDoomed) return null;

  const roots = orderedBlocks(input.fragment);
  if (roots.length === 0) return null;

  const parentId = firstDoomed.parent_id;
  const siblings = orderedBlocks(input.tree, parentId);
  const anchorIndex = siblings.findIndex((block) => block.id === firstDoomed.id);
  if (anchorIndex < 0) return null;
  const left = siblings.slice(0, anchorIndex).findLast((block) => !doomed.has(block.id));
  const right = siblings.slice(anchorIndex + 1).find((block) => !doomed.has(block.id));

  const orders = ordersBetween(left?.order, right?.order, roots.length);
  const placed = new Map(
    roots.map((root, index) => [root.id, { ...root, parent_id: parentId, order: orders[index]! }]),
  );
  const puts = Object.values(input.fragment.by_id).map((block) => placed.get(block.id) ?? block);

  // Children of a replaced block keep their content and move under the last
  // inserted block rather than dangling beneath a deleted parent.
  const orphanRoots = Object.values(input.tree.by_id)
    .filter(
      (block) => block.parent_id !== null && doomed.has(block.parent_id) && !doomed.has(block.id),
    )
    .sort((leftBlock, rightBlock) => leftBlock.order - rightBlock.order);
  const orphanHost = placed.get(roots[roots.length - 1]!.id)!;
  const orphanOrders = ordersBetween(undefined, undefined, orphanRoots.length);

  const write = (block: (typeof puts)[number]) => ({
    action: "put" as const,
    block: JSON.parse(JSON.stringify(block)) as SilanNoteBlockData,
  });
  return [
    ...ordered.map((block) => ({ action: "delete" as const, blockId: block.id })),
    ...puts.map(write),
    ...orphanRoots.map((block, index) =>
      write({ ...block, parent_id: orphanHost.id, order: orphanOrders[index]! }),
    ),
  ];
}

type SilanNoteLifecycleAction = "archive" | "trash" | "permanentlyDelete";

export interface SilanNoteLifecycleGuardPlan {
  readonly action: SilanNoteLifecycleAction;
  readonly guard: "soft-undo" | "confirm-dialog";
  readonly ids: readonly SilanWorkObjectId[];
  readonly titles: readonly string[];
  readonly undoDurationMs: number;
  readonly undoBatches: ReadonlyArray<{
    readonly command: "restore" | "archive";
    readonly ids: readonly SilanWorkObjectId[];
  }>;
}

const NOTE_LIFECYCLE_UNDO_DURATION_MS = 5_000;

export function planSilanNoteLifecycleGuard(input: {
  readonly action: SilanNoteLifecycleAction;
  readonly ids: readonly SilanWorkObjectId[];
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly summaries: ReadonlyMap<SilanWorkObjectId, Pick<SilanNotePage, "title" | "lifecycle">>;
  readonly untitledLabel: string;
}): SilanNoteLifecycleGuardPlan | null {
  const uniqueIds = [...new Set(input.ids)];
  const actionableIds: SilanWorkObjectId[] = [];
  const titles: string[] = [];
  const restoreIds: SilanWorkObjectId[] = [];
  const rearchiveIds: SilanWorkObjectId[] = [];

  for (const id of uniqueIds) {
    const page = input.pages[id];
    const summary = input.summaries.get(id);
    const currentLifecycle = summary?.lifecycle ?? (page?.archived ? "archived" : "active");
    if (input.action === "archive" && currentLifecycle === "archived") continue;
    if (input.action === "trash" && currentLifecycle === "trashed") continue;
    actionableIds.push(id);
    const resolvedTitle = page?.title.trim() || summary?.title.trim() || input.untitledLabel;
    titles.push(resolvedTitle);
    if (input.action === "archive") {
      restoreIds.push(id);
    } else if (input.action === "trash") {
      if (currentLifecycle === "archived") {
        rearchiveIds.push(id);
      } else {
        restoreIds.push(id);
      }
    }
  }

  if (actionableIds.length === 0) return null;

  if (input.action === "permanentlyDelete") {
    return {
      action: "permanentlyDelete",
      guard: "confirm-dialog",
      ids: actionableIds,
      titles,
      undoDurationMs: 0,
      undoBatches: [],
    };
  }

  const undoBatches: Array<{
    readonly command: "restore" | "archive";
    readonly ids: readonly SilanWorkObjectId[];
  }> = [];
  if (restoreIds.length > 0) undoBatches.push({ command: "restore", ids: restoreIds });
  if (rearchiveIds.length > 0) undoBatches.push({ command: "archive", ids: rearchiveIds });

  return {
    action: input.action,
    guard: "soft-undo",
    ids: actionableIds,
    titles,
    undoDurationMs: NOTE_LIFECYCLE_UNDO_DURATION_MS,
    undoBatches,
  };
}
