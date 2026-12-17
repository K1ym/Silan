import crypto from "node:crypto";
import type { ImageContent } from "@earendil-works/pi-ai";

export const ALLOWED_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

export const DEFAULT_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_MAX_PDF_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MAX_TABULAR_BYTES = 10 * 1024 * 1024;
export const DEFAULT_MAX_TEXT_CHARS = 200_000;
export const DEFAULT_MAX_CSV_PREVIEW_ROWS = 50;

export interface ParsedImageAttachment {
  kind: "image";
  filename?: string;
  mimeType: AllowedImageMimeType;
  byteLength: number;
  sha256: string;
  width?: number;
  height?: number;
  dataBase64: string;
  contentBlock: ImageContent;
}

export interface ParsedTabularAttachment {
  kind: "table";
  format: "csv" | "tsv";
  filename?: string;
  headers: string[];
  rowCount: number;
  columnCount: number;
  columnTypes: Record<string, "number" | "boolean" | "string" | "empty">;
  previewRows: string[][];
  truncatedRows: number;
  markdownSummary: string;
}

export interface ParsedTextAttachment {
  kind: "text";
  format: "text" | "markdown";
  filename?: string;
  text: string;
  originalChars: number;
  truncated: boolean;
  omittedChars: number;
}

export interface ParsedPdfAttachment {
  kind: "pdf";
  filename?: string;
  byteLength: number;
  sha256: string;
  extracted: boolean;
  requiresExternalExtractor: boolean;
  text: string;
  truncated: boolean;
  omittedChars: number;
}

export type PdfTextExtractor = (buffer: Buffer, filename?: string) => Promise<string> | string;

