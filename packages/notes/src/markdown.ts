import crypto from "node:crypto";
import { IdSchema } from "../../contracts/src/common.ts";
import {
  NOTE_BLOCK_AUTHORS,
  NOTE_BLOCK_KINDS,
  NoteSectionSchema,
} from "../../contracts/src/v03-cognition.ts";
import { estimateMemoryTokens } from "../../memory/src/index.ts";
import type {
  ExportMarkdownOptions,
  NoteBlock,
  NoteBlockAuthor,
  NoteBlockKind,
  NoteSection,
} from "./types.ts";

export interface ParsedMarkdownBlock {
  anchorId?: string;
  anchorAuthor?: NoteBlockAuthor;
  kind: NoteBlockKind;
  headingLevel: number | null;
  content: string;
}

const ANCHOR_LINE_RX =
  /^<!--\s*silan:block\s+id=([^\s]+)(?:\s+author=([^\s]+))?(?:\s+kind=([^\s]+))?(?:\s+rev=\d+)?\s*-->$/;
const HEADING_RX = /^(#{1,6})\s+(.*)$/;
const DIVIDER_RX = /^(?:---+|\*\*\*+|___+)\s*$/;
const LIST_LINE_RX = /^(?:[-*+]\s+|\d+\.\s+)/;
const QUOTE_LINE_RX = /^>\s?/;
const TABLE_LINE_RX = /^\|.*\|$/;
const FENCE_OPEN_RX = /^(`{3,}|~{3,})(.*)$/;

const VALID_AUTHORS = new Set<string>(NOTE_BLOCK_AUTHORS);
const VALID_KINDS = new Set<string>(NOTE_BLOCK_KINDS);

export function computeBlockContentHash(
  kind: NoteBlockKind,
  headingLevel: number | null,
  content: string,
): string {
  const canonical = `${kind}|${headingLevel ?? ""}|${content.replace(/\r\n/g, "\n")}`;
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 16);
}

function formatCodeContent(content: string): string {
  const normalized = content.replace(/\r\n/g, "\n");
  if (/^(`{3,}|~{3,})/.test(normalized)) {
    return normalized;
  }
  const fence = normalized.includes("```") ? "~~~~" : "```";
  return `${fence}\n${normalized}\n${fence}`;
}

export function formatNoteBlockMarkdown(
  block: Pick<NoteBlock, "id" | "kind" | "headingLevel" | "content" | "author" | "attribution">,
  opts?: ExportMarkdownOptions,
): string {
  const includeAnchors = opts?.includeAnchors ?? true;
  const anchor = includeAnchors
    ? `<!-- silan:block id=${block.id} author=${block.author} kind=${block.kind} rev=${block.attribution.revision} -->\n`
    : "";

  const text = block.content.replace(/\r\n/g, "\n");
  let body: string;
  switch (block.kind) {
    case "heading": {
      const level = Math.min(6, Math.max(1, block.headingLevel ?? 1));
      body = `${"#".repeat(level)} ${text.trim()}`;
      break;
    }
    case "quote":
      body = text
        .split("\n")
        .map((line) => (line.length > 0 ? `> ${line}` : ">"))
        .join("\n");
      break;
    case "code":
      body = formatCodeContent(text);
      break;
    case "divider":
      body = "---";
      break;
    case "list":
    case "table":
    case "paragraph":
      body = text;
      break;
  }
  return `${anchor}${body}`;
}

export function exportBlocksToMarkdown(
  blocks: readonly NoteBlock[],
  opts?: ExportMarkdownOptions,
): string {
  return blocks.map((b) => formatNoteBlockMarkdown(b, opts)).join("\n\n");
}

/**
 * Deterministic Markdown parser recognizing heading hierarchy, fenced code,
 * quotes, lists, tables, dividers, paragraphs, and `<!-- silan:block ... -->` anchors.
 */
