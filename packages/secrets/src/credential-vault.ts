import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { RotateSecretInput, SecretKind, SecretMetadata, StoreSecretInput } from "../../contracts/src/index.ts";
import { RotateSecretInputSchema, SecretMetadataSchema, StoreSecretInputSchema } from "../../contracts/src/index.ts";
import {
  atomicWriteSecretFile,
  ensureSecureDir,
  readSecretFileChecked,
  secureDeleteFile,
  zeroBuffer,
} from "./fs-atomic.ts";

export interface CredentialVaultOptions {
  dataDir?: string;
  secretsDir?: string;
  /** Optional external SQLite DB (must NEVER be Ring-0 kernel.sqlite). */
  db?: DatabaseSync;
  externalResolver?: (externalRef: string) => Promise<string> | string;
  nowMs?: () => number;
  onChange?: () => void;
}

interface CredentialRow {
  id: string;
  name: string;
  space_id: string | null;
  kind: SecretKind;
  external_ref: string | null;
  file_rel_path: string | null;
  version: number;
  revoked: number;
  created_at_ms: number;
  updated_at_ms: number;
  rotated_at_ms: number | null;
}

function rowToMetadata(row: CredentialRow): SecretMetadata {
  return SecretMetadataSchema.parse({
    id: row.id,
    name: row.name,
    spaceId: row.space_id,
    kind: row.kind,
    externalRef: row.external_ref,
    version: row.version,
    revoked: row.revoked === 1,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
    rotatedAtMs: row.rotated_at_ms,
  });
}

function enforceDbFilePermissions(dbPath: string): void {
  if (process.platform === "win32") return;
  for (const suffix of ["", "-wal", "-shm"]) {
    const p = `${dbPath}${suffix}`;
    if (fs.existsSync(p)) {
      const st = fs.lstatSync(p);
      if (st.isFile() && !st.isSymbolicLink()) {
        fs.chmodSync(p, 0o600);
      }
    }
  }
}

/**
 * Zero-plaintext SQLite metadata + 0600 per-secret file CredentialVault with strict space isolation.
 */
export class CredentialVault {
  readonly secretsDir: string;
  readonly valuesDir: string;
  readonly dbPath: string | null;

  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly externalResolver?: (externalRef: string) => Promise<string> | string;
  private readonly nowMs: () => number;
  private readonly onChange?: () => void;
  private closed = false;

