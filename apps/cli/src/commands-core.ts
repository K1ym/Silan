import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createDaemon,
  isLoopbackHost,
  loadOrCreateLocalToken,
  type DaemonHandle,
} from "../../daemon/src/index.ts";
import type { OutputRedactor } from "../../../packages/secrets/src/index.ts";
import {
  CliUsageError,
  getMultiFlag,
  getStringFlag,
  hasBoolFlag,
  parseIntFlag,
  validateHttpUrl,
} from "./argv.ts";
import type { DaemonClient } from "./client.ts";
import type { Space } from "../../../packages/contracts/src/index.ts";
import { handleSpaceArchiveWake } from "./commands-bots.ts";
import { formatJson, formatKeyValues, formatTable, formatUsd } from "./format.ts";
import type {
  CliDeps,
  DaemonEvent,
  DaemonStatusSummary,
  GlobalCliOptions,
  ParsedArgv,
  PendingEffectSummary,
} from "./types.ts";

export interface CommandContext {
  parsed: ParsedArgv;
  globalOpts: GlobalCliOptions;
  deps: CliDeps;
  redactor: OutputRedactor;
  getClient: () => DaemonClient;
  emit: (text: string) => void;
}

export interface CommandOutput {
  data: unknown;
  text: string;
  alreadyEmitted?: boolean;
}

function waitForProcessSignals(signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = () => {
      process.off("SIGINT", done);
      process.off("SIGTERM", done);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    if (signal?.aborted) {
      resolve();
      return;
    }
    process.once("SIGINT", done);
    process.once("SIGTERM", done);
    signal?.addEventListener("abort", done, { once: true });
  });
}

