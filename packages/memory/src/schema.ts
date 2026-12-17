import type { DatabaseSync } from "node:sqlite";
import { MemoryEntrySchema } from "../../contracts/src/index.ts";
import type {
  MemoryAccessLogEntry,
  MemoryAccessOperation,
  MemorySuppression,
  ProjectedMemoryEntry,
} from "./types.ts";

export interface MemoryEntryRow {
  id: string;
  lineage_id: string;
  revision: number;
  is_head: number;
  compartment_id: string;
  scope: ProjectedMemoryEntry["scope"];
  space_id: string | null;
  conversation_id: string | null;
  bot_id: string | null;
  layer: ProjectedMemoryEntry["layer"];
  title: string;
  content: string;
  valid_from: number;
  valid_until: number | null;
  expires_at: number | null;
  recorded_at: number;
  superseded_at: number | null;
  provenance: ProjectedMemoryEntry["provenance"];
  world_scope: ProjectedMemoryEntry["worldScope"];
  evidence_quote: string;
  source_ref: string | null;
  confidence: number;
  pinned: number;
  decay_score: number;
  tags_json: string;
  truth_record_id: string | null;
}

export interface AccessLogRow {
  id: number;
  ts_ms: number;
  actor_id: string;
  operation: MemoryAccessOperation;
  layer: ProjectedMemoryEntry["layer"];
  caller_space_id: string | null;
  caller_conversation_id: string | null;
  target_memory_id: string | null;
  target_space_id: string | null;
  target_compartment_id: string | null;
  cross_space: number;
  allowed: number;
  result_count: number;
}

export interface SuppressionRow {
  id: string;
  compartment_id: string;
  scope: MemorySuppression["scope"];
  space_id: string | null;
  conversation_id: string | null;
  bot_id: string | null;
  topic_pattern: string;
  reason: string;
  created_by: string;
  block_all_provenance: number;
  active: number;
  created_at_ms: number;
}

