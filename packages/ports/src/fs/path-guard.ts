import fs from "node:fs";
import path from "node:path";

const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const O_DIRECTORY = fs.constants.O_DIRECTORY ?? 0;
const O_NONBLOCK = fs.constants.O_NONBLOCK ?? 0;
const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;

export interface MountEntry {
  readonly rawResolved: string;
  readonly canonical: string;
}

export interface ResolvedSafePath {
  readonly mount: MountEntry;
  readonly canonicalTarget: string;
  readonly canonicalParent: string;
  readonly exists: boolean;
  readonly existingStat: fs.Stats | null;
}

export function isPathWithin(candidate: string, root: string): boolean {
  if (candidate === root) return true;
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return candidate.startsWith(prefix);
}

/**
 * Resolves a path to its canonical form using realpathSync on the deepest existing ancestor,
 * preserving non-existent trailing segments. Safe for denylist canonicalization even before
 * a directory exists on disk.
 */
export function canonicalizeBestEffort(rawPath: string): string {
  const resolved = path.resolve(rawPath);
  const tail: string[] = [];
  let cursor = resolved;
  while (true) {
    try {
      const real = fs.realpathSync(cursor);
      return tail.length > 0 ? path.join(real, ...tail) : real;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw err;
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return resolved;
      }
      tail.unshift(path.basename(cursor));
      cursor = parent;
    }
  }
}

function assertNoRawTraversalOrControlChars(inputPath: string): void {
  if (!inputPath || inputPath.trim().length === 0) {
    throw new Error("InvalidPath: path must be a non-empty string");
  }
  if (CONTROL_CHAR_RX.test(inputPath)) {
    throw new Error("InvalidPath: path must not contain NUL or ASCII control characters");
  }
  const segments = inputPath.split(/[\\/]+/);
  for (const seg of segments) {
    if (seg === "..") {
      throw new Error("PathTraversalDenied: '..' segments are forbidden");
    }
  }
}

function assertNotSensitiveSegment(canonicalPath: string): void {
  const segments = canonicalPath.split(/[\\/]+/).filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    const segLower = segments[i].toLowerCase();
    if (segLower === ".git") {
      const nextLower = segments[i + 1]?.toLowerCase();
      if (nextLower === "hooks") {
        throw new Error("SensitivePathDenied: access to '.git/hooks' is hard-blocked");
      }
      if (nextLower === "config" || nextLower?.startsWith("config.")) {
        throw new Error("SensitivePathDenied: access to '.git/config' is hard-blocked");
      }
      throw new Error("SensitivePathDenied: access to '.git' metadata is hard-blocked");
    }
  }
  const baseLower = path.basename(canonicalPath).toLowerCase();
  if (baseLower.startsWith(".silan-tmp-")) {
    throw new Error("SensitivePathDenied: direct access to Ring-0 staged temp files is hard-blocked");
  }
}

function statDevInoBestEffort(targetPath: string): { dev: number; ino: number } | null {
  try {
    const st = fs.lstatSync(targetPath);
    return { dev: st.dev, ino: st.ino };
  } catch {
    return null;
  }
}

export class PathGuard {
  private readonly mounts: MountEntry[];
  private readonly blockedRoots: Array<{ label: string; rawResolved: string; canonical: string }>;