export async function handleDaemonCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0];
  if (sub !== "start") {
    throw new CliUsageError(
      "Usage: silan daemon start --data-dir <dir> [--port <p>] [--host <h>] [--web-dist <dir>] [--public-origin <url>] [--allowed-origin <url>...] [--trusted-proxy <ip>...] [--json]",
    );
  }
  const dataDir = ctx.globalOpts.dataDir;
  if (!dataDir) {
    throw new CliUsageError("MissingDataDir: silan daemon start requires --data-dir <dir> (or SILAN_DATA_DIR)");
  }
  const port = parseIntFlag(ctx.parsed, "port", 4731);
  if (port !== undefined && port > 65535) {
    throw new CliUsageError("InvalidPort: --port must be between 0 and 65535");
  }
  const host = getStringFlag(ctx.parsed, "host") ?? "127.0.0.1";
  const allowNonLoopback = hasBoolFlag(ctx.parsed, "allow-non-loopback");
  const env = ctx.deps.env ?? process.env;
  const defaultProvider = (getStringFlag(ctx.parsed, "default-provider") ?? env.SILAN_DEFAULT_PROVIDER)?.trim() || undefined;
  const defaultModelId = (getStringFlag(ctx.parsed, "default-model") ?? env.SILAN_DEFAULT_MODEL)?.trim() || undefined;
  if (Boolean(defaultProvider) !== Boolean(defaultModelId)) {
    throw new CliUsageError(
      "IncompleteDefaultModel: provide both --default-provider (SILAN_DEFAULT_PROVIDER) and --default-model (SILAN_DEFAULT_MODEL)",
    );
  }
  const rawWebDist = (getStringFlag(ctx.parsed, "web-dist") ?? env.SILAN_WEB_DIST)?.trim() || undefined;
  const webDistDir = rawWebDist ? path.resolve(rawWebDist) : undefined;
  const rawPublicOrigin = (getStringFlag(ctx.parsed, "public-origin") ?? env.SILAN_PUBLIC_ORIGIN)?.trim() || undefined;
  const publicOrigin = rawPublicOrigin ? new URL(validateHttpUrl(rawPublicOrigin)).origin : undefined;
  const allowedOrigins = getMultiFlag(ctx.parsed, "allowed-origin")
    .map((u) => u.trim())
    .filter((u) => u.length > 0)
    .map((u) => new URL(validateHttpUrl(u)).origin);
  const rawTrustedProxies = getMultiFlag(ctx.parsed, "trusted-proxy")
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
  const trustedProxies: boolean | string[] | undefined =
    rawTrustedProxies.length === 0
      ? undefined
      : rawTrustedProxies.length === 1 && (rawTrustedProxies[0] === "true" || rawTrustedProxies[0] === "loopback")
        ? true
        : rawTrustedProxies;

  const resolvedDataDir = path.resolve(dataDir);
  let explicitNonLoopbackToken: string | undefined;
  if (!isLoopbackHost(host) && allowNonLoopback) {
    const secretsDir = path.join(resolvedDataDir, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
    explicitNonLoopbackToken = loadOrCreateLocalToken(secretsDir);
    ctx.redactor.register("DAEMON_TOKEN", explicitNonLoopbackToken);
  }
  const startFn = ctx.deps.createDaemonImpl ?? createDaemon;

  const handle: DaemonHandle = await startFn({
    dataDir: resolvedDataDir,
    host,
    port,
    allowNonLoopback,
    ...(explicitNonLoopbackToken ? { authToken: explicitNonLoopbackToken } : {}),
    ...(defaultProvider && defaultModelId
      ? { defaultModel: { provider: defaultProvider, modelId: defaultModelId } }
      : {}),
    ...(webDistDir ? { webDistDir } : {}),
    ...(publicOrigin ? { publicOrigin } : {}),
    ...(allowedOrigins.length > 0 ? { allowedOrigins } : {}),
    ...(trustedProxies !== undefined ? { trustedProxies } : {}),
  });

  // Security invariant: NEVER print plaintext handle.authToken to stdout/stderr/logs!
  if (handle.authToken) {
    ctx.redactor.register("DAEMON_TOKEN", handle.authToken);
  }
  const tokenFile = handle.authToken !== null ? path.join(resolvedDataDir, "secrets", "daemon.token") : null;
  const info = {
    status: "running",
    host: handle.host,
    port: handle.port,
    url: handle.url,
    wsUrl: handle.wsUrl,
    dataDir: resolvedDataDir,
    tokenFile,
    defaultModel: defaultProvider && defaultModelId ? `${defaultProvider}/${defaultModelId}` : null,
    ...(webDistDir ? { webDistDir } : {}),
    ...(publicOrigin ? { publicOrigin } : {}),
    chainValid: handle.startupReport.chainValid,
    chainCount: handle.startupReport.chainCount,
    unlockedKekCount: handle.startupReport.unlockedKekIds.length,
    reconciledCount: handle.startupReport.reconciledEffects.length,
  };

  const rendered = ctx.globalOpts.json
    ? formatJson(info)
    : formatKeyValues([
        ["Status", "running (single-authority daemon)"],
        ["HTTP URL", info.url],
        ["WS URL", info.wsUrl],
        ["Data Dir", info.dataDir],
        ["Token File", info.tokenFile ?? "(custom authenticator; 0600 file unused)"],
        ["Default Model", info.defaultModel ?? "(not set)"],
        ["Ring-0 Chain", `valid=${info.chainValid} records=${info.chainCount}`],
        ["Unlocked KEKs", info.unlockedKekCount],
        ["Reconciled", info.reconciledCount],
      ]);

  ctx.emit(rendered);

  try {
    if (ctx.deps.waitForShutdown) {
      await ctx.deps.waitForShutdown(handle);
    } else {
      await waitForProcessSignals(ctx.deps.signal);
    }
  } finally {
    await handle.close();
  }

  return { data: info, text: rendered, alreadyEmitted: true };
}

