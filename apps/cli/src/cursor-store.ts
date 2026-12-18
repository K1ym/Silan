import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CliUsageError } from "./argv.ts";

const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const O_NONBLOCK = fs.constants.O_NONBLOCK ?? 0;
const MAX_CURSOR_FILE_BYTES = 64 * 1024;
const FORBIDDEN_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const DARWIN_SYSTEM_SYMLINKS = new Set(["/var", "/tmp", "/etc"]);

function lstatOrNull(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw err;
  }
}

function tryRealpath(dirPath: string): string {
  try {
    return fs.realpathSync(dirPath);
  } catch {
    return path.resolve(dirPath);
  }
}

function checkAncestorDirSegments(startDir: string, targetDir: string, allowDarwinRootSymlinks: boolean): void {
  const rel = path.relative(startDir, targetDir);
  if (!rel || rel === ".") return;
  const segments = rel.split(path.sep).filter(Boolean);
  let cursorDir = startDir;
  for (const seg of segments) {
    cursorDir = path.join(cursorDir, seg);
    const st = lstatOrNull(cursorDir);
    if (st === null) break;
    if (st.isSymbolicLink()) {
      if (allowDarwinRootSymlinks && process.platform === "darwin" && DARWIN_SYSTEM_SYMLINKS.has(cursorDir)) {
        continue;
      }
      throw new CliUsageError(`UnsafeCursorFilePath: ancestor '${cursorDir}' is a symlink or non-directory`);
    }
    if (!st.isDirectory()) {
      throw new CliUsageError(`UnsafeCursorFilePath: ancestor '${cursorDir}' is a symlink or non-directory`);
    }
  }
}

/**
 * Validates a CLI state/cursor file path against NUL injection, '..' traversal segments,
 * non-regular files, dangling symlinks, and symlinked ancestor directories.
 * Canonicalizes `baseDir` for relative paths so symlinked OS roots (e.g. macOS /var, /tmp, $HOME)
 * work while still rejecting any symlink created under `baseDir`.
 */
export function validateCursorFilePath(rawPath: string, baseDir = process.cwd()): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\u0000")) {
    throw new CliUsageError("InvalidCursorFilePath: cursor file path must be non-empty and contain no NUL bytes");
  }
  if (/(?:^|[\\/])\.\.(?:$|[\\/])/.test(trimmed)) {
    throw new CliUsageError("InvalidCursorFilePath: cursor file path must not contain '..' traversal segments");
  }

  const isAbs = path.isAbsolute(trimmed);
  const realBase = isAbs ? null : tryRealpath(baseDir);
  const resolved = isAbs ? path.resolve(trimmed) : path.resolve(realBase!, trimmed);

  // Check target itself via lstatSync (catches BOTH live and dangling symlinks!)
  const targetStat = lstatOrNull(resolved);
  if (targetStat !== null) {
    if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
      throw new CliUsageError(
        "UnsafeCursorFilePath: cursor file must be a regular file (symlinks, FIFOs, and directories rejected)",
      );
    }
  }

  if (realBase !== null) {
    checkAncestorDirSegments(realBase, path.dirname(resolved), false);
  } else {
    const root = path.parse(resolved).root;
    checkAncestorDirSegments(root, path.dirname(resolved), true);
  }

  return resolved;
}

