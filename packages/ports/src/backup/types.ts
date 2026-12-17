import type {
  Commitment,
  Deliberation,
  LivingSynthesis,
  MemoryEntry,
  Space,
  TensionCard,
} from "../../../contracts/src/index.ts";
import type { ClockSource } from "../../../kernel/src/index.ts";
import type { OutputRedactor } from "../../../secrets/src/index.ts";

export class BackupValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "BackupValidationError";
    this.code = code;
  }
}

export class BackupAuthenticationError extends Error {
  readonly code = "backup_authentication_failed";

  constructor(message = "Encrypted backup authentication failed (wrong passphrase or tampered archive)") {
    super(message);
    this.name = "BackupAuthenticationError";
  }
}

export class BackupIntegrityError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "BackupIntegrityError";
    this.code = code;
  }
}

export class RestoreTargetNotEmptyError extends Error {
  readonly code = "restore_target_not_empty";

  constructor(targetDir: string) {
    super(`RestoreTargetNotEmpty: refusing to restore into non-empty directory '${targetDir}'`);
    this.name = "RestoreTargetNotEmptyError";
  }
}

export interface CreateEncryptedBackupOptions {
  /** Source Silan data directory (containing kernel.sqlite, daemon.sqlite, cognition.sqlite, etc.). */
  dataDir: string;
  /** Destination encrypted archive file path (e.g. /backups/silan-2026.slnbk). */
  outputPath: string;
  /** Passphrase for scrypt key derivation (>= 8 characters). */
  passphrase: string;
  /**
   * Strict secret boundary: defaults to `false` (strictly excludes `master.key`, `secrets/`, and `*.sec`).
   * Only set to `true` when explicitly opting in to back up local secret material.
   */
  includeSecrets?: boolean;
  /** scrypt work factor N (must be power of 2 >= 16384; defaults to 16384). */
  scryptN?: number;
  /** Max uncompressed payload ceiling (default 256 MB, matches restoreEncryptedBackup default). */
  maxUncompressedBytes?: number;
  nowMs?: () => number;
}

export interface RestoreEncryptedBackupOptions {
  /** Path to encrypted archive file created by createEncryptedBackup. */
  archivePath: string;
  /** Clean destination directory (must not exist or must be strictly empty). */
  targetDir: string;
  /** Passphrase used during createEncryptedBackup. */
  passphrase: string;
  /** Max decompressed archive payload bytes (zip-bomb protection; default 256 MB). */
  maxUncompressedBytes?: number;
  /** Optional clock for Ring-0 Microkernel post-restore chain validation. */
  clock?: ClockSource;
}

export interface ExportableNoteBlock {
  readonly id: string;
  readonly kind?: string;
  readonly author?: string;
  readonly text: string;
}

export interface ExportableNote {
  readonly id: string;
  readonly spaceId: string;
  readonly title: string;
  readonly markdown?: string;
  readonly blocks?: readonly ExportableNoteBlock[];
  readonly tags?: readonly string[];
  readonly revision?: number;
  readonly createdAtMs?: number;
  readonly updatedAtMs?: number;
}

export interface OpenExportSources {
  readonly spaces?: readonly Space[];
  readonly notes?: readonly ExportableNote[];
  readonly memories?: readonly MemoryEntry[];
  readonly syntheses?: readonly LivingSynthesis[];
  readonly deliberations?: readonly Deliberation[];
  readonly commitments?: readonly Commitment[];
  readonly tensions?: readonly TensionCard[];
}

export interface ExportOpenArchiveOptions {
  /** Optional Silan data directory to read SQLite stores from (never touches secrets/). */
  dataDir?: string;
  /** Target output directory for human-readable Markdown + JSON export. */
  outputDir: string;
  /** Optional explicit entity collections (merged with or used instead of dataDir SQLite reads). */
  sources?: OpenExportSources;
  /** Optional OutputRedactor to scrub any active vault secret strings from exported text. */
  redactor?: OutputRedactor;
  nowMs?: () => number;
}
