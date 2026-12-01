import type { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const decodeConsumedWorkDelegation = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      consumedAt: Schema.optionalKey(Schema.String),
      result: Schema.optionalKey(
        Schema.Struct({
          status: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
);

export class SilanCompletionAwareness extends Context.Service<
  SilanCompletionAwareness,
  {
    readonly isCompletionConsumed: (threadId: ThreadId) => Effect.Effect<boolean>;
  }
>()("t3/silan/execution/SilanCompletionAwareness") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Read-only M5 check used by relay push projection; only explicit `consumedAt` or a
  // parent Bot thread counts as consumed so unrelated conversation traffic never hides results.
  const isCompletionConsumed = Effect.fn("SilanCompletionAwareness.isCompletionConsumed")(
    function* (threadId: ThreadId) {
      const [botRow] = yield* sql<{ readonly parentThreadId: string | null }>`
      SELECT parent_thread_id AS parentThreadId
      FROM silan_bot_threads
      WHERE thread_id = ${threadId}
      LIMIT 1
    `.pipe(
        Effect.orElseSucceed(() => [] as ReadonlyArray<{ readonly parentThreadId: string | null }>),
      );
      if (botRow?.parentThreadId != null) return true;

      const [workRow] = yield* sql<{
        readonly workStatus: string;
        readonly delegationStatus: string;
        readonly delegationJson: string;
      }>`
      SELECT w.status AS workStatus,
             d.status AS delegationStatus,
             d.delegation_json AS delegationJson
      FROM silan_work_delegations d
      JOIN silan_work w ON w.id = d.work_id
      WHERE d.thread_id = ${threadId}
      ORDER BY d.attempt DESC
      LIMIT 1
    `.pipe(
        Effect.orElseSucceed(
          () =>
            [] as ReadonlyArray<{
              readonly workStatus: string;
              readonly delegationStatus: string;
              readonly delegationJson: string;
            }>,
        ),
      );
      if (
        !workRow ||
        workRow.workStatus !== "completed" ||
        workRow.delegationStatus !== "executed"
      ) {
        return false;
      }
      const decoded = decodeConsumedWorkDelegation(workRow.delegationJson);
      if (Option.isNone(decoded)) return false;
      const parsed = decoded.value;
      const rawStatus = parsed.result?.status;
      const resultStatus = rawStatus === "awaitingVerification" ? "executed" : rawStatus;
      if (
        resultStatus === "boundaryViolation" ||
        resultStatus === "verificationFailed" ||
        resultStatus === "verified" ||
        resultStatus === "userAccepted" ||
        resultStatus === "userRejected"
      ) {
        return false;
      }
      return parsed.consumedAt !== undefined && parsed.consumedAt.length > 0;
    },
  );

  return SilanCompletionAwareness.of({ isCompletionConsumed });
});

export const layer = Layer.effect(SilanCompletionAwareness, make);