function readSafeStateFileText(resolvedPath: string): string | null {
  const targetStat = lstatOrNull(resolvedPath);
  if (targetStat === null) return null;
  if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
    throw new CliUsageError("UnsafeCursorFilePath: cursor file must be a regular file");
  }

  let fd: number;
  try {
    fd = fs.openSync(resolvedPath, fs.constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ELOOP") {
      throw new CliUsageError("UnsafeCursorFilePath: refusing to read symlink cursor file");
    }
    throw new CliUsageError(`CursorFileReadFailed: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      throw new CliUsageError("UnsafeCursorFilePath: cursor file is not a regular file");
    }
    if (st.size > MAX_CURSOR_FILE_BYTES) {
      throw new CliUsageError(`InvalidCursorFile: exceeds ${MAX_CURSOR_FILE_BYTES} bytes`);
    }
    return fs.readFileSync(fd, "utf8").trim();
  } finally {
    fs.closeSync(fd);
  }
}

function writeSafeStateFileAtomic(resolvedPath: string, content: string, tmpPrefix: string): void {
  validateCursorFilePath(resolvedPath);
  const parent = path.dirname(resolvedPath);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const pSt = lstatOrNull(parent);
  if (!pSt || pSt.isSymbolicLink() || !pSt.isDirectory()) {
    throw new CliUsageError("UnsafeCursorFilePath: cursor parent directory is not a regular directory");
  }

  const tmpPath = path.join(parent, `${tmpPrefix}-${process.pid}-${crypto.randomBytes(8).toString("hex")}.tmp`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(
      tmpPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW,
      0o600,
    );
    fs.writeSync(fd, content, 0, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    const preRenameTarget = lstatOrNull(resolvedPath);
    if (preRenameTarget !== null && (preRenameTarget.isSymbolicLink() || !preRenameTarget.isFile())) {
      throw new CliUsageError("UnsafeCursorFilePath: target changed to symlink or non-regular file");
    }
    fs.renameSync(tmpPath, resolvedPath);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    if (err instanceof CliUsageError) throw err;
    throw new CliUsageError(`CursorFileWriteFailed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function readCursorFile(
  resolvedPath: string,
  spaceId: string,
): { store: Record<string, number>; spaceCursor: number } {
  const raw = readSafeStateFileText(resolvedPath);
  if (!raw) {
    return { store: Object.create(null) as Record<string, number>, spaceCursor: 0 };
  }
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < 0) {
      throw new CliUsageError("InvalidCursorFile: cursor integer out of safe range");
    }
    const store = Object.create(null) as Record<string, number>;
    store[spaceId] = n;
    return { store, spaceCursor: n };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CliUsageError("InvalidCursorFile: expected non-negative integer or JSON cursor map");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CliUsageError("InvalidCursorFile: root must be a JSON object");
  }
  const rec = parsed as { version?: unknown; cursors?: unknown };
  if (rec.version !== 1 || !rec.cursors || typeof rec.cursors !== "object" || Array.isArray(rec.cursors)) {
    throw new CliUsageError("InvalidCursorFile: expected { version: 1, cursors: { ... } }");
  }
  const store = Object.create(null) as Record<string, number>;
  for (const [k, v] of Object.entries(rec.cursors as Record<string, unknown>)) {
    if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
      throw new CliUsageError(`InvalidCursorFile: invalid cursor value for '${k}'`);
    }
    store[k] = v;
  }
  const spaceCursor = Object.prototype.hasOwnProperty.call(store, spaceId) ? store[spaceId] : 0;
  return { store, spaceCursor };
}

export function writeCursorFileAtomic(
  resolvedPath: string,
  prevStore: Record<string, number>,
  spaceId: string,
  nextCursor: number,
): void {
  const nextStore: Record<string, number> = {};
  for (const [k, v] of Object.entries(prevStore)) {
    if (!FORBIDDEN_PROTO_KEYS.has(k)) nextStore[k] = v;
  }
  if (!FORBIDDEN_PROTO_KEYS.has(spaceId)) {
    nextStore[spaceId] = nextCursor;
  }
  const content = `${JSON.stringify({ version: 1, cursors: nextStore }, null, 2)}\n`;
  writeSafeStateFileAtomic(resolvedPath, content, ".silan-cursor");
}

export function readConversationFile(
  resolvedPath: string,
  spaceId: string,
): { store: Record<string, string>; conversationId: string | null } {
  const raw = readSafeStateFileText(resolvedPath);
  if (!raw) {
    return { store: Object.create(null) as Record<string, string>, conversationId: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CliUsageError("InvalidConversationFile: expected JSON conversation map");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CliUsageError("InvalidConversationFile: root must be a JSON object");
  }
  const rec = parsed as { version?: unknown; conversations?: unknown };
  if (rec.version !== 1 || !rec.conversations || typeof rec.conversations !== "object" || Array.isArray(rec.conversations)) {
    throw new CliUsageError("InvalidConversationFile: expected { version: 1, conversations: { ... } }");
  }
  const store = Object.create(null) as Record<string, string>;
  for (const [k, v] of Object.entries(rec.conversations as Record<string, unknown>)) {
    if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
    if (typeof v !== "string" || v.trim().length === 0 || v.length > 128) {
      throw new CliUsageError(`InvalidConversationFile: invalid conversation id for '${k}'`);
    }
    store[k] = v.trim();
  }
  const conversationId = Object.prototype.hasOwnProperty.call(store, spaceId) ? store[spaceId] : null;
  return { store, conversationId };
}

export function writeConversationFileAtomic(
  resolvedPath: string,
  prevStore: Record<string, string>,
  spaceId: string,
  conversationId: string,
): void {
  const nextStore: Record<string, string> = {};
  for (const [k, v] of Object.entries(prevStore)) {
    if (!FORBIDDEN_PROTO_KEYS.has(k)) nextStore[k] = v;
  }
  if (!FORBIDDEN_PROTO_KEYS.has(spaceId)) {
    nextStore[spaceId] = conversationId;
  }
  const content = `${JSON.stringify({ version: 1, conversations: nextStore }, null, 2)}\n`;
  writeSafeStateFileAtomic(resolvedPath, content, ".silan-conv");
}
