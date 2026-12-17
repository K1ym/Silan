import type { DatabaseSync } from "node:sqlite";
import { IdSchema } from "../../contracts/src/index.ts";
import type { CheckpointRow } from "./schema.ts";
import { CrossSpaceCheckpointError, IncompletePurgeError } from "./types.ts";
import type {
  ConversationCheckpoint,
  PurgeCompartmentResult,
  SaveCheckpointInput,
} from "./types.ts";

/**
 * Executes PRAGMA wal_checkpoint(TRUNCATE) + optional VACUUM + post-VACUUM WAL truncate,
 * inspecting the checkpoint status row and failing closed with IncompletePurgeError if
 * any concurrent reader prevented full WAL truncation (never silently leaving plaintext in -wal).
 */
export function runStrictWalTruncateAndVacuum(
  db: DatabaseSync,
  label: string,
  opts?: { skipVacuum?: boolean },
): void {
  const assertTruncated = (stage: string): void => {
    const row = db.prepare(`PRAGMA wal_checkpoint(TRUNCATE)`).get() as
      | { busy?: number; log?: number; checkpointed?: number }
      | undefined;
    if (!row) return;
    const busy = Number(row.busy ?? 0);
    const log = Number(row.log ?? 0);
    const checkpointed = Number(row.checkpointed ?? 0);
    // In-memory / non-WAL DBs return busy=0, log=-1, checkpointed=-1.
    if (busy !== 0 || (log > 0 && checkpointed < log)) {
      throw new IncompletePurgeError(`${label}:${stage}`, busy, log, checkpointed);
    }
  };

  assertTruncated("pre_vacuum");
  if (!opts?.skipVacuum) {
    try {
      db.exec(`VACUUM`);
    } catch (err) {
      throw new IncompletePurgeError(
        `${label}:vacuum:${err instanceof Error ? err.message : String(err)}`,
        1,
        -1,
        -1,
      );
    }
    assertTruncated("post_vacuum");
  }
}

export function linkExistingCheckpointCompartment(
  db: DatabaseSync,
  conversationId: string,
  compartmentId: string,
  relation: "read" | "produced",
  tsMs: number,
  callerSpaceId?: string | null,
): void {
  const exists = db
    .prepare(`SELECT conversation_id, space_id FROM conversation_checkpoints WHERE conversation_id = ?`)
    .get(conversationId) as { conversation_id: string; space_id: string | null } | undefined;
  if (!exists) return;
  // Never allow another space's memory write or read to attach its compartment to a foreign checkpoint.
  if (callerSpaceId !== undefined && (exists.space_id ?? null) !== (callerSpaceId ?? null)) {
    return;
  }
  db.prepare(
    `INSERT OR IGNORE INTO checkpoint_compartments(conversation_id, compartment_id, relation, recorded_at_ms)
     VALUES (?, ?, ?, ?)`,
  ).run(conversationId, compartmentId, relation, tsMs);
}

