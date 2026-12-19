import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fsyncDir } from "../../../secrets/src/index.ts";
import type { PathGuard } from "./path-guard.ts";
import type {
  ListDirEntry,
  ListDirResult,
  ScanDirBoundedOptions,
  ScanDirBoundedResult,
} from "./types.ts";

const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const O_DIRECTORY = fs.constants.O_DIRECTORY ?? 0;
const O_NONBLOCK = fs.constants.O_NONBLOCK ?? 0;

export function sanitizeSlug(raw: string, maxLen: number): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
  return (cleaned.length > 0 ? cleaned : "file").slice(0, maxLen);
}

/**
 * Writes a 0600 conflict-undo draft in `parentDir` using O_CREAT|O_EXCL|O_NOFOLLOW + fsync + parent fsync.
 * Never overwrites an existing file or follows symlinks.
 */
export function writeConflictUndoDraft(params: {
  parentDir: string;
  targetPath: string;
  effectId: string;
  content: Buffer;
}): string {
  const ext = path.extname(params.targetPath).replace(/[^A-Za-z0-9.]/g, "").slice(0, 16);
  const stem = sanitizeSlug(path.basename(params.targetPath, path.extname(params.targetPath)), 48);
  const effSlug = sanitizeSlug(params.effectId, 48);
  const nonce = crypto.randomBytes(4).toString("hex");
  const fileName = `.silan-conflict-undo-${stem}-${effSlug}-${nonce}${ext}`;
  const conflictPath = path.join(params.parentDir, fileName);

  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW;
  const fd = fs.openSync(conflictPath, flags, 0o600);
  try {
    if (process.platform !== "win32") {
      fs.fchmodSync(fd, 0o600);
    }
    let offset = 0;
    while (offset < params.content.byteLength) {
      const n = fs.writeSync(fd, params.content, offset, params.content.byteLength - offset);
      if (n <= 0) throw new Error("ShortWrite: failed writing conflict undo draft");
      offset += n;
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fsyncDir(params.parentDir);
  return conflictPath;
}

export function buildDeletedFileConflictNote(params: {
  effectId: string;
  targetPath: string;
  expectedPostHash: string;
  observedHash: string | null;
}): Buffer {
  const lines = [
    "[Silan Conflict Undo Draft]",
    `Effect: ${params.effectId}`,
    `Target: ${path.basename(params.targetPath)}`,
    "Original state: file did NOT exist prior to this effect.",
    "Action taken: preserved your current file untouched because its content diverged from postHash.",
    `Expected postHash: ${params.expectedPostHash}`,
    `Observed hash: ${params.observedHash ?? "MISSING"}`,
    "",
  ];
  return Buffer.from(lines.join("\n"), "utf8");
}

export function restoreModeNoFollow(targetPath: string, mode: number): void {
  if (process.platform === "win32") return;
  let fd: number | null = null;
  try {
    fd = fs.openSync(targetPath, fs.constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (st.isFile() && st.nlink === 1) {
      fs.fchmodSync(fd, mode & 0o777);
    }
  } catch {
    // Best-effort POSIX permission restore
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

export function listDirChecked(pathGuard: PathGuard, dirPath?: string): ListDirResult {
  const mounts = pathGuard.getCanonicalMounts();
  if (mounts.length === 0) {
    throw new Error("NoMountedFolders: space has no mounted folders configured");
  }
  const input = dirPath ?? (mounts.length === 1 ? mounts[0] : "");
  if (!input) {
    throw new Error("AmbiguousRelativePath: specify dirPath when multiple folders are mounted");
  }
  const resolved = pathGuard.resolveAndValidate(input, { allowMountRoot: true });
  const dirFd = fs.openSync(resolved.canonicalTarget, fs.constants.O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  try {
    if (fs.realpathSync(resolved.canonicalTarget) !== resolved.canonicalTarget) {
      throw new Error("SymlinkEscapeDenied: directory realpath drifted before listing");
    }
    const entries: ListDirEntry[] = [];
    for (const d of fs.readdirSync(resolved.canonicalTarget, { withFileTypes: true })) {
      if (d.isSymbolicLink()) continue;
      const childFull = path.join(resolved.canonicalTarget, d.name);
      try {
        pathGuard.resolveAndValidate(childFull);
      } catch {
        continue;
      }
      if (d.isFile()) {
        const st = fs.lstatSync(childFull);
        if (st.isSymbolicLink() || st.nlink > 1) continue;
        entries.push({ name: d.name, path: childFull, kind: "file", sizeBytes: st.size });
      } else if (d.isDirectory()) {
        entries.push({ name: d.name, path: childFull, kind: "directory", sizeBytes: null });
      } else {
        entries.push({ name: d.name, path: childFull, kind: "other", sizeBytes: null });
      }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return { dirPath: resolved.canonicalTarget, entries };
  } finally {
    fs.closeSync(dirFd);
  }
}

/**
 * Streaming bounded directory scan using `fs.opendirSync` + `dir.readSync()`.
 * Never reads an entire unbounded directory into memory before applying `maxEntries`
 * or `maxDurationMs` caps, while preserving all `PathGuard` anti-symlink, hardlink,
 * mount-containment, and sensitive-path invariants per yielded entry.
 */
export function scanDirBoundedChecked(
  pathGuard: PathGuard,
  dirPath: string | undefined,
  opts: ScanDirBoundedOptions,
): ScanDirBoundedResult {
  const mounts = pathGuard.getCanonicalMounts();
  if (mounts.length === 0) {
    throw new Error("NoMountedFolders: space has no mounted folders configured");
  }
  const input = dirPath ?? (mounts.length === 1 ? mounts[0] : "");
  if (!input) {
    throw new Error("AmbiguousRelativePath: specify dirPath when multiple folders are mounted");
  }
  const resolved = pathGuard.resolveAndValidate(input, { allowMountRoot: true });
  const dirFd = fs.openSync(resolved.canonicalTarget, fs.constants.O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  try {
    const fdStat = fs.fstatSync(dirFd);
    if (fs.realpathSync(resolved.canonicalTarget) !== resolved.canonicalTarget) {
      throw new Error("SymlinkEscapeDenied: directory realpath drifted before scanning");
    }
    const dir = fs.opendirSync(resolved.canonicalTarget);
    try {
      const liveStat = fs.lstatSync(resolved.canonicalTarget);
      if (liveStat.isSymbolicLink() || liveStat.dev !== fdStat.dev || liveStat.ino !== fdStat.ino) {
        throw new Error("SymlinkEscapeDenied: directory identity drifted during opendir");
      }

      const maxEntries = Math.max(0, Math.floor(opts.maxEntries));
      const maxDurationMs = opts.maxDurationMs;
      const nowFn = opts.nowMs ?? (() => Date.now());
      const startMs = opts.startedAtMs ?? nowFn();

      const entries: ListDirEntry[] = [];
      let visitedCount = 0;
      let skippedCount = 0;
      let truncated = false;
      let truncatedReason: ScanDirBoundedResult["truncatedReason"] = null;

      while (true) {
        if (maxDurationMs !== undefined && nowFn() - startMs >= maxDurationMs) {
          truncated = true;
          truncatedReason = "max_duration_reached";
          break;
        }
        const dirent = dir.readSync();
        if (dirent === null) break;
        if (visitedCount >= maxEntries) {
          truncated = true;
          truncatedReason = "max_entries_reached";
          break;
        }
        if (maxDurationMs !== undefined && nowFn() - startMs >= maxDurationMs) {
          truncated = true;
          truncatedReason = "max_duration_reached";
          break;
        }
        visitedCount += 1;

        if (dirent.isSymbolicLink()) {
          skippedCount += 1;
          continue;
        }
        const childFull = path.join(resolved.canonicalTarget, dirent.name);
        let resolvedChild: ReturnType<PathGuard["resolveAndValidate"]>;
        try {
          resolvedChild = pathGuard.resolveAndValidate(childFull);
        } catch {
          skippedCount += 1;
          continue;
        }
        let st = resolvedChild.existingStat;
        if (!st) {
          try {
            st = fs.lstatSync(childFull);
          } catch {
            skippedCount += 1;
            continue;
          }
        }
        if (st.isSymbolicLink()) {
          skippedCount += 1;
          continue;
        }
        if (st.isFile()) {
          if (st.nlink > 1) {
            skippedCount += 1;
            continue;
          }
          entries.push({ name: dirent.name, path: childFull, kind: "file", sizeBytes: st.size });
        } else if (st.isDirectory()) {
          entries.push({ name: dirent.name, path: childFull, kind: "directory", sizeBytes: null });
        } else {
          entries.push({ name: dirent.name, path: childFull, kind: "other", sizeBytes: null });
        }
      }

      entries.sort((a, b) => a.name.localeCompare(b.name));
      return {
        dirPath: resolved.canonicalTarget,
        entries,
        visitedCount,
        skippedCount,
        truncated,
        truncatedReason,
      };
    } finally {
      dir.closeSync();
    }
  } finally {
    fs.closeSync(dirFd);
  }
}
