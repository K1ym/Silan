import type { DatabaseSync } from "node:sqlite";
import { isNonNegativeSafeInt } from "./types.ts";

export const KERNEL_SCHEMA_VERSION = 2;

function readExistingSchemaVersion(db: DatabaseSync): number | null {
  const hasMeta = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'`)
    .get() as { name: string } | undefined;
  if (!hasMeta) return null;
  const row = db.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).get() as
    | { value: string }
    | undefined;
  if (!row) return null;
  const ver = Number(row.value);
  if (!Number.isInteger(ver) || ver < 1) {
    throw new Error(`CorruptSchemaVersion: ${String(row.value)}`);
  }
  return ver;
}

export function initKernelSchema(db: DatabaseSync, initialWallMs: number): void {
  if (!isNonNegativeSafeInt(initialWallMs)) {
    throw new Error(`InvalidClockReading: initial wall timestamp must be a non-negative safe integer`);
  }
  const existingVersion = readExistingSchemaVersion(db);
  if (existingVersion !== null && existingVersion > KERNEL_SCHEMA_VERSION) {
    throw new Error(`UnsupportedSchemaVersion: db=${existingVersion} > kernel=${KERNEL_SCHEMA_VERSION}`);
  }

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA secure_delete = ON;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS records (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT UNIQUE NOT NULL,
      dek_id TEXT NOT NULL,
      compartment TEXT NOT NULL,
      world_scope TEXT NOT NULL,
      modality TEXT NOT NULL,
      provenance TEXT NOT NULL,
      port_id TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      content_commit TEXT NOT NULL,
      chain_hash TEXT NOT NULL,
      iv BLOB,
      tag BLOB,
      ciphertext BLOB,
      hold_shred_state TEXT NOT NULL DEFAULT 'Active',
      taint_sources TEXT NOT NULL DEFAULT '[]',
      created_boot_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS key_wraps (
      dek_id TEXT NOT NULL,
      kek_id TEXT NOT NULL,
      wrapped_iv BLOB NOT NULL,
      wrapped_tag BLOB NOT NULL,
      wrapped_dek BLOB NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (dek_id, kek_id)
    );

    CREATE TABLE IF NOT EXISTS dep_edges (
      src_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      and_group INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (src_id, target_id, kind, and_group)
    );

    CREATE TABLE IF NOT EXISTS holds (
      hold_id TEXT PRIMARY KEY,
      record_id TEXT NOT NULL,
      holder TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS tombstones (
      record_id TEXT PRIMARY KEY,
      epoch INTEGER NOT NULL,
      reason TEXT NOT NULL
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS records_fts USING fts5(
      record_id UNINDEXED,
      body
    );

    CREATE TABLE IF NOT EXISTS effects (
      effect_id TEXT PRIMARY KEY,
      port_id TEXT NOT NULL,
      declared_class TEXT NOT NULL,
      effective_class TEXT NOT NULL,
      state TEXT NOT NULL,
      mutex_tuple TEXT NOT NULL,
      sink_id TEXT NOT NULL,
      idempotent INTEGER NOT NULL DEFAULT 0,
      probe_mode TEXT NOT NULL DEFAULT 'monotonic_cursor',
      pre_watermark TEXT,
      target_path TEXT,
      tmp_path TEXT,
      fs_uuid TEXT,
      pre_hash TEXT,
      post_hash TEXT,
      authorize_epoch INTEGER NOT NULL,
      exec_expires_boot_ms INTEGER NOT NULL,
      exec_boot_epoch INTEGER NOT NULL,
      exec_expires_wall_ms INTEGER NOT NULL,
      fencing_token INTEGER NOT NULL,
      request_out INTEGER NOT NULL DEFAULT 0,
      response_in INTEGER NOT NULL DEFAULT 0,
      retry_count INTEGER NOT NULL DEFAULT 0,
      reserved_json TEXT NOT NULL,
      exposure_json TEXT NOT NULL,
      witness_json TEXT,
      outcome_detail TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_effects_live_mutex
      ON effects(mutex_tuple)
      WHERE state IN ('Prepared', 'Authorized', 'Dispatched', 'OutcomeUnknown');

    CREATE TABLE IF NOT EXISTS egress_log (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      effect_id TEXT NOT NULL,
      sink_id TEXT NOT NULL,
      taint_labels TEXT NOT NULL,
      bits_charged REAL NOT NULL,
      ts_boot_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fiber_wakes (
      fiber_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      state TEXT NOT NULL,
      program_hash TEXT NOT NULL,
      authority_epoch INTEGER NOT NULL,
      compartment_epoch INTEGER NOT NULL,
      claimed_by TEXT,
      PRIMARY KEY (fiber_id, generation)
    );

    CREATE TABLE IF NOT EXISTS resource_ledger (
      dim TEXT PRIMARY KEY,
      spent REAL NOT NULL DEFAULT 0
    );
  `);

  const initMeta = (k: string, v: string) => {
    db.prepare(`INSERT OR IGNORE INTO meta(key, value) VALUES (?, ?)`).run(k, v);
  };
  initMeta("schema_version", String(KERNEL_SCHEMA_VERSION));
  initMeta("authority_epoch", "1");
  initMeta("compartment_epoch", "1");
  initMeta("fencing_seq", "0");
  initMeta("max_observed_wall_ts", String(initialWallMs));

  if (existingVersion !== null && existingVersion < 2) {
    migrateV1ToV2(db);
  } else {
    initMeta("boot_epoch", "1");
    initMeta("last_boot_id", "");
    initMeta("max_observed_boot_ms", "0");
  }
}

function migrateV1ToV2(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    const cols = db.prepare(`PRAGMA table_info(effects)`).all() as Array<{ name: string }>;
    const colNames = new Set(cols.map((c) => c.name));
    // Fail-closed defaults so legacy undispatched v1 rows without persisted leases/boot continuity cannot bypass expiry.
    if (!colNames.has("exec_expires_boot_ms")) {
      db.exec(`ALTER TABLE effects ADD COLUMN exec_expires_boot_ms INTEGER NOT NULL DEFAULT -1`);
    }
    if (!colNames.has("exec_boot_epoch")) {
      db.exec(`ALTER TABLE effects ADD COLUMN exec_boot_epoch INTEGER NOT NULL DEFAULT 0`);
    }
    if (!colNames.has("exec_expires_wall_ms")) {
      db.exec(`ALTER TABLE effects ADD COLUMN exec_expires_wall_ms INTEGER NOT NULL DEFAULT -1`);
    }
    db.prepare(`INSERT OR IGNORE INTO meta(key, value) VALUES ('boot_epoch', '1')`).run();
    db.prepare(`INSERT OR IGNORE INTO meta(key, value) VALUES ('last_boot_id', '')`).run();
    db.prepare(`INSERT OR IGNORE INTO meta(key, value) VALUES ('max_observed_boot_ms', '0')`).run();
    db.prepare(`INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version', '2')`).run();
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
