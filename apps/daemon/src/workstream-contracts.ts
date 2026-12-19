import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { diffLines } from "diff";
import {
  ContractDiffstatSchema,
  validateGlobPatternSyntax,
  type ContractDiffstat,
  type ContractDriftAlert,
  type VerifyHint,
} from "../../../packages/contracts/src/index.ts";
import { isPathWithin, type PlainFolderPort } from "../../../packages/ports/src/fs/index.ts";

const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;
const MOUNT_PREFIX_RX = /^mnt_[a-f0-9]{12}:/;
const MAX_MATCH_TARGET_LENGTH = 1024;
export const DEFAULT_MAX_EXACT_DIFF_LINES = 4_000;
export const DEFAULT_MAX_EXACT_EDIT_DISTANCE = 2_000;

export function validateGlobPattern(pattern: string): void {
  const err = validateGlobPatternSyntax(pattern);
  if (err) {
    throw new Error(`InvalidGlobPattern: ${err}`);
  }
}

export function isSafeGlobPattern(pattern: string): boolean {
  return validateGlobPatternSyntax(pattern) === null;
}

export function normalizePosixRelPath(rawPath: string): string | null {
  if (!rawPath || CONTROL_CHAR_RX.test(rawPath) || rawPath.includes("\\")) return null;
  if (rawPath.startsWith("/")) return null;
  const segments = rawPath.split("/");
  if (segments.length === 0) return null;
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") return null;
  }
  return segments.join("/");
}

/**
 * Deterministic POSIX glob matcher delegating to Node.js built-in `path.posix.matchesGlob`.
 * Rejects invalid/unsafe patterns fail-closed (returns false) via `validateGlobPatternSyntax`.
 */
export function matchGlob(rawPattern: string, rawTarget: string): boolean {
  const pattern = rawPattern.trim();
  if (validateGlobPatternSyntax(pattern) !== null) return false;

  let patBody = pattern;
  let targetBody = rawTarget;
  if (MOUNT_PREFIX_RX.test(pattern)) {
    const prefix = pattern.slice(0, 17);
    if (!rawTarget.startsWith(prefix)) return false;
    patBody = pattern.slice(17);
    targetBody = rawTarget.slice(17);
  }

  const normalizedTarget = normalizePosixRelPath(targetBody);
  if (!normalizedTarget || normalizedTarget.length > MAX_MATCH_TARGET_LENGTH) return false;
  return path.posix.matchesGlob(normalizedTarget, patBody);
}

export function matchesWorkstreamGlob(pattern: string, relPath: string, mountId: string): boolean {
  const trimmed = pattern.trim();
  if (MOUNT_PREFIX_RX.test(trimmed)) {
    return matchGlob(trimmed, `${mountId}:${relPath}`);
  }
  return matchGlob(trimmed, relPath);
}

export function matchWorkstreamGlobs(globs: readonly string[], relPath: string, mountId: string): boolean {
  for (const g of globs) {
    if (matchesWorkstreamGlob(g, relPath, mountId)) return true;
  }
  return false;
}

export function splitLinesNormalized(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return trimmed.length === 0 ? [""] : trimmed.split("\n");
}

export function countLines(text: string): number {
  return splitLinesNormalized(text).length;
}

/**
 * Computes exact line-level added/removed diffstat via BSD-3-Clause `diff` (`diffLines`).
 * Falls back honestly to `net_delta_only` + `diffstatUnavailable: true` when line count
 * or edit distance exceeds deterministic safety bounds.
 */
