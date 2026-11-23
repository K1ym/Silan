import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { DATABASE_MIGRATION_PROGRESS_MESSAGE } from "@t3tools/shared/databaseMigrationLog";

import Migration0099 from "./Migrations/099_SilanFoundation.ts";
import Migration0100 from "./Migrations/100_SilanRuns.ts";
import Migration0101 from "./Migrations/101_SilanRunSequences.ts";
import Migration0102 from "./Migrations/102_SilanExperiencesAndUnderstanding.ts";
import Migration0103 from "./Migrations/103_SilanMemory.ts";
import Migration0104 from "./Migrations/104_SilanMatters.ts";
import Migration0105 from "./Migrations/105_SilanRunActivity.ts";
import Migration0106 from "./Migrations/106_SilanNotesWorkspace.ts";
import Migration0107 from "./Migrations/107_SilanRunTruncation.ts";
import Migration0108 from "./Migrations/108_SilanLiveText.ts";
import Migration0109 from "./Migrations/109_SilanRunModelBinding.ts";
import Migration0110 from "./Migrations/110_SilanInferencePolicy.ts";
import Migration0111 from "./Migrations/111_SilanWork.ts";
import Migration0112 from "./Migrations/112_SilanDelegation.ts";
import Migration0113 from "./Migrations/113_SilanWorkVerification.ts";
import Migration0114 from "./Migrations/114_SilanRunBudgetLimit.ts";
import Migration0115 from "./Migrations/115_SilanSteering.ts";
import Migration0116 from "./Migrations/116_SilanRecovery.ts";
import Migration0117 from "./Migrations/117_SilanExtensions.ts";

export const SILAN_MIGRATIONS_TABLE = "silan_migrations";

// Silan migrations live on their own high-watermark track: upstream T3 keeps assigning the same ids
// (its 099_BackgroundRecoveryIndexes already collides with 099_SilanFoundation), so sharing
// effect_sql_migrations would let either track's watermark permanently skip the other's work.
const silanMigrationEntries = [
  [99, "SilanFoundation", Migration0099],
  [100, "SilanRuns", Migration0100],
  [101, "SilanRunSequences", Migration0101],
  [102, "SilanExperiencesAndUnderstanding", Migration0102],
  [103, "SilanMemory", Migration0103],
  [104, "SilanMatters", Migration0104],
  [105, "SilanRunActivity", Migration0105],
  [106, "SilanNotesWorkspace", Migration0106],
  [107, "SilanRunTruncation", Migration0107],
  [108, "SilanLiveText", Migration0108],
  [109, "SilanRunModelBinding", Migration0109],
  [110, "SilanInferencePolicy", Migration0110],
  [111, "SilanWork", Migration0111],
  [112, "SilanDelegation", Migration0112],
  [113, "SilanWorkVerification", Migration0113],
  [114, "SilanRunBudgetLimit", Migration0114],
  [115, "SilanSteering", Migration0115],
  [116, "SilanRecovery", Migration0116],
  [117, "SilanExtensions", Migration0117],
] as const;

export const silanMigrationManifest = silanMigrationEntries.map(
  ([id, name]) => [id, name] as const,
);

// Every recorded Silan migration name starts with "Silan"; no other name is Silan-owned.
export const isSilanMigrationName = (name: string): boolean => name.startsWith("Silan");

const latestSilanMigrationId = Math.max(...silanMigrationEntries.map(([id]) => id));

const makeSilanMigrationLoader = (throughId?: number) =>
  Migrator.fromRecord(
    Object.fromEntries(
      silanMigrationEntries
        .filter(([id]) => throughId === undefined || id <= throughId)
        .map(([id, name, migration]) => [`${id}_${name}`, migration]),
    ),
  );

export function skippedSilanMigrations(
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
  throughId?: number,
): string[] {
  const latestRecordedId = Math.max(0, ...recorded.map((row) => row.id));
  const recordedNames = new Map(recorded.map((row) => [row.id, row.name]));
  return silanMigrationManifest.flatMap(([id, name]) => {
    if (id > latestRecordedId || (throughId !== undefined && id > throughId)) return [];
    const recordedName = recordedNames.get(id);
    return recordedName === name ? [] : [`${id}_${name} (recorded: ${recordedName ?? "nothing"})`];
  });
}

