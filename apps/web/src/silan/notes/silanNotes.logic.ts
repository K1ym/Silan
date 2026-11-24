import type { SilanBotId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanNoteLiveBlock } from "@t3tools/client-runtime/state/silanNotes";
import { inlinePlainText } from "@t3tools/notes/core/inline-content";
import { orderedBlocks, pageName } from "@t3tools/notes/core/block-tree";
import { descendantPageIds, pageAncestry } from "@t3tools/notes/core/page-tree";
import type { NotePage, PropertyValue } from "@t3tools/notes/core/types";

export const SILAN_NOTE_PINNED_PROP = "silan_pinned";
export const SILAN_NOTE_CATEGORY_PROP = "silan_category";
const SILAN_PINNED_SECTION_ID = "__pinned__";
export const SILAN_DEFAULT_SECTION_ID = "__default__";
const DEFAULT_NOTE_ORDER_STEP = 1000;

export interface SilanNotesTreeNode {
  readonly id: SilanWorkObjectId;
  readonly title: string;
  readonly depth: number;
  readonly parentId: string | null;
  readonly category: string | null;
  readonly pinned: boolean;
  readonly hasChildren: boolean;
  readonly collapsed: boolean;
  readonly descendantCount: number;
  readonly updatedAt: string;
  readonly rowOrder: number | null;
}

