import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { acquireDaemonLock, type DaemonLockHandle } from "../../daemon/src/lock.ts";
import { Microkernel, sha256Hex } from "../../../packages/kernel/src/index.ts";
import {
  listDirChecked,
  PathGuard,
  PlainFolderPort,
  type ListDirResult,
  type UndoFileResult,
  type WriteFileResult,
} from "../../../packages/ports/src/fs/index.ts";
import { KekManager } from "../../../packages/secrets/src/index.ts";
import { CliUsageError, getStringFlag, hasBoolFlag } from "./argv.ts";
import { readLocalRegularFileUtf8, readStdinText } from "./client.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { formatKeyValues, formatTable } from "./format.ts";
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
      lifecycle_state?: Space["lifecycleState"];
      archived_at_ms?: number | null;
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
      lifecycleState: row.lifecycle_state ?? "active",
      archivedAtMs: row.archived_at_ms ?? null,
      createdAtMs: row.created_at_ms,
      updatedAtMs: row.updated_at_ms,
    };
  } finally {
    db.close();
  }
}

export async function resolveTargetSpace(ctx: CommandContext, opts?: { offlineOnly?: boolean }): Promise<Space> {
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

async function shouldUseLiveDaemonForFile(ctx: CommandContext): Promise<boolean> {
  if (hasBoolFlag(ctx.parsed, "offline")) return false;
  if (ctx.globalOpts.hasExplicitUrl || ctx.deps.daemon) return true;
  if (!ctx.globalOpts.dataDir) return true;
  try {
    const health = await ctx.getClient().getHealth();
    return Boolean(health.ok);
  } catch {
    return false;
  }
}

async function withOfflineSingleAuthorityFolderPort<T>(
  ctx: CommandContext,
  fn: (port: PlainFolderPort, space: Space) => T | Promise<T>,
): Promise<T> {
  const dataDir = ctx.globalOpts.dataDir;
  if (!dataDir) {
    throw new CliUsageError(
      "MissingDataDir: offline Ring-0 2PC file mutations require --data-dir <dir> (or SILAN_DATA_DIR)",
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
        `SingleAuthorityLockHeld: a daemon is currently running on '${resolvedDataDir}'; refusing to open a second Ring-0 kernel against a live daemon (omit --offline and pass --url to route through the live daemon)`,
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

function formatWriteOutput(res: WriteFileResult): CommandOutput {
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
}

function formatUndoOutput(res: UndoFileResult): CommandOutput {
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

  const useLiveDaemon = await shouldUseLiveDaemonForFile(ctx);

  if (sub === "list" || sub === "ls") {
    const dirArg = rest[1];
    if (useLiveDaemon) {
      const space = await resolveTargetSpace(ctx);
      const qs = dirArg ? `?path=${encodeURIComponent(dirArg)}` : "";
      const listed = await ctx.getClient().requestJson<{ spaceId: string } & ListDirResult>(
        "GET",
        `/api/spaces/${encodeURIComponent(space.id)}/files/list${qs}`,
      );
      return {
        data: listed,
        text: formatTable(
          ["KIND", "NAME", "SIZE"],
          listed.entries.map((e) => [e.kind, e.name, e.sizeBytes === null ? "-" : `${e.sizeBytes}B`]),
        ),
      };
    }
    const space = await resolveTargetSpace(ctx, { offlineOnly: true });
    const guard = buildReadOnlyPathGuard(space, ctx.globalOpts.dataDir);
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
    if (useLiveDaemon) {
      const space = await resolveTargetSpace(ctx);
      const data = await ctx.getClient().requestJson<{
        spaceId: string;
        path: string;
        sha256: string;
        sizeBytes: number;
        content: string;
      }>("GET", `/api/spaces/${encodeURIComponent(space.id)}/files/read?path=${encodeURIComponent(targetPath)}`);
      return { data, text: data.content.endsWith("\n") ? data.content : `${data.content}\n` };
    }
    const space = await resolveTargetSpace(ctx, { offlineOnly: true });
    const guard = buildReadOnlyPathGuard(space, ctx.globalOpts.dataDir);
    const resolved = guard.resolveAndValidate(targetPath);
    const readRes = guard.readRegularFileChecked(resolved, MAX_LOCAL_READ_BYTES);
    if (!readRes.existed) throw new Error(`FileNotFound: ${resolved.canonicalTarget}`);
    const text = readRes.content.toString("utf8");
    return {
      data: {
        spaceId: space.id,
        path: resolved.canonicalTarget,
        sha256: sha256Hex(readRes.content),
        sizeBytes: readRes.content.byteLength,
        content: text,
      },
      text: text.endsWith("\n") ? text : `${text}\n`,
    };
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
    const confirm = hasBoolFlag(ctx.parsed, "confirm");
    const sourceWorkstreamId = getStringFlag(ctx.parsed, "source-workstream");
    const verifyHint = getStringFlag(ctx.parsed, "verify-hint");

    if (useLiveDaemon) {
      const space = await resolveTargetSpace(ctx);
      const res = await ctx.getClient().requestJson<WriteFileResult>(
        "POST",
        `/api/spaces/${encodeURIComponent(space.id)}/files/write`,
        {
          path: targetPath,
          content,
          ...(effectId ? { effectId } : {}),
          createParents,
          requireApproval,
          confirm,
          ...(sourceWorkstreamId ? { sourceWorkstreamId } : {}),
          ...(verifyHint ? { verifyHint } : {}),
        },
      );
      return formatWriteOutput(res);
    }

    return await withOfflineSingleAuthorityFolderPort(ctx, (port) =>
      formatWriteOutput(
        port.writeFile(targetPath, content, {
          effectId,
          createParents,
          declaredClass: requireApproval ? "irreversible" : "reversible",
          authorizedByHuman: confirm,
        }),
      ),
    );
  }

  if (sub === "dispatch") {
    const effectId = rest[1];
    if (!effectId) {
      throw new CliUsageError(
        "Usage: silan file dispatch <effectId> --space <spaceId> (--content <text> | --from-file <src> | --stdin)",
      );
    }
    const content = await readWritePayloadFromArgs(ctx);
    const renderDispatch = (res: WriteFileResult): CommandOutput => ({
      data: res,
      text: formatKeyValues([
        ["Effect ID", res.effectId],
        ["State", res.state],
        ["Target Path", res.targetPath],
        ["Outcome", res.outcomeDetail ?? "Confirmed"],
      ]),
    });

    if (useLiveDaemon) {
      const space = await resolveTargetSpace(ctx);
      const sourceWorkstreamId = getStringFlag(ctx.parsed, "source-workstream");
      const verifyHint = getStringFlag(ctx.parsed, "verify-hint");
      const res = await ctx.getClient().requestJson<WriteFileResult>(
        "POST",
        `/api/spaces/${encodeURIComponent(space.id)}/files/dispatch`,
        {
          effectId,
          content,
          ...(sourceWorkstreamId ? { sourceWorkstreamId } : {}),
          ...(verifyHint ? { verifyHint } : {}),
        },
      );
      return renderDispatch(res);
    }
    return await withOfflineSingleAuthorityFolderPort(ctx, (port) =>
      renderDispatch(port.dispatchPreparedWrite(effectId, content)),
    );
  }

  if (sub === "undo-dispatch") {
    const effectId = rest[1];
    const undoEffectId = rest[2];
    if (!effectId || !undoEffectId) {
      throw new CliUsageError("Usage: silan file undo-dispatch <effectId> <undoEffectId> --space <spaceId>");
    }
    if (useLiveDaemon) {
      const space = await resolveTargetSpace(ctx);
      const sourceWorkstreamId = getStringFlag(ctx.parsed, "source-workstream");
      const verifyHint = getStringFlag(ctx.parsed, "verify-hint");
      const res = await ctx.getClient().requestJson<UndoFileResult>(
        "POST",
        `/api/spaces/${encodeURIComponent(space.id)}/files/undo-dispatch`,
        {
          effectId,
          undoEffectId,
          ...(sourceWorkstreamId ? { sourceWorkstreamId } : {}),
          ...(verifyHint ? { verifyHint } : {}),
        },
      );
      return formatUndoOutput(res);
    }
    return await withOfflineSingleAuthorityFolderPort(ctx, (port) =>
      formatUndoOutput(port.dispatchPreparedUndo(effectId, undoEffectId)),
    );
  }

  // sub === "undo"
  const effectId = rest[1];
  if (!effectId) {
    throw new CliUsageError("Usage: silan file undo <effectId> --space <spaceId> [--confirm]");
  }
  const undoEffectId = getStringFlag(ctx.parsed, "undo-effect-id");
  const confirm = hasBoolFlag(ctx.parsed, "confirm");
  if (useLiveDaemon) {
    const space = await resolveTargetSpace(ctx);
    const sourceWorkstreamId = getStringFlag(ctx.parsed, "source-workstream");
    const verifyHint = getStringFlag(ctx.parsed, "verify-hint");
    const res = await ctx.getClient().requestJson<UndoFileResult>(
      "POST",
      `/api/spaces/${encodeURIComponent(space.id)}/files/undo`,
      {
        effectId,
        ...(undoEffectId ? { undoEffectId } : {}),
        confirm,
        ...(sourceWorkstreamId ? { sourceWorkstreamId } : {}),
        ...(verifyHint ? { verifyHint } : {}),
      },
    );
    return formatUndoOutput(res);
  }
  return await withOfflineSingleAuthorityFolderPort(ctx, (port) =>
    formatUndoOutput(port.undoFileEffect(effectId, { undoEffectId, authorizedByHuman: confirm })),
  );
}
