import fs from "node:fs";
import path from "node:path";
import type {
  GlobalSearchHit,
  IcebreakerProposal,
  LedgerCommitment,
  NoteDocument,
  NoteSection,
  PlaybookDefinition,
  ReflectionDigest,
} from "../../../packages/contracts/src/index.ts";
import {
  CliUsageError,
  getMultiFlag,
  getStringFlag,
  hasBoolFlag,
  parseIntFlag,
} from "./argv.ts";
import { readLocalRegularFileUtf8, readStdinText } from "./client.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { resolveTargetSpace } from "./commands-sec-fs.ts";
import { formatKeyValues, formatTable } from "./format.ts";

function renderNoteSummary(note: NoteDocument): string {
  const header = formatKeyValues([
    ["Note ID", note.id],
    ["Space ID", note.spaceId],
    ["Title", note.title],
    ["Revision", note.revision],
    ["Blocks", note.blocks.length],
    ["Sections", note.sections.length],
    ["Tags", note.tags.length > 0 ? note.tags.join(", ") : "-"],
  ]);
  if (note.blocks.length === 0) return header;
  const rows = note.blocks.map((b) => [
    b.id,
    b.kind,
    b.author,
    b.content.replace(/\s+/g, " ").slice(0, 72),
  ]);
  return `${header}\n${formatTable(["BLOCK_ID", "KIND", "AUTHOR", "CONTENT"], rows)}`;
}

