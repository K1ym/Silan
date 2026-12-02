import {
  SilanMemoryId,
  type SilanConversationId,
  type SilanRunId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanMemoryRestorationId,
  type SilanMemoryRestorationAttemptedAction,
  type SilanMemoryRestorationRecord,
} from "@t3tools/contracts/silan/memory";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SilanOwner, SilanStore } from "../../foundation/SilanStore.ts";
import type { SilanMemoryStoreShared } from "../store/shared.ts";
import { entryFromRow, type EntryRow, type SilanMemoryOwner } from "../store/types.ts";
import {
  ownerBucketKey,
  restorationFromRow,
  suppressionKey,
  type PreRunMemorySnapshot,
} from "./shared.ts";

export function makeMemoryAntiDelete(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly store: SilanStore["Service"];
  readonly shared: SilanMemoryStoreShared;
}) {
  const { sql, random, store, shared } = deps;
  const clientIntentionalRemovals = new Map<string, Set<string>>();

  const recordClientIntentionalRemoval = (owner: SilanMemoryOwner, id: string) => {
    const key = ownerBucketKey(owner);
    let bucket = clientIntentionalRemovals.get(key);
    if (!bucket) {
      bucket = new Set();
      clientIntentionalRemovals.set(key, bucket);
    }
    bucket.add(id);
  };

  const capturePreRunSnapshot = Effect.fn("SilanMemoryConsolidator.capturePreRunSnapshot")(
    function* (owner: SilanMemoryOwner) {
      const rows = yield* sql<EntryRow>`
        SELECT ${shared.columns}
        FROM silan_memory_entries e
        WHERE e.environment_id = ${owner.environmentId}
          AND e.owner_scope = ${owner.ownerScope}
          AND e.status IN ('active', 'paused', 'candidate')
      `;
      const supRows = yield* sql<{
        readonly scopeKind: string;
        readonly scopeId: string;
        readonly ruleKey: string;
      }>`
        SELECT scope_kind AS scopeKind, scope_id AS scopeId, rule_key AS ruleKey
        FROM silan_memory_suppressions
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND mode = 'block'
      `;
      const snapshot: PreRunMemorySnapshot = {
        entriesById: new Map(rows.map((row) => [SilanMemoryId.make(row.id), row])),
        blockSuppressionKeys: new Set(
          supRows.map((row) => suppressionKey(row.scopeKind, row.scopeId, row.ruleKey)),
        ),
      };
      return snapshot;
    },
    Effect.orDie,
  );

  // Shares the enclosing reconcile transaction span.
  const insertRestorationRecord = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    input: {
      readonly conversationId: SilanConversationId | null;
      readonly runId: SilanRunId | null;
      readonly beforeRow: EntryRow;
      readonly restoredRevision: number;
      readonly attemptedAction: SilanMemoryRestorationAttemptedAction;
      readonly reason: string;
      readonly now: string;
    },
  ) {
    const restorationId = SilanMemoryRestorationId.make(yield* random.uuidV4());
    const [inserted] = yield* sql<{ readonly position: number }>`
      INSERT INTO silan_memory_restorations (
        restoration_id, environment_id, owner_scope, conversation_id, run_id,
        memory_id, lineage_id, restored_revision, previous_status, attempted_action,
        reason, memory_summary, memory_body, acknowledged_at, created_at
      ) VALUES (
        ${restorationId}, ${owner.environmentId}, ${owner.ownerScope},
        ${input.conversationId}, ${input.runId},
        ${input.beforeRow.id}, ${input.beforeRow.lineageId}, ${input.restoredRevision},
        ${input.beforeRow.status}, ${input.attemptedAction}, ${input.reason},
        ${input.beforeRow.summary}, ${input.beforeRow.body}, ${null}, ${input.now}
      ) RETURNING position
    `.pipe(Effect.orDie);
    if (!inserted) return yield* Effect.die("Memory restoration insert returned no position.");
    return restorationFromRow({
      position: inserted.position,
      restorationId,
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      conversationId: input.conversationId,
      runId: input.runId,
      memoryId: input.beforeRow.id,
      lineageId: input.beforeRow.lineageId,
      restoredRevision: input.restoredRevision,
      previousStatus: input.beforeRow.status,
      attemptedAction: input.attemptedAction,
      reason: input.reason,
      memorySummary: input.beforeRow.summary,
      memoryBody: input.beforeRow.body,
      acknowledgedAt: null,
      createdAt: input.now,
    });
  });

  const reconcilePostRunSnapshot = Effect.fn("SilanMemoryConsolidator.reconcilePostRunSnapshot")(
    function* (
      owner: SilanOwner,
      input: {
        readonly runId: SilanRunId;
        readonly conversationId: SilanConversationId;
        readonly snapshot: PreRunMemorySnapshot;
        readonly authorizedRetractIds: ReadonlySet<SilanMemoryId>;
        readonly now?: string | undefined;
      },
    ) {
      if (input.snapshot.entriesById.size === 0) {
        return [] as ReadonlyArray<SilanMemoryRestorationRecord>;
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const clientBucket = clientIntentionalRemovals.get(ownerBucketKey(owner));
      const restorations: SilanMemoryRestorationRecord[] = [];

      for (const [memoryId, beforeRow] of input.snapshot.entriesById) {
        if (input.authorizedRetractIds.has(memoryId)) continue;
        if (clientBucket && (clientBucket.has(memoryId) || clientBucket.has(beforeRow.lineageId))) {
          continue;
        }

        const current = yield* shared.loadCurrentRow(owner, memoryId);
        if (!current) {
          const [livingSuccessor] = yield* sql<{ readonly present: number }>`
            SELECT 1 AS present
            FROM silan_memory_entries
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND lineage_id = ${beforeRow.lineageId}
              AND status IN ('active', 'paused', 'candidate')
            LIMIT 1
          `.pipe(Effect.orDie);
          if (livingSuccessor) continue;

          const restoredRevision = beforeRow.revision + 1;
          yield* shared.insertEntryRow(
            entryFromRow({ ...beforeRow, revision: restoredRevision, updatedAt: now }),
          );
          restorations.push(
            yield* insertRestorationRecord(owner, {
              conversationId: input.conversationId,
              runId: input.runId,
              beforeRow,
              restoredRevision,
              attemptedAction: "delete",
              reason:
                "Host restored memory deleted during run without explicit user forget intent.",
              now,
            }),
          );
          continue;
        }

        if (current.status === "retracted") {
          let attemptedAction: SilanMemoryRestorationAttemptedAction = "retract";
          const candidateRuleKeys = [
            beforeRow.ruleKey,
            beforeRow.inferenceCategory ? `inference:${beforeRow.inferenceCategory}` : null,
            `memory:${beforeRow.lineageId}`,
          ].filter((key): key is string => key !== null);
          for (const ruleKey of candidateRuleKeys) {
            const key = suppressionKey("global", "global", ruleKey);
            if (!input.snapshot.blockSuppressionKeys.has(key)) {
              const removed = yield* sql<{ readonly ruleKey: string }>`
                DELETE FROM silan_memory_suppressions
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND scope_kind = 'global'
                  AND scope_id = 'global'
                  AND rule_key = ${ruleKey}
                  AND mode = 'block'
                RETURNING rule_key AS ruleKey
              `.pipe(Effect.orDie);
              if (removed.length > 0) attemptedAction = "block";
            }
          }

          const restoredRevision = current.revision + 1;
          yield* sql`
            UPDATE silan_memory_entries
            SET status = ${beforeRow.status},
                pinned = ${beforeRow.pinned},
                valid_until = ${beforeRow.validUntil},
                revision = ${restoredRevision},
                updated_at = ${now}
            WHERE position = ${current.position}
          `.pipe(Effect.orDie);
          yield* shared.upsertFts(
            current.position,
            entryFromRow({
              ...current,
              status: beforeRow.status,
              pinned: beforeRow.pinned,
              validUntil: beforeRow.validUntil,
              revision: restoredRevision,
              updatedAt: now,
            }),
          );
          restorations.push(
            yield* insertRestorationRecord(owner, {
              conversationId: input.conversationId,
              runId: input.runId,
              beforeRow,
              restoredRevision,
              attemptedAction,
              reason:
                attemptedAction === "block"
                  ? "Host restored memory blocked during run without explicit user intent."
                  : "Host restored memory retracted during run without explicit user forget intent.",
              now,
            }),
          );
          continue;
        }

        if (current.status === "superseded") {
          const [livingSuccessor] = yield* sql<{ readonly present: number }>`
            SELECT 1 AS present
            FROM silan_memory_entries
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND lineage_id = ${beforeRow.lineageId}
              AND status IN ('active', 'paused', 'candidate')
            LIMIT 1
          `.pipe(Effect.orDie);
          if (livingSuccessor) continue;
          if (
            current.supersededBy !== null &&
            input.authorizedRetractIds.has(SilanMemoryId.make(current.supersededBy))
          ) {
            continue;
          }

          const restoredRevision = current.revision + 1;
          yield* sql`
            UPDATE silan_memory_entries
            SET status = ${beforeRow.status},
                pinned = ${beforeRow.pinned},
                superseded_by = NULL,
                valid_until = ${beforeRow.validUntil},
                revision = ${restoredRevision},
                updated_at = ${now}
            WHERE position = ${current.position}
          `.pipe(Effect.orDie);
          yield* shared.upsertFts(
            current.position,
            entryFromRow({
              ...current,
              status: beforeRow.status,
              pinned: beforeRow.pinned,
              supersededBy: null,
              validUntil: beforeRow.validUntil,
              revision: restoredRevision,
              updatedAt: now,
            }),
          );
          restorations.push(
            yield* insertRestorationRecord(owner, {
              conversationId: input.conversationId,
              runId: input.runId,
              beforeRow,
              restoredRevision,
              attemptedAction: "retract",
              reason:
                "Host restored memory whose revision head disappeared without explicit user forget intent.",
              now,
            }),
          );
        }
      }

      if (restorations.length > 0) {
        yield* store.advanceEpoch(owner, now);
      }
      return restorations;
    },
  );

  return {
    recordClientIntentionalRemoval,
    capturePreRunSnapshot,
    reconcilePostRunSnapshot,
  };
}