function sniffImageMime(buf: Buffer): AllowedImageMimeType | null {
  if (
    buf.byteLength >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "image/png";
  }
  if (buf.byteLength >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buf.byteLength >= 6 &&
    buf.subarray(0, 4).toString("ascii") === "GIF8" &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return "image/gif";
  }
  if (
    buf.byteLength >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function parseImageDimensions(buf: Buffer, mime: AllowedImageMimeType): { width?: number; height?: number } {
  if (mime === "image/png" && buf.byteLength >= 24 && buf.subarray(12, 16).toString("ascii") === "IHDR") {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (mime === "image/gif" && buf.byteLength >= 10) {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  return {};
}

export function parseImageAttachment(params: {
  data: Buffer;
  mimeType: string;
  filename?: string;
  maxBytes?: number;
}): ParsedImageAttachment {
  const maxBytes = params.maxBytes ?? DEFAULT_MAX_IMAGE_BYTES;
  const declared = params.mimeType.trim().toLowerCase() as AllowedImageMimeType;
  if (!ALLOWED_IMAGE_MIME_TYPES.includes(declared)) {
    throw new Error(`UnsupportedImageMime: ${params.mimeType}`);
  }
  if (params.data.byteLength === 0) {
    throw new Error("EmptyImageBuffer: image data must be non-empty");
  }
  if (params.data.byteLength > maxBytes) {
    throw new Error(`ImageTooLarge: ${params.data.byteLength} bytes exceeds cap ${maxBytes}`);
  }
  const sniffed = sniffImageMime(params.data);
  if (!sniffed) {
    throw new Error("InvalidImageMagicBytes: unrecognized image header");
  }
  if (sniffed !== declared) {
    throw new Error(`ImageMimeMismatch: declared ${declared} but magic bytes indicate ${sniffed}`);
  }

  const dims = parseImageDimensions(params.data, sniffed);
  const dataBase64 = params.data.toString("base64");
  const sha256 = crypto.createHash("sha256").update(params.data).digest("hex");
  return {
    kind: "image",
    filename: params.filename,
    mimeType: sniffed,
    byteLength: params.data.byteLength,
    sha256,
    width: dims.width,
    height: dims.height,
    dataBase64,
    contentBlock: { type: "image", data: dataBase64, mimeType: sniffed },
  };
}

function parseDelimitedRecords(raw: string, delimiter: string): string[][] {
  const text = raw.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  return rows;
}

function inferColumnType(values: string[]): "number" | "boolean" | "string" | "empty" {
  const nonEmpty = values.filter((v) => v.length > 0);
  if (nonEmpty.length === 0) return "empty";
  if (nonEmpty.every((v) => /^-?\d+(?:\.\d+)?$/.test(v))) return "number";
  if (nonEmpty.every((v) => /^(?:true|false)$/i.test(v))) return "boolean";
  return "string";
}

function escapeMdCell(cell: string): string {
  return cell.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

export function parseTabularAttachment(params: {
  text: string | Buffer;
  format?: "csv" | "tsv";
  filename?: string;
  maxPreviewRows?: number;
  maxBytes?: number;
}): ParsedTabularAttachment {
  const maxBytes = params.maxBytes ?? DEFAULT_MAX_TABULAR_BYTES;
  const byteLength = Buffer.isBuffer(params.text)
    ? params.text.byteLength
    : Buffer.byteLength(params.text, "utf8");
  if (byteLength > maxBytes) {
    throw new Error(`TabularTooLarge: ${byteLength} bytes exceeds cap ${maxBytes}`);
  }
  const raw = Buffer.isBuffer(params.text) ? params.text.toString("utf8") : params.text;
  const format = params.format ?? (params.filename?.toLowerCase().endsWith(".tsv") ? "tsv" : "csv");
  const delimiter = format === "tsv" ? "\t" : ",";
  const maxPreview = params.maxPreviewRows ?? DEFAULT_MAX_CSV_PREVIEW_ROWS;

  const allRows = parseDelimitedRecords(raw, delimiter);
  if (allRows.length === 0) {
    return {
      kind: "table",
      format,
      filename: params.filename,
      headers: [],
      rowCount: 0,
      columnCount: 0,
      columnTypes: {},
      previewRows: [],
      truncatedRows: 0,
      markdownSummary: "(empty table)",
    };
  }

  const headers = allRows[0];
  const dataRows = allRows.slice(1).map((r) => {
    const padded = r.slice(0, headers.length);
    while (padded.length < headers.length) padded.push("");
    return padded;
  });

  const columnTypes: Record<string, "number" | "boolean" | "string" | "empty"> = {};
  headers.forEach((h, idx) => {
    columnTypes[h || `col_${idx + 1}`] = inferColumnType(dataRows.map((r) => r[idx] ?? ""));
  });

  const previewRows = dataRows.slice(0, maxPreview);
  const truncatedRows = Math.max(0, dataRows.length - previewRows.length);

  const mdLines = [
    `| ${headers.map(escapeMdCell).join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...previewRows.map((r) => `| ${r.map(escapeMdCell).join(" | ")} |`),
  ];
  if (truncatedRows > 0) {
    mdLines.push(`_(${truncatedRows} additional rows omitted)_`);
  }

  return {
    kind: "table",
    format,
    filename: params.filename,
    headers,
    rowCount: dataRows.length,
    columnCount: headers.length,
    columnTypes,
    previewRows,
    truncatedRows,
    markdownSummary: mdLines.join("\n"),
  };
}

export function parseTextAttachment(params: {
  text: string | Buffer;
  format?: "text" | "markdown";
  filename?: string;
  maxChars?: number;
}): ParsedTextAttachment {
  const maxChars = params.maxChars ?? DEFAULT_MAX_TEXT_CHARS;
  const raw = Buffer.isBuffer(params.text) ? params.text.toString("utf8") : params.text;
  const normalized = raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const truncated = normalized.length > maxChars;
  const text = truncated ? normalized.slice(0, maxChars) : normalized;
  return {
    kind: "text",
    format: params.format ?? (params.filename?.toLowerCase().endsWith(".md") ? "markdown" : "text"),
    filename: params.filename,
    text,
    originalChars: normalized.length,
    truncated,
    omittedChars: Math.max(0, normalized.length - text.length),
  };
}

/**
 * O(N) linear literal-string extractor for uncompressed PDF `(...) Tj` text operators.
 * Compressed/scanned PDFs transparently signal requiresExternalExtractor=true unless a hook is injected.
 */
function extractUncompressedPdfStrings(buf: Buffer): string {
  const latin = buf.toString("latin1");
  const chunks: string[] = [];
  let i = 0;
  while (i < latin.length) {
    if (latin[i] !== "(") {
      i += 1;
      continue;
    }
    let j = i + 1;
    let out = "";
    let closed = false;
    while (j < latin.length) {
      const ch = latin[j];
      if (ch === "\\") {
        const next = latin[j + 1];
        if (next === undefined) break;
        if (next === "n") out += "\n";
        else if (next === "r") out += "\r";
        else if (next === "t") out += "\t";
        else out += next;
        j += 2;
      } else if (ch === ")") {
        closed = true;
        j += 1;
        break;
      } else if (ch === "(") {
        // Unescaped nested/malformed literal start -> bail out linearly
        break;
      } else {
        out += ch;
        j += 1;
      }
    }
    if (closed) {
      let k = j;
      while (k < latin.length && (latin[k] === " " || latin[k] === "\t" || latin[k] === "\r" || latin[k] === "\n")) {
        k += 1;
      }
      if (latin[k] === "T" && latin[k + 1] === "j") {
        if (out.trim().length > 0) chunks.push(out);
        i = k + 2;
        continue;
      }
    }
    i = Math.max(i + 1, j);
  }
  return chunks.join("\n");
}

export async function parsePdfAttachment(params: {
  data: Buffer;
  filename?: string;
  maxBytes?: number;
  maxChars?: number;
  extractor?: PdfTextExtractor;
}): Promise<ParsedPdfAttachment> {
  const maxBytes = params.maxBytes ?? DEFAULT_MAX_PDF_BYTES;
  if (params.data.byteLength < 5 || params.data.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw new Error("InvalidPdfHeader: expected %PDF- magic prefix");
  }
  if (params.data.byteLength > maxBytes) {
    throw new Error(`PdfTooLarge: ${params.data.byteLength} bytes exceeds cap ${maxBytes}`);
  }

  const sha256 = crypto.createHash("sha256").update(params.data).digest("hex");
  const rawExtracted = params.extractor
    ? await params.extractor(params.data, params.filename)
    : extractUncompressedPdfStrings(params.data);

  const normalized = parseTextAttachment({
    text: rawExtracted,
    format: "text",
    filename: params.filename,
    maxChars: params.maxChars,
  });

  const extracted = normalized.text.length > 0;
  return {
    kind: "pdf",
    filename: params.filename,
    byteLength: params.data.byteLength,
    sha256,
    extracted,
    requiresExternalExtractor: !extracted && !params.extractor,
    text: normalized.text,
    truncated: normalized.truncated,
    omittedChars: normalized.omittedChars,
  };
}