export async function handleNoteCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0];
  const client = ctx.getClient();

  if (sub === "list" || sub === "ls") {
    const space = await resolveTargetSpace(ctx);
    const res = await client.requestJson<{ notes: NoteDocument[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(space.id)}/notes`,
    );
    return {
      data: res,
      text: formatTable(
        ["ID", "REV", "BLOCKS", "TITLE"],
        res.notes.map((n) => [n.id, n.revision, n.blocks.length, n.title]),
      ),
    };
  }

  if (sub === "create") {
    const space = await resolveTargetSpace(ctx);
    const title = getStringFlag(ctx.parsed, "title") ?? rest[1];
    if (!title) {
      throw new CliUsageError(
        "Usage: silan note create --space <id> --title <title> [--content <text> | --markdown <md> | --file <path> | --stdin] [--tag <t>...]",
      );
    }
    const filePath = getStringFlag(ctx.parsed, "file");
    const mdFlag = getStringFlag(ctx.parsed, "markdown");
    const contentFlag = getStringFlag(ctx.parsed, "content");
    const useStdin = hasBoolFlag(ctx.parsed, "stdin");
    const tags = getMultiFlag(ctx.parsed, "tag");
    const id = getStringFlag(ctx.parsed, "id");

    const body: Record<string, unknown> = { title, ...(id ? { id } : {}), ...(tags.length > 0 ? { tags } : {}) };
    if (filePath) {
      body.markdown = readLocalRegularFileUtf8(filePath);
    } else if (mdFlag !== undefined) {
      body.markdown = mdFlag;
    } else if (useStdin) {
      body.markdown = await readStdinText(ctx.deps);
    } else if (contentFlag !== undefined) {
      body.blocks = [{ kind: "paragraph", content: contentFlag }];
    }

    const res = await client.requestJson<{ note: NoteDocument }>(
      "POST",
      `/api/spaces/${encodeURIComponent(space.id)}/notes`,
      body,
    );
    return { data: res, text: renderNoteSummary(res.note) };
  }

  if (sub === "get" || sub === "show") {
    const noteId = rest[1];
    if (!noteId) throw new CliUsageError("Usage: silan note get <noteId> [--space <id>]");
    const spaceId = getStringFlag(ctx.parsed, "space");
    const pathname = spaceId
      ? `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}`
      : `/api/notes/${encodeURIComponent(noteId)}`;
    const res = await client.requestJson<{ note: NoteDocument }>("GET", pathname);
    return { data: res, text: renderNoteSummary(res.note) };
  }

  if (sub === "edit") {
    const noteId = rest[1];
    const baseRevision = parseIntFlag(ctx.parsed, "base-revision");
    const op = getStringFlag(ctx.parsed, "op");
    if (!noteId || baseRevision === undefined || !op) {
      throw new CliUsageError(
        "Usage: silan note edit <noteId> --base-revision <n> --op <insert|update|delete|move> [--block <id>] [--after <id|start>] [--kind <k>] [--level <1..6>] [--content <text>]",
      );
    }
    const spaceId = getStringFlag(ctx.parsed, "space");
    const pathname = spaceId
      ? `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}/edits`
      : `/api/notes/${encodeURIComponent(noteId)}/edits`;

    const filePath = getStringFlag(ctx.parsed, "file");
    const content =
      filePath !== undefined
        ? readLocalRegularFileUtf8(filePath)
        : hasBoolFlag(ctx.parsed, "stdin")
          ? await readStdinText(ctx.deps)
          : getStringFlag(ctx.parsed, "content");

    const operation: Record<string, unknown> = { op };
    const blockId = getStringFlag(ctx.parsed, "block");
    const afterFlag = getStringFlag(ctx.parsed, "after");
    const kind = getStringFlag(ctx.parsed, "kind");
    const level = parseIntFlag(ctx.parsed, "level");

    if (op === "insert") {
      if (content === undefined) throw new CliUsageError("MissingContent: --op insert requires --content, --file, or --stdin");
      operation.kind = kind ?? "paragraph";
      operation.content = content;
      if (level !== undefined) operation.headingLevel = level;
      if (afterFlag !== undefined) operation.afterBlockId = afterFlag === "start" ? null : afterFlag;
    } else if (op === "update") {
      if (!blockId || content === undefined) {
        throw new CliUsageError("MissingFields: --op update requires --block <id> and --content/--file/--stdin");
      }
      operation.blockId = blockId;
      operation.content = content;
      if (kind) operation.kind = kind;
      if (level !== undefined) operation.headingLevel = level;
    } else if (op === "delete") {
      if (!blockId) throw new CliUsageError("MissingBlockId: --op delete requires --block <id>");
      operation.blockId = blockId;
    } else if (op === "move") {
      if (!blockId || afterFlag === undefined) {
        throw new CliUsageError("MissingFields: --op move requires --block <id> and --after <id|start>");
      }
      operation.blockId = blockId;
      operation.afterBlockId = afterFlag === "start" ? null : afterFlag;
    } else {
      throw new CliUsageError(`InvalidNoteOp: '${op}' (expected insert, update, delete, or move)`);
    }

    const title = getStringFlag(ctx.parsed, "title");
    const res = await client.requestJson<{ note: NoteDocument }>("POST", pathname, {
      baseRevision,
      ...(title ? { title } : {}),
      operations: [operation],
    });
    return { data: res, text: renderNoteSummary(res.note) };
  }

  if (sub === "sections") {
    const noteId = rest[1];
    if (!noteId) throw new CliUsageError("Usage: silan note sections <noteId> [--space <id>]");
    const spaceId = getStringFlag(ctx.parsed, "space");
    const sectionId = rest[2] ?? getStringFlag(ctx.parsed, "section");
    const base = spaceId
      ? `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}/sections`
      : `/api/notes/${encodeURIComponent(noteId)}/sections`;
    if (sectionId) {
      const res = await client.requestJson<{ section: NoteSection; markdown: string }>(
        "GET",
        `${base}/${encodeURIComponent(sectionId)}`,
      );
      return { data: res, text: `${res.markdown}\n` };
    }
    const res = await client.requestJson<{ sections: NoteSection[] }>("GET", base);
    return {
      data: res,
      text: formatTable(
        ["SECTION_ID", "LVL", "BLOCKS", "TOKENS", "TITLE"],
        res.sections.map((s) => [s.id, s.level, s.blockCount, s.estimatedTokens, s.title]),
      ),
    };
  }

  if (sub === "export-md") {
    const noteId = rest[1];
    if (!noteId) throw new CliUsageError("Usage: silan note export-md <noteId> [--space <id>] [--no-anchors] [--out <path>]");
    const spaceId = getStringFlag(ctx.parsed, "space");
    const includeAnchors = !hasBoolFlag(ctx.parsed, "no-anchors");
    const base = spaceId
      ? `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}/markdown`
      : `/api/notes/${encodeURIComponent(noteId)}/markdown`;
    const res = await client.requestJson<{ noteId: string; revision: number; markdown: string }>(
      "GET",
      `${base}?includeAnchors=${includeAnchors}`,
    );
    const outPath = getStringFlag(ctx.parsed, "out");
    if (outPath) {
      const resolved = path.resolve(outPath);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, res.markdown, "utf8");
    }
    return { data: res, text: `${res.markdown}\n` };
  }

  if (sub === "import-md") {
    const noteId = rest[1];
    const baseRevision = parseIntFlag(ctx.parsed, "base-revision");
    if (!noteId || baseRevision === undefined) {
      throw new CliUsageError(
        "Usage: silan note import-md <noteId> --base-revision <n> [--file <path> | --markdown <md> | --stdin] [--space <id>]",
      );
    }
    const filePath = getStringFlag(ctx.parsed, "file");
    const mdFlag = getStringFlag(ctx.parsed, "markdown");
    const markdown =
      filePath !== undefined
        ? readLocalRegularFileUtf8(filePath)
        : mdFlag !== undefined
          ? mdFlag
          : await readStdinText(ctx.deps);
    const spaceId = getStringFlag(ctx.parsed, "space");
    const pathname = spaceId
      ? `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}/import-markdown`
      : `/api/notes/${encodeURIComponent(noteId)}/import-markdown`;
    const title = getStringFlag(ctx.parsed, "title");
    const res = await client.requestJson<{ note: NoteDocument }>("POST", pathname, {
      baseRevision,
      markdown,
      ...(title ? { title } : {}),
    });
    return { data: res, text: renderNoteSummary(res.note) };
  }

  throw new CliUsageError("Usage: silan note <list|create|get|edit|sections|export-md|import-md> ...");
}

export async function handleSearchCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const query = rest.length > 0 ? rest.join(" ") : getStringFlag(ctx.parsed, "query");
  if (!query || !query.trim()) {
    throw new CliUsageError(
      "Usage: silan search <query> [--space <id>] [--kinds note,memory,commitment,deliberation] [--cross-space] [--disclose-cross-space] [--limit <n>]",
    );
  }
  const qs = new URLSearchParams({ q: query.trim() });
  const spaceId = getStringFlag(ctx.parsed, "space");
  const kinds = getStringFlag(ctx.parsed, "kinds");
  const limit = parseIntFlag(ctx.parsed, "limit");
  if (spaceId) qs.set("spaceId", spaceId);
  if (kinds) qs.set("kinds", kinds);
  if (limit !== undefined) qs.set("limit", String(limit));
  if (hasBoolFlag(ctx.parsed, "cross-space")) qs.set("allowCrossSpace", "true");
  if (hasBoolFlag(ctx.parsed, "disclose-cross-space")) qs.set("discloseCrossSpace", "true");
  if (hasBoolFlag(ctx.parsed, "archived") || hasBoolFlag(ctx.parsed, "include-archived")) {
    qs.set("includeArchived", "true");
  }

  const res = await ctx.getClient().requestJson<{
    query: string;
    hits: GlobalSearchHit[];
    totalMatched: number;
    durationMs: number;
  }>("GET", `/api/search?${qs.toString()}`);

  return {
    data: res,
    text: formatTable(
      ["KIND", "SPACE", "SCORE", "REDACTED", "TITLE"],
      res.hits.map((h) => [h.entityKind, h.spaceId ?? "(global)", h.score.toFixed(2), h.redacted ? "yes" : "no", h.title]),
    ),
  };
}

export async function handleCommitCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0] ?? "list";
  const client = ctx.getClient();

  if (sub === "create") {
    const space = await resolveTargetSpace(ctx);
    const title = getStringFlag(ctx.parsed, "title") ?? rest[1];
    if (!title) {
      throw new CliUsageError(
        "Usage: silan commit create --space <id> --title <title> [--direction owed_by_me|owed_to_me] [--posture drive|watch|prep_to_last_inch|witness_only] [--status proposed|...] [--due-ms <ms>]",
      );
    }
    const body: Record<string, unknown> = {
      title,
      direction: getStringFlag(ctx.parsed, "direction") ?? "owed_by_me",
      posture: getStringFlag(ctx.parsed, "posture") ?? "drive",
      status: getStringFlag(ctx.parsed, "status") ?? "proposed",
    };
    const counterparty = getStringFlag(ctx.parsed, "counterparty");
    const description = getStringFlag(ctx.parsed, "description");
    const dueAtMs = parseIntFlag(ctx.parsed, "due-ms");
    const sourceRef = getStringFlag(ctx.parsed, "source-ref");
    if (counterparty) body.counterparty = counterparty;
    if (description) body.description = description;
    if (dueAtMs !== undefined) body.dueAtMs = dueAtMs;
    if (sourceRef) body.sourceRef = sourceRef;

    const res = await client.requestJson<{ commitment: LedgerCommitment }>(
      "POST",
      `/api/spaces/${encodeURIComponent(space.id)}/commitments`,
      body,
    );
    const c = res.commitment;
    return {
      data: res,
      text: formatKeyValues([
        ["Commitment ID", c.id],
        ["Space ID", c.spaceId],
        ["Direction", c.direction],
        ["Posture", c.posture],
        ["Status", c.status],
        ["Title", c.title],
      ]),
    };
  }

  if (sub === "list" || sub === "ls") {
    const spaceId = getStringFlag(ctx.parsed, "space");
    const qs = new URLSearchParams();
    const status = getStringFlag(ctx.parsed, "status");
    const direction = getStringFlag(ctx.parsed, "direction");
    const posture = getStringFlag(ctx.parsed, "posture");
    if (status) qs.set("status", status);
    if (direction) qs.set("direction", direction);
    if (posture) qs.set("posture", posture);
    if (hasBoolFlag(ctx.parsed, "open-only")) qs.set("openOnly", "true");
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    const pathname = spaceId
      ? `/api/spaces/${encodeURIComponent(spaceId)}/commitments${suffix}`
      : `/api/commitments${suffix}`;
    const res = await client.requestJson<{ commitments: LedgerCommitment[] }>("GET", pathname);
    return {
      data: res,
      text: formatTable(
        ["ID", "SPACE", "DIR", "POSTURE", "STATUS", "TITLE"],
        res.commitments.map((c) => [c.id, c.spaceId, c.direction, c.posture, c.status, c.title]),
      ),
    };
  }

  if (sub === "update") {
    const id = rest[1];
    if (!id) {
      throw new CliUsageError("Usage: silan commit update <id> [--status <s>] [--posture <p>] [--title <t>] [--due-ms <ms>]");
    }
    const body: Record<string, unknown> = {};
    const status = getStringFlag(ctx.parsed, "status");
    const posture = getStringFlag(ctx.parsed, "posture");
    const title = getStringFlag(ctx.parsed, "title");
    const description = getStringFlag(ctx.parsed, "description");
    const dueAtMs = parseIntFlag(ctx.parsed, "due-ms");
    if (status) body.status = status;
    if (posture) body.posture = posture;
    if (title) body.title = title;
    if (description) body.description = description;
    if (dueAtMs !== undefined) body.dueAtMs = dueAtMs;

    const res = await client.requestJson<{ commitment: LedgerCommitment }>(
      "PATCH",
      `/api/commitments/${encodeURIComponent(id)}`,
      body,
    );
    const c = res.commitment;
    return {
      data: res,
      text: formatKeyValues([
        ["Commitment ID", c.id],
        ["Status", c.status],
        ["Posture", c.posture],
        ["Revision", c.revision],
        ["Title", c.title],
      ]),
    };
  }

  if (sub === "surfacing") {
    const qs = new URLSearchParams();
    const spaceId = getStringFlag(ctx.parsed, "space");
    const windowMs = parseIntFlag(ctx.parsed, "window-ms");
    if (spaceId) qs.set("spaceId", spaceId);
    if (windowMs !== undefined) qs.set("dueSoonWindowMs", String(windowMs));
    if (hasBoolFlag(ctx.parsed, "no-mark")) qs.set("markSurfaced", "false");
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    const res = await client.requestJson<{ items: Array<{ commitment: LedgerCommitment; reason: string }> }>(
      "GET",
      `/api/commitments/surfacing${suffix}`,
    );
    return {
      data: res,
      text: formatTable(
        ["ID", "REASON", "POSTURE", "STATUS", "TITLE"],
        res.items.map((i) => [i.commitment.id, i.reason, i.commitment.posture, i.commitment.status, i.commitment.title]),
      ),
    };
  }

  throw new CliUsageError("Usage: silan commit <create|list|update|surfacing> ...");
}

export async function handleReflectDigestCommand(ctx: CommandContext): Promise<CommandOutput> {
  const spaceId = getStringFlag(ctx.parsed, "space");
  const windowKind = getStringFlag(ctx.parsed, "window") ?? "weekly";
  const qs = new URLSearchParams({ windowKind });
  const startMs = parseIntFlag(ctx.parsed, "start-ms");
  const endMs = parseIntFlag(ctx.parsed, "end-ms");
  if (startMs !== undefined) qs.set("windowStartMs", String(startMs));
  if (endMs !== undefined) qs.set("windowEndMs", String(endMs));

  const pathname = spaceId
    ? `/api/spaces/${encodeURIComponent(spaceId)}/reflection?${qs.toString()}`
    : `/api/reflection?${qs.toString()}`;
  const res = await ctx.getClient().requestJson<{ digest: ReflectionDigest }>("GET", pathname);
  const d = res.digest;
  return {
    data: res,
    text: `${formatKeyValues([
      ["Digest ID", d.id],
      ["Space", d.spaceId ?? "(all)"],
      ["Window", d.windowKind],
      ["Deliberations", `${d.deliberations.total} (flipped=${d.deliberations.flipped}, validation=${Math.round(d.deliberations.validationRatio * 100)}%)`],
      ["Commitments", `${d.commitments.fulfilled}/${d.commitments.total} fulfilled, ${d.commitments.overdue} overdue`],
      ["Recurring Tensions", d.recurringTensions.length],
    ])}\n${d.summaryLines.join("\n")}\n`,
  };
}

export async function handleIcebreakCommand(ctx: CommandContext): Promise<CommandOutput> {
  const space = await resolveTargetSpace(ctx);
  const tokenBudget = parseIntFlag(ctx.parsed, "token-budget");
  const maxExcerptFiles = parseIntFlag(ctx.parsed, "max-files");
  const saveSynthesis = hasBoolFlag(ctx.parsed, "save");
  const res = await ctx.getClient().requestJson<{ proposal: IcebreakerProposal; savedSynthesis: boolean }>(
    "POST",
    `/api/spaces/${encodeURIComponent(space.id)}/icebreak`,
    {
      ...(tokenBudget !== undefined ? { tokenBudget } : {}),
      ...(maxExcerptFiles !== undefined ? { maxExcerptFiles } : {}),
      saveSynthesis,
    },
  );
  const p = res.proposal;
  return {
    data: res,
    text:
      formatKeyValues([
        ["Space ID", p.spaceId],
        ["Total Files", p.totalFiles],
        ["Key Anchors", p.keyAnchors.length],
        ["Ambiguities", p.ambiguities.length],
        ["Saved Synthesis", res.savedSynthesis],
      ]) +
      "\n" +
      formatTable(
        ["PRIORITY", "KIND", "ACTION"],
        p.actions.map((a) => [a.priority, a.actionKind, a.label]),
      ),
  };
}

export async function handlePlaybookCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0] ?? "list";
  const client = ctx.getClient();

  if (sub === "list" || sub === "ls") {
    const res = await client.requestJson<{ playbooks: PlaybookDefinition[] }>("GET", "/api/playbooks");
    return {
      data: res,
      text: formatTable(
        ["ID", "VERSION", "STEPS", "NAME"],
        res.playbooks.map((p) => [p.id, p.version, p.steps.length, p.name]),
      ),
    };
  }

  if (sub === "run") {
    const space = await resolveTargetSpace(ctx);
    const filePaths = getMultiFlag(ctx.parsed, "file");
    const noteIds = getMultiFlag(ctx.parsed, "note");
    const rulesFile = getStringFlag(ctx.parsed, "rules-file");
    const body: Record<string, unknown> = {};
    if (filePaths.length > 0) body.filePaths = filePaths;
    if (noteIds.length > 0) body.noteIds = noteIds;
    if (rulesFile) {
      body.recalcRules = JSON.parse(readLocalRegularFileUtf8(rulesFile)) as unknown;
    }
    const res = await client.requestJson<{
      result: {
        playbookId: string;
        status: string;
        sourcesIngested: number;
        discrepancies: unknown[];
        reviewSummaryMarkdown: string;
      };
    }>("POST", `/api/spaces/${encodeURIComponent(space.id)}/playbooks/deep-read-recalc/run`, body);
    return { data: res, text: `${res.result.reviewSummaryMarkdown}\n` };
  }

  throw new CliUsageError("Usage: silan playbook <list|run> [--space <id>] [--file <path>...] [--note <id>...]");
}
