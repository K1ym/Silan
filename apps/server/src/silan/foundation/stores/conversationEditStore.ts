import { type ChatAttachment, type SilanReasoningEffort } from "@t3tools/contracts";
import {
  SilanConversation,
  type SilanConversationId,
  type SilanConversationMessage,
  SilanMemoryId,
  type SilanMessageId,
  SilanRevision,
  type SilanRunId,
  type SilanScopeContextEpoch,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  type SilanAccessDeniedError,
  type SilanEditAndResendLastMessageError,
  type SilanEditAndResendLastMessageInput,
  SilanEditAndResendLastMessageResult,
  SilanEditMessageError,
  type SilanReplacedTurnSideEffects,
  SilanRevisionConflictError,
  type SilanRunRequest,
  type SilanRunRequestError,
  SilanValidationError,
} from "@t3tools/contracts/silan/protocol";
import { SilanWorkId } from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlError from "effect/sql/SqlError";

import { releaseConversationAttachments } from "../SilanAttachments.ts";
import type { SilanMaterial } from "../SilanRunStore.ts";
import {
  messageFingerprint,
  type CommittedEditAndResend,
  type PinNote,
  type PrepareRun,
  type SilanCaller,
  type SilanOwner,
  type SilanSharedStore,
  type SilanStoreDeps,
  type SynchronizeCommit,
  type UserMessage,
} from "./shared.ts";

