import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Commitment, DaemonEvent, DaemonEventType } from "../../../packages/contracts/src/index.ts";
import {
  CommitmentDirectionSchema,
  CommitmentPostureSchema,
  CommitmentStatusSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  SpaceIdSchema,
} from "../../../packages/contracts/src/index.ts";
import { runStrictWalTruncateAndVacuum } from "../../../packages/memory/src/index.ts";
import type { ChatTurnRecord, ChatTurnRow, CommitmentRow } from "./store-mappers.ts";
import { mapChatTurnRow, mapCommitmentRow } from "./store-mappers.ts";

export const CreateCommitmentInputSchema = z
  .object({
    id: IdSchema.optional(),
    spaceId: SpaceIdSchema,
    direction: CommitmentDirectionSchema.default("owed_by_me"),
    posture: CommitmentPostureSchema.default("drive"),
    status: CommitmentStatusSchema.default("accepted"),
    title: z.string().trim().min(1).max(240),
    counterparty: z.string().trim().min(1).max(160).optional(),
    description: z.string().max(2000).optional(),
    dueAtMs: NonNegativeEpochMsSchema.optional(),
    sourceRef: z.string().trim().min(1).max(512).optional(),
  })
  .strict();
export type CreateCommitmentInput = z.infer<typeof CreateCommitmentInputSchema>;

export const UpdateCommitmentInputSchema = z
  .object({
    posture: CommitmentPostureSchema.optional(),
    status: CommitmentStatusSchema.optional(),
    title: z.string().trim().min(1).max(240).optional(),
    description: z.string().max(2000).nullable().optional(),
    dueAtMs: NonNegativeEpochMsSchema.nullable().optional(),
  })
  .strict();
export type UpdateCommitmentInput = z.infer<typeof UpdateCommitmentInputSchema>;

export interface StoreTxHelpers {
  db: DatabaseSync;
  nowMs: () => number;
  runInTx: <T>(fn: () => { result: T; events: DaemonEvent[] }) => T;
  insertEventInTx: (params: {
    type: DaemonEventType;
    spaceId?: string | null;
    entityId?: string;
    authorityEpoch: number;
    payload?: Record<string, unknown>;
  }) => DaemonEvent;
}

