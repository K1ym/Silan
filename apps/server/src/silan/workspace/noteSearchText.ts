import { silanFtsTerms } from "../foundation/SilanFtsTerms.ts";

const MENTION_CHAR = "\u2063";
const SILAN_NOTE_SNIPPET_MAX_CHARS = 160;
const SNIPPET_LEADING_CONTEXT_CHARS = 40;

function extractInlineRunsText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const run of content) {
    if (!run || typeof run !== "object") continue;
    const record = run as { text?: unknown; mention?: unknown };
    if (record.mention && typeof record.mention === "object") {
      const mention = record.mention as Record<string, unknown>;
      if (mention.kind === "link") {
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
  return parts.join("").trim();
}

function extractTableText(table: unknown): string {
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
      .map((key) => extractInlineRunsText(cells[key]))
      .filter((text) => text.length > 0);
    if (cellTexts.length > 0) lines.push(cellTexts.join(" | "));
  }
  return lines.join("\n").trim();
}

export function extractNoteBlockPlainText(block: unknown): string {
  if (!block || typeof block !== "object") return "";
  const record = block as {
    content?: unknown;
    table?: unknown;
    file?: unknown;
    name?: unknown;
    text?: unknown;
  };
  const fromContent = extractInlineRunsText(record.content);
  if (fromContent.length > 0) return fromContent;
  const fromTable = extractTableText(record.table);
  if (fromTable.length > 0) return fromTable;
  if (
    record.file &&
    typeof record.file === "object" &&
    typeof (record.file as { name?: unknown }).name === "string"
  ) {
    const fileName = (record.file as { name: string }).name.trim();
    if (fileName.length > 0) return fileName;
  }
  if (typeof record.name === "string" && record.name.trim().length > 0) {
    return record.name.trim();
  }
  if (typeof record.text === "string" && record.text.trim().length > 0) {
    return record.text.trim();
  }
  return "";
}

function isLowSurrogate(codeUnit: number | undefined): boolean {
  return codeUnit !== undefined && codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

function isHighSurrogate(codeUnit: number | undefined): boolean {
  return codeUnit !== undefined && codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function findMatchOffset(normalizedLower: string, query: string): number {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length > 0) {
    const exact = normalizedLower.indexOf(trimmed);
    if (exact >= 0) return exact;
  }
  let earliest = -1;
  for (const term of silanFtsTerms(query)) {
    const index = normalizedLower.indexOf(term);
    if (index >= 0 && (earliest < 0 || index < earliest)) {
      earliest = index;
    }
  }
  return earliest >= 0 ? earliest : 0;
}

export function buildNoteSnippet(
  plainText: string,
  query: string,
  maxChars = SILAN_NOTE_SNIPPET_MAX_CHARS,
): string {
  const normalized = plainText.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;

  const matchOffset = findMatchOffset(normalized.toLowerCase(), query);
  let start = Math.max(0, matchOffset - SNIPPET_LEADING_CONTEXT_CHARS);
  if (start > 0 && isLowSurrogate(normalized.charCodeAt(start))) {
    start += 1;
  }
  const hasLeadingEllipsis = start > 0;
  let available = maxChars - (hasLeadingEllipsis ? 1 : 0);
  const hasTrailingEllipsis = start + available < normalized.length;
  if (hasTrailingEllipsis) {
    available -= 1;
  }
  let end = Math.min(normalized.length, start + Math.max(1, available));
  if (end < normalized.length && isHighSurrogate(normalized.charCodeAt(end - 1))) {
    end -= 1;
  }
  const body = normalized.slice(start, end).trim();
  return `${hasLeadingEllipsis ? "…" : ""}${body}${hasTrailingEllipsis ? "…" : ""}`;
}