export interface CheckpointRow {
  conversation_id: string;
  space_id: string | null;
  checkpoint_version: number;
  summary_text: string | null;
  snapshot_json: string | null;
  valid: number;
  invalidated_at_ms: number | null;
  invalidated_reason: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

export function initMemorySchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA secure_delete = ON;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS memory_entries (
      id TEXT PRIMARY KEY,
      lineage_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision >= 1),
      is_head INTEGER NOT NULL DEFAULT 1 CHECK(is_head IN (0, 1)),
      compartment_id TEXT NOT NULL,
      scope TEXT NOT NULL CHECK(scope IN ('global', 'space', 'conversation', 'bot', 'botInSpace')),
      space_id TEXT,
      conversation_id TEXT,
      bot_id TEXT,
      layer TEXT NOT NULL CHECK(layer IN ('L0', 'L1', 'L2')),
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      valid_from INTEGER NOT NULL,
      valid_until INTEGER,
      expires_at INTEGER,
      recorded_at INTEGER NOT NULL,
      superseded_at INTEGER,
      provenance TEXT NOT NULL CHECK(provenance IN ('stated', 'verified', 'claimed', 'inferred', 'peer')),
      world_scope TEXT NOT NULL CHECK(world_scope IN ('real', 'hypothetical', 'fictional', 'venting')),
      evidence_quote TEXT NOT NULL CHECK(length(trim(evidence_quote)) > 0),
      source_ref TEXT,
      confidence REAL NOT NULL CHECK(confidence >= 0 AND confidence <= 1),
      pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0, 1)),
      decay_score REAL NOT NULL DEFAULT 1 CHECK(decay_score >= 0 AND decay_score <= 1),
      tags_json TEXT NOT NULL DEFAULT '[]',
      truth_record_id TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_entries_lineage_head
      ON memory_entries(lineage_id)
      WHERE is_head = 1;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_entries_lineage_rev
      ON memory_entries(lineage_id, revision);

    CREATE INDEX IF NOT EXISTS idx_memory_entries_compartment
      ON memory_entries(compartment_id);

    CREATE INDEX IF NOT EXISTS idx_memory_entries_scope_space_layer
      ON memory_entries(scope, space_id, layer, is_head);

    CREATE INDEX IF NOT EXISTS idx_memory_entries_conversation
      ON memory_entries(conversation_id);

    CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
      entry_id UNINDEXED,
      compartment_id UNINDEXED,
      title,
      content,
      tags,
      evidence_quote,
      tokenize = 'unicode61'
    );

    CREATE TABLE IF NOT EXISTS memory_access_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts_ms INTEGER NOT NULL,
      actor_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      layer TEXT NOT NULL CHECK(layer IN ('L0', 'L1', 'L2')),
      caller_space_id TEXT,
      caller_conversation_id TEXT,
      target_memory_id TEXT,
      target_space_id TEXT,
      target_compartment_id TEXT,
      cross_space INTEGER NOT NULL DEFAULT 0 CHECK(cross_space IN (0, 1)),
      allowed INTEGER NOT NULL DEFAULT 1 CHECK(allowed IN (0, 1)),
      result_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_memory_access_log_cross_space
      ON memory_access_log(cross_space, ts_ms);

    CREATE INDEX IF NOT EXISTS idx_memory_access_log_target_compartment
      ON memory_access_log(target_compartment_id, caller_conversation_id);

    CREATE TABLE IF NOT EXISTS memory_suppressions (
      id TEXT PRIMARY KEY,
      compartment_id TEXT NOT NULL,
      scope TEXT NOT NULL CHECK(scope IN ('global', 'space', 'conversation', 'bot', 'botInSpace')),
      space_id TEXT,
      conversation_id TEXT,
      bot_id TEXT,
      topic_pattern TEXT NOT NULL CHECK(length(trim(topic_pattern)) > 0),
      reason TEXT NOT NULL,
      created_by TEXT NOT NULL,
      block_all_provenance INTEGER NOT NULL DEFAULT 0 CHECK(block_all_provenance IN (0, 1)),
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_memory_suppressions_compartment
      ON memory_suppressions(compartment_id);

    CREATE TABLE IF NOT EXISTS conversation_checkpoints (
      conversation_id TEXT PRIMARY KEY,
      space_id TEXT,
      checkpoint_version INTEGER NOT NULL DEFAULT 1,
      summary_text TEXT,
      snapshot_json TEXT,
      valid INTEGER NOT NULL DEFAULT 1 CHECK(valid IN (0, 1)),
      invalidated_at_ms INTEGER,
      invalidated_reason TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS checkpoint_compartments (
      conversation_id TEXT NOT NULL REFERENCES conversation_checkpoints(conversation_id) ON DELETE CASCADE,
      compartment_id TEXT NOT NULL,
      relation TEXT NOT NULL CHECK(relation IN ('read', 'produced')),
      recorded_at_ms INTEGER NOT NULL,
      PRIMARY KEY (conversation_id, compartment_id, relation)
    );

    CREATE INDEX IF NOT EXISTS idx_checkpoint_compartments_compartment
      ON checkpoint_compartments(compartment_id);
  `);
}

export function mapMemoryEntryRow(row: MemoryEntryRow): ProjectedMemoryEntry {
  const canonical = MemoryEntrySchema.parse({
    id: row.id,
    compartmentId: row.compartment_id,
    scope: row.scope,
    spaceId: row.space_id,
    conversationId: row.conversation_id,
    botId: row.bot_id,
    layer: row.layer,
    title: row.title,
    content: row.content,
    validFromMs: row.valid_from,
    validToMs: row.valid_until,
    recordedAtMs: row.recorded_at,
    supersededAtMs: row.superseded_at,
    provenance: row.provenance,
    worldScope: row.world_scope,
    evidenceQuote: row.evidence_quote,
    sourceRef: row.source_ref ?? undefined,
    confidence: row.confidence,
    pinned: row.pinned === 1,
    decayScore: row.decay_score,
    tags: JSON.parse(row.tags_json) as string[],
  });
  return {
    ...canonical,
    lineageId: row.lineage_id,
    revision: row.revision,
    isHead: row.is_head === 1,
    expiresAtMs: row.expires_at,
    truthRecordId: row.truth_record_id ?? undefined,
  };
}

export function mapAccessLogRow(row: AccessLogRow): MemoryAccessLogEntry {
  return {
    id: row.id,
    tsMs: row.ts_ms,
    actorId: row.actor_id,
    operation: row.operation,
    layer: row.layer,
    callerSpaceId: row.caller_space_id,
    callerConversationId: row.caller_conversation_id,
    targetMemoryId: row.target_memory_id,
    targetSpaceId: row.target_space_id,
    targetCompartmentId: row.target_compartment_id,
    crossSpace: row.cross_space === 1,
    allowed: row.allowed === 1,
    resultCount: row.result_count,
  };
}

export function mapSuppressionRow(row: SuppressionRow): MemorySuppression {
  return {
    id: row.id,
    compartmentId: row.compartment_id,
    scope: row.scope,
    spaceId: row.space_id,
    conversationId: row.conversation_id,
    botId: row.bot_id,
    topicPattern: row.topic_pattern,
    reason: row.reason,
    createdBy: row.created_by,
    blockAllProvenance: row.block_all_provenance === 1,
    active: row.active === 1,
    createdAtMs: row.created_at_ms,
  };
}