const editReceiptJson = Schema.fromJsonString(SilanEditAndResendLastMessageResult);
const decodeProvenanceValue = Schema.decodeUnknownSync(SilanConversation.fields.provenance.schema);
const decodeSupportingSources = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        kind: Schema.String,
        id: Schema.String,
        revision: Schema.Number,
      }),
    ),
  ),
);
const decodeActivityObjects = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Record(Schema.String, Schema.Unknown))),
);
const decodeTitleJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ title: Schema.optionalKey(Schema.String) })),
);
const decodeDecisionPromptJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ prompt: Schema.optionalKey(Schema.String) })),
);
const decodeBotProposalJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      proposal: Schema.optionalKey(
        Schema.Struct({
          decision: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
);
const decodeWorkObjectId = Schema.decodeUnknownOption(SilanWorkObjectId);

const experienceKey = (experienceId: string, revision: number) => `${experienceId}\0${revision}`;

interface PreparedRun {
  readonly materials: ReadonlyArray<SilanMaterial>;
  readonly referenceEpoch: SilanScopeContextEpoch | undefined;
  readonly model?: string;
  readonly reasoningEffort?: SilanReasoningEffort | null;
}

interface ConversationEditHelpers {
  readonly prepare: (
    owner: SilanOwner,
    conversationId: SilanConversationId,
    existingConversationId: SilanConversationId | undefined,
    message: UserMessage | undefined,
    prepareRun: PrepareRun,
  ) => Effect.Effect<
    | {
        readonly attachments: ReadonlyArray<ChatAttachment> | undefined;
        readonly claimedPaths: ReadonlyArray<string>;
        readonly run: PreparedRun | undefined;
      }
    | undefined,
    SilanRunRequestError | SilanValidationError | SqlError.SqlError
  >;
  readonly insertMessage: (
    owner: SilanOwner,
    conversation: SilanConversation,
    input: UserMessage,
    attachments: ReadonlyArray<ChatAttachment> | undefined,
    pinNote: PinNote,
    now: string,
    sequence: number,
    provenance?: SilanConversationMessage["provenance"],
  ) => Effect.Effect<SilanConversationMessage, SilanValidationError | SqlError.SqlError>;
  readonly queueRun: (
    owner: SilanOwner,
    caller: SilanCaller,
    message: SilanConversationMessage,
    prepared: PreparedRun | undefined,
    steeringRunId?: SilanRunId,
  ) => Effect.Effect<
    { readonly runId?: SilanRunId },
    SilanAccessDeniedError | SilanRunRequestError | SqlError.SqlError
  >;
}

export function makeConversationEditStore(
  deps: SilanStoreDeps,
  shared: SilanSharedStore,
  helpers: ConversationEditHelpers,
) {
  const { sql, runs, outbox, attachmentServices } = deps;

  const processReplacedTurnSideEffects = Effect.fn("SilanStore.processReplacedTurnSideEffects")(
    function* (
      owner: SilanOwner,
      conversationId: SilanConversationId,
      replacedMessageId: SilanMessageId,
      oldRun: { readonly id: SilanRunId; readonly activityJson: string } | undefined,
      now: string,
    ): Effect.fn.Return<
      {
        readonly sideEffects: SilanReplacedTurnSideEffects;
        readonly retractedMemory: boolean;
        readonly retractedUnderstanding: boolean;
      },
      SqlError.SqlError
    > {
      const expRows = yield* sql<{
        readonly experienceId: string;
        readonly revision: number;
      }>`
        SELECT experience_id AS experienceId, revision
        FROM silan_experiences
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND conversation_id = ${conversationId}
          AND message_id = ${replacedMessageId}
      `;
      const expKeys = new Set(expRows.map((row) => experienceKey(row.experienceId, row.revision)));
      const expIds = [...new Set(expRows.map((row) => row.experienceId))];

      const retractedCandidateMemoryIds: SilanMemoryId[] = [];
      const confirmedMemoriesById = new Map<
        SilanMemoryId,
        { readonly memoryId: SilanMemoryId; readonly summary: string }
      >();
      let retractedMemory = false;
      let retractedUnderstanding = false;

      if (expIds.length > 0) {
        const entryRows = yield* sql<{
          readonly position: number;
          readonly id: string;
          readonly status: string;
          readonly confirmed: number;
          readonly summary: string;
          readonly sourceKind: string | null;
          readonly sourceId: string | null;
          readonly sourceRevision: number | null;
          readonly supportingSourceJson: string | null;
        }>`
          SELECT position, memory_id AS id, status, confirmed, summary,
            source_kind AS sourceKind, source_id AS sourceId, source_revision AS sourceRevision,
            supporting_source_json AS supportingSourceJson
          FROM silan_memory_entries
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND (
              (source_kind = 'userMessage' AND source_id IN ${sql.in(expIds)})
              OR (
                supporting_source_json IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM json_each(supporting_source_json) j
                  WHERE json_extract(j.value, '$.kind') = 'userMessage'
                    AND json_extract(j.value, '$.id') IN ${sql.in(expIds)}
                )
              )
            )
          ORDER BY position ASC
        `;
        for (const row of entryRows) {
          const primaryMatches =
            row.sourceKind === "userMessage" &&
            row.sourceId !== null &&
            row.sourceRevision !== null &&
            expKeys.has(experienceKey(row.sourceId, row.sourceRevision));
          const supportingMatches =
            !primaryMatches &&
            row.supportingSourceJson !== null &&
            Option.match(decodeSupportingSources(row.supportingSourceJson), {
              onNone: () => false,
              onSome: (sources) =>
                sources.some(
                  (source) =>
                    source.kind === "userMessage" &&
                    expKeys.has(experienceKey(source.id, source.revision)),
                ),
            });
          if (!primaryMatches && !supportingMatches) continue;

          const memoryId = SilanMemoryId.make(row.id);
          if (row.status === "candidate" && row.confirmed === 0) {
            yield* sql`
              UPDATE silan_memory_entries
              SET status = 'retracted', pinned = 0, valid_until = ${now},
                revision = revision + 1, updated_at = ${now}
              WHERE position = ${row.position}
            `;
            yield* sql`DELETE FROM silan_memory_entry_fts WHERE rowid = ${row.position}`;
            retractedCandidateMemoryIds.push(memoryId);
            retractedMemory = true;
            if (row.id.startsWith("u:")) {
              const understandingId = row.id.slice(2);
              const updatedUnderstanding = yield* sql`
                UPDATE silan_understandings
                SET status = 'retracted', revision = revision + 1, updated_at = ${now}
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND understanding_id = ${understandingId}
                  AND status = 'candidate'
                  AND confirmed = 0
                RETURNING position
              `;
              if (updatedUnderstanding.length > 0) retractedUnderstanding = true;
            } else {
              yield* sql`
                DELETE FROM silan_memories
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND memory_id = ${row.id}
                  AND status = 'candidate'
                  AND superseded_by IS NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM silan_memories other
                    WHERE other.environment_id = silan_memories.environment_id
                      AND other.owner_scope = silan_memories.owner_scope
                      AND other.superseded_by = silan_memories.memory_id
                  )
              `;
            }
          } else if (row.status === "active" || row.status === "paused") {
            confirmedMemoriesById.set(memoryId, { memoryId, summary: row.summary });
          }
        }
      }

      if (oldRun) {
        const loggedWrittenRows = yield* sql<{
          readonly id: string;
          readonly summary: string;
        }>`
          SELECT DISTINCT e.memory_id AS id, e.summary
          FROM silan_memory_access_log l
          JOIN silan_memory_entries e
            ON e.environment_id = l.environment_id
           AND e.owner_scope = l.owner_scope
           AND e.memory_id = l.memory_id
          WHERE l.environment_id = ${owner.environmentId}
            AND l.owner_scope = ${owner.ownerScope}
            AND l.run_id = ${oldRun.id}
            AND l.access_kind = 'written'
            AND e.status IN ('active', 'paused')
        `;
        for (const row of loggedWrittenRows) {
          const memoryId = SilanMemoryId.make(row.id);
          if (!confirmedMemoriesById.has(memoryId)) {
            confirmedMemoriesById.set(memoryId, { memoryId, summary: row.summary });
          }
        }
      }

      const notesWrittenById = new Map<
        SilanWorkObjectId,
        { readonly objectId: SilanWorkObjectId; readonly title?: string }
      >();
      const proposedBots = new Map<string, string>();
      if (oldRun) {
        const activities = Option.getOrElse(
          decodeActivityObjects(oldRun.activityJson),
          () => [] as ReadonlyArray<Record<string, unknown>>,
        );
        for (const entry of activities) {
          if (entry.kind === "note" && typeof entry.objectId === "string") {
            const parsedId = decodeWorkObjectId(entry.objectId);
            if (Option.isSome(parsedId)) {
              const title =
                typeof entry.title === "string" && entry.title.trim().length > 0
                  ? entry.title.trim()
                  : undefined;
              const existing = notesWrittenById.get(parsedId.value);
              if (!existing || (existing.title === undefined && title !== undefined)) {
                notesWrittenById.set(parsedId.value, {
                  objectId: parsedId.value,
                  ...(title === undefined ? {} : { title }),
                });
              }
            }
          } else if (
            entry.kind === "bot" &&
            entry.action === "propose" &&
            typeof entry.botId === "string"
          ) {
            proposedBots.set(
              entry.botId,
              typeof entry.name === "string" && entry.name.trim().length > 0
                ? entry.name.trim()
                : entry.botId,
            );
          }
        }
      }

      const missingNoteTitleIds = [...notesWrittenById.values()]
        .filter((item) => item.title === undefined)
        .map((item) => item.objectId);
      if (missingNoteTitleIds.length > 0) {
        const pageRows = yield* sql<{
          readonly objectId: SilanWorkObjectId;
          readonly pageJson: string;
        }>`
          SELECT p.object_id AS objectId, p.page_json AS pageJson
          FROM silan_note_pages p
          JOIN silan_work_objects o
            ON o.environment_id = p.environment_id
           AND o.owner_scope = p.owner_scope
           AND o.object_id = p.object_id
          WHERE p.environment_id = ${owner.environmentId}
            AND p.owner_scope = ${owner.ownerScope}
            AND p.object_id IN ${sql.in(missingNoteTitleIds)}
            AND o.lifecycle <> 'deleted'
        `;
        for (const pageRow of pageRows) {
          const decoded = decodeTitleJson(pageRow.pageJson);
          const title = Option.isSome(decoded) ? decoded.value.title?.trim() : undefined;
          if (title && title.length > 0) {
            notesWrittenById.set(pageRow.objectId, { objectId: pageRow.objectId, title });
          }
        }
      }

      const worksStarted: Array<{
        readonly workId: SilanWorkId;
        readonly title: string;
        readonly status: string;
      }> = [];
      const approvalsGiven: Array<{
        readonly kind: "work" | "botDecision" | "botProposal";
        readonly id: string;
        readonly summary: string;
      }> = [];

      if (oldRun) {
        const workRows = yield* sql<{
          readonly id: SilanWorkId;
          readonly status: string;
          readonly budgetUsed: number;
          readonly workJson: string;
        }>`
          SELECT id, status, budget_used AS budgetUsed, work_json AS workJson
          FROM silan_work
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND conversation_id = ${conversationId}
            AND source_run_id = ${oldRun.id}
          ORDER BY rowid ASC
        `;
        const workIds = workRows.map((row) => row.id);
        const delegatedWorkIds = new Set<string>();
        if (workIds.length > 0) {
          const delegationRows = yield* sql<{ readonly workId: string }>`
            SELECT DISTINCT work_id AS workId
            FROM silan_work_delegations
            WHERE work_id IN ${sql.in(workIds)}
          `;
          for (const row of delegationRows) delegatedWorkIds.add(row.workId);
        }
        for (const workRow of workRows) {
          const decoded = decodeTitleJson(workRow.workJson);
          const title =
            (Option.isSome(decoded) ? decoded.value.title?.trim() : undefined) || workRow.id;
          if (
            delegatedWorkIds.has(workRow.id) ||
            workRow.budgetUsed > 0 ||
            workRow.status === "completed"
          ) {
            worksStarted.push({
              workId: SilanWorkId.make(workRow.id),
              title,
              status: workRow.status,
            });
          }
          if (workRow.status === "approved" || workRow.status === "completed") {
            approvalsGiven.push({
              kind: "work",
              id: workRow.id,
              summary: title,
            });
          }
        }

        const decisionRows = yield* sql<{
          readonly decisionId: string;
          readonly decisionJson: string;
        }>`
          SELECT d.decision_id AS decisionId, d.decision_json AS decisionJson
          FROM silan_bot_decisions d
          WHERE d.environment_id = ${owner.environmentId}
            AND d.owner_scope = ${owner.ownerScope}
            AND d.verdict IN ('userApproved', 'silanApproved')
            AND (
              ${workIds.length > 0 ? sql`d.work_id IN ${sql.in(workIds)} OR` : sql``}
              EXISTS (
                SELECT 1 FROM silan_bot_threads t
                WHERE t.environment_id = d.environment_id
                  AND t.owner_scope = d.owner_scope
                  AND t.thread_id = d.thread_id
                  AND t.run_id = ${oldRun.id}
              )
            )
          ORDER BY d.created_at ASC, d.decision_id ASC
        `;
        for (const decisionRow of decisionRows) {
          const decoded = decodeDecisionPromptJson(decisionRow.decisionJson);
          const summary =
            (Option.isSome(decoded) ? decoded.value.prompt?.trim() : undefined) ||
            decisionRow.decisionId;
          approvalsGiven.push({
            kind: "botDecision",
            id: decisionRow.decisionId,
            summary,
          });
        }

        if (proposedBots.size > 0) {
          const botRows = yield* sql<{
            readonly botId: string;
            readonly botJson: string;
          }>`
            SELECT bot_id AS botId, bot_json AS botJson
            FROM silan_bots
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND bot_id IN ${sql.in([...proposedBots.keys()])}
          `;
          for (const botRow of botRows) {
            const decoded = decodeBotProposalJson(botRow.botJson);
            if (Option.isSome(decoded) && decoded.value.proposal?.decision === "accepted") {
              approvalsGiven.push({
                kind: "botProposal",
                id: botRow.botId,
                summary: proposedBots.get(botRow.botId) ?? botRow.botId,
              });
            }
          }
        }
      }

      return {
        sideEffects: {
          retractedCandidateMemoryIds,
          confirmedMemories: [...confirmedMemoriesById.values()],
          notesWritten: [...notesWrittenById.values()],
          worksStarted,
          approvalsGiven,
        },
        retractedMemory,
        retractedUnderstanding,
      };
    },
  );

  const editAndResendLastMessage = Effect.fn("SilanStore.editAndResendLastMessage")(
    function* (
      caller: SilanCaller,
      input: SilanEditAndResendLastMessageInput,
      prepareRun: PrepareRun,
      pinNote: PinNote,
      synchronizeCommit: SynchronizeCommit,
    ): Effect.fn.Return<
      CommittedEditAndResend,
      SilanEditAndResendLastMessageError | SqlError.SqlError
    > {
      const owner = yield* shared.resolveOwnerPrincipal(caller);
      yield* shared.validateWellFormed([
        input.commandId,
        input.conversationId,
        input.messageId,
        input.content,
        input.clientMetadata?.clientMessageId,
      ]);
      if (!/\S/u.test(input.content) && !(input.attachments && input.attachments.length > 0)) {
        return yield* new SilanValidationError({ reason: "invalidAttachments" });
      }
      const effectiveRunRequest: SilanRunRequest = input.runRequest ?? { materials: [] };
      const effectiveUserMessage: UserMessage = {
        content: input.content,
        ...(input.attachments === undefined ? {} : { attachments: input.attachments }),
        ...(input.clientMetadata === undefined ? {} : { clientMetadata: input.clientMetadata }),
        ...(input.noteReference === undefined ? {} : { noteReference: input.noteReference }),
        runRequest: effectiveRunRequest,
      };

      let memorySequence = 0;
      let understandingSequence = 0;

      const committed = yield* shared.withReceipt(
        owner,
        shared.resolveOwnerPrincipal(caller),
        "editAndResendLastMessage",
        input.commandId,
        [
          input.conversationId,
          input.messageId,
          input.expectedRevision,
          messageFingerprint(effectiveUserMessage),
        ],
        editReceiptJson,
        (result) => result.conversation.revision,
        helpers.prepare(
          owner,
          input.conversationId,
          input.conversationId,
          effectiveUserMessage,
          prepareRun,
        ),
        (now, eventSequence, prepared) =>
          Effect.gen(function* () {
            memorySequence = 0;
            understandingSequence = 0;
            const sequence = yield* eventSequence;
            const current = yield* shared.readConversation(owner, input.conversationId);
            if (current.revision !== input.expectedRevision) {
              return yield* new SilanRevisionConflictError({
                conversationId: current.id,
                expectedRevision: input.expectedRevision,
                actualRevision: current.revision,
              });
            }
            if (current.lifecycle === "archived") {
              return yield* new SilanValidationError({ reason: "conversationArchived" });
            }
            const scope = { ...owner, conversationId: current.id };
            if (yield* runs.active(scope)) {
              return yield* new SilanEditMessageError({ reason: "runActive" });
            }
            const [targetRow] = yield* sql<{
              readonly id: SilanMessageId;
              readonly ordinal: number;
              readonly revision: SilanRevision;
              readonly lifecycle: "active" | "archived";
            }>`
              SELECT message_id AS id, ordinal, revision, lifecycle
              FROM silan_conversation_messages
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND conversation_id = ${current.id}
                AND message_id = ${input.messageId}
              LIMIT 1
            `;
            if (!targetRow) {
              return yield* new SilanValidationError({ reason: "messageNotFound" });
            }
            const [latestRow] = yield* sql<{ readonly id: SilanMessageId }>`
              SELECT message_id AS id
              FROM silan_conversation_messages
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND conversation_id = ${current.id}
                AND lifecycle = 'active'
              ORDER BY ordinal DESC, message_id DESC
              LIMIT 1
            `;
            if (targetRow.lifecycle !== "active" || latestRow?.id !== targetRow.id) {
              return yield* new SilanEditMessageError({ reason: "notLatest" });
            }

            const [oldRunRow] = yield* sql<{
              readonly id: SilanRunId;
              readonly activityJson: string;
            }>`
              SELECT run_id AS id, activity_json AS activityJson
              FROM silan_runs
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND conversation_id = ${current.id}
                AND input_message_id = ${targetRow.id}
              LIMIT 1
            `;

            const preparedMessage = yield* prepared;
            const runnable = preparedMessage?.run;
            const updatedAt = now < current.updatedAt ? current.updatedAt : now;

            if (oldRunRow) {
              yield* outbox.retireRun(oldRunRow.id);
              yield* sql`
                UPDATE silan_credential_requests
                SET status = 'cancelled', resolved_at = ${updatedAt}
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND run_id = ${oldRunRow.id}
                  AND status = 'pending'
              `;
            }
            yield* sql`
              DELETE FROM silan_context_checkpoints
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND conversation_id = ${current.id}
                AND through_ordinal >= ${targetRow.ordinal}
            `;

            const { sideEffects, retractedMemory, retractedUnderstanding } =
              yield* processReplacedTurnSideEffects(
                owner,
                current.id,
                targetRow.id,
                oldRunRow,
                updatedAt,
              );

            // Archive the replaced message rather than deleting it so its run, work foreign keys,
            // and memory access audit trail stay durable while context/history reads exclude it.
            yield* sql`
              UPDATE silan_conversation_messages
              SET lifecycle = 'archived', revision = revision + 1, updated_at = ${updatedAt}
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND conversation_id = ${current.id}
                AND message_id = ${targetRow.id}
            `;

            const conversation: SilanConversation = {
              ...current,
              revision: SilanRevision.make(current.revision + 1),
              messageCount: current.messageCount + 1,
              lastMessageAt: updatedAt,
              updatedAt,
            };
            yield* sql`
              UPDATE silan_conversations
              SET revision = ${conversation.revision}, message_count = ${conversation.messageCount},
                last_message_at = ${conversation.lastMessageAt}, updated_at = ${updatedAt}
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND conversation_id = ${conversation.id}
            `;

            const provenance = decodeProvenanceValue({
              sourceKind: "editedMessage",
              sourceId: targetRow.id,
              sourceRevision: targetRow.revision,
            });
            const inserted = yield* helpers.insertMessage(
              owner,
              conversation,
              effectiveUserMessage,
              preparedMessage?.attachments,
              pinNote,
              updatedAt,
              sequence,
              provenance,
            );
            const { runId } = yield* helpers.queueRun(owner, caller, inserted, runnable);
            if (!runId) return yield* Effect.die("Missing Silan run ID for edited message.");

            if (retractedMemory) {
              memorySequence = yield* shared.nextScopeEventSequence(owner, updatedAt);
            }
            if (retractedUnderstanding) {
              understandingSequence = yield* shared.nextScopeEventSequence(owner, updatedAt);
            }

            return {
              conversation,
              message: inserted,
              replacedMessageId: targetRow.id,
              ...(oldRunRow ? { supersededRunId: oldRunRow.id } : {}),
              runId,
              sideEffects,
            };
          }),
        synchronizeCommit,
        (prepared) =>
          prepared
            ? releaseConversationAttachments(attachmentServices, prepared.claimedPaths)
            : Effect.void,
      );

      return {
        ...committed,
        memorySequence: committed.replayed ? 0 : memorySequence,
        understandingSequence: committed.replayed ? 0 : understandingSequence,
      };
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  return { editAndResendLastMessage };
}
