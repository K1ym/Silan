import { BLOCK_KINDS } from "../../../schema.ts";
import { BLOCK_ORDER_STEP, createBlock } from "../../core/block-tree.ts";
import {
  type DescribeMention,
  inlinePlainText,
  inlineReadable,
} from "../../core/inline-content.ts";
import {
  isMarkdownTableStart,
  markdownTableLines,
  tableFromCells,
  tableGrid,
  tableToMarkdown,
} from "../../core/simple-table.ts";
import type {
  Block,
  BlockKind,
  BlockTree,
  InlineContent,
  InlineMarks,
  SimpleTable,
} from "../../core/types.ts";
import { blockShortcut } from "../../core/block-shortcuts.ts";
import { codeLanguage } from "../../core/code-languages.ts";
import { markdownInlineToContent } from "./inline-markdown.ts";
import { layout, type Item } from "./layout.ts";
import { readableDescriber } from "./mentions.ts";

interface MarkdownDraft {
  kind: BlockKind;
  content: InlineContent;
  checked?: boolean;
  language?: string;
  table?: SimpleTable;
  depth: number;
}

function wrapMarkdown(value: string, marks?: InlineMarks): string {
  if (!marks) return value;
  let result = value;
  if (marks.code) result = `\`${result}\``;
  if (marks.bold) result = `**${result}**`;
  if (marks.italic) result = `*${result}*`;
  if (marks.strike) result = `~~${result}~~`;
  if (marks.link) result = `[${result}](${marks.link})`;
  return result;
}

/** Notes page and date references use wikilinks so ordinary Markdown links keep their marks. */
export function inlineContentToMarkdown(
  content: InlineContent,
  describe: DescribeMention,
  { mentions = true }: { mentions?: boolean } = {},
): string {
  return content
    .map((run) => {
      const mention = run.mention;
      switch (mention?.kind) {
        case "page": {
          const target = mention.block_id
            ? `${mention.page_id}:${mention.block_id}`
            : mention.page_id;
          const label = describe(mention)
            .label.replace(/[[\]*_~`]/g, (ch) => `&#${ch.charCodeAt(0)};`)
            .replace(/[\r\n]+/g, " ");
          return wrapMarkdown(`[[page:${target}|${label}]]`, run.marks);
        }
        case "date":
          return wrapMarkdown(`[[date:${mention.date}]]`, run.marks);
        case "card":
          return mention.embed.url;
        case "image":
          return `![${mention.file.name}](${encodeURI(mention.file.name)})`;
        case "link":
          return wrapMarkdown(describe(mention).label, { ...run.marks, link: mention.url });
        default: {
          const text =
            mentions && !run.marks?.code
              ? run.text.replace(/\[\[(?=(?:page|date):)/g, "\\[[")
              : run.text;
          return wrapMarkdown(text, run.marks);
        }
      }
    })
    .join("");
}

/** What a line typed so far turns into when it is closed — by a space, or,
 *  for a fence or a rule, Enter too: the block registry's shortcuts, and a code fence
 *  naming its language (```python, ```ts), as Markdown writes one. */
export function markdownShortcut(
  value: string,
): { kind: BlockKind; checked?: boolean; language?: string } | null {
  const fence = /^```([^\s`]+)$/.exec(value);
  if (fence) return { kind: "code", language: codeLanguage(fence[1]).id };
  return blockShortcut(value);
}

function parseMarkdown(value: string, idFactory: () => string): MarkdownDraft[] {
  const lines = value.replace(/\r\n?/g, "\n").split("\n");
  const drafts: MarkdownDraft[] = [];
  let quotedBefore = false;
  // A list line's indentation nests it under the lines above it, however
  // wide each step is (two spaces, four, a tab), as CommonMark reads it: the
  // widths of the levels open so far.
  const indents: number[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    // Whether the line just before was quoted; this one says for itself.
    const continuing = quotedBefore;
    quotedBefore = false;
    const fence = line.match(/^\s*(`{3,})\s*([^\s`]*)\s*$/);
    if (fence) {
      const closeFence = new RegExp(`^\\s*\`{${fence[1]!.length},}\\s*$`);
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !closeFence.test(lines[index]!)) {
        code.push(lines[index]!);
        index += 1;
      }
      drafts.push({
        kind: "code",
        content: [{ text: code.join("\n") }],
        ...(fence[2] ? { language: fence[2] } : {}),
        depth: 0,
      });
      continue;
    }
    if (!line.trim()) continue;
    // A Markdown table — a header, its rule, its rows — is a simple table.
    if (isMarkdownTableStart(line, lines[index + 1])) {
      const { rows, end } = markdownTableLines(lines, index);
      const cells = rows.map((row) =>
        row.map((cell) => markdownInlineToContent(cell, { mentions: false })),
      );
      drafts.push({
        kind: "table",
        content: [],
        table: tableFromCells(cells, idFactory, { headerRow: true }),
        depth: 0,
      });
      index = end - 1;
      continue;
    }
    let depth = 0;
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
      const width = (line.match(/^\s*/)?.[0] ?? "").replaceAll("\t", "    ").length;
      while (indents.length && indents[indents.length - 1]! > width) indents.pop();
      if (!indents.length || indents[indents.length - 1]! < width) indents.push(width);
      depth = indents.length - 1;
    } else {
      indents.length = 0;
    }
    const heading = line.match(/^\s*(#{1,3})\s+(.+)$/);
    if (heading) {
      drafts.push({
        kind: `heading${heading[1]!.length}` as BlockKind,
        content: markdownInlineToContent(heading[2]!),
        depth: 0,
      });
      continue;
    }
    const todo = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/);
    if (todo) {
      drafts.push({
        kind: "todo",
        content: markdownInlineToContent(todo[2]!),
        checked: todo[1]!.toLowerCase() === "x",
        depth,
      });
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.+)$/);
    if (bullet) {
      drafts.push({ kind: "bullet", content: markdownInlineToContent(bullet[1]!), depth });
      continue;
    }
    const numbered = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (numbered) {
      drafts.push({ kind: "numbered", content: markdownInlineToContent(numbered[1]!), depth });
      continue;
    }
    // Lines quoted one after another are one quote, as they are written.
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      const previous = drafts.at(-1);
      const lineContent = markdownInlineToContent(quote[1]!);
      if (previous?.kind === "quote" && continuing) {
        previous.content = [...previous.content, { text: "\n" }, ...lineContent];
      } else {
        drafts.push({ kind: "quote", content: lineContent, depth: 0 });
      }
      quotedBefore = true;
      continue;
    }
    if (/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(line)) {
      drafts.push({ kind: "divider", content: [], depth: 0 });
      continue;
    }
    drafts.push({ kind: "text", content: markdownInlineToContent(line.trimStart()), depth: 0 });
  }
  return drafts;
}

