import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  BackupCreateResult,
  BackupEntryKind,
  BackupManifest,
  BackupManifestEntry,
  BackupRestoreResult,
} from "../../../contracts/src/v03-sovereignty.ts";
import {
  BackupCreateResultSchema,
  BackupRestoreResultSchema,
} from "../../../contracts/src/v03-sovereignty.ts";
import { Microkernel } from "../../../kernel/src/index.ts";
import { fsyncDir, zeroBuffer } from "../../../secrets/src/index.ts";
import {
  DEFAULT_MAX_UNCOMPRESSED_BYTES,
  DEFAULT_SCRYPT_N,
  DEFAULT_SCRYPT_P,
  DEFAULT_SCRYPT_R,
  decryptBackupArchive,
  encryptBackupArchive,
  sha256BufferHex,
} from "./archive-format.ts";
import type { ArchiveEntryData } from "./archive-format.ts";
import {
  BackupIntegrityError,
  BackupValidationError,
  RestoreTargetNotEmptyError,
} from "./types.ts";
import type { CreateEncryptedBackupOptions, RestoreEncryptedBackupOptions } from "./types.ts";

const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

const SECRET_WARNING_TEXT =
  "WARNING: This encrypted archive includes local secret material (master.key / vault secrets). Protect it offline with a strong passphrase.";

/**
 * Identifies secret paths excluded by default from backups (`master.key`, `secrets/`, `*.sec`, `local-auth.token`, etc.).
 */
export function isSecretRelativePath(relPosix: string): boolean {
  const lower = relPosix.toLowerCase();
  const base = path.posix.basename(lower);
  if (lower === "secrets" || lower.startsWith("secrets/")) return true;
  if (base === "master.key" || base === "local-auth.token" || base === "kek-envelopes.json") return true;
  if (base === "vault-meta.sqlite") return true;
  if (base.endsWith(".sec")) return true;
  return false;
}

function isEphemeralCleanRoomKekId(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith("cmp_isolated_") || lower.startsWith("cmp_review_");
}

function isEphemeralOrSkippedFile(relPosix: string): boolean {
  const lower = relPosix.toLowerCase();
  const base = path.posix.basename(lower);
  if (base === "ballast.bin") return true;
  if (base.startsWith(".tmp-")) return true;
  if (base.includes(".lock")) return true;
  if (base.endsWith("-wal") || base.endsWith("-shm") || base.endsWith("-journal")) return true;
  if (isEphemeralCleanRoomKekId(base) && (base.endsWith(".kek") || lower.startsWith("secrets/"))) return true;
  return false;
}

function stripEphemeralKeksFromEnvelopeJson(raw: Buffer): Buffer {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    return raw;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return raw;
  const obj = parsed as Record<string, unknown>;
  if (!obj.envelopes || typeof obj.envelopes !== "object" || Array.isArray(obj.envelopes)) return raw;
  const srcEnvelopes = obj.envelopes as Record<string, unknown>;
  const filtered = Object.create(null) as Record<string, unknown>;
  let removed = false;
  for (const key of Object.keys(srcEnvelopes)) {
    if (isEphemeralCleanRoomKekId(key)) {
      removed = true;
      continue;
    }
    filtered[key] = srcEnvelopes[key];
  }
  if (!removed) return raw;
  return Buffer.from(JSON.stringify({ ...obj, envelopes: { ...filtered } }, null, 2), "utf8");
}

function walkRegularFilesSorted(rootDir: string, relPrefix = "", out: string[] = []): string[] {
  const curDir = relPrefix ? path.join(rootDir, relPrefix) : rootDir;
  for (const name of fs.readdirSync(curDir).sort()) {
    const absPath = path.join(curDir, name);
    const st = fs.lstatSync(absPath);
    if (st.isSymbolicLink()) continue;
    const relPosix = relPrefix ? `${relPrefix}/${name}` : name;
    if (st.isDirectory()) {
      walkRegularFilesSorted(rootDir, relPosix, out);
    } else if (st.isFile()) {
      out.push(relPosix);
    }
  }
  return out;
}

