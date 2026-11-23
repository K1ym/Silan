import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Migrator from "effect/sql/Migrator";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import {
  SILAN_MIGRATIONS_TABLE,
  silanMigrationManifest,
  isSilanMigrationName,
} from "./silanMigrations.ts";
import { hasPendingMigrations, migrationManifest, runMigrations } from "./Migrations.ts";
import SilanFoundation from "./Migrations/099_SilanFoundation.ts";

const v2Migrations = migrationManifest.filter(([id]) => id >= 55);
const remainingMigrations = [...v2Migrations, ...silanMigrationManifest];
const newerMigrationId = Math.max(...migrationManifest.map(([id]) => id)) + 1;
// Below the first Silan id: the track runs nothing, simulating a database written before Silan.
const noSilanTrack = { silanToMigrationInclusive: 0 } as const;

const ledgerRows = (table: "effect_sql_migrations" | typeof SILAN_MIGRATIONS_TABLE) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
      SELECT migration_id, name FROM ${sql(table)} ORDER BY migration_id
    `;
    return rows.map((row) => [row.migration_id, row.name] as const);
  });

const history = ledgerRows("effect_sql_migrations");
const silanHistory = ledgerRows(SILAN_MIGRATIONS_TABLE);

// An old build recorded Silan ids in effect_sql_migrations and had no Silan ledger at all.
const backdateSilanLedger = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO effect_sql_migrations (migration_id, name, created_at)
    SELECT migration_id, name, created_at FROM ${sql(SILAN_MIGRATIONS_TABLE)}`;
  yield* sql`DROP TABLE ${sql(SILAN_MIGRATIONS_TABLE)}`;
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

