import fs from "node:fs";
import path from "node:path";
import { CliUsageError, getStringFlag, hasBoolFlag } from "./argv.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { resolveTargetSpace } from "./commands-sec-fs.ts";
import { formatKeyValues, formatTable } from "./format.ts";

const EXT_TO_IMAGE_MIME: Readonly<Record<string, "image/png" | "image/jpeg" | "image/webp" | "image/gif">> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/**
 * Reads local files specified via `silan chat --attach <path>` into `/api/runtime/turn` attachment payloads.
 * Rejects symlinks and non-regular files cleanly.
 */
export function buildChatAttachmentsFromPaths(filePaths: readonly string[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const rawPath of filePaths) {
    const resolved = path.resolve(rawPath);
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new CliUsageError(`InvalidAttachmentPath: '${rawPath}' must be a regular non-symlink file`);
    }
    const ext = path.extname(resolved).toLowerCase();
    const filename = path.basename(resolved);
    const buf = fs.readFileSync(resolved);
    if (ext in EXT_TO_IMAGE_MIME) {
      out.push({ kind: "image", mimeType: EXT_TO_IMAGE_MIME[ext], dataBase64: buf.toString("base64"), filename });
    } else if (ext === ".csv" || ext === ".tsv") {
      out.push({ kind: "table", format: ext === ".tsv" ? "tsv" : "csv", text: buf.toString("utf8"), filename });
    } else if (ext === ".pdf") {
      out.push({ kind: "pdf", dataBase64: buf.toString("base64"), filename });
    } else {
      out.push({
        kind: "text",
        format: ext === ".md" || ext === ".markdown" ? "markdown" : "text",
        text: buf.toString("utf8"),
        filename,
      });
    }
  }
  return out;
}

/** `silan margin <list|trigger|accept|dismiss|ignore>` (F-02.08 Quiet Read-Only Margin Notes). */
export async function handleMarginCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0] ?? "list";
  const client = ctx.getClient();

  if (sub === "list" || sub === "ls") {
    const space = await resolveTargetSpace(ctx);
    const qs = new URLSearchParams();
    const noteId = getStringFlag(ctx.parsed, "note");
    if (noteId) qs.set("noteId", noteId);
    if (hasBoolFlag(ctx.parsed, "all")) qs.set("includeClosed", "true");
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    const res = await client.requestJson<{
      marginNotes: Array<{ id: string; noteId: string; status: string; ignoreCount: number; title: string }>;
    }>("GET", `/api/spaces/${encodeURIComponent(space.id)}/margin-notes${suffix}`);
    return {
      data: res,
      text: formatTable(
        ["ID", "NOTE", "STATUS", "IGNORES", "TITLE"],
        res.marginNotes.map((m) => [m.id, m.noteId, m.status, m.ignoreCount, m.title]),
      ),
    };
  }

  if (sub === "trigger") {
    const space = await resolveTargetSpace(ctx);
    const noteId = getStringFlag(ctx.parsed, "note");
    const trigger = getStringFlag(ctx.parsed, "trigger") ?? "draft_closed";
    const triggerSummary = getStringFlag(ctx.parsed, "summary");
    const triggerText = getStringFlag(ctx.parsed, "text");
    if (!noteId || !triggerSummary || !triggerText) {
      throw new CliUsageError(
        "Usage: silan margin trigger --space <id> --note <noteId> --summary <s> --text <t> [--trigger draft_closed|folder_new_material|commitment_due_soon]",
      );
    }
    const res = await client.requestJson<{
      created: boolean;
      reason: string;
      marginNote: { id: string; title: string; status: string } | null;
    }>("POST", `/api/spaces/${encodeURIComponent(space.id)}/margin-notes/trigger`, {
      noteId,
      trigger,
      triggerSummary,
      triggerText,
    });
    return {
      data: res,
      text: formatKeyValues([
        ["Created", res.created],
        ["Reason", res.reason],
        ["Margin Note ID", res.marginNote?.id ?? "-"],
        ["Title", res.marginNote?.title ?? "-"],
      ]),
    };
  }

  if (sub === "accept" || sub === "dismiss" || sub === "ignore") {
    const id = rest[1];
    if (!id) throw new CliUsageError(`Usage: silan margin ${sub} <marginNoteId>`);
    const res = await client.requestJson<{ marginNote: { id: string; status: string; ignoreCount: number } }>(
      "POST",
      `/api/margin-notes/${encodeURIComponent(id)}/${sub}`,
      {},
    );
    return {
      data: res,
      text: formatKeyValues([
        ["Margin Note ID", res.marginNote.id],
        ["Status", res.marginNote.status],
        ["Ignore Count", res.marginNote.ignoreCount],
      ]),
    };
  }

  throw new CliUsageError("Usage: silan margin <list|trigger|accept|dismiss|ignore> ...");
}

/** `silan pref <sample|choose>` (F-01.09 Preference Calibration Comparison Samples). */
export async function handlePrefCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0];
  const client = ctx.getClient();
  const space = await resolveTargetSpace(ctx);

  if (sub === "sample" || sub === "samples") {
    const promptContext = getStringFlag(ctx.parsed, "context") ?? rest[1];
    if (!promptContext) {
      throw new CliUsageError(
        "Usage: silan pref sample --space <id> --context <text> [--dimension density|directness|tone|structure] [--feedback <text>]",
      );
    }
    const dimension = getStringFlag(ctx.parsed, "dimension");
    const feedbackText = getStringFlag(ctx.parsed, "feedback");
    const topic = getStringFlag(ctx.parsed, "topic");
    const res = await client.requestJson<{
      sampleSet: {
        id: string;
        dimension: string;
        samples: Array<{ id: string; level: string; label: string; preview: string }>;
      };
    }>("POST", `/api/spaces/${encodeURIComponent(space.id)}/preference-samples`, {
      promptContext,
      ...(dimension ? { dimension } : {}),
      ...(feedbackText ? { feedbackText } : {}),
      ...(topic ? { topic } : {}),
    });
    const header = formatKeyValues([
      ["Sample Set ID", res.sampleSet.id],
      ["Dimension", res.sampleSet.dimension],
    ]);
    const tbl = formatTable(
      ["SAMPLE ID", "LEVEL", "LABEL"],
      res.sampleSet.samples.map((s) => [s.id, s.level, s.label]),
    );
    return { data: res, text: `${header}\n${tbl}` };
  }

  if (sub === "choose") {
    const sampleSetId = getStringFlag(ctx.parsed, "set") ?? rest[1];
    const chosenSampleId = getStringFlag(ctx.parsed, "sample") ?? rest[2];
    if (!sampleSetId || !chosenSampleId) {
      throw new CliUsageError("Usage: silan pref choose --space <id> --set <sampleSetId> --sample <chosenSampleId> [--remark <text>]");
    }
    const userRemark = getStringFlag(ctx.parsed, "remark");
    const res = await client.requestJson<{
      dimension: string;
      chosenSample: { id: string; level: string };
      memoryEntry: { id: string; title: string };
    }>("POST", `/api/spaces/${encodeURIComponent(space.id)}/preference-samples/choose`, {
      sampleSetId,
      chosenSampleId,
      ...(userRemark ? { userRemark } : {}),
    });
    return {
      data: res,
      text: formatKeyValues([
        ["Dimension", res.dimension],
        ["Chosen Level", res.chosenSample.level],
        ["Memory Entry ID", res.memoryEntry.id],
        ["Title", res.memoryEntry.title],
      ]),
    };
  }

  throw new CliUsageError("Usage: silan pref <sample|choose> --space <id> ...");
}