  constructor(params: {
    mountedFolders: readonly string[];
    secretsDir: string;
    preimageDir: string;
    kernelDir?: string;
    blockedPaths?: readonly string[];
  }) {
    if (!params.secretsDir || CONTROL_CHAR_RX.test(params.secretsDir)) {
      throw new Error("InvalidPathGuardConfig: secretsDir must be a valid path");
    }
    if (!params.preimageDir || CONTROL_CHAR_RX.test(params.preimageDir)) {
      throw new Error("InvalidPathGuardConfig: preimageDir must be a valid path");
    }

    this.blockedRoots = [
      {
        label: "secretsDir",
        rawResolved: path.resolve(params.secretsDir),
        canonical: canonicalizeBestEffort(params.secretsDir),
      },
      {
        label: "preimageDir",
        rawResolved: path.resolve(params.preimageDir),
        canonical: canonicalizeBestEffort(params.preimageDir),
      },
      ...(params.kernelDir
        ? [
            {
              label: "kernelDir",
              rawResolved: path.resolve(params.kernelDir),
              canonical: canonicalizeBestEffort(params.kernelDir),
            },
          ]
        : []),
      ...(params.blockedPaths ?? []).map((p, idx) => ({
        label: `blockedPath[${idx}]`,
        rawResolved: path.resolve(p),
        canonical: canonicalizeBestEffort(p),
      })),
    ];

    this.mounts = [];
    const seenCanonical = new Set<string>();
    for (const rawMount of params.mountedFolders) {
      assertNoRawTraversalOrControlChars(rawMount);
      if (!path.isAbsolute(rawMount)) {
        throw new Error(`InvalidMountPath: mounted folder must be absolute (${rawMount})`);
      }
      const rawResolved = path.resolve(rawMount);
      let canonical: string;
      try {
        canonical = fs.realpathSync(rawResolved);
      } catch {
        throw new Error(`MountNotFound: mounted folder does not exist (${rawResolved})`);
      }
      const st = fs.lstatSync(canonical);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new Error(`InvalidMountPath: mounted folder is not a real directory (${canonical})`);
      }
      this.assertNotBlockedRoot(canonical);
      assertNotSensitiveSegment(canonical);
      if (!seenCanonical.has(canonical)) {
        seenCanonical.add(canonical);
        this.mounts.push({ rawResolved, canonical });
      }
    }
  }

  getCanonicalMounts(): string[] {
    return this.mounts.map((m) => m.canonical);
  }

  private assertNotBlockedRoot(candidate: string): void {
    const resolved = path.resolve(candidate);
    const candidateIdentities: Array<{ dev: number; ino: number }> = [];
    let walk = resolved;
    while (true) {
      const id = statDevInoBestEffort(walk);
      if (id) candidateIdentities.push(id);
      const parent = path.dirname(walk);
      if (parent === walk) break;
      walk = parent;
    }

    for (const blocked of this.blockedRoots) {
      // Refresh canonical in case blocked root was created after PathGuard construction.
      const currentBlockedCanonical = canonicalizeBestEffort(blocked.rawResolved);
      if (
        isPathWithin(resolved, blocked.rawResolved) ||
        isPathWithin(resolved, blocked.canonical) ||
        isPathWithin(resolved, currentBlockedCanonical)
      ) {
        throw new Error(`SensitivePathDenied: access to ${blocked.label} is hard-blocked`);
      }
      // Compare (dev, ino) of existing ancestors to defeat case-insensitive FS casing bypasses (APFS/NTFS).
      const blockedId = statDevInoBestEffort(currentBlockedCanonical) ?? statDevInoBestEffort(blocked.rawResolved);
      if (blockedId && candidateIdentities.some((cid) => cid.dev === blockedId.dev && cid.ino === blockedId.ino)) {
        throw new Error(`SensitivePathDenied: access to ${blocked.label} is hard-blocked`);
      }
    }
  }

  /**
   * Resolves inputPath strictly within an explicitly mounted folder, enforcing:
   *  - Zero '..' traversal segments or control chars
   *  - Mount root realpath stability check
   *  - Per-segment lstatSync anti-symlink walk (blocks existing, intermediate, and dangling symlinks)
   *  - realpathSync canonicalization on deepest existing ancestor + containment check
   *  - Hard denylist for secretsDir, preimageDir, .git/hooks, .git/config, .git internals, and .silan-tmp-*
   */
  resolveAndValidate(inputPath: string, opts?: { allowMountRoot?: boolean }): ResolvedSafePath {
    assertNoRawTraversalOrControlChars(inputPath);
    if (this.mounts.length === 0) {
      throw new Error("NoMountedFolders: space has no mounted folders configured");
    }

    let candidate: string;
    if (path.isAbsolute(inputPath)) {
      candidate = path.resolve(inputPath);
    } else if (this.mounts.length === 1) {
      candidate = path.resolve(this.mounts[0].canonical, inputPath);
    } else {
      throw new Error("AmbiguousRelativePath: pass an absolute path when multiple folders are mounted");
    }

    // Match candidate to an explicitly mounted folder (supporting OS-symlinked mount aliases like /var -> /private/var).
    let matchedMount: MountEntry | null = null;
    let relativeFromMount: string | null = null;
    for (const mount of this.mounts) {
      // Re-verify the mount itself still resolves to its canonical root.
      const liveMountReal = fs.realpathSync(mount.canonical);
      if (liveMountReal !== mount.canonical) {
        throw new Error("SymlinkEscapeDenied: mounted root path changed canonical identity");
      }
      if (isPathWithin(candidate, mount.canonical)) {
        matchedMount = mount;
        relativeFromMount = path.relative(mount.canonical, candidate);
        break;
      }
      if (isPathWithin(candidate, mount.rawResolved)) {
        matchedMount = mount;
        relativeFromMount = path.relative(mount.rawResolved, candidate);
        break;
      }
    }

    if (!matchedMount || relativeFromMount === null) {
      throw new Error("PathOutsideMountDenied: target path is outside mounted space folders");
    }
    if (relativeFromMount === ".." || relativeFromMount.startsWith(`..${path.sep}`)) {
      throw new Error("PathTraversalDenied: resolved path escapes mounted folder");
    }

    const segments = relativeFromMount.length === 0 ? [] : relativeFromMount.split(path.sep).filter(Boolean);
    if (segments.length === 0 && !opts?.allowMountRoot) {
      throw new Error("InvalidTargetPath: target path must refer to a file inside a mounted folder, not the mount root");
    }

    // Walk every segment beneath canonicalMount with lstatSync to reject ALL symlinks (including dangling ones!).
    const fullTargetCandidate = segments.length > 0 ? path.join(matchedMount.canonical, ...segments) : matchedMount.canonical;
    let cur = matchedMount.canonical;
    let deepestExisting = matchedMount.canonical;
    const missingTail: string[] = [];
    let existingStat: fs.Stats | null = null;
    let missingEncountered = false;

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (seg === "." || seg === "..") {
        throw new Error("PathTraversalDenied: normalized traversal segment detected");
      }
      cur = path.join(cur, seg);

      if (missingEncountered) {
        missingTail.push(seg);
        continue;
      }

      let st: fs.Stats;
      try {
        st = fs.lstatSync(cur);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          missingEncountered = true;
          missingTail.push(seg);
          continue;
        }
        throw err;
      }

      if (st.isSymbolicLink()) {
        throw new Error("SymlinkEscapeDenied: symlinks are forbidden along mounted file paths");
      }

      const isFinal = i === segments.length - 1;
      if (!isFinal && !st.isDirectory()) {
        throw new Error("InvalidTargetPath: intermediate path component is not a directory");
      }
      deepestExisting = cur;
      if (isFinal) {
        existingStat = st;
      }
    }

    // Check full path denylist (so .git/hooks and .git/config report exact sensitive subpath).
    this.assertNotBlockedRoot(fullTargetCandidate);
    assertNotSensitiveSegment(fullTargetCandidate);

    // Canonicalize deepest existing ancestor via realpathSync and verify strict mount containment.
    const realAncestor = fs.realpathSync(deepestExisting);
    if (!isPathWithin(realAncestor, matchedMount.canonical)) {
      throw new Error("SymlinkEscapeDenied: realpath escaped mounted folder");
    }
    const canonicalTarget = missingTail.length > 0 ? path.join(realAncestor, ...missingTail) : realAncestor;
    if (!isPathWithin(canonicalTarget, matchedMount.canonical)) {
      throw new Error("SymlinkEscapeDenied: canonical target escaped mounted folder");
    }

    const canonicalParent = segments.length === 0 ? matchedMount.canonical : path.dirname(canonicalTarget);
    if (!isPathWithin(canonicalParent, matchedMount.canonical)) {
      throw new Error("SymlinkEscapeDenied: canonical parent escaped mounted folder");
    }

    this.assertNotBlockedRoot(canonicalTarget);
    this.assertNotBlockedRoot(canonicalParent);
    assertNotSensitiveSegment(canonicalTarget);

    return {
      mount: matchedMount,
      canonicalTarget,
      canonicalParent,
      exists: !missingEncountered && segments.length > 0,
      existingStat,
    };
  }

  /**
   * Safely creates missing parent directories strictly inside `resolved.mount.canonical`,
   * checking every segment against symlinks and sensitive-path rules before and after creation.
   */
  ensureParentDirs(resolved: ResolvedSafePath): void {
    const relParent = path.relative(resolved.mount.canonical, resolved.canonicalParent);
    if (!relParent || relParent === ".") return;
    if (relParent === ".." || relParent.startsWith(`..${path.sep}`)) {
      throw new Error("PathTraversalDenied: parent directory escapes mounted folder");
    }
    const parts = relParent.split(path.sep).filter(Boolean);
    let cur = resolved.mount.canonical;
    for (const part of parts) {
      cur = path.join(cur, part);
      this.assertNotBlockedRoot(cur);
      assertNotSensitiveSegment(cur);
      let st: fs.Stats | null = null;
      try {
        st = fs.lstatSync(cur);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
      if (st) {
        if (st.isSymbolicLink()) {
          throw new Error("SymlinkEscapeDenied: parent directory component is a symlink");
        }
        if (!st.isDirectory()) {
          throw new Error("InvalidTargetPath: parent path component exists and is not a directory");
        }
      } else {
        fs.mkdirSync(cur, { mode: 0o755 });
        const created = fs.lstatSync(cur);
        if (created.isSymbolicLink() || !created.isDirectory()) {
          throw new Error("SymlinkEscapeDenied: parent directory creation race detected");
        }
      }
      const realCur = fs.realpathSync(cur);
      if (!isPathWithin(realCur, resolved.mount.canonical)) {
        throw new Error("SymlinkEscapeDenied: parent directory realpath escaped mount");
      }
    }
  }

  /**
   * Opens and reads a regular file using O_NOFOLLOW + O_NONBLOCK + parent directory fd identity
   * verification, rejecting symlinks, special files (FIFOs/sockets/devices), and multi-hardlinks.
   */
  readRegularFileChecked(
    resolved: ResolvedSafePath,
    maxBytes: number,
  ): { existed: false } | { existed: true; content: Buffer; mode: number; dev: number; ino: number } {
    const parentFd = fs.openSync(resolved.canonicalParent, fs.constants.O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    try {
      const parentBefore = fs.fstatSync(parentFd);
      if (fs.realpathSync(resolved.canonicalParent) !== resolved.canonicalParent) {
        throw new Error("SymlinkEscapeDenied: parent directory realpath drifted before open");
      }

      let fileFd: number;
      try {
        fileFd = fs.openSync(resolved.canonicalTarget, fs.constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") return { existed: false };
        if (code === "ELOOP") {
          throw new Error("SymlinkEscapeDenied: target file became a symlink (O_NOFOLLOW)");
        }
        throw err;
      }

      try {
        const st = fs.fstatSync(fileFd);
        if (!st.isFile()) {
          throw new Error("InvalidTargetFile: target is not a regular file");
        }
        if (st.nlink > 1) {
          throw new Error("HardlinkDenied: refusing to operate on multi-hardlinked file");
        }
        if (st.size > maxBytes) {
          throw new Error(`FileSizeLimitExceeded: ${st.size} bytes exceeds maxFileBytes (${maxBytes})`);
        }

        // Re-verify parent directory and target file (dev, ino) + realpath post-open to narrow TOCTOU window.
        const parentAfter = fs.lstatSync(resolved.canonicalParent);
        const targetAfter = fs.lstatSync(resolved.canonicalTarget);
        if (
          parentAfter.isSymbolicLink() ||
          parentAfter.dev !== parentBefore.dev ||
          parentAfter.ino !== parentBefore.ino ||
          targetAfter.isSymbolicLink() ||
          targetAfter.dev !== st.dev ||
          targetAfter.ino !== st.ino ||
          fs.realpathSync(resolved.canonicalTarget) !== resolved.canonicalTarget
        ) {
          throw new Error("SymlinkEscapeDenied: path identity drifted during file open");
        }

        const chunks: Buffer[] = [];
        let total = 0;
        const scratch = Buffer.allocUnsafe(65_536);
        while (true) {
          const n = fs.readSync(fileFd, scratch, 0, scratch.byteLength, null);
          if (n <= 0) break;
          total += n;
          if (total > maxBytes) {
            throw new Error(`FileSizeLimitExceeded: file grew past maxFileBytes (${maxBytes}) while reading`);
          }
          chunks.push(Buffer.from(scratch.subarray(0, n)));
        }

        const content = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
        return {
          existed: true,
          content,
          mode: st.mode & 0o777,
          dev: st.dev,
          ino: st.ino,
        };
      } finally {
        fs.closeSync(fileFd);
      }
    } finally {
      fs.closeSync(parentFd);
    }
  }
}
