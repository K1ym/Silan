import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { IdSchema, MemoryEntrySchema, MemoryScopeSchema } from "../../contracts/src/index.ts";
import { isCompartmentShreddedInDb, linkExistingCheckpointCompartment } from "./checkpoints.ts";
import { findMatchingSuppression, normalizeForMatch } from "./query.ts";
import { mapMemoryEntryRow, mapSuppressionRow } from "./schema.ts";
import type { MemoryEntryRow, SuppressionRow } from "./schema.ts";
import {
  CompartmentShreddedError,
  MemoryArchivedError,
  MemorySuppressedError,
  MemoryValidationError,
} from "./types.ts";
import type {
  MemorySuppression,
  MemorySuppressionInput,
  ProjectedMemoryEntry,
  UpsertMemoryEntryInput,
} from "./types.ts";

export function upsertMemoryEntryInTx(
  db: DatabaseSync,
  input: UpsertMemoryEntryInput,
  now: number,
): ProjectedMemoryEntry {
  const id = input.id ?? `mem_${crypto.randomUUID()}`;
  const lineageId = input.lineageId ?? id;
  IdSchema.parse(lineageId);

  const recordedAtMs = input.recordedAtMs ?? now;
  const validFromMs = input.validFromMs ?? recordedAtMs;
  const validToMs = input.validToMs ?? null;
  const supersededAtMs = input.supersededAtMs ?? null;
  const expiresAtMs = input.expiresAtMs ?? null;

  if (expiresAtMs !== null) {
    if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs < 0) {
      throw new MemoryValidationError("expiresAtMs must be a non-negative safe integer or null");
    }
    if (expiresAtMs < validFromMs) {
      throw new MemoryValidationError("expiresAtMs must be >= validFromMs");
    }
  }

  const canonical = MemoryEntrySchema.parse({
    id,
    compartmentId: input.compartmentId,
    scope: input.scope,
    spaceId: input.spaceId ?? null,
    conversationId: input.conversationId ?? null,
    botId: input.botId ?? null,
    layer: input.layer,
    title: input.title,
    content: input.content,
    validFromMs,
    validToMs,
    recordedAtMs,
    supersededAtMs,
    provenance: input.provenance,
    worldScope: input.worldScope ?? "real",
    evidenceQuote: input.evidenceQuote,
    sourceRef: input.sourceRef,
    confidence: input.confidence,
    pinned: input.pinned ?? false,
    decayScore: input.decayScore ?? 1,
    tags: input.tags ?? [],
  });

  if (isCompartmentShreddedInDb(db, canonical.compartmentId)) {
    throw new CompartmentShreddedError(canonical.compartmentId, "memory_upsert");
  }

  const matchedSuppression = findMatchingSuppression(db, canonical);
  if (matchedSuppression) {
    throw new MemorySuppressedError(matchedSuppression.id, matchedSuppression.topicPattern);
  }

  const duplicate = db.prepare(`SELECT id FROM memory_entries WHERE id = ?`).get(canonical.id) as
    | { id: string }
    | undefined;
  if (duplicate) {
    throw new MemoryValidationError(`DuplicateMemoryEntryId: '${canonical.id}' already exists`);
  }

  const prevHead = db
    .prepare(
      `SELECT id, revision, compartment_id, scope, space_id, conversation_id, bot_id, lifecycle_state
       FROM memory_entries WHERE lineage_id = ? AND is_head = 1`,
    )
    .get(lineageId) as
    | {
        id: string;
        revision: number;
        compartment_id: string;
        scope: string;
        space_id: string | null;
        conversation_id: string | null;
        bot_id: string | null;
        lifecycle_state: string;
      }
    | undefined;

  let nextRevision = 1;
  if (prevHead) {
    if (
      prevHead.compartment_id !== canonical.compartmentId ||
      prevHead.scope !== canonical.scope ||
      prevHead.space_id !== (canonical.spaceId ?? null) ||
      prevHead.conversation_id !== (canonical.conversationId ?? null) ||
      prevHead.bot_id !== (canonical.botId ?? null)
    ) {
      throw new MemoryValidationError(
        `LineageBoundaryViolation: lineage '${lineageId}' cannot change compartment or scope identity`,
      );
    }
    if (prevHead.lifecycle_state === "archived") {
      throw new MemoryArchivedError(lineageId, prevHead.id);
    }
    nextRevision = prevHead.revision + 1;
    db.prepare(`UPDATE memory_entries SET is_head = 0, superseded_at = COALESCE(superseded_at, ?) WHERE id = ?`).run(
      recordedAtMs,
      prevHead.id,
    );
    db.prepare(`DELETE FROM memory_fts WHERE entry_id = ?`).run(prevHead.id);
  }

  const isHead = canonical.supersededAtMs === null ? 1 : 0;
  const truthVerified = input.truthVerified === true && Boolean(input.truthRecordId) ? 1 : 0;
  db.prepare(
    `INSERT INTO memory_entries(
       id, lineage_id, revision, is_head, compartment_id, scope, space_id, conversation_id, bot_id,
       layer, title, content, valid_from, valid_until, expires_at, recorded_at, superseded_at,
       provenance, world_scope, evidence_quote, source_ref, confidence, pinned, decay_score, tags_json, truth_record_id, truth_verified
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    canonical.id,
    lineageId,
    nextRevision,
    isHead,
    canonical.compartmentId,
    canonical.scope,
    canonical.spaceId ?? null,
    canonical.conversationId ?? null,
    canonical.botId ?? null,
    canonical.layer,
    canonical.title,
    canonical.content,
    canonical.validFromMs,
    canonical.validToMs,
    expiresAtMs,
    canonical.recordedAtMs,
    canonical.supersededAtMs,
    canonical.provenance,
    canonical.worldScope,
    canonical.evidenceQuote,
    canonical.sourceRef ?? null,
    canonical.confidence,
    canonical.pinned ? 1 : 0,
    canonical.decayScore,
    JSON.stringify(canonical.tags),
    input.truthRecordId ?? null,
    truthVerified,
  );

  if (isHead === 1) {
    db.prepare(
      `INSERT INTO memory_fts(entry_id, compartment_id, title, content, tags, evidence_quote)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      canonical.id,
      canonical.compartmentId,
      canonical.title,
      canonical.content,
      canonical.tags.join(" "),
      canonical.evidenceQuote,
    );
  }

  if (canonical.conversationId) {
    linkExistingCheckpointCompartment(
      db,
      canonical.conversationId,
      canonical.compartmentId,
      "produced",
      now,
      canonical.spaceId ?? null,
    );
  }

  const row = db.prepare(`SELECT * FROM memory_entries WHERE id = ?`).get(canonical.id) as unknown as MemoryEntryRow;
  return mapMemoryEntryRow(row);
}

