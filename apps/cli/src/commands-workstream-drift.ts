import {
  ContractDriftAlertSchema,
  type ContractDiffstat,
  type ContractDriftAlert,
  type DaemonEvent,
  type ScanContractsResult,
  type WorkstreamBinding,
} from "../../../packages/contracts/src/index.ts";
import { CliUsageError, getStringFlag, hasBoolFlag, parseIntFlag } from "./argv.ts";
import type { DaemonClient } from "./client.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import type { BriefChangePointer } from "./commands-relay.ts";
import { formatKeyValues, formatTable } from "./format.ts";

function formatSignedDelta(delta: number): string {
  return delta >= 0 ? `+${delta}` : `${delta}`;
}

export function formatContractDiffstatSummary(d: ContractDiffstat): string {
  switch (d.kind) {
    case "exact":
      return `+${d.addedLines}/-${d.removedLines} (net ${formatSignedDelta(d.netLineDelta ?? 0)})`;
    case "created":
      return `created (+${d.addedLines ?? 0} lines)`;
    case "deleted":
      return `deleted (-${d.removedLines ?? 0} lines)`;
    case "net_delta_only":
      return `net ${d.netLineDelta !== null ? formatSignedDelta(d.netLineDelta) : "?"} lines (diffstat unavailable)`;
  }
}

export function formatContractDriftAlertLine(alert: ContractDriftAlert): string {
  const affected = alert.affectedWorkstreamIds.length > 0 ? alert.affectedWorkstreamIds.join(",") : "none";
  const hint = alert.verifyHint ? ` | verifyHint=${alert.verifyHint}` : "";
  return `CONTRACT CHANGED (${alert.relPath}): ${formatContractDiffstatSummary(alert.diffstat)} | affected=${affected}${hint}`;
}

export function summarizeContractChangedEvent(ev: DaemonEvent): BriefChangePointer | null {
  const parsed = ContractDriftAlertSchema.safeParse(ev.payload);
  if (parsed.success) {
    const a = parsed.data;
    const firstTarget = a.affectedWorkstreamIds[0];
    const pullHint = firstTarget
      ? `silan workstream ack ${firstTarget} --space ${a.spaceId} --generation ${a.generation} --cursor ${a.eventCursor}`
      : `silan workstream drift --space ${a.spaceId}`;
    return {
      cursor: ev.cursor,
      type: ev.type,
      kind: "contract",
      id: `${a.mountId}:${a.relPath}`,
      summary: `${a.relPath} (${formatContractDiffstatSummary(a.diffstat)})`,
      authorityEpoch: ev.authorityEpoch,
      pullHint,
    };
  }
  const relPath = typeof ev.payload?.relPath === "string" ? ev.payload.relPath : ev.entityId ?? "";
  if (!relPath) return null;
  return {
    cursor: ev.cursor,
    type: ev.type,
    kind: "contract",
    id: ev.entityId ?? relPath,
    summary: `Contract changed: ${relPath}`,
    authorityEpoch: ev.authorityEpoch,
    pullHint: `silan workstream drift --space ${ev.spaceId ?? "<spaceId>"}`,
  };
}

