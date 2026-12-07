import { describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as KeepAwake from "./KeepAwake.ts";

describe("KeepAwake.holdWhileWanted", () => {
  it.effect("keeps one hold across a gap shorter than the grace and releases after it", () =>
    Effect.gen(function* () {
      const wanted = yield* Queue.unbounded<boolean>();
      const transitions = yield* Queue.unbounded<"held" | "released">();
      const hold = Effect.acquireRelease(Queue.offer(transitions, "held"), () =>
        Queue.offer(transitions, "released"),
      ).pipe(Effect.andThen(Effect.never), Effect.scoped);
      yield* KeepAwake.holdWhileWanted(Stream.fromQueue(wanted), hold, "60 seconds").pipe(
        Effect.forkScoped,
      );

      yield* Queue.offer(wanted, true);
      expect(yield* Queue.take(transitions)).toBe("held");

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(wanted, true);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.size(transitions)).toBe(0);

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.take(transitions)).toBe("released");
      expect(yield* Queue.size(transitions)).toBe(0);
    }),
  );

  it.effect(
    "holds inhibitor while only silan_runs is running and releases after grace when it completes",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          CREATE TABLE orchestration_v2_projection_runs (
            run_id TEXT PRIMARY KEY,
            status TEXT NOT NULL
          )
        `;
        yield* sql`
          CREATE TABLE silan_runs (
            run_id TEXT PRIMARY KEY,
            status TEXT NOT NULL
          )
        `;

        const hasActiveRun = KeepAwake.makeHasActiveRunChecker(sql);
        const transitions = yield* Queue.unbounded<"held" | "released">();
        const hold = Effect.acquireRelease(Queue.offer(transitions, "held"), () =>
          Queue.offer(transitions, "released"),
        ).pipe(Effect.andThen(Effect.never), Effect.scoped);

        const active = Stream.concat(
          Stream.succeed(undefined),
          KeepAwake.silanRunChangeStream,
        ).pipe(Stream.mapEffect(() => hasActiveRun));

        yield* KeepAwake.holdWhileWanted(active, hold, "60 seconds").pipe(Effect.forkScoped);

        // Initially idle with zero active runs in either table.
        expect(yield* hasActiveRun).toBe(false);
        expect(yield* Queue.size(transitions)).toBe(0);

        // Insert a running Silan foreground run (with 0 orchestration runs) and signal KeepAwake.
        yield* sql`INSERT INTO silan_runs (run_id, status) VALUES ('srun-1', 'running')`;
        KeepAwake.notifySilanRunChanged();
        expect(yield* Queue.take(transitions)).toBe("held");

        // Mark completed -> still held during 60s grace window.
        yield* sql`UPDATE silan_runs SET status = 'completed' WHERE run_id = 'srun-1'`;
        KeepAwake.notifySilanRunChanged();
        yield* TestClock.adjust("30 seconds");
        expect(yield* Queue.size(transitions)).toBe(0);

        // After full 60s grace window, inhibitor releases.
        yield* TestClock.adjust("35 seconds");
        expect(yield* Queue.take(transitions)).toBe("released");
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("tolerates databases without silan_runs table", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE orchestration_v2_projection_runs (
          run_id TEXT PRIMARY KEY,
          status TEXT NOT NULL
        )
      `;
      const hasActiveRun = KeepAwake.makeHasActiveRunChecker(sql);
      expect(yield* hasActiveRun).toBe(false);
      yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id, status) VALUES ('orun-1', 'running')`;
      expect(yield* hasActiveRun).toBe(true);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