export function createCommitmentInDb(
  h: StoreTxHelpers,
  raw: CreateCommitmentInput,
  authorityEpoch: number,
): Commitment {
  const input = CreateCommitmentInputSchema.parse(raw);
  const id = input.id ?? `cmt_${crypto.randomUUID()}`;
  const now = h.nowMs();
  return h.runInTx(() => {
    h.db
      .prepare(
        `INSERT INTO commitments(
           id, space_id, direction, posture, status, title, counterparty, description, due_at_ms, source_ref, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.spaceId,
        input.direction,
        input.posture,
        input.status,
        input.title,
        input.counterparty ?? null,
        input.description ?? null,
        input.dueAtMs ?? null,
        input.sourceRef ?? null,
        now,
        now,
      );
    const cmt = mapCommitmentRow(
      h.db.prepare(`SELECT * FROM commitments WHERE id = ?`).get(id) as unknown as CommitmentRow,
    );
    const ev = h.insertEventInTx({
      type: "commitment.created",
      spaceId: cmt.spaceId,
      entityId: cmt.id,
      authorityEpoch,
      payload: { status: cmt.status, posture: cmt.posture, dueAtMs: cmt.dueAtMs ?? null },
    });
    return { result: cmt, events: [ev] };
  });
}

export function listCommitmentsInDb(db: DatabaseSync, spaceId?: string): Commitment[] {
  const rows = (
    spaceId
      ? db.prepare(`SELECT * FROM commitments WHERE space_id = ? ORDER BY created_at_ms ASC`).all(spaceId)
      : db.prepare(`SELECT * FROM commitments ORDER BY created_at_ms ASC`).all()
  ) as unknown as CommitmentRow[];
  return rows.map(mapCommitmentRow);
}

export function getCommitmentInDb(db: DatabaseSync, id: string): Commitment | undefined {
  const row = db.prepare(`SELECT * FROM commitments WHERE id = ?`).get(id) as CommitmentRow | undefined;
  return row ? mapCommitmentRow(row) : undefined;
}

export function updateCommitmentInDb(
  h: StoreTxHelpers,
  id: string,
  raw: UpdateCommitmentInput,
  authorityEpoch: number,
): Commitment | undefined {
  const input = UpdateCommitmentInputSchema.parse(raw);
  return h.runInTx(() => {
    const existing = h.db.prepare(`SELECT * FROM commitments WHERE id = ?`).get(id) as CommitmentRow | undefined;
    if (!existing) return { result: undefined, events: [] };
    const now = h.nowMs();
    const nextDesc = input.description === undefined ? existing.description : input.description;
    const nextDue = input.dueAtMs === undefined ? existing.due_at_ms : input.dueAtMs;
    h.db
      .prepare(
        `UPDATE commitments SET posture = ?, status = ?, title = ?, description = ?, due_at_ms = ?, updated_at_ms = ? WHERE id = ?`,
      )
      .run(
        input.posture ?? existing.posture,
        input.status ?? existing.status,
        input.title ?? existing.title,
        nextDesc,
        nextDue,
        now,
        id,
      );
    const updated = mapCommitmentRow(
      h.db.prepare(`SELECT * FROM commitments WHERE id = ?`).get(id) as unknown as CommitmentRow,
    );
    const ev = h.insertEventInTx({
      type: "commitment.updated",
      spaceId: updated.spaceId,
      entityId: updated.id,
      authorityEpoch,
      payload: { status: updated.status, posture: updated.posture },
    });
    return { result: updated, events: [ev] };
  });
}

export function recordChatTurnInDb(
  db: DatabaseSync,
  input: Omit<ChatTurnRecord, "id" | "createdAtMs"> & { id?: string; createdAtMs: number },
): ChatTurnRecord {
  const id = input.id ?? `turn_${crypto.randomUUID()}`;
  db.prepare(
    `INSERT INTO chat_turns(
       id, space_id, compartment_id, conversation_id, turn_weight, user_prompt, assistant_reply, provider, model_id, created_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.spaceId,
    input.compartmentId,
    input.conversationId,
    input.turnWeight,
    input.userPrompt,
    input.assistantReply,
    input.provider,
    input.modelId,
    input.createdAtMs,
  );
  const row = db.prepare(`SELECT * FROM chat_turns WHERE id = ?`).get(id) as unknown as ChatTurnRow;
  return mapChatTurnRow(row);
}

export function listChatTurnsInDb(
  db: DatabaseSync,
  spaceId: string,
  conversationId?: string,
  limit = 50,
): ChatTurnRecord[] {
  const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
  const rows = (
    conversationId
      ? db
          .prepare(
            `SELECT * FROM chat_turns WHERE space_id = ? AND conversation_id = ? ORDER BY created_at_ms ASC LIMIT ?`,
          )
          .all(spaceId, conversationId, safeLimit)
      : db
          .prepare(`SELECT * FROM chat_turns WHERE space_id = ? ORDER BY created_at_ms ASC LIMIT ?`)
          .all(spaceId, safeLimit)
  ) as unknown as ChatTurnRow[];
  return rows.map(mapChatTurnRow);
}

export interface PurgeDaemonCompartmentResult {
  deletedMandates: number;
  deletedDeliberations: number;
  deletedCommitments: number;
  deletedChatTurns: number;
  deletedEvents: number;
}

/**
 * Atomically purges all daemon.sqlite plaintext records & events associated with a shredded
 * compartment (and its owning Space), followed by strict WAL TRUNCATE + VACUUM so 0 plaintext
 * bytes survive in daemon.sqlite or daemon.sqlite-wal.
 */
export function purgeDaemonCompartmentData(
  db: DatabaseSync,
  compartmentId: string,
  spaceId: string | null,
): PurgeDaemonCompartmentResult {
  const validCompartment = IdSchema.parse(compartmentId);
  let deletedMandates = 0;
  let deletedDeliberations = 0;
  let deletedCommitments = 0;
  let deletedChatTurns = 0;
  let deletedEvents = 0;

  db.exec("BEGIN IMMEDIATE");
  try {
    if (spaceId) {
      deletedMandates = Number(db.prepare(`DELETE FROM mandates WHERE space_id = ?`).run(spaceId).changes);
      deletedDeliberations = Number(db.prepare(`DELETE FROM deliberations WHERE space_id = ?`).run(spaceId).changes);
      deletedCommitments = Number(db.prepare(`DELETE FROM commitments WHERE space_id = ?`).run(spaceId).changes);
      deletedChatTurns = Number(
        db
          .prepare(`DELETE FROM chat_turns WHERE compartment_id = ? OR space_id = ?`)
          .run(validCompartment, spaceId).changes,
      );
      deletedEvents = Number(
        db
          .prepare(`DELETE FROM daemon_events WHERE space_id = ? OR entity_id = ?`)
          .run(spaceId, validCompartment).changes,
      );
      db.prepare(
        `UPDATE spaces
         SET name = '[shredded]', description = NULL, status = 'dropped', tags_json = '[]', mounted_folders_json = '[]'
         WHERE id = ?`,
      ).run(spaceId);
    } else {
      deletedChatTurns = Number(
        db.prepare(`DELETE FROM chat_turns WHERE compartment_id = ?`).run(validCompartment).changes,
      );
      deletedEvents = Number(
        db.prepare(`DELETE FROM daemon_events WHERE entity_id = ?`).run(validCompartment).changes,
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  runStrictWalTruncateAndVacuum(db, `daemon:${validCompartment}`);
  return {
    deletedMandates,
    deletedDeliberations,
    deletedCommitments,
    deletedChatTurns,
    deletedEvents,
  };
}