export async function handleWorkstreamDriftSubcommand(
  ctx: CommandContext,
  spaceId: string,
  sub: "scan" | "drift" | "ack",
  rest: readonly string[],
): Promise<CommandOutput> {
  const client = ctx.getClient();

  if (sub === "scan") {
    const body: Record<string, unknown> = {
      seedBaseline: hasBoolFlag(ctx.parsed, "seed-baseline"),
    };
    const verifyHint = getStringFlag(ctx.parsed, "verify-hint");
    const sourceWorkstreamId = getStringFlag(ctx.parsed, "source-workstream");
    const maxDepth = parseIntFlag(ctx.parsed, "max-depth");
    const maxEntries = parseIntFlag(ctx.parsed, "max-entries");
    const maxTotalBytes = parseIntFlag(ctx.parsed, "max-total-bytes");
    const maxDurationMs = parseIntFlag(ctx.parsed, "max-duration-ms");
    if (verifyHint) body.verifyHint = verifyHint;
    if (sourceWorkstreamId) body.sourceWorkstreamId = sourceWorkstreamId;
    if (maxDepth !== undefined) body.maxDepth = maxDepth;
    if (maxEntries !== undefined) body.maxEntries = maxEntries;
    if (maxTotalBytes !== undefined) body.maxTotalBytes = maxTotalBytes;
    if (maxDurationMs !== undefined) body.maxDurationMs = maxDurationMs;

    const res = await client.requestJson<ScanContractsResult>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/workstreams/scan-contracts`,
      body,
    );
    return {
      data: res,
      text: formatKeyValues([
        ["Space ID", res.spaceId],
        ["Scanned Files", res.scannedFiles],
        ["Matched Contracts", res.matchedContracts],
        ["Seeded Baselines", res.seededCount],
        ["Drift Events", res.driftEvents.length],
        ["Partial Scan", res.partialScan ? `yes (${res.partialReason ?? "limit"})` : "no"],
        ["Skipped", res.skippedCount],
        ["Duration (ms)", res.durationMs],
      ]),
    };
  }

  if (sub === "drift") {
    const workstreamId = getStringFlag(ctx.parsed, "workstream") ?? rest[1];
    const qs = workstreamId ? `?workstreamId=${encodeURIComponent(workstreamId)}` : "";
    const res = await client.requestJson<{
      spaceId: string;
      workstreamId: string | null;
      alerts: ContractDriftAlert[];
    }>("GET", `/api/spaces/${encodeURIComponent(spaceId)}/workstreams/drift${qs}`);
    return {
      data: res,
      text:
        res.alerts.length === 0
          ? `No unacked contract drift for space ${res.spaceId}${res.workstreamId ? ` (workstream ${res.workstreamId})` : ""}.\n`
          : formatTable(
              ["CURSOR", "PATH", "DIFFSTAT", "GEN", "AFFECTED", "VERIFY_HINT"],
              res.alerts.map((a) => [
                String(a.eventCursor),
                a.relPath,
                formatContractDiffstatSummary(a.diffstat),
                String(a.generation),
                a.affectedWorkstreamIds.join(",") || "-",
                a.verifyHint ?? "-",
              ]),
            ),
    };
  }

  const bindingId = rest[1] ?? getStringFlag(ctx.parsed, "workstream");
  const generation = parseIntFlag(ctx.parsed, "generation");
  const cursor = parseIntFlag(ctx.parsed, "cursor");
  if (!bindingId || generation === undefined || cursor === undefined) {
    throw new CliUsageError(
      "Usage: silan workstream ack <bindingId> --space <id> --generation <n> --cursor <c> [--json]",
    );
  }
  const res = await client.requestJson<{ workstream: WorkstreamBinding; ackedCursor: number }>(
    "POST",
    `/api/spaces/${encodeURIComponent(spaceId)}/workstreams/${encodeURIComponent(bindingId)}/ack`,
    { generation, cursor },
  );
  return {
    data: res,
    text: formatKeyValues([
      ["Workstream ID", res.workstream.id],
      ["Space ID", res.workstream.spaceId],
      ["Generation", res.workstream.generation],
      ["Acked Cursor", res.ackedCursor],
    ]),
  };
}

export async function runBriefContractScan(
  client: DaemonClient,
  spaceId: string,
  verifyHint?: string,
): Promise<ScanContractsResult> {
  const body: Record<string, unknown> = {};
  if (verifyHint) body.verifyHint = verifyHint;
  return client.requestJson<ScanContractsResult>(
    "POST",
    `/api/spaces/${encodeURIComponent(spaceId)}/workstreams/scan-contracts`,
    body,
  );
}

export async function collectBriefContractDrift(params: {
  client: DaemonClient;
  spaceId: string;
  workstreamId?: string;
  allSpaceEvents: readonly DaemonEvent[];
}): Promise<{
  alerts: ContractDriftAlert[];
  alertLines: string[];
  changePointers: BriefChangePointer[];
  ackPullHints: string[];
  seenDriftCursors: Set<number>;
}> {
  const qs = params.workstreamId ? `?workstreamId=${encodeURIComponent(params.workstreamId)}` : "";
  const driftRes = await params.client.requestJson<{
    spaceId: string;
    workstreamId: string | null;
    alerts: ContractDriftAlert[];
  }>("GET", `/api/spaces/${encodeURIComponent(params.spaceId)}/workstreams/drift${qs}`);

  const alerts = driftRes.alerts;
  if (alerts.length === 0) {
    return {
      alerts: [],
      alertLines: [],
      changePointers: [],
      ackPullHints: [],
      seenDriftCursors: new Set(),
    };
  }

  const wsRes = await params.client.requestJson<{ workstreams: WorkstreamBinding[] }>(
    "GET",
    `/api/spaces/${encodeURIComponent(params.spaceId)}/workstreams`,
  );
  const bindingMap = new Map<string, WorkstreamBinding>(wsRes.workstreams.map((w) => [w.id, w]));
  const eventEpochByCursor = new Map<number, number>(params.allSpaceEvents.map((e) => [e.cursor, e.authorityEpoch]));

  const alertLines: string[] = [];
  const changePointers: BriefChangePointer[] = [];
  const seenDriftCursors = new Set<number>();
  const maxCursorByBinding = new Map<string, number>();

  for (const alert of alerts) {
    seenDriftCursors.add(alert.eventCursor);
    alertLines.push(formatContractDriftAlertLine(alert));

    const targetIds = params.workstreamId ? [params.workstreamId] : alert.affectedWorkstreamIds;
    for (const wsId of targetIds) {
      const b = bindingMap.get(wsId);
      if (b && alert.eventCursor > b.ackCursor) {
        const prevMax = maxCursorByBinding.get(wsId) ?? 0;
        if (alert.eventCursor > prevMax) maxCursorByBinding.set(wsId, alert.eventCursor);
      }
    }

    const primaryBindingId = params.workstreamId ?? alert.affectedWorkstreamIds[0];
    const primaryGen = (primaryBindingId ? bindingMap.get(primaryBindingId)?.generation : undefined) ?? alert.generation;
    const pullHint = primaryBindingId
      ? `silan workstream ack ${primaryBindingId} --space ${params.spaceId} --generation ${primaryGen} --cursor ${alert.eventCursor}`
      : `silan workstream drift --space ${params.spaceId}`;

    changePointers.push({
      cursor: alert.eventCursor,
      type: "contract.changed",
      kind: "contract",
      id: `${alert.mountId}:${alert.relPath}`,
      summary: `${alert.relPath} (${formatContractDiffstatSummary(alert.diffstat)})`,
      authorityEpoch: eventEpochByCursor.get(alert.eventCursor) ?? 1,
      pullHint,
    });
  }

  const ackPullHints: string[] = [];
  for (const [wsId, maxCursor] of maxCursorByBinding.entries()) {
    const b = bindingMap.get(wsId);
    if (!b) continue;
    ackPullHints.push(
      `silan workstream ack ${wsId} --space ${params.spaceId} --generation ${b.generation} --cursor ${maxCursor}`,
    );
  }

  return { alerts, alertLines, changePointers, ackPullHints, seenDriftCursors };
}
