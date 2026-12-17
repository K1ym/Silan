import type { OutputRedactor } from "../../../packages/secrets/src/index.ts";
import { CliUsageError, getStringFlag, hasBoolFlag } from "./argv.ts";
import { readLocalRegularFileUtf8, readSecretValueSafely, readStdinText } from "./client.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { handleFileCommand, resolveTargetSpace } from "./commands-file.ts";
import { formatKeyValues, formatTable, formatUsd } from "./format.ts";

export { handleFileCommand, resolveTargetSpace };

export async function handleSecretCommand(
  ctx: CommandContext,
  rest: readonly string[],
  redactor: OutputRedactor,
): Promise<CommandOutput> {
  const sub = rest[0];
  const client = ctx.getClient();

  if (sub === "list" || sub === "ls") {
    const spaceId = getStringFlag(ctx.parsed, "space");
    const includeGlobal = hasBoolFlag(ctx.parsed, "include-global");
    const includeRevoked = hasBoolFlag(ctx.parsed, "include-revoked");
    const res = await client.listSecrets({ spaceId, includeGlobal, includeRevoked });
    return {
      data: res,
      text: formatTable(
        ["ID", "NAME", "SPACE", "KIND", "VER", "REVOKED"],
        res.secrets.map((s) => [s.id, s.name, s.spaceId ?? "(global)", s.kind, s.version, s.revoked ? "yes" : "no"]),
      ),
    };
  }

  if (sub === "set") {
    if (ctx.parsed.flags.has("text")) {
      throw new CliUsageError("PlaintextArgvRejected: refusing secret text in CLI argv; use stdin or hidden prompt", 2);
    }
    const name = rest[1];
    if (!name) {
      throw new CliUsageError("Usage: silan secret set <name> [--space <id>] [--kind <kind>] [--stdin | --external-ref <ref>]");
    }
    if (rest.length > 2) {
      throw new CliUsageError(
        "PlaintextArgvRejected: refusing positional secret value in CLI argv; pipe via stdin or use interactive prompt",
        2,
      );
    }

    const spaceId = getStringFlag(ctx.parsed, "space") ?? null;
    const kind = getStringFlag(ctx.parsed, "kind") ?? "generic";
    const externalRef = getStringFlag(ctx.parsed, "external-ref");
    const forceStdin = hasBoolFlag(ctx.parsed, "stdin");

    const body: Record<string, unknown> = { name, spaceId, kind };
    if (externalRef) {
      body.externalRef = externalRef;
    } else {
      const secretValue = await readSecretValueSafely(`Enter secret value for ${name}: `, ctx.deps, { forceStdin });
      if (!secretValue) {
        throw new CliUsageError("EmptySecretRejected: secret value must not be empty");
      }
      redactor.register(name, secretValue);
      body.value = secretValue;
    }

    const res = await client.storeSecret(body);
    const s = res.secret;
    return {
      data: res,
      text: formatKeyValues([
        ["Secret ID", s.id],
        ["Name", s.name],
        ["Space", s.spaceId ?? "(global)"],
        ["Kind", s.kind],
        ["Version", s.version],
        ["Revoked", s.revoked],
      ]),
    };
  }

  if (sub === "revoke") {
    const secretId = rest[1];
    if (!secretId) {
      throw new CliUsageError("Usage: silan secret revoke <secretId> [--space <callerSpaceId>]");
    }
    const callerSpaceId = getStringFlag(ctx.parsed, "space");
    const res = await client.revokeSecret(secretId, callerSpaceId);
    return {
      data: res,
      text: formatKeyValues([
        ["Secret ID", res.secret.id],
        ["Name", res.secret.name],
        ["Revoked", res.secret.revoked],
      ]),
    };
  }

  if (sub === "scan") {
    if (ctx.parsed.flags.has("text") || rest.length > 1) {
      throw new CliUsageError(
        "PlaintextArgvRejected: refusing raw scan text in CLI argv; pipe via stdin or use --file <path>",
        2,
      );
    }
    const spaceId = getStringFlag(ctx.parsed, "space") ?? null;
    const filePath = getStringFlag(ctx.parsed, "file");
    const textToScan = filePath ? readLocalRegularFileUtf8(filePath) : await readStdinText(ctx.deps);
    const res = await client.scanSecrets({ text: textToScan, spaceId });
    if (res.clean) {
      return { data: res, text: "Scan clean: 0 secret findings.\n" };
    }
    return {
      data: res,
      text:
        `Scan blocked: ${res.findings.length} potential secret(s) detected (plaintext redacted).\n` +
        formatTable(
          ["KIND", "SPAN", "PREVIEW", "SECRET_NAME"],
          res.findings.map((f) => [f.kind, `${f.start}..${f.end}`, f.maskedPreview, f.secretName ?? "-"]),
        ),
    };
  }

  throw new CliUsageError("Usage: silan secret <list|set|revoke|scan> ...");
}

export async function handleForgetCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const compartmentId = rest[0];
  if (!compartmentId) {
    throw new CliUsageError("Usage: silan forget <compartmentId>");
  }
  const res = await ctx.getClient().shredCompartment(compartmentId);
  return {
    data: res,
    text: formatKeyValues([
      ["Compartment", res.compartmentId],
      ["Shredded Records", res.shreddedRecordIds.length],
      ["Pending Hold Records", res.pendingHoldRecordIds.length],
      ["KEK Destroyed", res.kekDestroyed],
      ["Purged Memories", res.purgedMemoryEntries ?? 0],
      ["Purged Synthesis", res.purgedSynthesisRows ?? 0],
      ["Purged Tensions", res.purgedTensionCards ?? 0],
      ["Purged Daemon Events", res.purgedDaemonEvents ?? 0],
    ]),
  };
}

export async function handleSpendCommand(ctx: CommandContext): Promise<CommandOutput> {
  const spaceId = getStringFlag(ctx.parsed, "space");
  const day = getStringFlag(ctx.parsed, "day");
  const res = await ctx.getClient().getSpend({ spaceId, day });

  const header = formatKeyValues([
    ["UTC Day", res.utcDay],
    ["Daily Spent", formatUsd(res.dailySpentUsd)],
    ["Daily Limit", formatUsd(res.budget.dailyLimitUsd)],
    ["Daily Remaining", formatUsd(res.remainingDailyUsd)],
    ["Per-Task Limit", formatUsd(res.budget.perTaskLimitUsd)],
    ["Total (Filtered)", formatUsd(res.totalSpentUsd)],
    ["Records", res.records.length],
  ]);

  if (res.records.length === 0) {
    return { data: res, text: header };
  }

  const table = formatTable(
    ["ID", "SPACE", "MODEL", "IN/OUT", "CACHE%", "USD"],
    res.records.map((r) => [
      r.id,
      r.spaceId ?? "(global)",
      `${r.provider}/${r.model}`,
      `${r.inputTokens}/${r.outputTokens}`,
      `${Math.round(r.cachedRatio * 100)}%`,
      formatUsd(r.costUsd),
    ]),
  );
  return { data: res, text: `${header}\n${table}` };
}
