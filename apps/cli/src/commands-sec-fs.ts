import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { acquireDaemonLock, type DaemonLockHandle } from "../../daemon/src/lock.ts";
import { Microkernel, sha256Hex } from "../../../packages/kernel/src/index.ts";
import { listDirChecked, PathGuard, PlainFolderPort } from "../../../packages/ports/src/fs/index.ts";
import { KekManager, type OutputRedactor } from "../../../packages/secrets/src/index.ts";
import { CliUsageError, getStringFlag, hasBoolFlag } from "./argv.ts";
import {
  readLocalRegularFileUtf8,
  readSecretValueSafely,
  readStdinText,
} from "./client.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { formatKeyValues, formatTable, formatUsd } from "./format.ts";
import type { Space } from "./types.ts";

const MAX_LOCAL_READ_BYTES = 16 * 1024 * 1024;

function readSpaceFromLocalStore(dataDir: string, explicitSpaceId?: string): Space {
  const dbPath = path.join(path.resolve(dataDir), "daemon.sqlite");
  if (!fs.existsSync(dbPath)) {
    throw new CliUsageError(`DataDirNotInitialized: daemon.sqlite not found in '${path.resolve(dataDir)}'`);
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    type RawRow = {
      id: string;
      name: string;
      description: string | null;
      status: Space["status"];
      compartment_id: string;
      mounted_folders_json: string;
      is_code_space: number;
      tags_json: string;
      created_at_ms: number;
      updated_at_ms: number;
    };
    let row: RawRow | undefined;
    if (explicitSpaceId) {
      row = db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(explicitSpaceId) as RawRow | undefined;
      if (!row) throw new Error(`SpaceNotFound: ${explicitSpaceId}`);
    } else {
      const rows = db.prepare(`SELECT * FROM spaces ORDER BY created_at_ms ASC`).all() as unknown as RawRow[];
      if (rows.length !== 1) {
        throw new CliUsageError(
          rows.length === 0
            ? "NoSpacesFound: create a space first via 'silan space create <name> --mount <dir>'"
            : "SpaceIdRequired: multiple spaces exist; specify --space <spaceId>",
        );
      }
      row = rows[0];
    }
    return {
      id: row.id,
      name: row.name,
      ...(row.description !== null ? { description: row.description } : {}),
      status: row.status,
      compartmentId: row.compartment_id,
      mountedFolders: JSON.parse(row.mounted_folders_json) as string[],
      isCodeSpace: row.is_code_space === 1,
      tags: JSON.parse(row.tags_json) as string[],
      createdAtMs: row.created_at_ms,
      updatedAtMs: row.updated_at_ms,
    };
  } finally {
    db.close();
  }
}

async function resolveTargetSpace(ctx: CommandContext, opts?: { offlineOnly?: boolean }): Promise<Space> {
  const explicit = getStringFlag(ctx.parsed, "space");
  if (opts?.offlineOnly) {
    if (!ctx.globalOpts.dataDir) {
      throw new CliUsageError("MissingDataDir: offline file operation requires --data-dir <dir>");
    }
    return readSpaceFromLocalStore(ctx.globalOpts.dataDir, explicit);
  }
  const client = ctx.getClient();
  if (explicit) {
    return (await client.getSpace(explicit)).space;
  }
  const { spaces } = await client.listSpaces();
  if (spaces.length === 1) {
    return spaces[0];
  }
  throw new CliUsageError(
    spaces.length === 0
      ? "NoSpacesFound: create a space first via 'silan space create <name> --mount <dir>'"
      : "SpaceIdRequired: multiple spaces exist; specify --space <spaceId>",
  );
}

/**
 * Executes a Ring-0 mutating PlainFolderPort operation under strict single-authority ownership:
 *  - In-process (`deps.daemon` provided): uses the live daemon's single Microkernel directly.
 *  - External CLI process: MUST acquire the exclusive OS `daemon.lock.sqlite` lock first.
 *    If a live daemon holds `dataDir`, fails closed (`SingleAuthorityLockHeld`) rather than
 *    opening a competing second Ring-0 Microkernel against `kernel.sqlite`.
 */