export function parseMarkdownToBlocks(markdown: string): ParsedMarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: ParsedMarkdownBlock[] = [];

  let pendingAnchor: { id?: string; author?: NoteBlockAuthor; kind?: NoteBlockKind } | null = null;
  let i = 0;

  const consumeAnchor = (): { id?: string; author?: NoteBlockAuthor; kind?: NoteBlockKind } | null => {
    const a = pendingAnchor;
    pendingAnchor = null;
    return a;
  };

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (trimmed.length === 0) {
      i += 1;
      continue;
    }

    const anchorMatch = ANCHOR_LINE_RX.exec(trimmed);
    if (anchorMatch) {
      const rawId = anchorMatch[1];
      const rawAuthor = anchorMatch[2];
      const rawKind = anchorMatch[3];
      const validId = IdSchema.safeParse(rawId).success ? rawId : undefined;
      const validAuthor = rawAuthor && VALID_AUTHORS.has(rawAuthor) ? (rawAuthor as NoteBlockAuthor) : undefined;
      const validKind = rawKind && VALID_KINDS.has(rawKind) ? (rawKind as NoteBlockKind) : undefined;
      pendingAnchor = { id: validId, author: validAuthor, kind: validKind };
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = HEADING_RX.exec(rawLine);
    if (headingMatch) {
      const anchor = consumeAnchor();
      blocks.push({
        anchorId: anchor?.id,
        anchorAuthor: anchor?.author,
        kind: "heading",
        headingLevel: headingMatch[1].length,
        content: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = FENCE_OPEN_RX.exec(rawLine);
    if (fenceMatch) {
      const anchor = consumeAnchor();
      const fenceMarker = fenceMatch[1];
      const infoString = fenceMatch[2].trim();
      const startLine = rawLine;
      const innerLines: string[] = [];
      i += 1;
      let closingLine = fenceMarker;
      while (i < lines.length) {
        if (lines[i].trim().startsWith(fenceMarker[0].repeat(fenceMarker.length)) && lines[i].trim().replace(/[`~]/g, "") === "") {
          closingLine = lines[i];
          i += 1;
          break;
        }
        innerLines.push(lines[i]);
        i += 1;
      }
      const content =
        infoString.length > 0
          ? `${startLine}\n${innerLines.join("\n")}\n${closingLine}`
          : innerLines.join("\n");
      blocks.push({
        anchorId: anchor?.id,
        anchorAuthor: anchor?.author,
        kind: "code",
        headingLevel: null,
        content,
      });
      continue;
    }

    // Divider
    if (DIVIDER_RX.test(trimmed)) {
      const anchor = consumeAnchor();
      blocks.push({
        anchorId: anchor?.id,
        anchorAuthor: anchor?.author,
        kind: "divider",
        headingLevel: null,
        content: "---",
      });
      i += 1;
      continue;
    }

    // Quote block
    if (QUOTE_LINE_RX.test(rawLine)) {
      const anchor = consumeAnchor();
      const quoteLines: string[] = [];
      while (i < lines.length && QUOTE_LINE_RX.test(lines[i])) {
        quoteLines.push(lines[i].replace(QUOTE_LINE_RX, ""));
        i += 1;
      }
      blocks.push({
        anchorId: anchor?.id,
        anchorAuthor: anchor?.author,
        kind: "quote",
        headingLevel: null,
        content: quoteLines.join("\n"),
      });
      continue;
    }

    // Table block
    if (TABLE_LINE_RX.test(trimmed)) {
      const anchor = consumeAnchor();
      const tableLines: string[] = [];
      while (i < lines.length && TABLE_LINE_RX.test(lines[i].trim())) {
        tableLines.push(lines[i]);
        i += 1;
      }
      blocks.push({
        anchorId: anchor?.id,
        anchorAuthor: anchor?.author,
        kind: "table",
        headingLevel: null,
        content: tableLines.join("\n"),
      });
      continue;
    }

    // List block
    if (LIST_LINE_RX.test(rawLine)) {
      const anchor = consumeAnchor();
      const listLines: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim().length > 0 &&
        !ANCHOR_LINE_RX.test(lines[i].trim()) &&
        !HEADING_RX.test(lines[i]) &&
        (LIST_LINE_RX.test(lines[i]) || /^\s{2,}/.test(lines[i]))
      ) {
        listLines.push(lines[i]);
        i += 1;
      }
      blocks.push({
        anchorId: anchor?.id,
        anchorAuthor: anchor?.author,
        kind: "list",
        headingLevel: null,
        content: listLines.join("\n"),
      });
      continue;
    }

    // Paragraph block
    const anchor = consumeAnchor();
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim().length > 0 &&
      !ANCHOR_LINE_RX.test(lines[i].trim()) &&
      !HEADING_RX.test(lines[i]) &&
      !FENCE_OPEN_RX.test(lines[i]) &&
      !DIVIDER_RX.test(lines[i].trim()) &&
      !QUOTE_LINE_RX.test(lines[i]) &&
      !TABLE_LINE_RX.test(lines[i].trim()) &&
      !LIST_LINE_RX.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({
      anchorId: anchor?.id,
      anchorAuthor: anchor?.author,
      kind: "paragraph",
      headingLevel: null,
      content: paraLines.join("\n"),
    });
  }

  return blocks;
}

function makeSectionId(noteId: string, headingBlockId: string | null): string {
  if (headingBlockId) {
    const direct = `sec_${headingBlockId}`;
    if (direct.length <= 128) return direct;
    const digest = crypto.createHash("sha256").update(`${noteId}|${headingBlockId}`).digest("hex").slice(0, 16);
    return `sec_${digest}`;
  }
  const introDigest = crypto.createHash("sha256").update(`${noteId}|intro`).digest("hex").slice(0, 12);
  return `sec_intro_${introDigest}`;
}

function summarizeBlocks(blocks: readonly NoteBlock[]): string {
  const nonHeading = blocks
    .filter((b) => b.kind !== "heading" && b.kind !== "divider")
    .map((b) => b.content.replace(/\s+/g, " ").trim())
    .filter((t) => t.length > 0)
    .join(" ");
  if (!nonHeading) return "";
  const chars = Array.from(nonHeading);
  if (chars.length <= 180) return nonHeading;
  return `${chars.slice(0, 179).join("")}…`;
}

/**
 * Derives deterministic section catalog entries and stamps each block with its governing sectionId.
 */
export function deriveNoteSections(
  noteId: string,
  noteTitle: string,
  blocks: readonly NoteBlock[],
): { sections: NoteSection[]; blocksWithSections: NoteBlock[] } {
  const groups: Array<{
    id: string;
    headingBlockId: string | null;
    title: string;
    level: number;
    blocks: NoteBlock[];
  }> = [];

  let currentGroup: (typeof groups)[number] | null = null;

  for (const rawBlock of blocks) {
    if (rawBlock.kind === "heading") {
      const sectionId = makeSectionId(noteId, rawBlock.id);
      currentGroup = {
        id: sectionId,
        headingBlockId: rawBlock.id,
        title: rawBlock.content.trim().slice(0, 300) || "Untitled",
        level: rawBlock.headingLevel ?? 1,
        blocks: [],
      };
      groups.push(currentGroup);
      currentGroup.blocks.push({ ...rawBlock, sectionId });
      continue;
    }

    if (!currentGroup) {
      const sectionId = makeSectionId(noteId, null);
      currentGroup = {
        id: sectionId,
        headingBlockId: null,
        title: noteTitle.trim().slice(0, 300) || "Overview",
        level: 0,
        blocks: [],
      };
      groups.push(currentGroup);
    }
    currentGroup.blocks.push({ ...rawBlock, sectionId: currentGroup.id });
  }

  if (groups.length === 0) {
    const introId = makeSectionId(noteId, null);
    groups.push({
      id: introId,
      headingBlockId: null,
      title: noteTitle.trim().slice(0, 300) || "Overview",
      level: 0,
      blocks: [],
    });
  }

  const sections: NoteSection[] = [];
  const blocksWithSections: NoteBlock[] = [];
  let pos = 0;

  groups.forEach((g, idx) => {
    const orderedBlocks = g.blocks.map((b) => ({ ...b, position: pos++ }));
    blocksWithSections.push(...orderedBlocks);
    const fullText = orderedBlocks.map((b) => b.content).join("\n");
    sections.push(
      NoteSectionSchema.parse({
        id: g.id,
        noteId,
        headingBlockId: g.headingBlockId,
        title: g.title,
        level: g.level,
        position: idx,
        summary: summarizeBlocks(orderedBlocks),
        blockCount: orderedBlocks.length,
        estimatedTokens: estimateMemoryTokens(fullText),
      }),
    );
  });

  return { sections, blocksWithSections };
}