function readRegularFileNoFollow(filePath: string): Buffer {
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      throw new BackupValidationError("non_regular_file", `Refusing to read non-regular file '${filePath}'`);
    }
    const buf = Buffer.alloc(st.size);
    let offset = 0;
    while (offset < st.size) {
      const n = fs.readSync(fd, buf, offset, st.size - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    return offset === st.size ? buf : buf.subarray(0, offset);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Creates a transactionally consistent, WAL-free SQLite snapshot via `VACUUM INTO`
 * so active WAL databases are never cold-copied in a torn or corrupt state.
 */
function snapshotSqliteViaVacuumInto(srcDbPath: string, stagingDir: string, index: number): Buffer {
  const snapPath = path.join(stagingDir, `snap_${index}_${crypto.randomBytes(6).toString("hex")}.sqlite`);
  const escapedSnapPath = snapPath.replace(/'/g, "''");
  const db = new DatabaseSync(srcDbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    db.exec(`VACUUM INTO '${escapedSnapPath}';`);
  } finally {
    db.close();
  }
  return readRegularFileNoFollow(snapPath);
}

function atomicWriteArchiveFile(outputPath: string, data: Buffer): void {
  const resolved = path.resolve(outputPath);
  const parentDir = path.dirname(resolved);
  fs.mkdirSync(parentDir, { recursive: true });
  const tmpPath = path.join(parentDir, `.tmp-backup-${process.pid}-${crypto.randomBytes(8).toString("hex")}`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW, 0o600);
    if (process.platform !== "win32") fs.fchmodSync(fd, 0o600);
    let offset = 0;
    while (offset < data.byteLength) {
      const written = fs.writeSync(fd, data, offset, data.byteLength - offset);
      if (written <= 0) throw new Error("ShortWrite writing encrypted backup archive");
      offset += written;
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, resolved);
    fsyncDir(parentDir);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

/**
 * Creates an encrypted, consistent full backup of a Silan dataDir (F-08.07):
 * - Uses SQLite `VACUUM INTO` for all live `.sqlite` databases (zero WAL corruption)
 * - Encrypts with scrypt (N>=16384) + AES-256-GCM + AAD-bound header + SHA-256 manifest
 * - Strictly excludes `master.key` & `secrets/` by default unless `includeSecrets: true` is passed
 */
export function createEncryptedBackup(opts: CreateEncryptedBackupOptions): BackupCreateResult {
  const dataDir = path.resolve(opts.dataDir);
  const outputPath = path.resolve(opts.outputPath);
  if (!fs.existsSync(dataDir) || !fs.lstatSync(dataDir).isDirectory()) {
    throw new BackupValidationError("invalid_data_dir", `Data directory does not exist: '${dataDir}'`);
  }
  const includeSecrets = opts.includeSecrets === true;
  const scryptN = opts.scryptN ?? DEFAULT_SCRYPT_N;
  const maxUncompressedBytes = opts.maxUncompressedBytes ?? DEFAULT_MAX_UNCOMPRESSED_BYTES;
  const now = (opts.nowMs ?? (() => Date.now()))();

  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-bk-stage-"));
  if (process.platform !== "win32") fs.chmodSync(stagingDir, 0o700);

  const entryPayloads: ArchiveEntryData[] = [];
  const manifestEntries: BackupManifestEntry[] = [];
  let sqliteCount = 0;
  let fileCount = 0;
  let secretCount = 0;
  let totalBytes = 0;

  try {
    const allRelPaths = walkRegularFilesSorted(dataDir);
    let snapIdx = 0;

    for (const relPosix of allRelPaths) {
      if (isEphemeralOrSkippedFile(relPosix)) continue;
      const isSecret = isSecretRelativePath(relPosix);
      if (isSecret && !includeSecrets) continue;

      const absPath = path.join(dataDir, ...relPosix.split("/"));
      const isSqlite = relPosix.toLowerCase().endsWith(".sqlite");
      const rawBytes = isSqlite
        ? snapshotSqliteViaVacuumInto(absPath, stagingDir, snapIdx++)
        : readRegularFileNoFollow(absPath);
      const isKekEnvelopeFile = path.posix.basename(relPosix).toLowerCase() === "kek-envelopes.json";
      const bytes = isKekEnvelopeFile ? stripEphemeralKeksFromEnvelopeJson(rawBytes) : rawBytes;
      if (bytes !== rawBytes) zeroBuffer(rawBytes);

      const kind: BackupEntryKind = isSecret ? "secret" : isSqlite ? "sqlite" : "file";
      if (kind === "sqlite") sqliteCount += 1;
      else if (kind === "secret") secretCount += 1;
      else fileCount += 1;
      totalBytes += bytes.byteLength;
      if (totalBytes > maxUncompressedBytes) {
        throw new BackupValidationError(
          "backup_size_limit_exceeded",
          `Backup uncompressed payload (${totalBytes} bytes) exceeds limit (${maxUncompressedBytes} bytes)`,
        );
      }

      manifestEntries.push({
        relativePath: relPosix,
        kind,
        sizeBytes: bytes.byteLength,
        sha256: sha256BufferHex(bytes),
      });
      entryPayloads.push({ relativePath: relPosix, bytes });
    }

    const manifest: BackupManifest = {
      formatVersion: 1,
      createdAtMs: now,
      includesSecrets: includeSecrets,
      ...(includeSecrets ? { secretWarning: SECRET_WARNING_TEXT } : {}),
      kdf: {
        algorithm: "scrypt",
        N: scryptN,
        r: DEFAULT_SCRYPT_R,
        p: DEFAULT_SCRYPT_P,
        keyLen: 32,
      },
      entries: manifestEntries,
      summary: {
        sqliteCount,
        fileCount,
        secretCount,
        totalBytes,
      },
    };

    const archiveBuf = encryptBackupArchive({
      manifest,
      entries: entryPayloads,
      passphrase: opts.passphrase,
      maxUncompressedBytes,
    });
    atomicWriteArchiveFile(outputPath, archiveBuf);

    return BackupCreateResultSchema.parse({
      archivePath: outputPath,
      archiveSha256: sha256BufferHex(archiveBuf),
      archiveBytes: archiveBuf.byteLength,
      formatVersion: 1,
      includesSecrets: includeSecrets,
      entriesCount: manifestEntries.length,
      manifest,
    });
  } finally {
    if (includeSecrets) {
      for (const e of entryPayloads) zeroBuffer(e.bytes);
    }
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

function verifyRestoredSqliteIntegrity(dbPath: string, relPath: string): void {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("PRAGMA integrity_check;").get() as { integrity_check?: string } | undefined;
    if (row?.integrity_check !== "ok") {
      throw new BackupIntegrityError(
        "sqlite_integrity_failed",
        `SQLite integrity_check failed for restored '${relPath}': ${String(row?.integrity_check)}`,
      );
    }
  } finally {
    db.close();
  }
}

function assertCleanTargetDir(targetDir: string): { existedEmpty: boolean } {
  if (!fs.existsSync(targetDir)) {
    return { existedEmpty: false };
  }
  const st = fs.lstatSync(targetDir);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new BackupValidationError("invalid_target_dir", `Target path '${targetDir}' must be a clean directory`);
  }
  const existing = fs.readdirSync(targetDir);
  if (existing.length > 0) {
    throw new RestoreTargetNotEmptyError(targetDir);
  }
  return { existedEmpty: true };
}

/**
 * Restores an encrypted Silan backup atomically into a clean target directory,
 * enforcing AES-256-GCM authentication, manifest SHA-256 verification, SQLite PRAGMA integrity_check,
 * and Ring-0 Microkernel `validateChain()` verification BEFORE committing the target directory.
 */
export function restoreEncryptedBackup(opts: RestoreEncryptedBackupOptions): BackupRestoreResult {
  const archivePath = path.resolve(opts.archivePath);
  const targetDir = path.resolve(opts.targetDir);
  const { existedEmpty } = assertCleanTargetDir(targetDir);

  const archiveBytes = readRegularFileNoFollow(archivePath);
  const { manifest, entries } = decryptBackupArchive({
    archiveBytes,
    passphrase: opts.passphrase,
    maxUncompressedBytes: opts.maxUncompressedBytes,
  });

  // Fail closed if an archive claims includesSecrets=false yet contains secret paths
  if (!manifest.includesSecrets) {
    for (const meta of manifest.entries) {
      if (meta.kind === "secret" || isSecretRelativePath(meta.relativePath)) {
        throw new BackupIntegrityError(
          "unexpected_secret_entry",
          `Archive declared includesSecrets=false but contained secret path '${meta.relativePath}'`,
        );
      }
    }
  }

  const parentDir = path.dirname(targetDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const stagingDir = fs.mkdtempSync(path.join(parentDir, ".silan-restore-stage-"));
  if (process.platform !== "win32") fs.chmodSync(stagingDir, 0o700);

  let verifiedChecksums = 0;
  let sqliteIntegrityChecked = 0;
  let kernelChainValid: boolean | null = null;
  let kernelChainCount: number | null = null;

  try {
    // 1. Write all files into staging directory with strict path-containment and 0700/0600 secret modes
    for (const meta of manifest.entries) {
      const payload = entries.get(meta.relativePath);
      if (!payload) {
        throw new BackupIntegrityError("missing_entry_data", `Missing payload for '${meta.relativePath}'`);
      }
      const destPath = path.resolve(stagingDir, ...meta.relativePath.split("/"));
      if (destPath !== stagingDir && !destPath.startsWith(`${stagingDir}${path.sep}`)) {
        throw new BackupIntegrityError("path_traversal_blocked", `Blocked path escape '${meta.relativePath}'`);
      }

      const isSecret = meta.kind === "secret" || isSecretRelativePath(meta.relativePath);
      const destParent = path.dirname(destPath);
      fs.mkdirSync(destParent, { recursive: true, mode: isSecret ? 0o700 : 0o755 });
      if (isSecret && process.platform !== "win32") {
        // Ensure secrets/ and any subdirectories inside it are strictly 0700
        let cur = destParent;
        while (cur.startsWith(stagingDir) && cur !== stagingDir) {
          fs.chmodSync(cur, 0o700);
          cur = path.dirname(cur);
        }
      }

      const mode = isSecret ? 0o600 : 0o644;
      const fd = fs.openSync(destPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW, mode);
      try {
        if (process.platform !== "win32") fs.fchmodSync(fd, mode);
        let offset = 0;
        while (offset < payload.byteLength) {
          const n = fs.writeSync(fd, payload, offset, payload.byteLength - offset);
          if (n <= 0) throw new Error("ShortWrite during restore");
          offset += n;
        }
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }

      // Re-hash written bytes on disk to verify zero disk/write corruption
      const onDiskHash = sha256BufferHex(readRegularFileNoFollow(destPath));
      if (onDiskHash !== meta.sha256) {
        throw new BackupIntegrityError("post_write_checksum_mismatch", `On-disk hash mismatch for '${meta.relativePath}'`);
      }
      verifiedChecksums += 1;
    }

    // 2. Verify SQLite PRAGMA integrity_check for every restored .sqlite file
    for (const meta of manifest.entries) {
      if (meta.relativePath.toLowerCase().endsWith(".sqlite")) {
        const dbPath = path.resolve(stagingDir, ...meta.relativePath.split("/"));
        verifyRestoredSqliteIntegrity(dbPath, meta.relativePath);
        sqliteIntegrityChecked += 1;
      }
    }

    // 3. Verify Ring-0 Microkernel hash chain if kernel.sqlite is present
    const restoredKernelPath = path.join(stagingDir, "kernel.sqlite");
    if (fs.existsSync(restoredKernelPath)) {
      const kernel = new Microkernel({
        dir: stagingDir,
        ballastBytes: 0,
        clock: opts.clock,
      });
      try {
        const chain = kernel.validateChain();
        kernelChainValid = chain.valid;
        kernelChainCount = chain.count;
        if (!chain.valid) {
          throw new BackupIntegrityError(
            "kernel_chain_invalid",
            `Restored Ring-0 hash chain failed validation at record '${chain.brokenAt ?? "unknown"}'`,
          );
        }
      } finally {
        kernel.close();
      }
    }

    // 4. Atomic directory commit into targetDir
    if (existedEmpty) {
      fs.rmdirSync(targetDir);
    }
    fs.renameSync(stagingDir, targetDir);
    fsyncDir(parentDir);

    return BackupRestoreResultSchema.parse({
      targetDir,
      formatVersion: 1,
      restoredEntries: manifest.entries.length,
      verifiedChecksums,
      sqliteIntegrityChecked,
      kernelChainValid,
      kernelChainCount,
      includesSecrets: manifest.includesSecrets,
      ...(manifest.secretWarning ? { secretWarning: manifest.secretWarning } : {}),
    });
  } catch (err) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    if (existedEmpty && !fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }
    throw err;
  } finally {
    if (manifest.includesSecrets) {
      for (const b of entries.values()) zeroBuffer(b);
    }
  }
}
