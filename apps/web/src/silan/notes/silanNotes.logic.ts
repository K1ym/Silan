import type { SilanBotId, SilanSpaceId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanNoteLiveBlock } from "@t3tools/client-runtime/state/silanNotes";
import { inlinePlainText } from "@t3tools/notes/core/inline-content";
import { orderedBlocks, pageName } from "@t3tools/notes/core/block-tree";
import { descendantPageIds, pageAncestry } from "@t3tools/notes/core/page-tree";
import type { NotePage, PropertyValue } from "@t3tools/notes/core/types";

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
    readonly label: string;
    readonly monogram?: string;
  }> = [
    space
      ? { id: null, label: space.title, monogram: space.monogram }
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

type SilanNoteBlockAuthorRecord = Pick<
  SilanNoteLiveBlock,
  "revision" | "createdBy" | "updatedBy" | "botAuthorId"
>;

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

export type SilanSelectionRewritePreset = "tighten" | "tone";

/**
 * Deterministic, offline-safe rewrite pass for the in-place morphing `SelectionActions`
 * preview (`parts-spec.md` section 6 & `ui-notes-main.html`). Strips filler hedges,
 * exclamation inflation, and verbose lead-ins while honoring custom refinement prompts.
 */
export function rewriteNoteSelectionText(input: {
  readonly original: string;
  readonly preset: SilanSelectionRewritePreset;
  readonly instruction: string;
}): string {
  const source = input.original.trim();
  if (!source) return source;
  const hasCjk = /[\u4e00-\u9fff]/u.test(source);
  const lowerInst = input.instruction.toLowerCase();

  // Bullet / checklist formatting if requested in custom refinement
  if (/待办|todo|checklist|清单/iu.test(lowerInst)) {
    const clauses = source
      .split(/[；;。\n]+/u)
      .map((part) => part.trim())
      .filter(Boolean);
    return clauses.map((part) => `- [ ] ${part.replace(/^[-*•]\s*/u, "")}`).join("\n");
  }
  if (/列表|要点|bullet/iu.test(lowerInst)) {
    const clauses = source
      .split(/[；;。\n]+/u)
      .map((part) => part.trim())
      .filter(Boolean);
    return clauses.map((part) => `· ${part.replace(/^[-*•·]\s*/u, "")}`).join("\n");
  }

  if (hasCjk) {
    let text = source
      .replace(/！+/gu, "。")
      .replace(/!+/gu, "。")
      .replace(
        /为了防止([^，,。]+?)(?:的时候)?(?:因为[^，,。]+?)?，?\s*(?:我们需要|建议先|应当先|要先)/gu,
        "为防$1，须先",
      )
      .replace(/(?:在执行|在进行)([^，,。]+?)(?:之前|前)，?\s*(?:先把|先将)/gu, "$1前先将")
      .replace(
        /(?:其实|简单来说|总而言之|基本上|大体上|我们可以看到|需要注意的是)[，,：:\s]*/gu,
        "",
      )
      .replace(/(?:我们需要|建议你|你应该|我们可以|尽量去|务必要)\s*/gu, "")
      .replace(/(?:的时候|的过程当中|的过程中)/gu, "时")
      .replace(/(?:跑完以后再重新跑一遍|完成之后再重新执行一遍)/gu, "随后连跑")
      .replace(/进行([^\s，,。；;]{2,4})/gu, "$1")
      .replace(/\s{2,}/gu, " ")
      .trim();

    if (input.preset === "tone" || /语气|柔和|口语|自然/iu.test(lowerInst)) {
      text = text
        .replace(/必须|务必/gu, "先")
        .replace(/严禁|绝对不要/gu, "不要")
        .replace(/否则会导致/gu, "免得");
    }

    if ((input.preset === "tighten" || /精简|简短|一句/iu.test(lowerInst)) && text === source) {
      text = text
        .replace(/（[^）]{6,}）/gu, "")
        .replace(/，并且/gu, "，并")
        .replace(/，同时/gu, "；")
        .replace(/了以后/gu, "后");
      if (text === source && text.length > 18) {
        const parts = text
          .split(/[，,]/u)
          .map((part) => part.trim())
          .filter(Boolean);
        if (parts.length >= 2) {
          text = parts.join(" · ");
        }
      }
    }

    if (!/[。.？?！!；;：:`A-Za-z0-9]$/u.test(text) && /[。.]$/u.test(source)) {
      text = `${text}。`;
    }
    return text;
  }

  // English prose tighten / tone pass
  let en = source
    .replace(/!+/g, ".")
    .replace(
      /\b(?:basically|essentially|in order to|as a matter of fact|it is important to note that)\b,?\s*/gi,
      (match) => (/in order to/i.test(match) ? "to " : ""),
    )
    .replace(/\bwe need to make sure (?:that )?/gi, "ensure ")
    .replace(/\bdue to the fact that\b/gi, "because")
    .replace(/\bat this point in time\b/gi, "now")
    .replace(/\bprior to\b/gi, "before")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (input.preset === "tone") {
    en = en
      .replace(/\byou should\b/gi, "")
      .replace(/\bmust always\b/gi, "always")
      .replace(/\s{2,}/g, " ")
      .trim();
  }
  if (en.length > 0 && /^[a-z]/.test(en) && /^[A-Z]/.test(source)) {
    en = en[0]!.toUpperCase() + en.slice(1);
  }
  if (en === source && en.includes(", and ")) {
    en = en.replace(/, and /g, "; ");
  }
  return en;
}