export function computeExactOrFallbackDiffstat(
  prevText: string,
  nextText: string,
  opts?: { maxLines?: number; maxEditDistance?: number },
): ContractDiffstat {
  const maxLines = opts?.maxLines ?? DEFAULT_MAX_EXACT_DIFF_LINES;
  const maxEditDistance = opts?.maxEditDistance ?? DEFAULT_MAX_EXACT_EDIT_DISTANCE;
  const prevLines = splitLinesNormalized(prevText);
  const nextLines = splitLinesNormalized(nextText);
  const netLineDelta = nextLines.length - prevLines.length;

  if (prevLines.length > maxLines || nextLines.length > maxLines) {
    return computeNetDeltaOnlyDiffstat(prevLines.length, nextLines.length);
  }

  const prevNorm = prevLines.length > 0 ? `${prevLines.join("\n")}\n` : "";
  const nextNorm = nextLines.length > 0 ? `${nextLines.join("\n")}\n` : "";
  const changes = diffLines(prevNorm, nextNorm, { maxEditLength: maxEditDistance });
  if (changes === undefined) {
    return computeNetDeltaOnlyDiffstat(prevLines.length, nextLines.length);
  }

  let addedLines = 0;
  let removedLines = 0;
  for (const part of changes) {
    if (part.added) addedLines += part.count;
    else if (part.removed) removedLines += part.count;
  }
  return ContractDiffstatSchema.parse({
    kind: "exact",
    addedLines,
    removedLines,
    netLineDelta,
    diffstatUnavailable: false,
  });
}

export function computeNetDeltaOnlyDiffstat(prevLineCount: number, nextLineCount: number): ContractDiffstat {
  return ContractDiffstatSchema.parse({ kind: "net_delta_only", addedLines: null, removedLines: null, netLineDelta: nextLineCount - prevLineCount, diffstatUnavailable: true });
}

export function computeCreatedDiffstat(nextLineCount: number): ContractDiffstat {
  return ContractDiffstatSchema.parse({ kind: "created", addedLines: nextLineCount, removedLines: 0, netLineDelta: nextLineCount, diffstatUnavailable: false });
}

export function computeDeletedDiffstat(prevLineCount: number): ContractDiffstat {
  return ContractDiffstatSchema.parse({ kind: "deleted", addedLines: 0, removedLines: prevLineCount, netLineDelta: -prevLineCount, diffstatUnavailable: false });
}

/**
 * Stable deterministic multi-mount identifier (`mnt_<12 hex>`), guaranteeing two mounted folders
 * in the same Space with identical `relPath` (e.g. `schema.ts`) never collide.
 */
export function deriveMountId(folderPath: string): string {
  let canonical: string;
  try {
    canonical = fs.realpathSync(folderPath);
  } catch {
    canonical = path.resolve(folderPath);
  }
  const digest = crypto.createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 12);
  return `mnt_${digest}`;
}

export function resolveMountAndRelPath(
  canonicalTarget: string,
  canonicalMounts: readonly string[],
): { mountRoot: string; mountId: string; relPath: string } | null {
  const ordered = [...canonicalMounts].sort((a, b) => b.length - a.length);
  for (const mountRoot of ordered) {
    if (!isPathWithin(canonicalTarget, mountRoot) || canonicalTarget === mountRoot) continue;
    const rawRel = path.relative(mountRoot, canonicalTarget).split(path.sep).join("/");
    const relPath = normalizePosixRelPath(rawRel);
    if (!relPath) return null;
    return { mountRoot, mountId: deriveMountId(mountRoot), relPath };
  }
  return null;
}

export interface CapturedFileSnapshot {
  existed: boolean;
  text: string | null;
  sha256: string | null;
}

/**
 * Safely captures pre-change file content via PlainFolderPort before a write/dispatch/undo.
 * Returns `{ existed: false, text: null, sha256: null }` for missing files/parents,
 * or `undefined` if path validation failed (allowing the subsequent port op to surface the real error).
 */
export function capturePreChangeFile(port: PlainFolderPort, targetPath: string | null): CapturedFileSnapshot | undefined {
  if (!targetPath) return undefined;
  try {
    const res = port.readFile(targetPath);
    return { existed: true, text: res.text, sha256: res.sha256 };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    const code = (err as NodeJS.ErrnoException)?.code;
    if (msg.includes("FileNotFound") || code === "ENOENT") {
      return { existed: false, text: null, sha256: null };
    }
    return undefined;
  }
}

