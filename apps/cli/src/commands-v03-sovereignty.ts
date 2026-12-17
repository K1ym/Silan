import path from "node:path";
import type {
  BackupCreateResult,
  BackupRestoreResult,
  ClippedSourceRecord,
  ImeDeviceSession,
  ImePairingGrantResponse,
  ModelProbeOverview,
  OpenExportSummary,
} from "../../../packages/contracts/src/index.ts";
import {
  CliUsageError,
  getMultiFlag,
  getStringFlag,
  hasBoolFlag,
  parseIntFlag,
} from "./argv.ts";
import { readSecretValueSafely } from "./client.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { resolveTargetSpace } from "./commands-sec-fs.ts";
import { formatKeyValues, formatTable, formatUsd } from "./format.ts";

async function resolveBackupPassphraseSafely(ctx: CommandContext, prompt: string): Promise<string> {
  const env = ctx.deps.env ?? process.env;
  const forceStdin = hasBoolFlag(ctx.parsed, "stdin");
  let passphrase: string;
  if (!forceStdin && env.SILAN_BACKUP_PASSPHRASE && env.SILAN_BACKUP_PASSPHRASE.length > 0) {
    passphrase = env.SILAN_BACKUP_PASSPHRASE;
  } else {
    passphrase = await readSecretValueSafely(prompt, ctx.deps, { forceStdin });
  }
  if (!passphrase || passphrase.length < 8) {
    throw new CliUsageError(
      "InvalidBackupPassphrase: passphrase must be at least 8 characters (provide via SILAN_BACKUP_PASSPHRASE env, stdin, or hidden prompt; never pass on argv)",
      2,
    );
  }
  ctx.redactor.register("BACKUP_PASSPHRASE", passphrase);
  return passphrase;
}

export async function handleProbeCommand(ctx: CommandContext): Promise<CommandOutput> {
  const spaceId = getStringFlag(ctx.parsed, "space");
  const qs = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : "";
  const res = await ctx.getClient().requestJson<ModelProbeOverview>("GET", `/api/onboarding/probe${qs}`);
  return {
    data: res,
    text:
      formatKeyValues([
        ["Any Configured", res.anyConfigured],
        ["Configured Providers", res.configuredProviders.length > 0 ? res.configuredProviders.join(", ") : "(none)"],
      ]) +
      "\n" +
      formatTable(
        ["PROVIDER", "CONFIGURED", "SOURCE", "ENV_VARS", "VAULT_NAMES"],
        res.providers.map((p) => [
          p.provider,
          p.configured ? "yes" : "no",
          p.source,
          p.envVarsPresent.join(",") || "-",
          p.vaultSecretNames.join(",") || "-",
        ]),
      ),
  };
}

export async function handlePairCommand(ctx: CommandContext): Promise<CommandOutput> {
  const origin = getStringFlag(ctx.parsed, "origin") ?? ctx.globalOpts.url;
  const scopes = getMultiFlag(ctx.parsed, "scope");
  const allowedSpaceIds = getMultiFlag(ctx.parsed, "allow-space");
  const deviceLabel = getStringFlag(ctx.parsed, "label");
  const ttlMs = parseIntFlag(ctx.parsed, "ttl-ms");

  const body: Record<string, unknown> = { origin };
  if (scopes.length > 0) body.scopes = scopes;
  if (allowedSpaceIds.length > 0) body.allowedSpaceIds = allowedSpaceIds;
  if (deviceLabel) body.deviceLabel = deviceLabel;
  if (ttlMs !== undefined) body.ttlMs = ttlMs;

  const res = await ctx.getClient().requestJson<ImePairingGrantResponse>("POST", "/api/auth/pairing-token", body);
  return {
    data: res,
    text: formatKeyValues([
      ["Mode", hasBoolFlag(ctx.parsed, "ime") ? "silan-ime M5 narrow pairing" : "silan-ime pairing"],
      ["Grant ID", res.grantId],
      ["QR Pair URL", res.pairUrl],
      ["Narrow Scopes", res.scopes.join(", ")],
      ["Allowed Spaces", res.allowedSpaceIds.length > 0 ? res.allowedSpaceIds.join(", ") : "(global-only)"],
      ["Expires At", new Date(res.expiresAtMs).toISOString()],
    ]),
  };
}

