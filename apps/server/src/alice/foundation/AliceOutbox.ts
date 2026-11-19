import type { CommandId } from "@t3tools/contracts";
import type {
  AliceConversationId,
  AlicePrincipalId,
  AliceRunId,
} from "@t3tools/contracts/alice/domain";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";

export const WORKING_RULE_JOB_PREFIX = "working-rule:";

export type AliceChannel = "foreground" | "summary";

export interface AliceJob {
  readonly channel: AliceChannel;
  readonly key: string;
  readonly runId: AliceRunId;
  readonly lease: string;
}

export interface AliceActionIntent {
  readonly commandId: CommandId;
  readonly tool: string;
  readonly argumentsDigest: string;
  readonly actionDigest: string;
  readonly target: string;
  readonly expectedRevision: number | null;
}

export const AliceJournalCommand = Context.Reference<
  | {
      readonly job: AliceJob;
      readonly commandId: CommandId;
    }
  | undefined
>("t3/alice/foundation/AliceJournalCommand", { defaultValue: () => undefined });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const foreground = yield* Effect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown);
  const summary = yield* Effect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown);
  const queue = (channel: AliceChannel) => (channel === "foreground" ? foreground : summary);

  const enqueue = Effect.fn("AliceOutbox.enqueue")(function* (
    channel: AliceChannel,
    key: string,
    runId: AliceRunId,
  ) {
    yield* sql`
      INSERT INTO alice_outbox (channel, job_key, run_id) VALUES (${channel}, ${key}, ${runId})
      ON CONFLICT (channel, job_key) DO NOTHING
    `;
  });

  const claim = Effect.fn("AliceOutbox.claim")(function* (
    channel: AliceChannel,
    executing: ReadonlySet<AliceConversationId> = new Set(),
  ) {
    const lease = yield* random.uuidV4();
    const [job] = yield* sql<AliceJob>`
      UPDATE alice_outbox SET lease = ${lease}
      WHERE rowid = (
        SELECT queued.rowid FROM alice_outbox queued
        JOIN alice_runs candidate ON candidate.run_id = queued.run_id
        WHERE queued.channel = ${channel} AND queued.lease IS NULL
        ${
          channel === "foreground"
            ? sql`
          AND NOT EXISTS (
            SELECT 1 FROM alice_runs active
            WHERE active.environment_id = candidate.environment_id
              AND active.owner_scope = candidate.owner_scope
              AND active.conversation_id = candidate.conversation_id
              AND active.status = 'running'
          )
          AND NOT EXISTS (
            SELECT 1 FROM alice_outbox claimed JOIN alice_runs active ON active.run_id = claimed.run_id
            WHERE claimed.channel = 'foreground' AND claimed.lease IS NOT NULL
              AND active.environment_id = candidate.environment_id
              AND active.owner_scope = candidate.owner_scope
              AND active.conversation_id = candidate.conversation_id
          )
          ${executing.size ? sql`AND candidate.conversation_id NOT IN ${sql.in([...executing])}` : sql``}
        `
            : sql``
        }
        ORDER BY queued.rowid LIMIT 1
      )
      RETURNING channel, job_key AS key, run_id AS runId, lease
    `;
    return job;
  });

  const owns = Effect.fn("AliceOutbox.owns")(function* (job: AliceJob) {
    const [row] = yield* sql`
      SELECT 1 FROM alice_outbox WHERE channel = ${job.channel} AND job_key = ${job.key}
        AND run_id = ${job.runId} AND lease = ${job.lease}
    `;
    return row !== undefined;
  });

  const finish = Effect.fn("AliceOutbox.finish")(function* (job: AliceJob) {
    yield* sql`
      DELETE FROM alice_outbox WHERE channel = ${job.channel} AND job_key = ${job.key}
        AND run_id = ${job.runId} AND lease = ${job.lease}
    `;
  });

  const retireRun = Effect.fn("AliceOutbox.retireRun")(function* (runId: AliceRunId) {
    yield* sql`DELETE FROM alice_outbox WHERE run_id = ${runId}`;
  });

  const retireQueuedForeground = Effect.fn("AliceOutbox.retireQueuedForeground")(function* (
    runIds: readonly AliceRunId[],
  ) {
    yield* sql`
        DELETE FROM alice_outbox
        WHERE channel = 'foreground' AND lease IS NULL AND ${sql.in("run_id", runIds)}
      `;
  });

  const prepareAction = Effect.fn("AliceOutbox.prepareAction")(function* (
    job: AliceJob,
    principalId: AlicePrincipalId,
    intent: AliceActionIntent,
  ) {
    const [prior] = yield* sql<{
      readonly commandId: CommandId;
      readonly state: "committed" | "unknown" | "notStarted";
    }>`
      SELECT command_id AS commandId, state FROM alice_action_journal
      WHERE run_id = ${job.runId} AND principal_id = ${principalId}
        AND tool = ${intent.tool} AND action_digest = ${intent.actionDigest}
        AND recovered = 1 AND state IN ('committed', 'unknown', 'notStarted')
      ORDER BY CASE state WHEN 'unknown' THEN 0 WHEN 'committed' THEN 1 ELSE 2 END, rowid DESC LIMIT 1
    `;
    if (prior?.state === "committed" || prior?.state === "unknown") return prior.state;
    yield* sql`
      INSERT INTO alice_action_journal (command_id, run_id, origin_run_id, lease, principal_id,
        tool, arguments_digest, action_digest, target_json, expected_revision, state, retry_of)
      VALUES (${intent.commandId}, ${job.runId}, ${job.runId}, ${job.lease}, ${principalId},
        ${intent.tool}, ${intent.argumentsDigest}, ${intent.actionDigest}, ${intent.target},
        ${intent.expectedRevision}, 'pending', ${prior?.commandId ?? null})
    `;
    return "pending" as const;
  });

  const startAction = Effect.fn("AliceOutbox.startAction")(function* (
    job: AliceJob,
    commandId: CommandId,
  ) {
    const [started] = yield* sql<{ readonly retryOf: CommandId | null }>`
      UPDATE alice_action_journal SET state = 'executing', retried = (retry_of IS NOT NULL)
      WHERE command_id = ${commandId} AND run_id = ${job.runId} AND lease = ${job.lease}
        AND state = 'pending'
      RETURNING retry_of AS retryOf
    `;
    if (started?.retryOf) {
      yield* sql`UPDATE alice_action_journal SET state = 'superseded' WHERE command_id = ${started.retryOf}`;
    }
    return started;
  });

  const finishAction = Effect.fn("AliceOutbox.finishAction")(
    (job: AliceJob, commandId: CommandId) => sql`
    UPDATE alice_action_journal SET state = 'finished'
    WHERE command_id = ${commandId} AND run_id = ${job.runId} AND lease = ${job.lease} AND state = 'executing'
      AND EXISTS (SELECT 1 FROM alice_runs WHERE run_id = ${job.runId} AND lease = ${job.lease} AND status = 'running')
  `,
  );

  const settleExternalAction = Effect.fn("AliceOutbox.settleExternalAction")(
    (job: AliceJob, commandId: CommandId, state: "committed" | "unknown" | "finished") => sql`
      UPDATE alice_action_journal SET state = ${state}, recovered = (${state} = 'unknown')
      WHERE command_id = ${commandId} AND run_id = ${job.runId} AND lease = ${job.lease}
        AND state IN ('pending', 'executing')
    `,
  );

  const recoverActions = Effect.fn("AliceOutbox.recoverActions")(function* () {
    const rows = yield* sql<{ readonly runId: AliceRunId }>`
      UPDATE alice_action_journal AS action
      SET recovered = 1, state = CASE
        WHEN action.state = 'unknown' OR (action.state = 'executing' AND action.tool GLOB 'mcp_*') THEN 'unknown'
        WHEN action.state = 'committed' OR EXISTS (
          SELECT 1 FROM alice_command_receipts AS receipt
          JOIN alice_runs AS run ON run.run_id = action.run_id
          WHERE receipt.environment_id = run.environment_id AND receipt.target_scope = run.owner_scope
            AND receipt.principal_id = action.principal_id AND receipt.command_id = action.command_id
        ) THEN 'committed'
        ELSE 'notStarted'
      END
      WHERE action.recovered = 0
        AND action.run_id IN (SELECT run_id FROM alice_runs WHERE status IN ('running', 'interrupted'))
        AND action.state IN ('pending', 'executing', 'committed', 'unknown')
      RETURNING run_id AS runId
    `;
    return new Set(rows.map(({ runId }) => runId));
  });

  const recover = Effect.fn("AliceOutbox.recover")(function* () {
    yield* sql`
      DELETE FROM alice_outbox
      WHERE (channel = 'summary' AND job_key NOT LIKE ${WORKING_RULE_JOB_PREFIX + "%"})
        OR (channel = 'foreground' AND run_id NOT IN (SELECT run_id FROM alice_runs WHERE status = 'queued'))
    `;
    yield* sql`UPDATE alice_outbox SET lease = NULL WHERE lease IS NOT NULL`;
    yield* sql`
      INSERT INTO alice_outbox (channel, job_key, run_id)
      SELECT 'foreground', run_id, run_id FROM alice_runs WHERE status = 'queued'
      ORDER BY created_at, rowid
      ON CONFLICT (channel, job_key) DO NOTHING
    `;
  });

  return {
    enqueue,
    claim,
    owns,
    finish,
    prepareAction,
    startAction,
    finishAction,
    settleExternalAction,
    recoverActions,
    recover,
    retireRun,
    retireQueuedForeground,
    wake: (channel: AliceChannel) => Queue.offer(queue(channel), undefined),
    awaitWork: (channel: AliceChannel) => Queue.take(queue(channel)),
    transaction: sql.withTransaction,
  };
});

export class AliceOutbox extends Context.Service<AliceOutbox, Effect.Success<typeof make>>()(
  "t3/alice/foundation/AliceOutbox",
) {}

export const layer = Layer.effect(AliceOutbox, make);