async function withSingleAuthorityFolderPort<T>(
  ctx: CommandContext,
  fn: (port: PlainFolderPort, space: Space) => T | Promise<T>,
): Promise<T> {
  if (ctx.deps.daemon) {
    const space = await resolveTargetSpace(ctx);
    if (space.mountedFolders.length === 0) {
      throw new CliUsageError(`NoMountedFolders: space '${space.id}' has no mounted folders configured`);
    }
    const port = new PlainFolderPort({
      kernel: ctx.deps.daemon.kernel,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      mountedFolders: space.mountedFolders,
      secretsDir: ctx.deps.daemon.kekManager.secretsDir,
    });
    return await fn(port, space);
  }

  const dataDir = ctx.globalOpts.dataDir;
  if (!dataDir) {
    throw new CliUsageError(
      "MissingDataDir: local Ring-0 2PC file mutations require --data-dir <dir> (or SILAN_DATA_DIR)",
    );
  }
  const resolvedDataDir = path.resolve(dataDir);
  const kernelDbPath = path.join(resolvedDataDir, "kernel.sqlite");
  if (!fs.existsSync(kernelDbPath)) {
    throw new CliUsageError(
      `DataDirNotInitialized: kernel.sqlite not found in '${resolvedDataDir}' (refusing to initialize a new vault/kernel on a mistyped path)`,
    );
  }

  let lock: DaemonLockHandle;
  try {
    lock = acquireDaemonLock(resolvedDataDir);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("DaemonAlreadyRunning")) {
      throw new Error(
        `SingleAuthorityLockHeld: a daemon is currently running on '${resolvedDataDir}'; refusing to open a second Ring-0 kernel against a live daemon (stop the daemon for offline single-authority 2PC, or pass in-process daemon handle)`,
      );
    }
    throw err;
  }

  let kernel: Microkernel | null = null;
  let kekManager: KekManager | null = null;
  try {
    const space = await resolveTargetSpace(ctx, { offlineOnly: true });
    if (space.mountedFolders.length === 0) {
      throw new CliUsageError(`NoMountedFolders: space '${space.id}' has no mounted folders configured`);
    }
    kernel = new Microkernel({ dir: resolvedDataDir });
    kekManager = new KekManager({ dataDir: resolvedDataDir });
    // Only unlock persisted KEKs; never resurrect a shredded compartment KEK.
    kekManager.unlockIntoKernel(kernel);
    const port = new PlainFolderPort({
      kernel,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      mountedFolders: space.mountedFolders,
      secretsDir: kekManager.secretsDir,
    });
    return await fn(port, space);
  } finally {
    kekManager?.close();
    kernel?.close();
    lock.release();
  }
}

function buildReadOnlyPathGuard(space: Space, dataDir?: string): PathGuard {
  if (space.mountedFolders.length === 0) {
    throw new CliUsageError(`NoMountedFolders: space '${space.id}' has no mounted folders configured`);
  }
  const resolvedDataDir = dataDir ? path.resolve(dataDir) : path.resolve(path.sep, "nonexistent-silan-data");
  return new PathGuard({
    mountedFolders: space.mountedFolders,
    secretsDir: path.join(resolvedDataDir, "secrets"),
    preimageDir: path.join(resolvedDataDir, "preimages"),
    ...(dataDir ? { kernelDir: resolvedDataDir } : {}),
  });
}

async function readWritePayloadFromArgs(ctx: CommandContext): Promise<string> {
  const inlineContent = getStringFlag(ctx.parsed, "content");
  const fromFile = getStringFlag(ctx.parsed, "from-file");
  const useStdin = hasBoolFlag(ctx.parsed, "stdin");

  if (inlineContent !== undefined) return inlineContent;
  if (fromFile !== undefined) return readLocalRegularFileUtf8(fromFile, MAX_LOCAL_READ_BYTES);
  if (useStdin || ctx.deps.stdin !== undefined || !process.stdin.isTTY) {
    return await readStdinText(ctx.deps, MAX_LOCAL_READ_BYTES);
  }
  throw new CliUsageError("MissingFileContent: pass --content <text>, --from-file <src>, or pipe via --stdin");
}

function formatUndoOutput(res: ReturnType<PlainFolderPort["undoFileEffect"]>): CommandOutput {
  if (res.status === "Undone") {
    return {
      data: res,
      text: formatKeyValues([
        ["Status", res.status],
        ["Original Effect", res.effectId],
        ["Undo Effect", res.undoEffectId],
        ["Action", res.restoredAction],
        ["Target Path", res.targetPath],
      ]),
    };
  }
  if (res.status === "ConflictPreservedUserEdit") {
    return {
      data: res,
      text: formatKeyValues([
        ["Status", res.status],
        ["Original Effect", res.effectId],
        ["Target Path", res.targetPath],
        ["Conflict Draft", res.conflictPath],
        ["User Edit", "PRESERVED UNTOUCHED"],
      ]),
    };
  }
  return {
    data: res,
    text: formatKeyValues([
      ["Status", res.status],
      ["Original Effect", res.effectId],
      ["Undo Effect", res.undoEffectId],
      ["State", res.state],
      ["Target Path", res.targetPath],
    ]),
  };
}