  constructor(opts: CredentialVaultOptions) {
    const baseDir = opts.secretsDir ?? (opts.dataDir ? path.join(opts.dataDir, "secrets") : "");
    if (!baseDir) {
      throw new Error("CredentialVault requires either secretsDir or dataDir");
    }
    this.secretsDir = ensureSecureDir(baseDir);
    this.valuesDir = ensureSecureDir(path.join(this.secretsDir, "vals"));
    this.externalResolver = opts.externalResolver;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.onChange = opts.onChange;

    if (opts.db) {
      this.db = opts.db;
      this.ownsDb = false;
      this.dbPath = null;
    } else {
      this.dbPath = path.join(this.secretsDir, "vault-meta.sqlite");
      this.db = new DatabaseSync(this.dbPath);
      this.ownsDb = true;
    }

    this.initSchema();
    if (this.dbPath) enforceDbFilePermissions(this.dbPath);
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA secure_delete = ON;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS credential_metadata (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        space_id TEXT,
        kind TEXT NOT NULL,
        external_ref TEXT,
        file_rel_path TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        revoked INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        rotated_at_ms INTEGER
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_cred_active_scope_name
        ON credential_metadata(COALESCE(space_id, ''), name)
        WHERE revoked = 0;
    `);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("CredentialVaultClosed");
  }

  private resolveSafeValuePath(relPath: string): string {
    if (!/^[a-f0-9-]{36}\.sec$/.test(relPath)) {
      throw new Error("InvalidSecretFileRef: corrupted relative filename");
    }
    const full = path.resolve(this.valuesDir, relPath);
    if (path.dirname(full) !== this.valuesDir) {
      throw new Error("InvalidSecretFileRef: path traversal blocked");
    }
    return full;
  }

  private assertSpaceAccess(row: CredentialRow, callerSpaceId: string | null, allowGlobal: boolean): void {
    if (row.space_id !== null) {
      if (callerSpaceId === null || row.space_id !== callerSpaceId) {
        throw new Error("CrossSpaceCredentialAccessDenied: caller space cannot access this credential");
      }
      return;
    }
    if (callerSpaceId !== null && !allowGlobal) {
      throw new Error("GlobalCredentialAccessDenied: global credential fallback disabled");
    }
  }

  storeSecret(rawInput: StoreSecretInput): SecretMetadata {
    this.assertOpen();
    const input = StoreSecretInputSchema.parse(rawInput);
    const id = `sec_${crypto.randomUUID()}`;
    const now = this.nowMs();
    let relPath: string | null = null;
    let writtenPath: string | null = null;

    if (input.value !== undefined) {
      relPath = `${crypto.randomUUID()}.sec`;
      writtenPath = this.resolveSafeValuePath(relPath);
      const buf = Buffer.from(input.value, "utf8");
      try {
        atomicWriteSecretFile(writtenPath, buf);
      } finally {
        zeroBuffer(buf);
      }
    }

    try {
      this.db
        .prepare(
          `INSERT INTO credential_metadata(
             id, name, space_id, kind, external_ref, file_rel_path, version, revoked, created_at_ms, updated_at_ms, rotated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?, ?, NULL)`,
        )
        .run(
          id,
          input.name,
          input.spaceId,
          input.kind,
          input.externalRef ?? null,
          relPath,
          now,
          now,
        );
    } catch (err) {
      if (writtenPath) {
        try {
          secureDeleteFile(writtenPath);
        } catch {
          // Best-effort rollback of unreferenced secret file
        }
      }
      const msg = err instanceof Error ? err.message : "storage failed";
      throw new Error(`StoreSecretFailed: ${msg.includes("UNIQUE") ? "duplicate active secret name in scope" : "database error"}`);
    }

    if (this.dbPath) enforceDbFilePermissions(this.dbPath);
    this.onChange?.();
    const row = this.db.prepare(`SELECT * FROM credential_metadata WHERE id = ?`).get(id) as unknown as CredentialRow;
    return rowToMetadata(row);
  }

  listMetadata(opts: { spaceId: string | null; includeGlobal?: boolean; includeRevoked?: boolean }): SecretMetadata[] {
    this.assertOpen();
    const includeGlobal = opts.includeGlobal ?? false;
    const includeRevoked = opts.includeRevoked ?? false;
    const revokedClause = includeRevoked ? "" : " AND revoked = 0";

    let rows: CredentialRow[];
    if (opts.spaceId === null) {
      rows = this.db
        .prepare(`SELECT * FROM credential_metadata WHERE space_id IS NULL${revokedClause} ORDER BY created_at_ms ASC`)
        .all() as unknown as CredentialRow[];
    } else if (includeGlobal) {
      rows = this.db
        .prepare(
          `SELECT * FROM credential_metadata WHERE (space_id = ? OR space_id IS NULL)${revokedClause} ORDER BY created_at_ms ASC`,
        )
        .all(opts.spaceId) as unknown as CredentialRow[];
    } else {
      rows = this.db
        .prepare(`SELECT * FROM credential_metadata WHERE space_id = ?${revokedClause} ORDER BY created_at_ms ASC`)
        .all(opts.spaceId) as unknown as CredentialRow[];
    }
    return rows.map(rowToMetadata);
  }

  getMetadata(id: string, callerSpaceId: string | null, opts?: { allowGlobal?: boolean }): SecretMetadata {
    this.assertOpen();
    const row = this.db.prepare(`SELECT * FROM credential_metadata WHERE id = ?`).get(id) as
      | CredentialRow
      | undefined;
    if (!row) throw new Error("CredentialNotFound");
    this.assertSpaceAccess(row, callerSpaceId, opts?.allowGlobal ?? true);
    return rowToMetadata(row);
  }

  rotateSecret(id: string, rawInput: RotateSecretInput): SecretMetadata {
    this.assertOpen();
    const input = RotateSecretInputSchema.parse(rawInput);
    const row = this.db.prepare(`SELECT * FROM credential_metadata WHERE id = ?`).get(id) as
      | CredentialRow
      | undefined;
    if (!row) throw new Error("CredentialNotFound");
    // Rotation requires exact scope owner (global secrets require callerSpaceId === null).
    if (row.space_id !== input.callerSpaceId) {
      throw new Error("CrossSpaceCredentialAccessDenied: caller space cannot rotate this credential");
    }
    if (row.revoked === 1) {
      throw new Error("CredentialRevoked: cannot rotate revoked credential");
    }

    const now = this.nowMs();
    const oldRelPath = row.file_rel_path;
    let newRelPath: string | null = row.file_rel_path;
    let nextExternalRef: string | null = input.externalRef ?? row.external_ref;

    if (input.value !== undefined) {
      // Allocate a fresh file on rotation so the previous value file can be securely overwritten & deleted.
      const targetRel = `${crypto.randomUUID()}.sec`;
      const targetFull = this.resolveSafeValuePath(targetRel);
      const buf = Buffer.from(input.value, "utf8");
      try {
        atomicWriteSecretFile(targetFull, buf);
      } finally {
        zeroBuffer(buf);
      }
      newRelPath = targetRel;
      if (input.externalRef === undefined) nextExternalRef = null;
    } else if (input.externalRef !== undefined) {
      newRelPath = null;
    }

    this.db
      .prepare(
        `UPDATE credential_metadata
         SET external_ref = ?, file_rel_path = ?, version = version + 1, updated_at_ms = ?, rotated_at_ms = ?
         WHERE id = ?`,
      )
      .run(nextExternalRef, newRelPath, now, now, id);

    if (oldRelPath && oldRelPath !== newRelPath) {
      secureDeleteFile(this.resolveSafeValuePath(oldRelPath));
    }

    this.onChange?.();
    const updated = this.db.prepare(`SELECT * FROM credential_metadata WHERE id = ?`).get(id) as unknown as CredentialRow;
    return rowToMetadata(updated);
  }

  revokeSecret(id: string, callerSpaceId: string | null): SecretMetadata {
    this.assertOpen();
    const row = this.db.prepare(`SELECT * FROM credential_metadata WHERE id = ?`).get(id) as
      | CredentialRow
      | undefined;
    if (!row) throw new Error("CredentialNotFound");
    if (row.space_id !== callerSpaceId) {
      throw new Error("CrossSpaceCredentialAccessDenied: caller space cannot revoke this credential");
    }

    const now = this.nowMs();
    if (row.file_rel_path) {
      secureDeleteFile(this.resolveSafeValuePath(row.file_rel_path));
    }
    this.db
      .prepare(`UPDATE credential_metadata SET revoked = 1, file_rel_path = NULL, updated_at_ms = ? WHERE id = ?`)
      .run(now, id);

    this.onChange?.();
    const updated = this.db.prepare(`SELECT * FROM credential_metadata WHERE id = ?`).get(id) as unknown as CredentialRow;
    return rowToMetadata(updated);
  }

  /** Pre-flight integrity check safe to run BEFORE Ring-0 KEK destruction. */
  assertPurgeReady(): void {
    this.assertOpen();
    for (const dir of [this.secretsDir, this.valuesDir]) {
      try {
        const st = fs.lstatSync(dir);
        if (st.isSymbolicLink() || !st.isDirectory()) {
          throw new Error(`InsecureSecretDir: '${path.basename(dir)}' is a symlink or non-directory`);
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    }
  }

  /**
   * Compartment-shred coupled erasure (`R3-NB-2`):
   * securely deletes every `.sec` value file AND removes ALL `credential_metadata` rows
   * (both active AND previously revoked) belonging to `spaceId`, followed by strict
   * WAL TRUNCATE + VACUUM so zero credential names, external refs, or values survive on disk.
   * Tampered symlinks inside `vals/` are safely unlinked without following their target and
   * reported in `tamperedSecretFiles` instead of aborting downstream compartment purges.
   */
  purgeSpaceCredentials(spaceId: string): {
    revokedCount: number;
    purgedMetadataRows: number;
    tamperedSecretFiles: string[];
  } {
    this.assertPurgeReady();
    if (!spaceId || !spaceId.trim()) {
      throw new Error("InvalidSpaceId: spaceId must be non-empty for credential purge");
    }
    const rows = this.db
      .prepare(`SELECT * FROM credential_metadata WHERE space_id = ?`)
      .all(spaceId) as unknown as CredentialRow[];

    let revokedCount = 0;
    const tamperedSecretFiles: string[] = [];
    for (const row of rows) {
      if (row.file_rel_path) {
        try {
          const valPath = this.resolveSafeValuePath(row.file_rel_path);
          const st = fs.lstatSync(valPath);
          if (st.isSymbolicLink() || st.nlink > 1) {
            // Never follow symlink or zero-fill a hard-linked shared inode; unlink entry itself and alert.
            fs.unlinkSync(valPath);
            tamperedSecretFiles.push(row.file_rel_path);
          } else if (!st.isFile()) {
            tamperedSecretFiles.push(row.file_rel_path);
          } else {
            secureDeleteFile(valPath);
          }
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
            tamperedSecretFiles.push(row.file_rel_path);
          }
        }
      }
      if (row.revoked === 0) revokedCount += 1;
    }

    let purgedMetadataRows = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const del = this.db.prepare(`DELETE FROM credential_metadata WHERE space_id = ?`).run(spaceId);
      purgedMetadataRows = Number(del.changes);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    // Always run strict WAL TRUNCATE + VACUUM unconditionally so retries after a busy reader scrub WAL residue (R2-B1).
    const ck1 = this.db.prepare(`PRAGMA wal_checkpoint(TRUNCATE)`).get() as
      | { busy?: number; log?: number; checkpointed?: number }
      | undefined;
    if (ck1 && Number(ck1.busy ?? 0) !== 0) {
      const err = new Error(`IncompletePurgeError: vault WAL checkpoint busy for space '${spaceId}'`);
      err.name = "IncompletePurgeError";
      throw err;
    }
    this.db.exec(`VACUUM`);
    const ck2 = this.db.prepare(`PRAGMA wal_checkpoint(TRUNCATE)`).get() as
      | { busy?: number; log?: number; checkpointed?: number }
      | undefined;
    if (ck2 && Number(ck2.busy ?? 0) !== 0) {
      const err = new Error(`IncompletePurgeError: post-VACUUM vault WAL checkpoint busy for space '${spaceId}'`);
      err.name = "IncompletePurgeError";
      throw err;
    }
    if (this.dbPath) enforceDbFilePermissions(this.dbPath);

    this.onChange?.();
    return { revokedCount, purgedMetadataRows, tamperedSecretFiles };
  }

  /**
   * Resolves secret plaintext strictly for last-millisecond local runtime injection.
   * Enforces server-side space isolation and rejects revoked credentials.
   */
  async resolveSecretValue(opts: {
    id?: string;
    name?: string;
    callerSpaceId: string | null;
    allowGlobal?: boolean;
    caseInsensitive?: boolean;
  }): Promise<{ metadata: SecretMetadata; value: string }> {
    this.assertOpen();
    const allowGlobal = opts.allowGlobal ?? true;
    const caseInsensitive = opts.caseInsensitive === true;
    let row: CredentialRow | undefined;

    if (opts.id) {
      row = this.db.prepare(`SELECT * FROM credential_metadata WHERE id = ?`).get(opts.id) as
        | CredentialRow
        | undefined;
      if (!row) throw new Error("CredentialNotFound");
      this.assertSpaceAccess(row, opts.callerSpaceId, allowGlobal);
    } else if (opts.name) {
      if (opts.callerSpaceId !== null) {
        row = this.db
          .prepare(`SELECT * FROM credential_metadata WHERE space_id = ? AND name = ? AND revoked = 0`)
          .get(opts.callerSpaceId, opts.name) as CredentialRow | undefined;
        if (!row && caseInsensitive) {
          row = this.db
            .prepare(
              `SELECT * FROM credential_metadata
               WHERE space_id = ? AND LOWER(name) = LOWER(?) AND revoked = 0
               ORDER BY updated_at_ms DESC, created_at_ms DESC, id DESC LIMIT 1`,
            )
            .get(opts.callerSpaceId, opts.name) as CredentialRow | undefined;
        }
      }
      if (!row && (opts.callerSpaceId === null || allowGlobal)) {
        row = this.db
          .prepare(`SELECT * FROM credential_metadata WHERE space_id IS NULL AND name = ? AND revoked = 0`)
          .get(opts.name) as CredentialRow | undefined;
        if (!row && caseInsensitive) {
          row = this.db
            .prepare(
              `SELECT * FROM credential_metadata
               WHERE space_id IS NULL AND LOWER(name) = LOWER(?) AND revoked = 0
               ORDER BY updated_at_ms DESC, created_at_ms DESC, id DESC LIMIT 1`,
            )
            .get(opts.name) as CredentialRow | undefined;
        }
      }
      if (!row) {
        const existsOtherSpace = caseInsensitive
          ? this.db
              .prepare(`SELECT id FROM credential_metadata WHERE LOWER(name) = LOWER(?) AND revoked = 0 LIMIT 1`)
              .get(opts.name)
          : this.db
              .prepare(`SELECT id FROM credential_metadata WHERE name = ? AND revoked = 0 LIMIT 1`)
              .get(opts.name);
        if (existsOtherSpace) {
          throw new Error("CrossSpaceCredentialAccessDenied: caller space cannot access this credential");
        }
        throw new Error("CredentialNotFound");
      }
    } else {
      throw new Error("InvalidCredentialLookup: either id or name is required");
    }

    if (row.revoked === 1) {
      throw new Error("CredentialRevoked");
    }

    const metadata = rowToMetadata(row);
    if (row.file_rel_path) {
      const buf = readSecretFileChecked(this.resolveSafeValuePath(row.file_rel_path));
      try {
        return { metadata, value: buf.toString("utf8") };
      } finally {
        zeroBuffer(buf);
      }
    }
    if (row.external_ref) {
      if (!this.externalResolver) {
        throw new Error("ExternalRefResolverUnavailable: no external secret resolver configured");
      }
      const value = await this.externalResolver(row.external_ref);
      return { metadata, value };
    }
    throw new Error("CredentialValueUnavailable");
  }

  /**
   * Internal daemon helper: returns active local secret values (keyed by unique credential id)
   * solely to hydrate OutputRedactor.
   */
  exportActiveRedactionEntries(
    scope?: { spaceId: string | null; includeGlobal?: boolean },
  ): Array<{ id: string; name: string; value: string }> {
    this.assertOpen();
    let rows: Array<{ id: string; name: string; file_rel_path: string }>;
    if (!scope) {
      rows = this.db
        .prepare(`SELECT id, name, file_rel_path FROM credential_metadata WHERE revoked = 0 AND file_rel_path IS NOT NULL`)
        .all() as Array<{ id: string; name: string; file_rel_path: string }>;
    } else if (scope.spaceId === null) {
      rows = this.db
        .prepare(
          `SELECT id, name, file_rel_path FROM credential_metadata WHERE revoked = 0 AND file_rel_path IS NOT NULL AND space_id IS NULL`,
        )
        .all() as Array<{ id: string; name: string; file_rel_path: string }>;
    } else if (scope.includeGlobal !== false) {
      rows = this.db
        .prepare(
          `SELECT id, name, file_rel_path FROM credential_metadata WHERE revoked = 0 AND file_rel_path IS NOT NULL AND (space_id = ? OR space_id IS NULL)`,
        )
        .all(scope.spaceId) as Array<{ id: string; name: string; file_rel_path: string }>;
    } else {
      rows = this.db
        .prepare(
          `SELECT id, name, file_rel_path FROM credential_metadata WHERE revoked = 0 AND file_rel_path IS NOT NULL AND space_id = ?`,
        )
        .all(scope.spaceId) as Array<{ id: string; name: string; file_rel_path: string }>;
    }
    const entries: Array<{ id: string; name: string; value: string }> = [];
    for (const r of rows) {
      try {
        const full = this.resolveSafeValuePath(r.file_rel_path);
        const buf = readSecretFileChecked(full);
        try {
          entries.push({ id: r.id, name: r.name, value: buf.toString("utf8") });
        } finally {
          zeroBuffer(buf);
        }
      } catch {
        // Isolate tampered/missing foreign .sec files so they cannot DoS redactor sync, boot, or unrelated space shred.
      }
    }
    return entries;
  }

  close(): void {
    if (this.closed) return;
    if (this.ownsDb) this.db.close();
    this.closed = true;
  }
}