// The Silan migrator skips ids up to its ledger's highest; reject rows that would hide skipped work.
const assertSilanMigrationsCanRun = Effect.fn("assertSilanMigrationsCanRun")(function* (
  throughId?: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${SILAN_MIGRATIONS_TABLE}
  `;
  if (tables.length === 0) return;
  const recorded = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
  }>`SELECT migration_id, name FROM ${sql(SILAN_MIGRATIONS_TABLE)}`;
  const skipped = skippedSilanMigrations(
    recorded.map((row) => ({ id: row.migration_id, name: row.name })),
    throughId,
  );
  if (skipped.length === 0) return;
  return yield* new Migrator.MigrationError({
    kind: "BadState",
    message: `This database's Silan migration history would skip required schema migrations: ${skipped.join(", ")}. The migrator skips every id up to the highest recorded id, regardless of name. It was probably written by a different build. Start the build that wrote it, or report this migration history so an upgrade path can be added.`,
  });
});

/** Silan rows an older build recorded in the T3 ledger move to the Silan ledger, once, without
 * re-executing anything. Runs before the T3 guards so the T3 watermark settles at or below 98 and
 * future upstream ids 99+ keep working under their original ids. */
export const moveSilanMigrationRows = Effect.fn("moveSilanMigrationRows")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const ledger = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (ledger.length === 0) return [];
  // Read-only fast path: a current database holds no Silan rows in the T3 ledger and takes no lock.
  const pending = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations
    WHERE name GLOB 'Silan*' ORDER BY migration_id
  `;
  if (pending.length === 0) return [];
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const rows = yield* sql<{
        readonly migration_id: number;
        readonly name: string;
      }>`SELECT migration_id, name FROM effect_sql_migrations WHERE name GLOB 'Silan*' ORDER BY migration_id`;
      if (rows.length === 0) return [];
      const manifestNames = new Map<number, string>(silanMigrationManifest);
      const unrecognized = rows.filter((row) => manifestNames.get(row.migration_id) !== row.name);
      if (unrecognized.length > 0) {
        return yield* new Migrator.MigrationError({
          kind: "BadState",
          message: `This database's migration history holds rows named like Silan migrations that this build does not know: ${unrecognized
            .map((row) => `${row.migration_id}_${row.name}`)
            .join(
              ", ",
            )}. It was probably written by a different build. Start the build that wrote it, or report this migration history so an upgrade path can be added.`,
        });
      }
      // Rows must be a contiguous prefix starting at 99: an old build recorded them in order, so a
      // gap means the ledger was edited or a migration ran without the ones before it.
      const prefixEnd = rows.findIndex(
        (row, index) => row.migration_id !== silanMigrationManifest[index]?.[0],
      );
      if (prefixEnd !== -1) {
        return yield* new Migrator.MigrationError({
          kind: "BadState",
          message: `This database's migration history holds Silan migration rows ${rows
            .map((row) => `${row.migration_id}_${row.name}`)
            .join(
              ", ",
            )}, which are not a contiguous prefix of the Silan track starting at 99. The ledger is not in a state this build can upgrade. Restore a backup, or report this migration history so an upgrade path can be added.`,
        });
      }
      const silanLedger = yield* sql`
        SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${SILAN_MIGRATIONS_TABLE}
      `;
      if (silanLedger.length > 0) {
        const existing = yield* sql<{ readonly migration_id: number }>`
          SELECT migration_id FROM ${sql(SILAN_MIGRATIONS_TABLE)} LIMIT 1
        `;
        if (existing.length > 0) {
          return yield* new Migrator.MigrationError({
            kind: "BadState",
            message: `This database has Silan migration rows in both effect_sql_migrations and ${SILAN_MIGRATIONS_TABLE}; neither ledger can be trusted to supersede the other. Restore a backup, or report this migration history so an upgrade path can be added.`,
          });
        }
      }
      const createdAtColumn = yield* sql`
        SELECT c.name FROM sqlite_master m, pragma_table_info(m.name) c
        WHERE m.name = 'effect_sql_migrations' AND c.name = 'created_at'
      `;
      yield* sql`CREATE TABLE IF NOT EXISTS ${sql(SILAN_MIGRATIONS_TABLE)} (
        migration_id integer PRIMARY KEY NOT NULL,
        created_at datetime NOT NULL DEFAULT current_timestamp,
        name VARCHAR(255) NOT NULL
      )`;
      if (createdAtColumn.length > 0) {
        yield* sql`INSERT INTO ${sql(SILAN_MIGRATIONS_TABLE)} (migration_id, name, created_at)
          SELECT migration_id, name, created_at FROM effect_sql_migrations WHERE name GLOB 'Silan*'`;
      } else {
        yield* sql`INSERT INTO ${sql(SILAN_MIGRATIONS_TABLE)} (migration_id, name)
          SELECT migration_id, name FROM effect_sql_migrations WHERE name GLOB 'Silan*'`;
      }
      yield* sql`DELETE FROM effect_sql_migrations WHERE name GLOB 'Silan*'`;
      yield* Effect.logInfo("Moved Silan migration rows to their own ledger").pipe(
        Effect.annotateLogs({ table: SILAN_MIGRATIONS_TABLE, count: rows.length }),
      );
      return rows.map((row) => [row.migration_id, row.name] as const);
    }),
  );
});

export const hasPendingSilanMigrations = Effect.fn("hasPendingSilanMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table'
      AND (name = 'effect_sql_migrations' OR name = ${SILAN_MIGRATIONS_TABLE})
  `;
  const names = new Set(tables.map((row) => row.name));
  if (names.has("effect_sql_migrations")) {
    const stale = yield* sql`
      SELECT migration_id FROM effect_sql_migrations WHERE name GLOB 'Silan*' LIMIT 1
    `;
    if (stale.length > 0) return true;
  }
  if (!names.has(SILAN_MIGRATIONS_TABLE)) return true;
  const rows = yield* sql<{ readonly latestId: number | null }>`
    SELECT MAX(migration_id) AS latestId FROM ${sql(SILAN_MIGRATIONS_TABLE)}
  `;
  return (rows[0]?.latestId ?? 0) < latestSilanMigrationId;
});

