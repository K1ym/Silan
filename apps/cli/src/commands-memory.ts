import {
  CliUsageError,
  getMultiFlag,
  getStringFlag,
  hasBoolFlag,
  parseIntFlag,
} from "./argv.ts";
import { readStdinText } from "./client.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { handleMemoryLineageSubcommand, isMemoryLineageSubcommand } from "./commands-lineage.ts";
import { resolveTargetSpace } from "./commands-sec-fs.ts";
import { formatKeyValues, formatTable } from "./format.ts";

export async function handleMemoryCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0];
  if (isMemoryLineageSubcommand(sub)) {
    return handleMemoryLineageSubcommand(ctx, sub, rest);
  }
  const client = ctx.getClient();

  if (sub === "add" || sub === "write") {
    const scope = getStringFlag(ctx.parsed, "scope") ?? "space";
    const spaceId =
      (scope === "global" || scope === "bot") && !getStringFlag(ctx.parsed, "space")
        ? null
        : (getStringFlag(ctx.parsed, "space") ?? (await resolveTargetSpace(ctx)).id);
    const title = getStringFlag(ctx.parsed, "title") ?? rest[1];
    const inlineContent = getStringFlag(ctx.parsed, "content") ?? rest[2];
    const content =
      inlineContent ?? (hasBoolFlag(ctx.parsed, "stdin") || ctx.deps.stdin !== undefined ? await readStdinText(ctx.deps) : undefined);
    const evidenceQuote = getStringFlag(ctx.parsed, "quote") ?? getStringFlag(ctx.parsed, "evidence");

    if (!title || !content || !evidenceQuote) {
      throw new CliUsageError(
        "Usage: silan memory add --space <id> --title <t> --content <c> --quote <evidenceQuote> [--layer L0|L1|L2] [--scope space|global|...] [--pinned]",
      );
    }

    const body: Record<string, unknown> = {
      scope,
      spaceId,
      layer: getStringFlag(ctx.parsed, "layer") ?? "L1",
      title,
      content,
      evidenceQuote,
      pinned: hasBoolFlag(ctx.parsed, "pinned"),
      tags: getMultiFlag(ctx.parsed, "tag"),
    };
    const id = getStringFlag(ctx.parsed, "id");
    const lineageId = getStringFlag(ctx.parsed, "lineage");
    const conversationId = getStringFlag(ctx.parsed, "conversation");
    const botId = getStringFlag(ctx.parsed, "bot");
    const sourceRef = getStringFlag(ctx.parsed, "source");
    const provenance = getStringFlag(ctx.parsed, "provenance");
    if (id) body.id = id;
    if (lineageId) body.lineageId = lineageId;
    if (conversationId) body.conversationId = conversationId;
    if (botId) body.botId = botId;
    if (sourceRef) body.sourceRef = sourceRef;
    if (provenance) body.provenance = provenance;
    if (hasBoolFlag(ctx.parsed, "bind-truth")) body.bindTruthRecord = true;

    const res = await client.requestJson<{
      entry: { id: string; lineageId: string; revision: number; scope: string; layer: string; title: string; truthRecordId?: string; truthVerified?: boolean };
    }>("POST", "/api/memory", body);
    const e = res.entry;
    return {
      data: res,
      text: formatKeyValues([
        ["Memory ID", e.id],
        ["Lineage", `${e.lineageId} (rev ${e.revision})`],
        ["Scope / Layer", `${e.scope} / ${e.layer}`],
        ["Title", e.title],
        ...(e.truthRecordId ? [["Truth Record", `${e.truthRecordId} (verified=${e.truthVerified ? "yes" : "no"})`] as [string, string]] : []),
      ]),
    };
  }

  if (sub === "window" || sub === "assemble") {
    const spaceId = getStringFlag(ctx.parsed, "space") ?? (await resolveTargetSpace(ctx)).id;
    const contextWindowTokens = parseIntFlag(ctx.parsed, "context-window", 128_000) ?? 128_000;
    const conversationId = getStringFlag(ctx.parsed, "conversation");
    const botId = getStringFlag(ctx.parsed, "bot");
    const allowCrossSpace = hasBoolFlag(ctx.parsed, "cross-space");
    const includeArchived = hasBoolFlag(ctx.parsed, "archived") || hasBoolFlag(ctx.parsed, "include-archived");
    const callerMode = getStringFlag(ctx.parsed, "caller-mode");

    const res = await client.requestJson<{
      budgets: { contextWindowTokens: number; l0BudgetTokens: number; l1BudgetTokens: number };
      l0: { usedTokens: number; budgetTokens: number; entries: Array<{ id: string; title: string }>; truncatedCount: number };
      l1: { usedTokens: number; budgetTokens: number; items: Array<{ id: string; title: string; scope: string }>; truncatedCount: number };
    }>("POST", "/api/memory/window", {
      contextWindowTokens,
      spaceId,
      ...(conversationId ? { conversationId } : {}),
      ...(botId ? { botId } : {}),
      ...(callerMode ? { callerMode } : {}),
      allowCrossSpace,
      includeArchived,
    });

    const summary = formatKeyValues([
      ["Context Window", `${res.budgets.contextWindowTokens} tokens`],
      ["L0 Used / Cap", `${res.l0.usedTokens} / ${res.l0.budgetTokens}t (${res.l0.entries.length} entries, ${res.l0.truncatedCount} truncated)`],
      ["L1 Used / Cap", `${res.l1.usedTokens} / ${res.l1.budgetTokens}t (${res.l1.items.length} items, ${res.l1.truncatedCount} truncated)`],
    ]);
    const rows = [
      ...res.l0.entries.map((e) => ["L0", e.id, e.title]),
      ...res.l1.items.map((i) => ["L1", i.id, i.title]),
    ];
    return {
      data: res,
      text: rows.length > 0 ? `${summary}\n${formatTable(["LAYER", "ID", "TITLE"], rows)}` : summary,
    };
  }

  if (sub === "search") {
    const query = rest[1] ?? getStringFlag(ctx.parsed, "query");
    if (!query) {
      throw new CliUsageError("Usage: silan memory search <query> [--space <id>] [--limit <n>] [--cross-space]");
    }
    const spaceId = getStringFlag(ctx.parsed, "space");
    const botId = getStringFlag(ctx.parsed, "bot");
    const callerMode = getStringFlag(ctx.parsed, "caller-mode");
    const limit = parseIntFlag(ctx.parsed, "limit", 20) ?? 20;
    const validAtMs = parseIntFlag(ctx.parsed, "valid-at");
    const asOfRecordedMs = parseIntFlag(ctx.parsed, "as-of");
    const expandLineage = hasBoolFlag(ctx.parsed, "expand-lineage");
    const allowCrossSpace = hasBoolFlag(ctx.parsed, "cross-space");
    const includeArchived = hasBoolFlag(ctx.parsed, "archived") || hasBoolFlag(ctx.parsed, "include-archived");
    const res = await client.requestJson<{
      hits: Array<{ entry: { id: string; scope: string; spaceId: string | null; layer: string; title: string }; score: number; matchKind: string }>;
    }>("POST", "/api/memory/search", {
      query,
      ...(spaceId ? { spaceId } : {}),
      ...(botId ? { botId } : {}),
      ...(callerMode ? { callerMode } : {}),
      ...(validAtMs !== undefined ? { validAtMs } : {}),
      ...(asOfRecordedMs !== undefined ? { asOfRecordedMs } : {}),
      expandLineage,
      limit,
      allowCrossSpace,
      includeArchived,
    });
    return {
      data: res,
      text: formatTable(
        ["ID", "SPACE", "LAYER", "MATCH", "SCORE", "TITLE"],
        res.hits.map((h) => [h.entry.id, h.entry.spaceId ?? "(global)", h.entry.layer, h.matchKind, h.score.toFixed(2), h.entry.title]),
      ),
    };
  }

  if (sub === "open" || sub === "get") {
    const memoryId = rest[1];
    if (!memoryId) throw new CliUsageError("Usage: silan memory open <memoryId> [--space <id>] [--cross-space]");
    const qs = new URLSearchParams();
    const spaceId = getStringFlag(ctx.parsed, "space");
    if (spaceId) qs.set("spaceId", spaceId);
    if (hasBoolFlag(ctx.parsed, "cross-space")) qs.set("allowCrossSpace", "true");
    if (hasBoolFlag(ctx.parsed, "archived") || hasBoolFlag(ctx.parsed, "include-archived")) {
      qs.set("includeArchived", "true");
    }
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    const res = await client.requestJson<{
      entry: { id: string; scope: string; layer: string; title: string; content: string; evidenceQuote: string; revision: number };
    }>("GET", `/api/memory/${encodeURIComponent(memoryId)}${suffix}`);
    const e = res.entry;
    return {
      data: res,
      text: formatKeyValues([
        ["Memory ID", e.id],
        ["Scope / Layer", `${e.scope} / ${e.layer} (rev ${e.revision})`],
        ["Title", e.title],
        ["Content", e.content],
        ["Evidence Quote", e.evidenceQuote],
      ]),
    };
  }

  if (sub === "evidence") {
    const memoryId = rest[1];
    if (!memoryId) throw new CliUsageError("Usage: silan memory evidence <memoryId> [--space <id>] [--cross-space]");
    const qs = new URLSearchParams();
    const spaceId = getStringFlag(ctx.parsed, "space");
    if (spaceId) qs.set("spaceId", spaceId);
    if (hasBoolFlag(ctx.parsed, "cross-space")) qs.set("allowCrossSpace", "true");
    if (hasBoolFlag(ctx.parsed, "archived") || hasBoolFlag(ctx.parsed, "include-archived")) {
      qs.set("includeArchived", "true");
    }
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    const res = await client.requestJson<{
      evidence: { memoryId: string; provenance: string; worldScope: string; evidenceQuote: string; sourceRef?: string };
    }>("GET", `/api/memory/${encodeURIComponent(memoryId)}/evidence${suffix}`);
    const ev = res.evidence;
    return {
      data: res,
      text: formatKeyValues([
        ["Memory ID", ev.memoryId],
        ["Provenance", `${ev.provenance} (${ev.worldScope})`],
        ["Evidence Quote", ev.evidenceQuote],
        ["Source Ref", ev.sourceRef ?? "-"],
      ]),
    };
  }

  if (sub === "archive" || sub === "wake") {
    const memoryId = rest[1];
    if (!memoryId) throw new CliUsageError(`Usage: silan memory ${sub} <memoryId> [--reason <text>]`);
    const reason = getStringFlag(ctx.parsed, "reason");
    const res = await client.requestJson<{ entry: { id: string; lifecycleState: string; decayScore: number } }>(
      "POST",
      `/api/memory/${encodeURIComponent(memoryId)}/${sub}`,
      reason ? { reason } : {},
    );
    return {
      data: res,
      text: formatKeyValues([
        ["Memory ID", res.entry.id],
        ["Lifecycle", res.entry.lifecycleState],
        ["Decay Weight", res.entry.decayScore],
      ]),
    };
  }

  if (sub === "suppress") {
    const topicPattern = getStringFlag(ctx.parsed, "pattern") ?? rest[1];
    const reason = getStringFlag(ctx.parsed, "reason") ?? rest[2];
    if (!topicPattern || !reason) {
      throw new CliUsageError(
        "Usage: silan memory suppress [--space <id>] [--scope <global|space|conversation|bot|botInSpace>] [--bot <botId>] --pattern <topic> --reason <why> [--block-all]",
      );
    }
    const scope = getStringFlag(ctx.parsed, "scope") ?? "space";
    const botId = getStringFlag(ctx.parsed, "bot");
    const explicitSpace = getStringFlag(ctx.parsed, "space");
    const spaceId =
      (scope === "global" || scope === "bot") && !explicitSpace
        ? null
        : (explicitSpace ?? (await resolveTargetSpace(ctx)).id);
    const res = await client.requestJson<{
      suppression: { id: string; scope: string; topicPattern: string; blockAllProvenance: boolean };
    }>("POST", "/api/memory/suppress", {
      scope,
      spaceId,
      ...(botId ? { botId } : {}),
      topicPattern,
      reason,
      blockAllProvenance: hasBoolFlag(ctx.parsed, "block-all"),
    });
    return {
      data: res,
      text: formatKeyValues([
        ["Suppression ID", res.suppression.id],
        ["Scope", res.suppression.scope],
        ["Pattern", res.suppression.topicPattern],
        ["Block All Provenance", res.suppression.blockAllProvenance],
      ]),
    };
  }

  if (sub === "log") {
    const qs = new URLSearchParams();
    if (hasBoolFlag(ctx.parsed, "cross-space")) qs.set("crossSpaceOnly", "true");
    const limit = parseIntFlag(ctx.parsed, "limit", 50) ?? 50;
    qs.set("limit", String(limit));
    const res = await client.requestJson<{
      entries: Array<{ id: number; actorId: string; operation: string; layer: string; crossSpace: boolean; allowed: boolean; resultCount: number }>;
    }>("GET", `/api/memory/access-log?${qs.toString()}`);
    return {
      data: res,
      text: formatTable(
        ["ID", "ACTOR", "OP", "LAYER", "CROSS", "ALLOWED", "COUNT"],
        res.entries.map((e) => [e.id, e.actorId, e.operation, e.layer, e.crossSpace ? "yes" : "no", e.allowed ? "yes" : "no", e.resultCount]),
      ),
    };
  }

  if (sub === "consolidate") {
    const spaceId = getStringFlag(ctx.parsed, "space");
    const maxItemsRaw = getStringFlag(ctx.parsed, "max-items");
    const maxCostRaw = getStringFlag(ctx.parsed, "max-cost");
    const budget: Record<string, number> = {};
    if (maxItemsRaw !== undefined) budget.maxItemsPerRun = Number(maxItemsRaw);
    if (maxCostRaw !== undefined) budget.maxCostUsd = Number(maxCostRaw);
    const res = await client.requestJson<{
      batch: {
        batchId: string;
        summarizedCount: number;
        mergedClusterCount: number;
        conflictCandidateCount: number;
        stoppedReason: string;
      };
    }>("POST", "/api/memory/consolidate", {
      ...(spaceId ? { spaceId } : {}),
      ...(Object.keys(budget).length > 0 ? { budget } : {}),
    });
    const b = res.batch;
    return {
      data: res,
      text: formatKeyValues([
        ["Batch ID", b.batchId],
        ["Summarized", b.summarizedCount],
        ["Merged Clusters", b.mergedClusterCount],
        ["Conflict Candidates", b.conflictCandidateCount],
        ["Stopped Reason", b.stoppedReason],
      ]),
    };
  }

  if (sub === "consolidate-undo") {
    const batchId = rest[1] ?? getStringFlag(ctx.parsed, "batch");
    if (!batchId) throw new CliUsageError("Usage: silan memory consolidate-undo <batchId>");
    const res = await client.requestJson<{
      batchId: string;
      restoredEntryIds: string[];
      removedEntryIds: string[];
    }>("POST", `/api/memory/consolidate/${encodeURIComponent(batchId)}/undo`, {});
    return {
      data: res,
      text: formatKeyValues([
        ["Batch ID", res.batchId],
        ["Restored Entries", res.restoredEntryIds.length],
        ["Removed Entries", res.removedEntryIds.length],
      ]),
    };
  }

  if (sub === "conflicts") {
    const qs = new URLSearchParams();
    const spaceId = getStringFlag(ctx.parsed, "space");
    const status = getStringFlag(ctx.parsed, "status");
    if (spaceId) qs.set("spaceId", spaceId);
    if (status) qs.set("status", status);
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    const res = await client.requestJson<{
      conflicts: Array<{ id: string; spaceId: string | null; status: string; reason: string }>;
    }>("GET", `/api/memory/conflicts${suffix}`);
    return {
      data: res,
      text: formatTable(
        ["ID", "SPACE", "STATUS", "REASON"],
        res.conflicts.map((c) => [c.id, c.spaceId ?? "(global)", c.status, c.reason]),
      ),
    };
  }

  if (sub === "resolve-conflict") {
    const candidateId = rest[1];
    const status = getStringFlag(ctx.parsed, "status") ?? "resolved";
    if (!candidateId || (status !== "resolved" && status !== "dismissed")) {
      throw new CliUsageError("Usage: silan memory resolve-conflict <candidateId> --status <resolved|dismissed>");
    }
    const res = await client.requestJson<{ conflict: { id: string; status: string } }>(
      "POST",
      `/api/memory/conflicts/${encodeURIComponent(candidateId)}/resolve`,
      { status },
    );
    return {
      data: res,
      text: formatKeyValues([
        ["Conflict ID", res.conflict.id],
        ["Status", res.conflict.status],
      ]),
    };
  }

  throw new CliUsageError(
    "Usage: silan memory <add|window|search|open|evidence|archive|wake|link|lineage|closure|bind-truth|suppress|log|consolidate|consolidate-undo|conflicts|resolve-conflict> ...",
  );
}
