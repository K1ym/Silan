import { MENTION_CHAR, normalizeInlineContent } from "@t3tools/notes/core/inline-content";
import type { Block, InlineContent, InlineRun } from "@t3tools/notes/core/types";

const SILAN_NOTE_BACKLINK_EXCERPT_MAX_CHARS = 160;
const WIKILINK_PATTERN = /\[\[([^[\]\n]{1,512})\]\]/g;

function isHighSurrogate(codeUnit: number | undefined): boolean {
  return codeUnit !== undefined && codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function collectInlinePageLinks(content: unknown, selfObjectId: string, out: Set<string>): void {
  if (!Array.isArray(content)) return;
  for (const run of content) {
    if (!run || typeof run !== "object") continue;
    const mention = (run as { mention?: unknown }).mention;
    if (!mention || typeof mention !== "object") continue;
    const record = mention as { kind?: unknown; page_id?: unknown };
    if (record.kind !== "page" || typeof record.page_id !== "string") continue;
    const targetId = record.page_id.trim();
    if (targetId.length > 0 && targetId !== selfObjectId) {
      out.add(targetId);
    }
  }
}

export function extractNoteBlockPageLinks(block: unknown, selfObjectId: string): string[] {
  if (!block || typeof block !== "object") return [];
  const targets = new Set<string>();
  const record = block as { content?: unknown; table?: unknown };
  collectInlinePageLinks(record.content, selfObjectId, targets);
  if (record.table && typeof record.table === "object") {
    const rows = (record.table as { rows?: unknown }).rows;
    if (rows && typeof rows === "object") {
      for (const row of Object.values(rows as Record<string, unknown>)) {
        if (!row || typeof row !== "object") continue;
        const cells = (row as { cells?: unknown }).cells;
        if (!cells || typeof cells !== "object") continue;
        for (const cellContent of Object.values(cells as Record<string, unknown>)) {
          collectInlinePageLinks(cellContent, selfObjectId, targets);
        }
      }
    }
  }
  return [...targets];
}

function extractInlineTextForExcerpt(
  content: unknown,
  resolvePageTitle: (pageId: string) => string | undefined,
): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const run of content) {
    if (!run || typeof run !== "object") continue;
    const record = run as { text?: unknown; mention?: unknown };
    if (record.mention && typeof record.mention === "object") {
      const mention = record.mention as Record<string, unknown>;
      if (mention.kind === "page" && typeof mention.page_id === "string") {
        const title = resolvePageTitle(mention.page_id)?.trim();
        if (title) parts.push(title);
      } else if (mention.kind === "link") {
        const label =
          (typeof mention.title === "string" && mention.title.trim()) ||
          (typeof mention.site === "string" && mention.site.trim()) ||
          (typeof mention.url === "string" && mention.url.trim()) ||
          "";
        if (label) parts.push(label);
      } else if (mention.kind === "date" && typeof mention.date === "string") {
        parts.push(mention.date);
      } else if (
        mention.kind === "image" &&
        mention.file &&
        typeof mention.file === "object" &&
        typeof (mention.file as { name?: unknown }).name === "string"
      ) {
        parts.push((mention.file as { name: string }).name);
      } else if (mention.kind === "card" && mention.embed && typeof mention.embed === "object") {
        const embed = mention.embed as Record<string, unknown>;
        const label =
          (typeof embed.title === "string" && embed.title.trim()) ||
          (typeof embed.text === "string" && embed.text.trim()) ||
          "";
        if (label) parts.push(label);
      }
      continue;
    }
    if (typeof record.text === "string") {
      const cleaned = record.text.replaceAll(MENTION_CHAR, "");
      if (cleaned.length > 0) parts.push(cleaned);
    }
  }
  return parts.join("");
}

