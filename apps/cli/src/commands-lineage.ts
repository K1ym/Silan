import {
  PROVENANCE_RELATIONS,
  type MemoryClosureResult,
  type MemoryProvenanceEdge,
  type ProvenanceRelation,
} from "../../../packages/contracts/src/index.ts";
import { CliUsageError, getStringFlag, hasBoolFlag, parseIntFlag } from "./argv.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { formatKeyValues, formatTable } from "./format.ts";

export type MemoryLineageSubcommand = "link" | "lineage" | "closure" | "bind-truth";

export function isMemoryLineageSubcommand(sub: string | undefined): sub is MemoryLineageSubcommand {
  return sub === "link" || sub === "lineage" || sub === "closure" || sub === "bind-truth";
}

export async function handleMemoryLineageSubcommand(
  ctx: CommandContext,
  sub: MemoryLineageSubcommand,
  rest: readonly string[],
): Promise<CommandOutput> {
  const client = ctx.getClient();

  if (sub === "link") {
    const srcId = rest[1] ?? getStringFlag(ctx.parsed, "src");
    const dstId = getStringFlag(ctx.parsed, "dst");
    const relation = getStringFlag(ctx.parsed, "relation") as ProvenanceRelation | undefined;
    if (!srcId || !dstId || !relation || !PROVENANCE_RELATIONS.includes(relation)) {
      throw new CliUsageError(
        "Usage: silan memory link <srcId> --dst <dstId> --relation <derived_from|supports|supersedes|contradicts> [--and-group <n>] [--space <id>] [--note <text>] [--json]",
      );
    }
    const andGroup = parseIntFlag(ctx.parsed, "and-group", 0) ?? 0;
    const spaceId = getStringFlag(ctx.parsed, "space");
    const note = getStringFlag(ctx.parsed, "note");
    const body: Record<string, unknown> = {
      sourceMemoryId: srcId,
      links: [{ targetMemoryId: dstId, relation, andGroup }],
      ...(spaceId ? { spaceId } : {}),
      ...(note ? { note } : {}),
    };

    const res = await client.requestJson<{
      entry: { id: string; lineageId: string; revision: number; truthRecordId?: string; truthVerified?: boolean };
      previousMemoryId: string;
      truthRecordId: string;
      edges: MemoryProvenanceEdge[];
    }>("POST", "/api/lineage", body);

    return {
      data: res,
      text: formatKeyValues([
        ["New Revision ID", res.entry.id],
        ["Previous Revision ID", res.previousMemoryId],
        ["Lineage / Rev", `${res.entry.lineageId} (rev ${res.entry.revision})`],
        ["Truth Record ID", res.truthRecordId],
        ["Edges Linked", res.edges.length],
      ]),
    };
  }

  if (sub === "bind-truth") {
    const memoryId = rest[1];
    if (!memoryId) {
      throw new CliUsageError("Usage: silan memory bind-truth <memoryId> [--json]");
    }
    const res = await client.requestJson<{
      entry: { id: string; lineageId: string; revision: number; truthRecordId?: string; truthVerified?: boolean };
      truthRecordId: string;
      alreadyVerified: boolean;
    }>("POST", `/api/memory/${encodeURIComponent(memoryId)}/bind-truth`, {});
    return {
      data: res,
      text: formatKeyValues([
        ["Memory ID", res.entry.id],
        ["Lineage / Rev", `${res.entry.lineageId} (rev ${res.entry.revision})`],
        ["Truth Record ID", res.truthRecordId],
        ["Already Verified", res.alreadyVerified ? "yes" : "no"],
      ]),
    };
  }

  if (sub === "lineage") {
    const memoryId = rest[1];
    if (!memoryId) {
      throw new CliUsageError("Usage: silan memory lineage <id> [--space <id>] [--cross-space] [--archived] [--json]");
    }
    const qs = new URLSearchParams();
    const spaceId = getStringFlag(ctx.parsed, "space");
    const botId = getStringFlag(ctx.parsed, "bot");
    const callerMode = getStringFlag(ctx.parsed, "caller-mode");
    if (spaceId) qs.set("spaceId", spaceId);
    if (botId) qs.set("botId", botId);
    if (callerMode) qs.set("callerMode", callerMode);
    if (hasBoolFlag(ctx.parsed, "cross-space")) qs.set("allowCrossSpace", "true");
    if (hasBoolFlag(ctx.parsed, "archived") || hasBoolFlag(ctx.parsed, "include-archived")) {
      qs.set("includeArchived", "true");
    }
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    const res = await client.requestJson<{
      memoryId: string;
      lineageId: string;
      revision: number;
      truthRecordId: string | null;
      truthVerified: boolean;
      outgoing: MemoryProvenanceEdge[];
      incoming: MemoryProvenanceEdge[];
      outgoingCount: number;
      incomingCount: number;
    }>("GET", `/api/lineage/memory/${encodeURIComponent(memoryId)}${suffix}`);

    const summary = formatKeyValues([
      ["Memory ID", res.memoryId],
      ["Lineage / Rev", `${res.lineageId} (rev ${res.revision})`],
      ["Truth Record", res.truthRecordId ?? "(none)"],
      ["Truth Verified", res.truthVerified ? "yes" : "no"],
      ["Outgoing / Incoming", `${res.outgoingCount} / ${res.incomingCount}`],
    ]);
    const rows: string[][] = [
      ...res.outgoing.map((e) => ["OUT", e.relation, String(e.andGroup), e.dstId, e.dstCompartmentId]),
      ...res.incoming.map((e) => ["IN", e.relation, String(e.andGroup), e.srcId, e.compartmentId]),
    ];
    return {
      data: res,
      text: rows.length > 0 ? `${summary}\n${formatTable(["DIR", "RELATION", "GROUP", "NEIGHBOR", "COMPARTMENT"], rows)}` : summary,
    };
  }

  // sub === "closure"
  const memoryId = rest[1];
  if (!memoryId) {
    throw new CliUsageError("Usage: silan memory closure <id> [--space <id>] [--cross-space] [--archived] [--json]");
  }
  const qs = new URLSearchParams();
  const spaceId = getStringFlag(ctx.parsed, "space");
  const botId = getStringFlag(ctx.parsed, "bot");
  const callerMode = getStringFlag(ctx.parsed, "caller-mode");
  if (spaceId) qs.set("spaceId", spaceId);
  if (botId) qs.set("botId", botId);
  if (callerMode) qs.set("callerMode", callerMode);
  if (hasBoolFlag(ctx.parsed, "cross-space")) qs.set("allowCrossSpace", "true");
  if (hasBoolFlag(ctx.parsed, "archived") || hasBoolFlag(ctx.parsed, "include-archived")) {
    qs.set("includeArchived", "true");
  }
  const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
  const res = await client.requestJson<{ closure: MemoryClosureResult }>(
    "GET",
    `/api/memory/${encodeURIComponent(memoryId)}/closure${suffix}`,
  );
  const cl = res.closure;
  return {
    data: res,
    text: formatKeyValues([
      ["Memory ID", cl.memoryId],
      ["Truth Record", cl.truthRecordId ?? "(none)"],
      ["Verified Truth", cl.verifiedTruth ? "yes" : "no"],
      ["Justified", cl.justified ? "yes" : "no"],
      ["Clean", cl.clean ? "yes" : "no"],
      ["Authorized", cl.authorized ? "yes" : "no"],
      ["Publishable", cl.publishable ? "yes" : "no"],
      ["Forbidden Ancestors", cl.forbiddenAncestorsDetected],
      ["Note", cl.note],
    ]),
  };
}