export interface SilanNotesSection {
  readonly id: string;
  readonly kind: "pinned" | "category" | "default";
  readonly label: string;
  readonly categoryName: string | null;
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

export function getNoteCategory(page: Pick<NotePage, "properties"> | undefined): string | null {
  const raw = page?.properties?.[SILAN_NOTE_CATEGORY_PROP];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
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

function compareNoteOrder(left: NotePage, right: NotePage): number {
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

/**
 * Builds the Notes v2 management sidebar sections and flattened tree rows.
 * Follows `uiux-direction.md` section 8 & `notes-manage.html`:
 * - Every active note appears at most once (pinned root notes sit in Pinned; others in their category).
 * - Subpages nest under their parent with cycle safety and report descendant counts when folded.
 */
export function buildSilanNotesSidebarModel(input: {
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly customCategories: readonly string[];
  readonly collapsedSectionIds: ReadonlySet<string>;
  readonly collapsedPageIds: ReadonlySet<string>;
  readonly pinnedLabel: string;
  readonly defaultCategoryLabel: string;
  readonly untitledLabel: string;
}): {
  readonly sections: readonly SilanNotesSection[];
  readonly visibleRowIds: readonly SilanWorkObjectId[];
  readonly categoryNames: readonly string[];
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
    // If parent is missing/archived or cyclic, treat as a root note.
    const rawParent = page.parent_id && activePages[page.parent_id] ? page.parent_id : null;
    const isRoot = rawParent === null || trail[0]?.id === page.id;
    const parentKey = isRoot ? null : rawParent;
    const list = childrenByParent.get(parentKey);
    if (list) list.push(page);
    else childrenByParent.set(parentKey, [page]);
  }
  for (const siblings of childrenByParent.values()) {
    siblings.sort(compareNoteOrder);
  }

  const categoryOrder: string[] = [];
  const seenCategories = new Set<string>();
  const registerCategory = (name: string | null) => {
    if (!name) return;
    const trimmed = name.trim();
    if (!trimmed || seenCategories.has(trimmed)) return;
    seenCategories.add(trimmed);
    categoryOrder.push(trimmed);
  };
  for (const custom of input.customCategories) {
    registerCategory(custom);
  }

  const rootPages = childrenByParent.get(null) ?? [];
  for (const page of rootPages) {
    registerCategory(getNoteCategory(page));
  }

  const pinnedRoots: NotePage[] = [];
  const rootsByCategory = new Map<string, NotePage[]>();
  const defaultRoots: NotePage[] = [];

  for (const page of rootPages) {
    if (isNotePinned(page)) {
      pinnedRoots.push(page);
      continue;
    }
    const category = getNoteCategory(page);
    if (category) {
      const list = rootsByCategory.get(category);
      if (list) list.push(page);
      else rootsByCategory.set(category, [page]);
    } else {
      defaultRoots.push(page);
    }
  }

  const buildSubtree = (
    roots: readonly NotePage[],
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
          category: getNoteCategory(page),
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

  const sections: SilanNotesSection[] = [];

  if (pinnedRoots.length > 0) {
    const collapsed = input.collapsedSectionIds.has(SILAN_PINNED_SECTION_ID);
    const { rows, totalCount } = buildSubtree(pinnedRoots, collapsed);
    sections.push({
      id: SILAN_PINNED_SECTION_ID,
      kind: "pinned",
      label: input.pinnedLabel,
      categoryName: null,
      collapsed,
      totalNoteCount: totalCount,
      rows,
    });
  }

  for (const categoryName of categoryOrder) {
    const sectionId = `cat:${categoryName}`;
    const collapsed = input.collapsedSectionIds.has(sectionId);
    const roots = rootsByCategory.get(categoryName) ?? [];
    const { rows, totalCount } = buildSubtree(roots, collapsed);
    sections.push({
      id: sectionId,
      kind: "category",
      label: categoryName,
      categoryName,
      collapsed,
      totalNoteCount: totalCount,
      rows,
    });
  }

  if (defaultRoots.length > 0 || sections.length === 0) {
    const collapsed = input.collapsedSectionIds.has(SILAN_DEFAULT_SECTION_ID);
    const { rows, totalCount } = buildSubtree(defaultRoots, collapsed);
    sections.push({
      id: SILAN_DEFAULT_SECTION_ID,
      kind: "default",
      label: input.defaultCategoryLabel,
      categoryName: null,
      collapsed,
      totalNoteCount: totalCount,
      rows,
    });
  }

  const visibleRowIds = sections.flatMap((section) => section.rows.map((row) => row.id));
  return { sections, visibleRowIds, categoryNames: categoryOrder };
}

/**
 * Formats a note's breadcrumb trail (`Category / Ancestor / ...`, excluding the page itself
 * unless `includeSelf` is true).
 */
export function buildNoteBreadcrumbSegments(input: {
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly pageId: string;
  readonly pinnedLabel: string;
  readonly defaultCategoryLabel: string;
  readonly untitledLabel: string;
}): {
  readonly prefix: ReadonlyArray<{ readonly id: string | null; readonly label: string }>;
  readonly currentTitle: string;
} {
  const activePages: Record<string, NotePage> = {};
  for (const [id, item] of Object.entries(input.pages)) {
    if (item && !item.archived) activePages[id] = item;
  }
  const page = input.pages[input.pageId];
  if (!page) {
    return { prefix: [], currentTitle: input.untitledLabel };
  }
  const trail = pageAncestry(activePages, input.pageId);
  const root = trail[0] ?? page;
  const rootSectionLabel = isNotePinned(root)
    ? input.pinnedLabel
    : (getNoteCategory(root) ?? input.defaultCategoryLabel);

  const prefix: Array<{ readonly id: string | null; readonly label: string }> = [
    { id: null, label: rootSectionLabel },
  ];
  for (const ancestor of trail.slice(0, -1)) {
    prefix.push({
      id: ancestor.id,
      label: pageName(ancestor) || input.untitledLabel,
    });
  }
  return {
    prefix,
    currentTitle: pageName(page) || input.untitledLabel,
  };
}

export function searchSilanNotePages(input: {
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly query: string;
  readonly pinnedLabel: string;
  readonly defaultCategoryLabel: string;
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
    const { prefix } = buildNoteBreadcrumbSegments({
      pages: input.pages,
      pageId: page.id,
      pinnedLabel: input.pinnedLabel,
      defaultCategoryLabel: input.defaultCategoryLabel,
      untitledLabel: input.untitledLabel,
    });
    hits.push({
      id: page.id as SilanWorkObjectId,
      title,
      matchStart: index,
      matchEnd: index + trimmed.length,
      pathLabel: prefix.map((item) => item.label).join(" / "),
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

  for (const blockId of orderedIds) {
    const block = input.page.block_tree.by_id[blockId];
    const meta = input.blockAuthors.get(blockId);
    if (!block || !meta) continue;
    // Skip blank placeholder lines.
    if (
      block.kind !== "divider" &&
      block.kind !== "table" &&
      !inlinePlainText(block.content).trim()
    ) {
      continue;
    }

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
      const reviewedRev = input.reviewedByBlockId?.[blockId] ?? 0;
      const unreviewed = meta.revision > reviewedRev;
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
      // Condense multi-clause Chinese text by trimming parenthetical/redundant tail fillers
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