export async function handleSpaceCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0];
  const client = ctx.getClient();

  if (sub === "list" || sub === "ls") {
    const qs = hasBoolFlag(ctx.parsed, "archived") || hasBoolFlag(ctx.parsed, "include-archived") ? "?includeArchived=true" : "";
    const res = await client.requestJson<{ spaces: Space[] }>("GET", `/api/spaces${qs}`);
    const rows = res.spaces.map((s) => [
      s.id,
      s.name,
      `${s.status}/${s.lifecycleState}`,
      s.compartmentId,
      s.mountedFolders.length > 0 ? s.mountedFolders.join(", ") : "-",
    ]);
    return {
      data: res,
      text: formatTable(["ID", "NAME", "STATUS", "COMPARTMENT", "MOUNTS"], rows),
    };
  }

  if (sub === "create") {
    const name = rest[1] ?? getStringFlag(ctx.parsed, "name");
    if (!name) {
      throw new CliUsageError("Usage: silan space create <name> [--id <id>] [--mount <dir>...] [--description <text>]");
    }
    const mounts = getMultiFlag(ctx.parsed, "mount").map((m) => path.resolve(m));
    const tags = getMultiFlag(ctx.parsed, "tag");
    const id = getStringFlag(ctx.parsed, "id");
    const description = getStringFlag(ctx.parsed, "description");
    const compartmentId = getStringFlag(ctx.parsed, "compartment");
    const isCodeSpace = hasBoolFlag(ctx.parsed, "code");

    const body: Record<string, unknown> = {
      name,
      mountedFolders: mounts,
      isCodeSpace,
      tags,
    };
    if (id) body.id = id;
    if (description) body.description = description;
    if (compartmentId) body.compartmentId = compartmentId;

    const res = await client.createSpace(body);
    const s = res.space;
    return {
      data: res,
      text: formatKeyValues([
        ["Space ID", s.id],
        ["Name", s.name],
        ["Status", s.status],
        ["Compartment", s.compartmentId],
        ["Mounts", s.mountedFolders.length > 0 ? s.mountedFolders.join(", ") : "(none)"],
      ]),
    };
  }

  if (sub === "show" || sub === "get") {
    const id = rest[1];
    if (!id) throw new CliUsageError("Usage: silan space show <spaceId>");
    const res = await client.getSpace(id);
    const s = res.space;
    return {
      data: res,
      text: formatKeyValues([
        ["Space ID", s.id],
        ["Name", s.name],
        ["Status", s.status],
        ["Compartment", s.compartmentId],
        ["Mounts", s.mountedFolders.length > 0 ? s.mountedFolders.join(", ") : "(none)"],
      ]),
    };
  }

  if (sub === "mount") {
    const spaceId = rest[1] ?? getStringFlag(ctx.parsed, "space");
    const dir = rest[2] ?? getStringFlag(ctx.parsed, "mount");
    if (!spaceId || !dir) {
      throw new CliUsageError("Usage: silan space mount <spaceId> <dir>");
    }
    const resolvedDir = path.resolve(dir);
    const current = await client.getSpace(spaceId);
    const nextMounts = Array.from(new Set([...current.space.mountedFolders, resolvedDir]));
    const updated = await client.updateSpace(spaceId, { mountedFolders: nextMounts });
    return {
      data: updated,
      text: formatKeyValues([
        ["Space ID", updated.space.id],
        ["Mounted Folders", updated.space.mountedFolders.join(", ")],
      ]),
    };
  }

  if (sub === "archive" || sub === "wake") {
    return handleSpaceArchiveWake(ctx, sub, rest[1]);
  }

  throw new CliUsageError("Usage: silan space <list|create|show|mount|archive|wake> ...");
}

