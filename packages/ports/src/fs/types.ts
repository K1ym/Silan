import type { CapToken, EffectClass, EffectState, Microkernel } from "../../../kernel/src/index.ts";

export interface PlainFolderPortConfig {
  /** Authoritative Ring-0 Microkernel owning 2PC file effects and active compartment KEKs. */
  kernel: Microkernel;
  /** Space identifier owning this port instance. */
  spaceId: string;
  /** Ring-0 compartment / KEK identifier bound to this Space. */
  compartmentId: string;
  /** Explicit whitelist of absolute directory paths mounted into this Space. */
  mountedFolders: readonly string[];
  /** Secrets directory (e.g. `<dataDir>/secrets`), hard-blocked from all reads and writes. */
  secretsDir: string;
  /** Directory storing 0600 AES-256-GCM encrypted pre-image snapshots (defaults to `<kernel.dir>/preimages`). */
  preimageDir?: string;
  /** Additional canonical paths hard-blocked from all reads and writes (e.g. kernel/daemon DB files). */
  blockedPaths?: readonly string[];
  /** Ring-0 port ID registered for local file effects (defaults to `"plain-folder-port"`). */
  portId?: string;
  /** Lease duration (ms) for auto-minted single-target Ring-0 file_write capabilities (defaults to 60_000). */
  capLeaseTtlMs?: number;
  /** Max file size (bytes) accepted by readFile / pre-image capture (defaults to 16 MiB). */
  maxFileBytes?: number;
  /** Optional custom capability factory for tests or attenuated scopes. */
  capFactory?: (targetPath: string) => CapToken;
  /** Optional clock override (ms) for pre-image snapshot timestamps. */
  nowMs?: () => number;
}

export interface ReadFileResult {
  path: string;
  content: Buffer;
  text: string;
  sha256: string;
  sizeBytes: number;
}

export interface ListDirEntry {
  name: string;
  path: string;
  kind: "file" | "directory" | "other";
  sizeBytes: number | null;
}

export interface ListDirResult {
  dirPath: string;
  entries: ListDirEntry[];
}

export interface ScanDirBoundedOptions {
  /** Maximum raw directory entries to inspect in this directory. */
  maxEntries: number;
  /** Optional wall-clock duration budget (ms) measured from `startedAtMs` (or call start). */
  maxDurationMs?: number;
  /** Optional shared start timestamp (ms) for multi-directory scans sharing one deadline. */
  startedAtMs?: number;
  /** Clock provider (defaults to Date.now). */
  nowMs?: () => number;
}

export interface ScanDirBoundedResult {
  dirPath: string;
  entries: ListDirEntry[];
  /** Number of raw directory entries visited (including skipped entries, capped at maxEntries). */
  visitedCount: number;
  /** Number of entries skipped by security invariants (symlinks, hardlinks, sensitive/escaped paths). */
  skippedCount: number;
  /** True when scanning stopped early due to maxEntries or maxDurationMs before directory EOF. */
  truncated: boolean;
  /** Truncation reason when `truncated` is true. */
  truncatedReason: "max_entries_reached" | "max_duration_reached" | null;
}

export interface WriteFileOptions {
  /** Optional deterministic effect ID; auto-generated if omitted. */
  effectId?: string;
  /** Create missing parent directories inside the mounted folder (defaults to true). */
  createParents?: boolean;
  /** Declared Ring-0 effect class (defaults to `"reversible"`). */
  declaredClass?: EffectClass;
  /** Whether human explicitly pre-authorized an irreversible write (defaults to false). */
  authorizedByHuman?: boolean;
  /** Optional custom Ring-0 capability overriding capFactory. */
  cap?: CapToken;
}

export interface WriteFileResult {
  effectId: string;
  spaceId: string;
  compartmentId: string;
  targetPath: string;
  effectiveClass: EffectClass;
  state: EffectState;
  pendingApproval: boolean;
  preHash: string;
  postHash: string;
  preimagePath: string;
  originalExisted: boolean;
  conflictPath?: string;
  outcomeDetail?: string;
}

export interface UndoFileOptions {
  /** Optional deterministic Ring-0 effect ID for the compensating undo 2PC. */
  undoEffectId?: string;
  /** Whether a human explicitly authorized undo even if file exceeds Ring-0 prestateBudgetBytes. */
  authorizedByHuman?: boolean;
  /** Optional custom Ring-0 capability for the undo 2PC. */
  cap?: CapToken;
}

export type UndoFileResult =
  | {
      status: "Undone";
      effectId: string;
      undoEffectId: string;
      targetPath: string;
      restoredAction: "restored_content" | "deleted_created_file";
      preHash: string;
      postHash: string;
    }
  | {
      status: "ConflictPreservedUserEdit";
      effectId: string;
      targetPath: string;
      conflictPath: string;
      expectedPostHash: string;
      observedHash: string | null;
      originalExisted: boolean;
    }
  | {
      status: "PendingApproval";
      effectId: string;
      undoEffectId: string;
      targetPath: string;
      state: EffectState;
      effectiveClass: EffectClass;
    };

export interface PreimagePlaintextPayload {
  version: 1;
  effectId: string;
  spaceId: string;
  compartmentId: string;
  targetPath: string;
  /** Sentinel: false when target file did not exist prior to the write. */
  existed: boolean;
  /** Base64-encoded original file bytes (empty string when existed === false). */
  contentBase64: string;
  /** Original POSIX file mode bits when existed === true; null otherwise. */
  originalMode: number | null;
  /** SHA-256 hex of pre-write bytes (sha256("") when existed === false). */
  preHash: string;
  /** SHA-256 hex of post-write bytes. */
  postHash: string;
  capturedAtMs: number;
  undoneByEffectId: string | null;
  undoneAtMs: number | null;
}

export interface EncryptedPreimageEnvelope {
  version: 1;
  alg: "aes-256-gcm";
  kdf: "hkdf-sha256";
  spaceId: string;
  effectId: string;
  compartmentId: string;
  targetPath: string;
  saltHex: string;
  ivHex: string;
  tagHex: string;
  ctHex: string;
  createdAtMs: number;
}

export interface PreimageMetadata {
  effectId: string;
  compartmentId: string;
  targetPath: string;
  snapshotPath: string;
  createdAtMs: number;
}