export function readCheckpoint(db: DatabaseSync, conversationId: string): ConversationCheckpoint | null {
  const row = db
    .prepare(`SELECT * FROM conversation_checkpoints WHERE conversation_id = ?`)
    .get(conversationId) as CheckpointRow | undefined;
  if (!row) return null;
  const cmps = db
    .prepare(
      `SELECT DISTINCT compartment_id FROM checkpoint_compartments WHERE conversation_id = ? ORDER BY compartment_id ASC`,
    )
    .all(conversationId) as Array<{ compartment_id: string }>;
  return {
    conversationId: row.conversation_id,
    spaceId: row.space_id,
    checkpointVersion: row.checkpoint_version,
    summaryText: row.summary_text,
    snapshot: row.snapshot_json ? (JSON.parse(row.snapshot_json) as Record<string, unknown>) : null,
    valid: row.valid === 1,
    invalidatedAtMs: row.invalidated_at_ms,
    invalidatedReason: row.invalidated_reason,
    touchedCompartments: cmps.map((c) => c.compartment_id),
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

export function saveCheckpointInTx(
  db: DatabaseSync,
  input: SaveCheckpointInput,
  now: number,
): ConversationCheckpoint {
  const conversationId = IdSchema.parse(input.conversationId);
  const spaceId = input.spaceId ?? null;

  const existing = db
    .prepare(`SELECT space_id, checkpoint_version, created_at_ms FROM conversation_checkpoints WHERE conversation_id = ?`)
    .get(conversationId) as { space_id: string | null; checkpoint_version: number; created_at_ms: number } | undefined;

  if (existing && existing.space_id !== spaceId) {
    throw new CrossSpaceCheckpointError(conversationId);
  }

  const nextVersion = existing ? existing.checkpoint_version + 1 : 1;
  const createdAtMs = existing ? existing.created_at_ms : now;

  db.prepare(
    `INSERT INTO conversation_checkpoints(
       conversation_id, space_id, checkpoint_version, summary_text, snapshot_json,
       valid, invalidated_at_ms, invalidated_reason, created_at_ms, updated_at_ms
     ) VALUES (?, ?, ?, ?, ?, 1, NULL, NULL, ?, ?)
     ON CONFLICT(conversation_id) DO UPDATE SET
       space_id = excluded.space_id,
       checkpoint_version = excluded.checkpoint_version,
       summary_text = excluded.summary_text,
       snapshot_json = excluded.snapshot_json,
       valid = 1,
       invalidated_at_ms = NULL,
       invalidated_reason = NULL,
       updated_at_ms = excluded.updated_at_ms`,
  ).run(
    conversationId,
    spaceId,
    nextVersion,
    input.summaryText,
    input.snapshot ? JSON.stringify(input.snapshot) : null,
    createdAtMs,
    now,
  );

  const readCompartments = new Set<string>(input.touchedCompartments ?? []);
  const readRows = (
    spaceId !== null
      ? db
          .prepare(
            `SELECT DISTINCT target_compartment_id FROM memory_access_log
             WHERE caller_conversation_id = ? AND allowed = 1 AND target_compartment_id IS NOT NULL
               AND caller_space_id = ?`,
          )
          .all(conversationId, spaceId)
      : db
          .prepare(
            `SELECT DISTINCT target_compartment_id FROM memory_access_log
             WHERE caller_conversation_id = ? AND allowed = 1 AND target_compartment_id IS NOT NULL
               AND caller_space_id IS NULL`,
          )
          .all(conversationId)
  ) as Array<{ target_compartment_id: string }>;
  for (const r of readRows) readCompartments.add(r.target_compartment_id);

  const producedRows = (
    spaceId !== null
      ? db
          .prepare(`SELECT DISTINCT compartment_id FROM memory_entries WHERE conversation_id = ? AND space_id = ?`)
          .all(conversationId, spaceId)
      : db
          .prepare(`SELECT DISTINCT compartment_id FROM memory_entries WHERE conversation_id = ? AND space_id IS NULL`)
          .all(conversationId)
  ) as Array<{ compartment_id: string }>;

  for (const cmpId of readCompartments) {
    db.prepare(
      `INSERT OR IGNORE INTO checkpoint_compartments(conversation_id, compartment_id, relation, recorded_at_ms)
       VALUES (?, ?, 'read', ?)`,
    ).run(conversationId, cmpId, now);
  }
  for (const r of producedRows) {
    db.prepare(
      `INSERT OR IGNORE INTO checkpoint_compartments(conversation_id, compartment_id, relation, recorded_at_ms)
       VALUES (?, ?, 'produced', ?)`,
    ).run(conversationId, r.compartment_id, now);
  }

  return readCheckpoint(db, conversationId)!;
}

/**
 * Executes the atomic intra-transaction purge of a compartment's projection rows,
 * FTS5 segment optimization, and selective invalidation of affected conversation checkpoints.
 */
export function purgeCompartmentInTx(
  db: DatabaseSync,
  compartmentId: string,
  now: number,
  onPurgeCompartmentInTx?: (compartmentId: string, db: DatabaseSync) => void,
): PurgeCompartmentResult {
  const validCompartment = IdSchema.parse(compartmentId);
  const affectedConvIds = new Set<string>();

  const fromCheckpoints = db
    .prepare(`SELECT DISTINCT conversation_id FROM checkpoint_compartments WHERE compartment_id = ?`)
    .all(validCompartment) as Array<{ conversation_id: string }>;
  for (const r of fromCheckpoints) affectedConvIds.add(r.conversation_id);

  const fromAccessLog = db
    .prepare(
      `SELECT DISTINCT l.caller_conversation_id
       FROM memory_access_log l
       JOIN conversation_checkpoints c ON c.conversation_id = l.caller_conversation_id
       WHERE l.target_compartment_id = ? AND l.allowed = 1 AND l.caller_conversation_id IS NOT NULL
         AND ((c.space_id IS NULL AND l.caller_space_id IS NULL) OR c.space_id = l.caller_space_id)`,
    )
    .all(validCompartment) as Array<{ caller_conversation_id: string }>;
  for (const r of fromAccessLog) affectedConvIds.add(r.caller_conversation_id);

  const fromEntries = db
    .prepare(
      `SELECT DISTINCT e.conversation_id
       FROM memory_entries e
       JOIN conversation_checkpoints c ON c.conversation_id = e.conversation_id
       WHERE e.compartment_id = ? AND e.conversation_id IS NOT NULL
         AND ((c.space_id IS NULL AND e.space_id IS NULL) OR c.space_id = e.space_id)`,
    )
    .all(validCompartment) as Array<{ conversation_id: string }>;
  for (const r of fromEntries) affectedConvIds.add(r.conversation_id);

  const ftsDel = db.prepare(`DELETE FROM memory_fts WHERE compartment_id = ?`).run(validCompartment);
  const entryDel = db.prepare(`DELETE FROM memory_entries WHERE compartment_id = ?`).run(validCompartment);
  const supDel = db.prepare(`DELETE FROM memory_suppressions WHERE compartment_id = ?`).run(validCompartment);

  const invalidatedConversationIds: string[] = [];
  for (const convId of [...affectedConvIds].sort()) {
    const res = db
      .prepare(
        `UPDATE conversation_checkpoints
         SET valid = 0,
             summary_text = NULL,
             snapshot_json = NULL,
             invalidated_at_ms = ?,
             invalidated_reason = 'compartment_shred',
             updated_at_ms = ?
         WHERE conversation_id = ?`,
      )
      .run(now, now, convId);
    if (Number(res.changes) > 0) {
      invalidatedConversationIds.push(convId);
    }
  }

  db.prepare(`DELETE FROM checkpoint_compartments WHERE compartment_id = ?`).run(validCompartment);
  onPurgeCompartmentInTx?.(validCompartment, db);

  // Merge FTS5 segments in the same transaction to purge inverted-index shadow tables
  db.exec(`INSERT INTO memory_fts(memory_fts) VALUES('optimize')`);

  return {
    compartmentId: validCompartment,
    deletedEntries: Number(entryDel.changes),
    deletedFtsRows: Number(ftsDel.changes),
    deletedSuppressions: Number(supDel.changes),
    invalidatedConversationIds,
  };
}