function readPendingEffectsFromKernelDb(dataDir: string): PendingEffectSummary[] {
  const dbPath = path.join(path.resolve(dataDir), "kernel.sqlite");
  if (!fs.existsSync(dbPath)) return [];
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT effect_id, state, effective_class, sink_id, target_path, authorize_epoch
         FROM effects
         WHERE state IN ('Prepared', 'Authorized', 'OutcomeUnknown')
         ORDER BY rowid ASC`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      effectId: String(r.effect_id),
      state: String(r.state),
      effectiveClass: r.effective_class ? String(r.effective_class) : null,
      sinkId: r.sink_id ? String(r.sink_id) : null,
      targetPath: r.target_path ? String(r.target_path) : null,
      authorizeEpoch: typeof r.authorize_epoch === "number" ? r.authorize_epoch : null,
    }));
  } finally {
    db.close();
  }
}

async function discoverPendingEffects(
  client: DaemonClient,
  dataDir?: string,
): Promise<{ pendingEffects: PendingEffectSummary[]; latestCursor: number }> {
  const byId = new Map<string, PendingEffectSummary>();
  let latestCursor = 0;
  let afterCursor = 0;
  const candidateIds = new Set<string>();

  for (let page = 0; page < 10; page++) {
    const batch = await client.getEvents(afterCursor, 500);
    latestCursor = Math.max(latestCursor, batch.cursor);
    for (const ev of batch.events) {
      if (ev.entityId && ev.type.startsWith("effect.")) {
        candidateIds.add(ev.entityId);
      }
    }
    if (!batch.hasMore || batch.events.length === 0) break;
    afterCursor = batch.cursor;
  }

  for (const effId of candidateIds) {
    try {
      const { effect } = await client.getEffect(effId);
      const st = String(effect.state ?? "");
      if (st === "Prepared" || st === "Authorized" || st === "OutcomeUnknown") {
        byId.set(effId, {
          effectId: effId,
          state: st,
          effectiveClass: effect.effective_class ? String(effect.effective_class) : null,
          sinkId: effect.sink_id ? String(effect.sink_id) : null,
          targetPath: effect.target_path ? String(effect.target_path) : null,
          authorizeEpoch: typeof effect.authorize_epoch === "number" ? effect.authorize_epoch : null,
        });
      }
    } catch {
      // Ignore inaccessible/missing effect entries
    }
  }

  if (dataDir) {
    try {
      for (const eff of readPendingEffectsFromKernelDb(dataDir)) {
        if (!byId.has(eff.effectId)) byId.set(eff.effectId, eff);
      }
    } catch {
      // Fall back to HTTP-discovered effects when kernel.sqlite is remote/absent
    }
  }

  return { pendingEffects: Array.from(byId.values()), latestCursor };
}

export async function handleStatusCommand(ctx: CommandContext): Promise<CommandOutput> {
  const client = ctx.getClient();
  const spaceId = getStringFlag(ctx.parsed, "space");
  const effectiveDataDir = ctx.globalOpts.dataDir ?? ctx.deps.daemon?.kernel.dir;

  const [health, spaces, spend, effectsInfo] = await Promise.all([
    client.getHealth(),
    spaceId ? client.getSpace(spaceId).then((r) => [r.space]) : client.listSpaces().then((r) => r.spaces),
    client.getSpend({ spaceId }),
    discoverPendingEffects(client, effectiveDataDir),
  ]);

  const activeSpaceCount = spaces.filter((s) => s.status === "active").length;
  const summary: DaemonStatusSummary = {
    health,
    spaces,
    activeSpaceCount,
    pendingEffects: effectsInfo.pendingEffects,
    spend,
    latestCursor: effectsInfo.latestCursor,
  };

  const parts: string[] = [
    formatKeyValues([
      ["Health", `${health.status} (ok=${health.ok}, chainValid=${health.chainValid}, v=${health.version})`],
      ["Spaces", `${activeSpaceCount} active / ${spaces.length} total`],
      ["Pending Effects", summary.pendingEffects.length],
      ["Event Cursor", summary.latestCursor],
      [
        "Today Spend",
        `${formatUsd(spend.dailySpentUsd)} / ${formatUsd(spend.budget.dailyLimitUsd)} (remaining ${formatUsd(spend.remainingDailyUsd)}, day ${spend.utcDay})`,
      ],
    ]),
  ];

  if (spaces.length > 0) {
    parts.push(
      "Spaces:\n" +
        formatTable(
          ["ID", "NAME", "STATUS", "COMPARTMENT", "MOUNTS"],
          spaces.map((s) => [s.id, s.name, s.status, s.compartmentId, s.mountedFolders.length]),
        ),
    );
  }
  if (summary.pendingEffects.length > 0) {
    parts.push(
      "Pending Effects:\n" +
        formatTable(
          ["EFFECT_ID", "STATE", "CLASS", "SINK", "TARGET"],
          summary.pendingEffects.map((e) => [e.effectId, e.state, e.effectiveClass, e.sinkId, e.targetPath]),
        ),
    );
  }

  return { data: summary, text: parts.join("\n") };
}

export async function handleMandateCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0];
  const client = ctx.getClient();

  if (sub === "list" || sub === "ls") {
    const spaceId = getStringFlag(ctx.parsed, "space");
    const res = await client.listMandates(spaceId);
    return {
      data: res,
      text: formatTable(
        ["ID", "SPACE", "STATUS", "EPOCH", "TITLE"],
        res.mandates.map((m) => [m.id, m.spaceId, m.status, m.authorityEpoch, m.title]),
      ),
    };
  }

  if (sub === "create") {
    const spaceId = getStringFlag(ctx.parsed, "space");
    const title = getStringFlag(ctx.parsed, "title") ?? rest[1];
    const statement = getStringFlag(ctx.parsed, "statement") ?? rest[2];
    if (!spaceId || !title || !statement) {
      throw new CliUsageError(
        "Usage: silan mandate create --space <spaceId> --title <title> --statement <text> [--constraint <c>...]",
      );
    }
    const body: Record<string, unknown> = {
      spaceId,
      title,
      statement,
      constraints: getMultiFlag(ctx.parsed, "constraint"),
    };
    const id = getStringFlag(ctx.parsed, "id");
    const deliberationId = getStringFlag(ctx.parsed, "deliberation");
    if (id) body.id = id;
    if (deliberationId) body.deliberationId = deliberationId;

    const res = await client.createMandate(body);
    return {
      data: res,
      text: formatKeyValues([
        ["Mandate ID", res.mandate.id],
        ["Space ID", res.mandate.spaceId],
        ["Status", res.mandate.status],
        ["Epoch", res.mandate.authorityEpoch],
        ["Title", res.mandate.title],
      ]),
    };
  }

  if (sub === "flip") {
    const id = rest[1];
    const reason = getStringFlag(ctx.parsed, "reason") ?? rest[2];
    const replacementStatement = getStringFlag(ctx.parsed, "statement");
    if (!id || !reason) {
      throw new CliUsageError("Usage: silan mandate flip <mandateId> --reason <reason> [--statement <replacement>]");
    }
    const res = await client.flipMandate(id, {
      reason,
      ...(replacementStatement ? { replacementStatement } : {}),
    });
    return {
      data: res,
      text: formatKeyValues([
        ["Mandate ID", res.mandate.id],
        ["Status", res.mandate.status],
        ["Authority Epoch", `${res.previousEpoch} -> ${res.authorityEpoch}`],
        ["Reason", res.mandate.flippedReason ?? reason],
      ]),
    };
  }

  throw new CliUsageError("Usage: silan mandate <list|create|flip> ...");
}

export async function handleApproveOrCancel(
  ctx: CommandContext,
  action: "approve" | "cancel" | "effect",
  rest: readonly string[],
): Promise<CommandOutput> {
  const effectId = rest[0];
  if (!effectId) {
    throw new CliUsageError(`Usage: silan ${action} <effectId>`);
  }
  const client = ctx.getClient();

  if (action === "approve") {
    const res = await client.authorizeEffect(effectId);
    return {
      data: res,
      text: formatKeyValues([
        ["Effect ID", effectId],
        ["State", res.effect.state],
        ["Authority Epoch", res.effect.authorize_epoch],
      ]),
    };
  }

  if (action === "cancel") {
    const res = await client.cancelEffect(effectId);
    return {
      data: res,
      text: formatKeyValues([
        ["Effect ID", effectId],
        ["State", res.state],
        ["Released", res.released],
      ]),
    };
  }

  const res = await client.getEffect(effectId);
  return {
    data: res,
    text: formatKeyValues([
      ["Effect ID", res.effect.effect_id],
      ["State", res.effect.state],
      ["Class", res.effect.effective_class],
      ["Sink", res.effect.sink_id],
      ["Target", res.effect.target_path],
      ["Outcome", res.effect.outcome_detail],
    ]),
  };
}

export async function handleEventsCommand(ctx: CommandContext): Promise<CommandOutput> {
  const client = ctx.getClient();
  const afterCursor = parseIntFlag(ctx.parsed, "after", 0) ?? 0;
  const limit = parseIntFlag(ctx.parsed, "limit", 100) ?? 100;
  const watch = hasBoolFlag(ctx.parsed, "watch") || hasBoolFlag(ctx.parsed, "ws");

  if (watch) {
    const maxEvents = parseIntFlag(ctx.parsed, "count");
    const timeoutMs = parseIntFlag(ctx.parsed, "timeout-ms", 5_000) ?? 5_000;
    const result = await client.streamEventsViaWs({
      afterCursor,
      maxEvents,
      stopOnSynced: maxEvents === undefined,
      timeoutMs,
      signal: ctx.deps.signal,
    });
    return {
      data: result,
      text: formatEventsTable(result.events, result.cursor),
    };
  }

  const batch = await client.getEvents(afterCursor, limit);
  return {
    data: batch,
    text: formatEventsTable(batch.events, batch.cursor),
  };
}

function formatEventsTable(events: readonly DaemonEvent[], cursor: number): string {
  const table = formatTable(
    ["CURSOR", "TYPE", "SPACE", "ENTITY", "EPOCH"],
    events.map((e) => [e.cursor, e.type, e.spaceId, e.entityId, e.authorityEpoch]),
  );
  return `${table}Latest cursor: ${cursor}\n`;
}