export async function handleFileCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0];
  if (!sub || !["read", "write", "dispatch", "undo", "undo-dispatch", "list", "ls"].includes(sub)) {
    throw new CliUsageError("Usage: silan file <read|write|dispatch|undo|undo-dispatch|list> ... --space <spaceId>");
  }

  // Read-only commands (`read` / `list`) enforce PathGuard without opening any Ring-0 kernel handle.
  if (sub === "list" || sub === "ls") {
    const dirArg = rest[1];
    const space = await resolveTargetSpace(ctx);
    const guard = buildReadOnlyPathGuard(space, ctx.globalOpts.dataDir ?? ctx.deps.daemon?.kernel.dir);
    const listed = listDirChecked(guard, dirArg);
    return {
      data: { spaceId: space.id, ...listed },
      text: formatTable(
        ["KIND", "NAME", "SIZE"],
        listed.entries.map((e) => [e.kind, e.name, e.sizeBytes === null ? "-" : `${e.sizeBytes}B`]),
      ),
    };
  }

  if (sub === "read") {
    const targetPath = rest[1];
    if (!targetPath) throw new CliUsageError("Usage: silan file read <path> --space <spaceId>");
    const space = await resolveTargetSpace(ctx);
    const guard = buildReadOnlyPathGuard(space, ctx.globalOpts.dataDir ?? ctx.deps.daemon?.kernel.dir);
    const resolved = guard.resolveAndValidate(targetPath);
    const readRes = guard.readRegularFileChecked(resolved, MAX_LOCAL_READ_BYTES);
    if (!readRes.existed) throw new Error(`FileNotFound: ${resolved.canonicalTarget}`);
    const text = readRes.content.toString("utf8");
    const data = {
      spaceId: space.id,
      path: resolved.canonicalTarget,
      sha256: sha256Hex(readRes.content),
      sizeBytes: readRes.content.byteLength,
      content: text,
    };
    return { data, text: text.endsWith("\n") ? text : `${text}\n` };
  }

  if (sub === "write") {
    const targetPath = rest[1];
    if (!targetPath) {
      throw new CliUsageError(
        "Usage: silan file write <path> --space <spaceId> (--content <text> | --from-file <src> | --stdin)",
      );
    }
    const content = await readWritePayloadFromArgs(ctx);
    const effectId = getStringFlag(ctx.parsed, "effect-id");
    const requireApproval = hasBoolFlag(ctx.parsed, "require-approval");
    const createParents = !hasBoolFlag(ctx.parsed, "no-create-parents");

    return await withSingleAuthorityFolderPort(ctx, (port) => {
      const res = port.writeFile(targetPath, content, {
        effectId,
        createParents,
        declaredClass: requireApproval ? "irreversible" : "reversible",
      });
      return {
        data: res,
        text: formatKeyValues([
          ["Effect ID", res.effectId],
          ["State", res.state],
          ["Target Path", res.targetPath],
          ["Original Existed", res.originalExisted],
          ["Pre-Hash", res.preHash.slice(0, 16)],
          ["Post-Hash", res.postHash.slice(0, 16)],
          ["Pending Approval", res.pendingApproval],
          ...(res.conflictPath ? ([["Conflict Draft", res.conflictPath]] as const) : []),
        ]),
      };
    });
  }

  if (sub === "dispatch") {
    const effectId = rest[1];
    if (!effectId) {
      throw new CliUsageError(
        "Usage: silan file dispatch <effectId> --space <spaceId> (--content <text> | --from-file <src> | --stdin)",
      );
    }
    const content = await readWritePayloadFromArgs(ctx);
    return await withSingleAuthorityFolderPort(ctx, (port) => {
      const res = port.dispatchPreparedWrite(effectId, content);
      return {
        data: res,
        text: formatKeyValues([
          ["Effect ID", res.effectId],
          ["State", res.state],
          ["Target Path", res.targetPath],
          ["Outcome", res.outcomeDetail ?? "Confirmed"],
        ]),
      };
    });
  }

  if (sub === "undo-dispatch") {
    const effectId = rest[1];
    const undoEffectId = rest[2];
    if (!effectId || !undoEffectId) {
      throw new CliUsageError("Usage: silan file undo-dispatch <effectId> <undoEffectId> --space <spaceId>");
    }
    return await withSingleAuthorityFolderPort(ctx, (port) => {
      return formatUndoOutput(port.dispatchPreparedUndo(effectId, undoEffectId));
    });
  }

  // sub === "undo"
  const effectId = rest[1];
  if (!effectId) {
    throw new CliUsageError("Usage: silan file undo <effectId> --space <spaceId> [--confirm]");
  }
  const undoEffectId = getStringFlag(ctx.parsed, "undo-effect-id");
  const authorizedByHuman = hasBoolFlag(ctx.parsed, "confirm");
  return await withSingleAuthorityFolderPort(ctx, (port) => {
    return formatUndoOutput(port.undoFileEffect(effectId, { undoEffectId, authorizedByHuman }));
  });
}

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
      // Register into invocation-local OutputRedactor so zero plaintext can leak even on error paths.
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
      return {
        data: res,
        text: "Scan clean: 0 secret findings.\n",
      };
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