export async function handleClipCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const space = await resolveTargetSpace(ctx);
  const client = ctx.getClient();

  if (rest[0] === "list" || rest[0] === "ls") {
    const res = await client.requestJson<{ clips: ClippedSourceRecord[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(space.id)}/clips`,
    );
    return {
      data: res,
      text: formatTable(
        ["ID", "BYTES", "TITLE", "URL"],
        res.clips.map((c) => [c.id, c.byteLength, c.title.slice(0, 40), c.canonicalUrl]),
      ),
    };
  }

  const targetUrl = rest[0] ?? getStringFlag(ctx.parsed, "target") ?? getStringFlag(ctx.parsed, "source-url");
  if (!targetUrl) {
    throw new CliUsageError("Usage: silan clip <url> --space <id> [--max-bytes <n>] [--timeout-ms <n>] | silan clip list --space <id>");
  }
  const maxBytes = parseIntFlag(ctx.parsed, "max-bytes");
  const timeoutMs = parseIntFlag(ctx.parsed, "timeout-ms");
  const res = await client.requestJson<{ clip: ClippedSourceRecord }>(
    "POST",
    `/api/spaces/${encodeURIComponent(space.id)}/clip`,
    {
      url: targetUrl,
      ...(maxBytes !== undefined ? { maxBytes } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    },
  );
  const clip = res.clip;
  return {
    data: res,
    text: formatKeyValues([
      ["Clip ID", clip.id],
      ["Title", clip.title],
      ["Canonical URL", clip.canonicalUrl],
      ["Bytes", clip.byteLength],
      ["Deduplicated", clip.deduplicated],
      ["SHA-256", clip.contentSha256.slice(0, 16)],
    ]),
  };
}

export async function handleBackupCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0];
  const client = ctx.getClient();

  if (sub === "export" || sub === "create") {
    const outPath = getStringFlag(ctx.parsed, "out") ?? rest[1];
    if (!outPath) {
      throw new CliUsageError(
        "Usage: silan backup export --out <archivePath> [--include-secrets --confirm-include-secrets] [--stdin] (passphrase via SILAN_BACKUP_PASSPHRASE or stdin/prompt)",
      );
    }
    const includeSecrets = hasBoolFlag(ctx.parsed, "include-secrets");
    const confirmIncludeSecrets = hasBoolFlag(ctx.parsed, "confirm-include-secrets");
    const passphrase = await resolveBackupPassphraseSafely(ctx, "Enter backup encryption passphrase: ");
    const res = await client.requestJson<{ backup: BackupCreateResult }>("POST", "/api/backup/export", {
      outputPath: path.resolve(outPath),
      passphrase,
      includeSecrets,
      confirmIncludeSecrets,
    });
    const b = res.backup;
    return {
      data: res,
      text: formatKeyValues([
        ["Archive Path", b.archivePath],
        ["Archive Bytes", b.archiveBytes],
        ["Entries", b.entriesCount],
        ["Includes Secrets", b.includesSecrets],
        ["SHA-256", b.archiveSha256],
      ]),
    };
  }

  if (sub === "restore") {
    const archivePath = getStringFlag(ctx.parsed, "archive") ?? rest[1];
    const targetDir = getStringFlag(ctx.parsed, "target") ?? rest[2];
    if (!archivePath || !targetDir) {
      throw new CliUsageError(
        "Usage: silan backup restore --archive <archivePath> --target <cleanDir> [--stdin] (passphrase via SILAN_BACKUP_PASSPHRASE or stdin/prompt)",
      );
    }
    const passphrase = await resolveBackupPassphraseSafely(ctx, "Enter backup decryption passphrase: ");
    const res = await client.requestJson<{ restore: BackupRestoreResult }>("POST", "/api/backup/restore", {
      archivePath: path.resolve(archivePath),
      targetDir: path.resolve(targetDir),
      passphrase,
    });
    const r = res.restore;
    return {
      data: res,
      text: formatKeyValues([
        ["Target Dir", r.targetDir],
        ["Restored Entries", r.restoredEntries],
        ["Verified Checksums", r.verifiedChecksums],
        ["SQLite Checked", r.sqliteIntegrityChecked],
        ["Ring-0 Chain Valid", r.kernelChainValid ?? "(no kernel.sqlite)"],
      ]),
    };
  }

  throw new CliUsageError("Usage: silan backup <export|restore> ...");
}

export async function handleOpenExportCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const outDir = getStringFlag(ctx.parsed, "out") ?? rest[0];
  if (!outDir) {
    throw new CliUsageError("Usage: silan open-export --out <outputDir>");
  }
  const res = await ctx.getClient().requestJson<{ export: OpenExportSummary }>("POST", "/api/backup/open-export", {
    outputDir: path.resolve(outDir),
  });
  const ex = res.export;
  return {
    data: res,
    text: formatKeyValues([
      ["Output Dir", ex.outputDir],
      ["Excluded Secrets", ex.excludedSecrets],
      ["Spaces", ex.counts.spaces],
      ["Notes", ex.counts.notes],
      ["Memories", ex.counts.memories],
      ["Commitments", ex.counts.commitments],
      ["Deliberations", ex.counts.deliberations],
      ["Files Written", ex.files.length],
    ]),
  };
}

export async function handleAuditCommand(ctx: CommandContext): Promise<CommandOutput> {
  const limit = parseIntFlag(ctx.parsed, "limit", 100) ?? 100;
  const res = await ctx.getClient().requestJson<{
    ring0ChainValid: boolean;
    authorityEpoch: number;
    imeAuthorityEpoch: number;
    imeDevices: ImeDeviceSession[];
    memoryAccessLog: unknown[];
    spend: { dailySpentUsd: number; budget: { dailyLimitUsd: number } };
    fileEffects: unknown[];
    pendingShredCompartments: unknown[];
    compartments: Array<{ spaceId: string; compartmentId: string; activeLegalHolds: number; pendingShred: boolean }>;
  }>("GET", `/api/privacy/audit?limit=${limit}`);

  const header = formatKeyValues([
    ["Ring-0 Chain Valid", res.ring0ChainValid],
    ["Authority Epoch", res.authorityEpoch],
    ["IME Epoch", res.imeAuthorityEpoch],
    ["IME Devices", `${res.imeDevices.filter((d) => !d.revoked).length} active / ${res.imeDevices.length} total`],
    ["Memory Access Logs", res.memoryAccessLog.length],
    ["Today Spend", `${formatUsd(res.spend.dailySpentUsd)} / ${formatUsd(res.spend.budget.dailyLimitUsd)}`],
    ["File 2PC Effects", res.fileEffects.length],
    ["Pending Shreds", res.pendingShredCompartments.length],
  ]);
  if (res.imeDevices.length === 0) return { data: res, text: header };
  return {
    data: res,
    text:
      `${header}\n` +
      formatTable(
        ["DEVICE_ID", "LABEL", "REVOKED", "SCOPES"],
        res.imeDevices.map((d) => [d.deviceId, d.deviceLabel, d.revoked ? "yes" : "no", d.scopes.join(",")]),
      ),
  };
}

export async function handleRevokeDeviceCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const deviceId = rest[0];
  if (!deviceId) {
    throw new CliUsageError("Usage: silan revoke-device <deviceId> [--shred]");
  }
  const shredCompartment = hasBoolFlag(ctx.parsed, "shred");
  const res = await ctx.getClient().requestJson<{
    deviceId: string;
    revoked: boolean;
    revokedEpoch: number;
    shredded: boolean;
  }>("POST", `/api/privacy/devices/${encodeURIComponent(deviceId)}/revoke`, { shredCompartment });

  return {
    data: res,
    text: formatKeyValues([
      ["Device ID", res.deviceId],
      ["Revoked", res.revoked],
      ["Revoked Epoch", res.revokedEpoch],
      ["Shredded Compartment", res.shredded],
    ]),
  };
}