const run = Migrator.make({});

export const runSilanMigrations = Effect.fn("runSilanMigrations")(function* ({
  toMigrationInclusive,
}: {
  readonly toMigrationInclusive?: number | undefined;
} = {}) {
  yield* assertSilanMigrationsCanRun(toMigrationInclusive);
  const sql = yield* SqlClient.SqlClient;
  const ledger = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${SILAN_MIGRATIONS_TABLE}
  `;
  const [latest] =
    ledger.length === 0
      ? []
      : yield* sql<{
          readonly id: number | null;
        }>`SELECT MAX(migration_id) AS id FROM ${sql(SILAN_MIGRATIONS_TABLE)}`;
  const latestRecordedId = latest?.id ?? 0;
  const pending = silanMigrationEntries.filter(
    ([id]) =>
      id > latestRecordedId && (toMigrationInclusive === undefined || id <= toMigrationInclusive),
  );
  // One transaction per migration, like the T3 track: a restart resumes after the last finished one.
  const executedMigrations: Array<readonly [id: number, name: string]> = [];
  for (const [index, [id, name]] of pending.entries()) {
    if (latestRecordedId > 0) {
      yield* Effect.log(DATABASE_MIGRATION_PROGRESS_MESSAGE).pipe(
        Effect.annotateLogs({
          migration: `${id}_${name}`,
          progress: `${index + 1} of ${pending.length}`,
        }),
      );
    }
    executedMigrations.push(
      ...(yield* run({ loader: makeSilanMigrationLoader(id), table: SILAN_MIGRATIONS_TABLE })),
    );
  }

  const recordedTable = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${SILAN_MIGRATIONS_TABLE}
  `;
  if (recordedTable.length > 0) {
    const recorded = yield* sql<{
      readonly migration_id: number;
      readonly name: string;
    }>`SELECT migration_id, name FROM ${sql(SILAN_MIGRATIONS_TABLE)}`;
    const manifestNames = new Map<number, string>(
      silanMigrationEntries.map(([id, name]) => [id, name]),
    );
    const divergent = recorded.flatMap((row) => {
      const expected = manifestNames.get(row.migration_id);
      if (expected === undefined) {
        return [`${row.migration_id}:${row.name} (unknown to this build)`];
      }
      return expected === row.name
        ? []
        : [`${row.migration_id}:${row.name} (this build: ${expected})`];
    });
    if (divergent.length > 0) {
      yield* Effect.logWarning(
        "Database Silan migration history diverges from this build; recorded migration ids are skipped, not reconciled by name.",
      ).pipe(Effect.annotateLogs({ divergent }));
    }
  }
  return executedMigrations;
});
