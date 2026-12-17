import type { DatabaseSync } from "node:sqlite";

export const KERNEL_SCHEMA_VERSION = 1;

export function initKernelSchema(db: DatabaseSync, initialWallMs: number): void {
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
}