function extractTableTextForExcerpt(
  table: unknown,
  resolvePageTitle: (pageId: string) => string | undefined,
): string {
  if (!table || typeof table !== "object") return "";
  const record = table as { columns?: unknown; rows?: unknown };
  if (!record.rows || typeof record.rows !== "object") return "";
  const columnIds = Array.isArray(record.columns)
    ? record.columns
        .map((column) =>
          column &&
          typeof column === "object" &&
          typeof (column as { id?: unknown }).id === "string"
            ? (column as { id: string }).id
            : null,
        )
        .filter((id): id is string => id !== null)
    : [];
  const rows = Object.values(record.rows as Record<string, unknown>)
    .filter((row): row is { order?: unknown; cells?: unknown } =>
      Boolean(row && typeof row === "object"),
    )
    .toSorted((left, right) => {
      const leftOrder =
        typeof left.order === "number" && Number.isFinite(left.order) ? left.order : 0;
      const rightOrder =
        typeof right.order === "number" && Number.isFinite(right.order) ? right.order : 0;
      return leftOrder - rightOrder;
    });
  const lines: string[] = [];
  for (const row of rows) {
    if (!row.cells || typeof row.cells !== "object") continue;
    const cells = row.cells as Record<string, unknown>;
    const orderedKeys = columnIds.length > 0 ? columnIds : Object.keys(cells);
    const cellTexts = orderedKeys
      .map((key) => extractInlineTextForExcerpt(cells[key], resolvePageTitle).trim())
      .filter((text) => text.length > 0);
    if (cellTexts.length > 0) lines.push(cellTexts.join(" | "));
  }
  return lines.join(" ").trim();
}

export function extractNoteBlockBacklinkExcerpt(
  block: unknown,
  resolvePageTitle: (pageId: string) => string | undefined,
  maxChars = SILAN_NOTE_BACKLINK_EXCERPT_MAX_CHARS,
): string {
  if (!block || typeof block !== "object") return "";
  const record = block as { content?: unknown; table?: unknown; name?: unknown; text?: unknown };
  const raw =
    extractInlineTextForExcerpt(record.content, resolvePageTitle) ||
    extractTableTextForExcerpt(record.table, resolvePageTitle) ||
    (typeof record.name === "string" ? record.name : "") ||
    (typeof record.text === "string" ? record.text : "");
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  let end = Math.max(1, maxChars - 1);
  if (isHighSurrogate(normalized.charCodeAt(end - 1))) {
    end -= 1;
  }
  return `${normalized.slice(0, end).trimEnd()}…`;
}

export function extractWikilinkCandidateTitles(blocks: ReadonlyArray<Block>): string[] {
  const titles = new Set<string>();
  for (const block of blocks) {
    if (block.kind === "code" || !Array.isArray(block.content)) continue;
    for (const run of block.content) {
      if (run.mention || run.marks?.code || run.marks?.link || !run.text.includes("[[")) continue;
      WIKILINK_PATTERN.lastIndex = 0;
      for (const match of run.text.matchAll(WIKILINK_PATTERN)) {
        const candidate = match[1]?.trim();
        if (candidate) titles.add(candidate);
      }
    }
  }
  return [...titles];
}

export function resolveWikilinksInBlock(
  block: Block,
  titleToPageId: ReadonlyMap<string, string>,
): Block {
  if (block.kind === "code" || titleToPageId.size === 0 || !Array.isArray(block.content)) {
    return block;
  }
  let changed = false;
  const nextRuns: InlineRun[] = [];
  for (const run of block.content) {
    if (run.mention || run.marks?.code || run.marks?.link || !run.text.includes("[[")) {
      nextRuns.push(run);
      continue;
    }
    WIKILINK_PATTERN.lastIndex = 0;
    let cursor = 0;
    let runChanged = false;
    for (const match of run.text.matchAll(WIKILINK_PATTERN)) {
      const index = match.index;
      if (index === undefined) continue;
      const candidate = match[1]?.trim();
      const targetId = candidate ? titleToPageId.get(candidate) : undefined;
      if (!targetId) continue;
      if (index > cursor) {
        nextRuns.push({
          text: run.text.slice(cursor, index),
          ...(run.marks ? { marks: run.marks } : {}),
        });
      }
      nextRuns.push({
        text: MENTION_CHAR,
        ...(run.marks ? { marks: run.marks } : {}),
        mention: { kind: "page", page_id: targetId },
      });
      cursor = index + match[0].length;
      runChanged = true;
    }
    if (runChanged) {
      changed = true;
      if (cursor < run.text.length) {
        nextRuns.push({
          text: run.text.slice(cursor),
          ...(run.marks ? { marks: run.marks } : {}),
        });
      }
    } else {
      nextRuns.push(run);
    }
  }
  if (!changed) return block;
  return { ...block, content: normalizeInlineContent(nextRuns as InlineContent) };
}