export function insertMemorySuppression(
  db: DatabaseSync,
  input: MemorySuppressionInput,
  now: number,
): MemorySuppression {
  const scope = MemoryScopeSchema.parse(input.scope);
  const compartmentId = IdSchema.parse(input.compartmentId);
  if (isCompartmentShreddedInDb(db, compartmentId)) {
    throw new CompartmentShreddedError(compartmentId, "memory_suppression");
  }
  const topicPattern = input.topicPattern.trim();
  const reason = input.reason.trim();
  const createdBy = input.createdBy.trim();
  if (!normalizeForMatch(topicPattern) || !reason || !createdBy) {
    throw new MemoryValidationError("Suppression requires non-empty topicPattern, reason, and createdBy");
  }
  const id = input.id ? IdSchema.parse(input.id) : `sup_${crypto.randomUUID()}`;
  db.prepare(
    `INSERT INTO memory_suppressions(
       id, compartment_id, scope, space_id, conversation_id, bot_id,
       topic_pattern, reason, created_by, block_all_provenance, active, created_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
  ).run(
    id,
    compartmentId,
    scope,
    input.spaceId ?? null,
    input.conversationId ?? null,
    input.botId ?? null,
    topicPattern,
    reason,
    createdBy,
    input.blockAllProvenance ? 1 : 0,
    now,
  );
  const row = db.prepare(`SELECT * FROM memory_suppressions WHERE id = ?`).get(id) as unknown as SuppressionRow;
  return mapSuppressionRow(row);
}