export function markdownToBlockTree(value: string, idFactory: () => string): BlockTree {
  const byId: Record<string, Block> = {};
  const lastListAtDepth = new Map<number, string>();
  const siblingCounts = new Map<string, number>();
  for (const draft of parseMarkdown(value, idFactory)) {
    const listKind = draft.kind === "bullet" || draft.kind === "numbered" || draft.kind === "todo";
    const parentId =
      listKind && draft.depth > 0 ? (lastListAtDepth.get(draft.depth - 1) ?? null) : null;
    const parentKey = parentId ?? "root";
    const order = ((siblingCounts.get(parentKey) ?? 0) + 1) * BLOCK_ORDER_STEP;
    siblingCounts.set(parentKey, order / BLOCK_ORDER_STEP);
    const block = createBlock(idFactory(), draft.kind, {
      parent_id: parentId,
      order,
      content: draft.content,
      ...(draft.checked === undefined ? {} : { checked: draft.checked }),
      ...(draft.language === undefined ? {} : { language: draft.language }),
      ...(draft.table ? { table: draft.table } : {}),
    });
    byId[block.id] = block;
    if (listKind) {
      lastListAtDepth.set(draft.depth, block.id);
      for (const depth of lastListAtDepth.keys())
        if (depth > draft.depth) lastListAtDepth.delete(depth);
    } else {
      lastListAtDepth.clear();
    }
  }
  return { by_id: byId };
}

