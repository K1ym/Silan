import type { ImageContent } from "@earendil-works/pi-ai";
import { z } from "zod";
import {
  ALLOWED_IMAGE_MIME_TYPES,
  parseImageAttachment,
  parsePdfAttachment,
  parseTabularAttachment,
  parseTextAttachment,
  type ParsedImageAttachment,
  type ParsedPdfAttachment,
  type ParsedTabularAttachment,
  type ParsedTextAttachment,
} from "../../../packages/ports/src/model/index.ts";

const STRICT_BASE64_RX = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export const RuntimeAttachmentInputSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("image"),
      mimeType: z.enum(ALLOWED_IMAGE_MIME_TYPES),
      dataBase64: z.string().min(4).max(16_000_000),
      filename: z.string().trim().min(1).max(256).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("table"),
      format: z.enum(["csv", "tsv"]).optional(),
      text: z.string().max(10_000_000),
      filename: z.string().trim().min(1).max(256).optional(),
      maxPreviewRows: z.number().int().min(1).max(200).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("pdf"),
      dataBase64: z.string().min(4).max(36_000_000),
      filename: z.string().trim().min(1).max(256).optional(),
      maxChars: z.number().int().min(100).max(200_000).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("text"),
      format: z.enum(["text", "markdown"]).optional(),
      text: z.string().max(500_000),
      filename: z.string().trim().min(1).max(256).optional(),
      maxChars: z.number().int().min(100).max(200_000).optional(),
    })
    .strict(),
]);

export type RuntimeAttachmentInput = z.infer<typeof RuntimeAttachmentInputSchema>;

export type ParsedRuntimeAttachmentMeta =
  | Omit<ParsedImageAttachment, "dataBase64" | "contentBlock">
  | ParsedTabularAttachment
  | ParsedPdfAttachment
  | ParsedTextAttachment;

export interface ParsedRuntimeAttachmentsBundle {
  images: ImageContent[];
  attachments: ParsedRuntimeAttachmentMeta[];
  scannableTexts: string[];
  dynamicContextBlock: string;
}

function decodeStrictBase64(raw: string, label: string): Buffer {
  const compact = raw.replace(/\s+/g, "");
  if (!compact || !STRICT_BASE64_RX.test(compact)) {
    throw new Error(`InvalidBase64Attachment: ${label} is not valid base64`);
  }
  return Buffer.from(compact, "base64");
}

/**
 * Parses and validates multimodal attachments (`image | table | pdf | text`) for `/api/runtime/turn`
 * and `/api/attachments/parse` (`F-03.01`), keeping binary data out of logs/metadata while returning
 * `ImageContent` blocks for vision models and structured Markdown summaries for context assembly.
 */
export async function parseRuntimeAttachments(
  inputs: readonly RuntimeAttachmentInput[],
): Promise<ParsedRuntimeAttachmentsBundle> {
  const images: ImageContent[] = [];
  const attachments: ParsedRuntimeAttachmentMeta[] = [];
  const scannableTexts: string[] = [];
  const contextSections: string[] = [];

  for (const item of inputs) {
    if (item.kind === "image") {
      const buf = decodeStrictBase64(item.dataBase64, item.filename ?? "image");
      const parsed = parseImageAttachment({
        data: buf,
        mimeType: item.mimeType,
        filename: item.filename,
      });
      images.push(parsed.contentBlock);
      const { dataBase64: _b64, contentBlock: _cb, ...meta } = parsed;
      attachments.push(meta);
      contextSections.push(
        `[Image Attachment: ${parsed.filename ?? "image"} | ${parsed.mimeType} | ${parsed.byteLength}B${parsed.width && parsed.height ? ` | ${parsed.width}x${parsed.height}` : ""}]`,
      );
      continue;
    }

    if (item.kind === "table") {
      const parsed = parseTabularAttachment({
        text: item.text,
        format: item.format,
        filename: item.filename,
        maxPreviewRows: item.maxPreviewRows,
      });
      attachments.push(parsed);
      scannableTexts.push(item.text);
      contextSections.push(
        `[Table Attachment: ${parsed.filename ?? `table.${parsed.format}`} | ${parsed.rowCount} rows x ${parsed.columnCount} cols]\n${parsed.markdownSummary}`,
      );
      continue;
    }

    if (item.kind === "pdf") {
      const buf = decodeStrictBase64(item.dataBase64, item.filename ?? "document.pdf");
      const parsed = await parsePdfAttachment({
        data: buf,
        filename: item.filename,
        maxChars: item.maxChars,
      });
      attachments.push(parsed);
      if (parsed.text) scannableTexts.push(parsed.text);
      const body = parsed.extracted
        ? parsed.text
        : "(Uncompressed PDF text unavailable; compressed/scanned PDF requires an external PDF/OCR extractor.)";
      contextSections.push(
        `[PDF Attachment: ${parsed.filename ?? "document.pdf"} | ${parsed.byteLength}B | extracted=${parsed.extracted}]\n${body}`,
      );
      continue;
    }

    const parsed = parseTextAttachment({
      text: item.text,
      format: item.format,
      filename: item.filename,
      maxChars: item.maxChars,
    });
    attachments.push(parsed);
    scannableTexts.push(parsed.text);
    contextSections.push(
      `[Text Attachment: ${parsed.filename ?? "text"} | ${parsed.originalChars} chars]\n${parsed.text}`,
    );
  }

  return {
    images,
    attachments,
    scannableTexts,
    dynamicContextBlock: contextSections.length > 0 ? `# Parsed Attachments\n${contextSections.join("\n\n")}` : "",
  };
}
