import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const O_DIRECTORY = fs.constants.O_DIRECTORY ?? 0;
const heldSecretLocks = new Map<string, number>();

export function zeroBuffer(buf: Uint8Array | null | undefined): void {
  if (!buf) return;
  buf.fill(0);
}

export function assertSafePathNoNulls(targetPath: string): void {
  if (!targetPath || targetPath.includes("\u0000")) {
    throw new Error("InvalidSecretPath: path must be non-empty and contain no NUL bytes");
  }
}

export function fsyncDir(dirPath: string): void {
  const fd = fs.openSync(dirPath, fs.constants.O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Ensures a directory exists with strict 0700 permissions and is not a symlink.
 */
export function ensureSecureDir(dirPath: string): string {
  assertSafePathNoNulls(dirPath);
  const resolved = path.resolve(dirPath);
  if (fs.existsSync(resolved)) {
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error("InsecureSecretsDir: path must be a real directory, not a symlink");
    }
  } else {
    fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  }
  fs.chmodSync(resolved, 0o700);
  const verified = fs.lstatSync(resolved);
  if (verified.isSymbolicLink() || !verified.isDirectory()) {
    throw new Error("InsecureSecretsDir: symlink race detected");
  }
  if (process.platform !== "win32" && (verified.mode & 0o077) !== 0) {
    throw new Error("InsecureSecretsDir: directory permissions must restrict group/other access (0700)");
  }
  return resolved;
}

/**
 * Atomically writes sensitive bytes to a 0600 file using O_CREAT|O_EXCL|O_NOFOLLOW,
 * fchmod(0600), fsync(fd), atomic rename, and parent directory fsync.
 */
export function atomicWriteSecretFile(filePath: string, data: Buffer): void {
  assertSafePathNoNulls(filePath);
  const resolved = path.resolve(filePath);
  const parentDir = path.dirname(resolved);
  ensureSecureDir(parentDir);

  try {
    const existing = fs.lstatSync(resolved);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error("InsecureSecretFile: target exists as non-regular file or symlink");
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw err;
  }

  const tmpName = `.tmp-${path.basename(resolved)}-${process.pid}-${crypto.randomBytes(8).toString("hex")}`;
  const tmpPath = path.join(parentDir, tmpName);
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW;

  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, flags, 0o600);
    if (process.platform !== "win32") {
      fs.fchmodSync(fd, 0o600);
    }
    let offset = 0;
    while (offset < data.byteLength) {
      const written = fs.writeSync(fd, data, offset, data.byteLength - offset);
      if (written <= 0) throw new Error("ShortWrite: failed writing secret temp file");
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
        // Ignore secondary close error
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error if already renamed or not created
    }
    const msg = err instanceof Error ? err.message : "unknown write failure";
    throw new Error(`AtomicSecretWriteFailed: ${msg}`);
  }
}

/**
 * Reads a 0600 secret file with O_NOFOLLOW + fstat verification (TOCTOU-resistant).
 */
export function readSecretFileChecked(filePath: string): Buffer {
  assertSafePathNoNulls(filePath);
  const resolved = path.resolve(filePath);
  const parentDir = path.dirname(resolved);
  const parentStat = fs.lstatSync(parentDir);
  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
    throw new Error("InsecureSecretsDir: parent directory is not a real directory");
  }
  if (process.platform !== "win32" && (parentStat.mode & 0o077) !== 0) {
    throw new Error("InsecureSecretsDir: parent directory has group/other permissions");
  }

  const fd = fs.openSync(resolved, fs.constants.O_RDONLY | O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      throw new Error("InsecureSecretFile: target is not a regular file");
    }
    if (st.nlink > 1) {
      throw new Error("InsecureSecretFile: hard-linked secret file rejected");
    }
    if (process.platform !== "win32" && (st.mode & 0o077) !== 0) {
      throw new Error("InsecureSecretFile: file permissions too permissive (expected 0600)");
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
 * Best-effort overwrites a regular secret file with zeros, fsyncs, unlinks, and fsyncs parent dir.
 */
export function secureDeleteFile(filePath: string): void {
  assertSafePathNoNulls(filePath);
  const resolved = path.resolve(filePath);
  const parentDir = path.dirname(resolved);
  let st: fs.Stats;
  try {
    st = fs.lstatSync(resolved);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error("InsecureSecretFile: refusing to delete symlink or non-regular file");
  }

  let fd: number | null = null;
  try {
    fd = fs.openSync(resolved, fs.constants.O_RDWR | O_NOFOLLOW);
    const fst = fs.fstatSync(fd);
    // Atomic fd-level hard-link guard (NB-R3-1): never zero-fill a shared inode; unlink entry only.
    if (fst.nlink <= 1 && fst.size > 0) {
      const zeros = Buffer.alloc(Math.min(fst.size, 65_536), 0);
      let pos = 0;
      while (pos < fst.size) {
        const len = Math.min(zeros.byteLength, fst.size - pos);
        fs.writeSync(fd, zeros, 0, len, pos);
        pos += len;
      }
      fs.fsyncSync(fd);
    }
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  fs.unlinkSync(resolved);
  fsyncDir(parentDir);
}

/**
 * Exclusive OS-kernel-enforced file lock via SQLite BEGIN EXCLUSIVE on a dedicated lock DB.
 * Automatically released by the OS upon process exit/SIGKILL — zero PID-takeover races,
 * zero wall-clock stale stealing, and zero CPU busy-waiting.
 */
export function withSecretFileLock<T>(lockPath: string, fn: () => T, timeoutMs = 5_000): T {
  assertSafePathNoNulls(lockPath);
  const resolved = path.resolve(lockPath);
  const parentDir = path.dirname(resolved);
  ensureSecureDir(parentDir);

  const depth = heldSecretLocks.get(resolved) ?? 0;
  if (depth > 0) {
    heldSecretLocks.set(resolved, depth + 1);
    try {
      return fn();
    } finally {
      heldSecretLocks.set(resolved, depth);
    }
  }

  try {
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error("InsecureSecretLock: lock path is a symlink or non-regular file");
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  const safeTimeout = Math.max(0, Math.floor(timeoutMs));
  const db = new DatabaseSync(resolved);
  let inTx = false;
  try {
    if (process.platform !== "win32" && fs.existsSync(resolved)) {
      fs.chmodSync(resolved, 0o600);
    }
    db.exec(`PRAGMA busy_timeout = ${safeTimeout};`);
    try {
      db.exec("BEGIN EXCLUSIVE;");
      inTx = true;
    } catch {
      throw new Error(`SecretLockTimeout: could not acquire exclusive OS lock ${path.basename(resolved)}`);
    }
    heldSecretLocks.set(resolved, 1);
    try {
      return fn();
    } finally {
      heldSecretLocks.delete(resolved);
    }
  } finally {
    if (inTx) {
      try {
        db.exec("COMMIT;");
      } catch {
        try {
          db.exec("ROLLBACK;");
        } catch {
          // ignore
        }
      }
    }
    db.close();
  }
}
