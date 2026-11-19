import type { AliceConversationId, AliceRunId } from "@t3tools/contracts/alice/domain";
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