export interface FileMutationDriftSink {
  recordContractChange: (input: {
    spaceId: string;
    mountId: string;
    relPath: string;
    authorityEpoch: number;
    prevText?: string | null;
    prevSha256?: string | null;
    nextText: string | null;
    nextSha256: string | null;
    nextSizeBytes: number;
    sourceWorkstreamId?: string | null;
    verifyHint?: VerifyHint | null;
  }) => { tracked: boolean; seeded: boolean; alert: ContractDriftAlert | null };
}

/**
 * Post-commit hook invoked ONLY AFTER PlainFolderPort returns `state === "Confirmed"`
 * or `status === "Undone"`. Prefers already-verified written content when supplied;
 * otherwise reads live on-disk state and commits contract drift atomically without
 * silently swallowing unexpected post-mutation read failures.
 */
export function recordFileMutationContractDrift(params: {
  contractsStore: FileMutationDriftSink;
  spaceId: string;
  authorityEpoch: number;
  port: PlainFolderPort;
  targetPath: string;
  preSnapshot?: CapturedFileSnapshot;
  writtenContent?: { text: string; sha256: string; sizeBytes: number };
  originalExisted?: boolean;
  wasDeleted?: boolean;
  sourceWorkstreamId?: string | null;
  verifyHint?: VerifyHint | null;
}): ContractDriftAlert | null {
  const located = resolveMountAndRelPath(params.targetPath, params.port.getMountedFolders());
  if (!located) return null;

  const prevText =
    params.originalExisted === false
      ? null
      : params.preSnapshot !== undefined
        ? params.preSnapshot.text
        : undefined;
  const prevSha256 =
    params.originalExisted === false
      ? null
      : params.preSnapshot !== undefined
        ? params.preSnapshot.sha256
        : undefined;

  if (params.wasDeleted) {
    return params.contractsStore.recordContractChange({
      spaceId: params.spaceId,
      mountId: located.mountId,
      relPath: located.relPath,
      authorityEpoch: params.authorityEpoch,
      prevText,
      prevSha256,
      nextText: null,
      nextSha256: null,
      nextSizeBytes: 0,
      sourceWorkstreamId: params.sourceWorkstreamId ?? null,
      verifyHint: params.verifyHint ?? null,
    }).alert;
  }

  if (params.writtenContent !== undefined) {
    return params.contractsStore.recordContractChange({
      spaceId: params.spaceId,
      mountId: located.mountId,
      relPath: located.relPath,
      authorityEpoch: params.authorityEpoch,
      prevText,
      prevSha256,
      nextText: params.writtenContent.text,
      nextSha256: params.writtenContent.sha256,
      nextSizeBytes: params.writtenContent.sizeBytes,
      sourceWorkstreamId: params.sourceWorkstreamId ?? null,
      verifyHint: params.verifyHint ?? null,
    }).alert;
  }

  let postRead: ReturnType<PlainFolderPort["readFile"]>;
  try {
    postRead = params.port.readFile(params.targetPath);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    const code = (err as NodeJS.ErrnoException)?.code;
    if (msg.includes("FileNotFound") || code === "ENOENT") {
      return params.contractsStore.recordContractChange({
        spaceId: params.spaceId,
        mountId: located.mountId,
        relPath: located.relPath,
        authorityEpoch: params.authorityEpoch,
        prevText,
        prevSha256,
        nextText: null,
        nextSha256: null,
        nextSizeBytes: 0,
        sourceWorkstreamId: params.sourceWorkstreamId ?? null,
        verifyHint: params.verifyHint ?? null,
      }).alert;
    }
    console.error(
      `[silan:contracts] post-mutation readFile failed for ${located.mountId}:${located.relPath}:`,
      err instanceof Error ? err.message : err,
    );
    throw err;
  }

  return params.contractsStore.recordContractChange({
    spaceId: params.spaceId,
    mountId: located.mountId,
    relPath: located.relPath,
    authorityEpoch: params.authorityEpoch,
    prevText,
    prevSha256,
    nextText: postRead.text,
    nextSha256: postRead.sha256,
    nextSizeBytes: postRead.sizeBytes,
    sourceWorkstreamId: params.sourceWorkstreamId ?? null,
    verifyHint: params.verifyHint ?? null,
  }).alert;
}