/** One line as Markdown; `number`, a numbered line's place in its list. */
function markdownLine(
  block: Block,
  number: number,
  inline: (content: InlineContent, options?: { mentions?: boolean }) => string,
): string {
  const text = inline(block.content);
  switch (block.kind) {
    case "heading1":
      return `# ${text}`;
    case "heading2":
      return `## ${text}`;
    case "heading3":
      return `### ${text}`;
    case "todo":
      return `- [${block.checked ? "x" : " "}] ${text}`;
    case "bullet":
      return `- ${text}`;
    case "numbered":
      return `${number}. ${text}`;
    // Every line of a quote is quoted.
    case "quote":
      return text
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    case "divider":
      return "---";
    case "table":
      return tableToMarkdown(tableGrid(block.table), (cell) => inline(cell, { mentions: false }));
    case "code": {
      const body = inlinePlainText(block.content);
      const maxTicks = Math.max(2, ...Array.from(body.matchAll(/`+/g), (match) => match[0].length));
      const fence = "`".repeat(maxTicks + 1);
      return `${fence}${block.language ?? ""}\n${body}\n${fence}`;
    }
    // The bytes stay in Notes; outside it a file is its name.
    case "file":
      return `[${block.file?.name || "file"}](${encodeURI(block.file?.name ?? "")})${text ? ` ${text}` : ""}`;
    default:
      return text;
  }
}

/** What a page block — or a mention — reads as outside Notes: the page's
 *  name; a date mention, the date written out. */
export function readableTree(tree: BlockTree, titleOf: (pageId: string) => string): BlockTree {
  const describe = readableDescriber(titleOf);
  const byId: Record<string, Block> = {};
  for (const block of Object.values(tree.by_id)) {
    byId[block.id] = { ...block, content: inlineReadable(block.content, describe) };
  }
  return { by_id: byId };
}

export interface MarkdownBlockLoss {
  block_id: string;
  reason:
    | "group"
    | "embedded_page"
    | "file"
    | "callout"
    | "image"
    | "card"
    | "link_mention"
    | "mention_display"
    | "empty_block"
    | "multiline_block"
    | "table_header"
    | "unsupported_block";
}

interface RenderedItem {
  kind: BlockKind | "frame";
  lines: string[];
}

/** Exports readable fallbacks for blocks and mentions with Notes-only structure. */
export function blockTreeToMarkdown(
  source: BlockTree,
  titleOf: (pageId: string) => string,
  onLoss?: (loss: MarkdownBlockLoss) => void,
): string {
  const describe = readableDescriber(titleOf);
  const hasMultipleBlocks = Object.keys(source.by_id).length > 1;
  const renderItems = (items: Item[]): RenderedItem[] =>
    items.flatMap((item): RenderedItem[] => {
      if (item.kind === "frame") {
        onLoss?.({
          block_id: item.node.id,
          reason: item.node.kind === "page" ? "embedded_page" : "group",
        });
        const name: RenderedItem[] = item.node.name
          ? [{ kind: "frame", lines: [`${"  ".repeat(item.depth)}**${item.node.name}**`] }]
          : [];
        return [...name, ...renderItems(item.items)];
      }
      const { block, depth, index } = item.row;
      const report = (reason: MarkdownBlockLoss["reason"]) =>
        onLoss?.({ block_id: block.id, reason });
      if (block.kind === "file" || block.kind === "callout") report(block.kind);
      else if (block.kind === "page" || !BLOCK_KINDS.includes(block.kind))
        report("unsupported_block");
      if (block.kind === "table" && !block.table?.header_row) report("table_header");
      if (
        block.kind !== "code" &&
        block.kind !== "quote" &&
        block.kind !== "table" &&
        block.kind !== "divider" &&
        inlinePlainText(block.content).includes("\n")
      ) {
        report("multiline_block");
      }
      const inline = (content: InlineContent, options?: { mentions?: boolean }) => {
        if (onLoss) {
          for (const { mention } of content) {
            if (mention?.kind === "image" || mention?.kind === "card") report(mention.kind);
            if (mention?.kind === "link") report("link_mention");
            if (mention?.kind === "page" && (mention.expanded || mention.locked))
              report("mention_display");
          }
        }
        return inlineContentToMarkdown(content, describe, options);
      };
      const rendered = `${"  ".repeat(depth)}${markdownLine(block, index, inline)}`;
      if (hasMultipleBlocks && block.kind === "text" && rendered.trim() === "")
        report("empty_block");
      return [{ kind: block.kind, lines: [rendered] }];
    });
  const rendered = renderItems(layout(source, { folds: false }).items);
  const out: string[] = [];
  for (let index = 0; index < rendered.length; index += 1) {
    const current = rendered[index]!;
    const previous = rendered[index - 1];
    if (
      (previous?.kind === "quote" && current.kind === "quote") ||
      (previous?.kind === "table" && /^\s*\|.*\|\s*$/.test(current.lines[0] ?? ""))
    ) {
      out.push("");
    }
    out.push(...current.lines);
  }
  return out.join("\n");
}