describe("runMigrations", () => {
  it.effect("refuses to start when another migration took a V2 id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54, ...noSilanTrack });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (55, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(
        yield* runMigrations({ toMigrationInclusive: 54, ...noSilanTrack }),
        [],
      );
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "55_OrchestrationV2 (recorded: FutureMainMigration)");
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to start when a later id would skip V2 migrations", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54, ...noSilanTrack });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'FutureMainMigration')
      `;
      const before = yield* history;

      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      for (const [id, name] of v2Migrations) {
        assert.include(String(exit), `${id}_${name} (recorded: nothing)`);
      }
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a database at exactly 54, then rechecks it without a write lock", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54, ...noSilanTrack });
      assert.deepStrictEqual(yield* runMigrations(), remainingMigrations);
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* silanHistory, silanMigrationManifest);
      assert.isAbove(yield* v2TableCount, 0);

      // query_only rejects BEGIN IMMEDIATE, which CLI startup would otherwise take on the live database.
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("drops the unused correlation index and keeps correlation values", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54, ...noSilanTrack });
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json
        )
        VALUES (
          'event-1', 'thread', 'thread-1', 0, 'thread.created', '2026-01-01T00:00:00.000Z',
          'command-1', NULL, 'correlation-1', 'client', '{}', '{}'
        )
      `;

      yield* runMigrations();

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'orchestration_events' AND sql IS NOT NULL
      `;
      const indexNames = indexes.map((row) => row.name);
      assert.notInclude(indexNames, "idx_orch_events_correlation_id");
      for (const kept of [
        "idx_orch_events_stream_version",
        "idx_orch_events_stream_sequence",
        "idx_orch_events_command_id",
        "idx_orchestration_events_agent_stream_sequence",
      ]) {
        assert.include(indexNames, kept);
      }
      const events = yield* sql<{ readonly correlation_id: string | null }>`
        SELECT correlation_id FROM orchestration_events WHERE event_id = 'event-1'
      `;
      assert.deepStrictEqual(events, [{ correlation_id: "correlation-1" }]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([30, 54])("still starts with a site-local migration at id %s", (id) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54, ...noSilanTrack });
      yield* sql`
        UPDATE effect_sql_migrations SET name = 'SiteLocalMigration' WHERE migration_id = ${id}
      `;

      assert.deepStrictEqual(yield* runMigrations(), remainingMigrations);
      assert.isAbove(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("only checks V2 migrations within the requested limit", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 55, ...noSilanTrack });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (56, 'SiteLocalMigration'), (${newerMigrationId}, 'NewerV2Migration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(
        yield* runMigrations({ toMigrationInclusive: 55, ...noSilanTrack }),
        [],
      );
      const exit = yield* Effect.exit(runMigrations({ toMigrationInclusive: 56, ...noSilanTrack }));
      assert.isTrue(Exit.isFailure(exit));
      assert.include(
        String(exit),
        "56_RemoveRedundantProjectionIndexes (recorded: SiteLocalMigration)",
      );
      assert.notInclude(String(exit), "57_ScheduledTaskWebhooks");
      assert.deepStrictEqual(yield* history, before);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 81, ...noSilanTrack });
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_item_counts (thread_id TEXT)`;

      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 84),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("reapplies peer link migrations whose ledger rows are missing", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 72, ...noSilanTrack });
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id BETWEEN 70 AND 72`;

      assert.deepStrictEqual(yield* runMigrations(), [
        ...migrationManifest.filter(([id]) => id >= 70),
        ...silanMigrationManifest,
      ]);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("still starts after a newer build recorded a later V2 migration", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

describe("Silan migration track", () => {
  it.effect("records each track in its own ledger and stays put on restart", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* runMigrations(), [
        ...migrationManifest,
        ...silanMigrationManifest,
      ]);
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* silanHistory, silanMigrationManifest);
      assert.isFalse(yield* hasPendingMigrations());

      const t3Before = yield* history;
      const silanBefore = yield* silanHistory;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, t3Before);
      assert.deepStrictEqual(yield* silanHistory, silanBefore);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("bounds each track independently", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54, ...noSilanTrack });
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 54),
      );
      // The Silan track ran nothing and never created its ledger.
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = ${SILAN_MIGRATIONS_TABLE}`,
        [],
      );

      assert.deepStrictEqual(yield* runMigrations({ silanToMigrationInclusive: 105 }), [
        ...migrationManifest.filter(([id]) => id > 54),
        ...silanMigrationManifest.filter(([id]) => id <= 105),
      ]);
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(
        yield* silanHistory,
        silanMigrationManifest.filter(([id]) => id <= 105),
      );
      assert.isTrue(yield* hasPendingMigrations());

      yield* runMigrations();
      assert.deepStrictEqual(yield* silanHistory, silanMigrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("moves a partial pre-split Silan ledger and continues the track", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // A pre-split build stopped after 110_SilanInferencePolicy: rows 99-110 sit in the T3
      // ledger and data written at 110 is already in the Silan tables.
      yield* runMigrations({ toMigrationInclusive: 98, silanToMigrationInclusive: 110 });
      yield* backdateSilanLedger;
      yield* sql`INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 3, 0, 'now', 'now')`;
      assert.isTrue(yield* hasPendingMigrations());

      assert.deepStrictEqual(yield* runMigrations(), [
        [99, "BackgroundRecoveryIndexes"],
        [100, "TurnStartReadIndexes"],
        ...silanMigrationManifest.filter(([id]) => id > 110),
      ]);

      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* silanHistory, silanMigrationManifest);
      assert.deepStrictEqual(yield* sql`SELECT owner_scope FROM silan_scope_states`, [
        { owner_scope: "owner" },
      ]);
      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([true, false])(
    "runs upstream 99 and 100 once on a database built before them (pre-split ledger: %s)",
    (preSplit) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        // The previous Silan build ended the T3 track at 98 and recorded Silan 99–117.
        yield* runMigrations({ toMigrationInclusive: 98 });
        if (preSplit) yield* backdateSilanLedger;
        yield* sql`INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 3, 0, 'now', 'now')`;

        assert.deepStrictEqual(yield* runMigrations(), [
          [99, "BackgroundRecoveryIndexes"],
          [100, "TurnStartReadIndexes"],
        ]);
        assert.deepStrictEqual(yield* history, migrationManifest);
        assert.deepStrictEqual(yield* silanHistory, silanMigrationManifest);
        assert.deepStrictEqual(yield* sql`SELECT owner_scope FROM silan_scope_states`, [
          { owner_scope: "owner" },
        ]);
        assert.lengthOf(
          yield* sql`
            SELECT name FROM sqlite_master
            WHERE type = 'index' AND name = 'orchestration_v2_projection_turn_items_usage_limit_idx'
          `,
          1,
        );
        assert.deepStrictEqual(yield* runMigrations(), []);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("a pre-split build fails closed on a post-split database", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 98 });
      yield* sql`INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 3, 0, 'now', 'now')`;
      const t3Before = yield* history;
      const silanBefore = yield* silanHistory;

      // An old build reads a T3 watermark of 98 and tries to re-run 099_SilanFoundation; its
      // first CREATE TABLE hits the existing Silan tables and the transaction rolls back.
      const exit = yield* Effect.exit(
        Migrator.make({})({
          loader: Migrator.fromRecord({ "99_SilanFoundation": SilanFoundation }),
        }),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.deepStrictEqual(yield* history, t3Before);
      assert.deepStrictEqual(yield* silanHistory, silanBefore);
      assert.deepStrictEqual(yield* sql`SELECT owner_scope FROM silan_scope_states`, [
        { owner_scope: "owner" },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses T3-ledger rows named like Silan migrations this build does not know", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 98 });
      yield* backdateSilanLedger;
      yield* sql`UPDATE effect_sql_migrations SET name = 'SilanSomethingElse' WHERE migration_id = 105`;

      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "105_SilanSomethingElse");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses a gap in the pre-split Silan rows", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 98 });
      yield* backdateSilanLedger;
      yield* sql`DELETE FROM effect_sql_migrations WHERE name = 'SilanRunActivity'`;

      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "contiguous prefix");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses Silan rows recorded in both ledgers", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 98 });
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name, created_at)
        SELECT migration_id, name, created_at FROM ${sql(SILAN_MIGRATIONS_TABLE)}`;

      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "both");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses a renamed row in the Silan ledger", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`UPDATE ${sql(SILAN_MIGRATIONS_TABLE)} SET name = 'SilanSomethingElse' WHERE migration_id = 105`;

      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "105_SilanRunActivity (recorded: SilanSomethingElse)");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

// The npm launcher reads the highest migration id from these file names.
it.effect("registers every migration file in exactly one track", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "Migrations");
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    const byIdThenName = (
      [a, aName]: readonly [number, string | undefined],
      [b, bName]: readonly [number, string | undefined],
    ) => a - b || (aName ?? "").localeCompare(bName ?? "");
    assert.deepStrictEqual(
      files.toSorted(byIdThenName),
      [...migrationManifest, ...silanMigrationManifest].toSorted(byIdThenName),
    );
    // Files named *_Silan* belong to the Silan track only.
    assert.deepStrictEqual(
      files.filter(([, name]) => name !== undefined && name.startsWith("Silan")),
      silanMigrationManifest,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it("keeps each track's ids unique and its names on its own prefix", () => {
  for (const manifest of [migrationManifest, silanMigrationManifest]) {
    assert.strictEqual(new Set(manifest.map(([id]) => id)).size, manifest.length);
  }
  assert.deepStrictEqual(
    migrationManifest.filter(([, name]) => isSilanMigrationName(name)),
    [],
  );
  assert.deepStrictEqual(
    silanMigrationManifest.filter(([, name]) => !isSilanMigrationName(name)),
    [],
  );
});

// The Silan boundary: an Silan migration may create, alter, index, or reference silan_* tables
// only (docs/upstream.md). FROM/JOIN targets are not scanned: CTE and alias names are not tables.
it.effect("Silan migration files only touch silan_* tables", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "Migrations");
    const silanFiles = (yield* fs.readDirectory(dir)).filter(
      (name) => /^\d+_\w+\.ts$/.test(name) && name.includes("_Silan"),
    );
    assert.isAbove(silanFiles.length, 0);
    const tableTargets = [
      /\bCREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?(\w+)/gi,
      /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?["'`]?(\w+)/gi,
      /\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?["'`]?(\w+)/gi,
      /\bREFERENCES\s+["'`]?(\w+)/gi,
      /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?\w+\s+ON\s+["'`]?(\w+)/gi,
      /\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+["'`]?(\w+)/gi,
      /\bUPDATE\s+["'`]?(\w+)\s+SET\b/gi,
      /\bDELETE\s+FROM\s+["'`]?(\w+)/gi,
    ];
    for (const file of silanFiles) {
      const source = yield* fs.readFileString(path.join(dir, file));
      for (const pattern of tableTargets) {
        for (const match of source.matchAll(pattern)) {
          assert.match(
            match[1] ?? "",
            /^silan_/,
            `${file} targets a non-Silan table: "${match[0]}"`,
          );
        }
      }
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);
