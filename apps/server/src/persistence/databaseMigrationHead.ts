// @effect-diagnostics nodeBuiltinImport:off - read synchronously by the preflight subprocess and at startup.
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";

import { SILAN_MIGRATIONS_TABLE, silanMigrationManifest } from "./silanMigrations.ts";
import { migrationManifest } from "./Migrations.ts";

// The T3 track's head; upstream ids only. The Silan track heads SILAN_BUILD_MIGRATION_HEAD.
export const BUILD_MIGRATION_HEAD = Math.max(...migrationManifest.map(([id]) => id));
export const SILAN_BUILD_MIGRATION_HEAD = Math.max(...silanMigrationManifest.map(([id]) => id));

function recordedLedger(
  databasePath: string,
  table: "effect_sql_migrations" | typeof SILAN_MIGRATIONS_TABLE,
): ReadonlyArray<{ readonly id: number; readonly name: string }> | null {
  let db: NodeSqlite.DatabaseSync;
  try {
    db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  } catch {
    return NodeFS.existsSync(databasePath) ? null : [];
  }
  try {
    const hasTable = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table);
    if (hasTable === undefined) return [];
    return db
      .prepare(`SELECT migration_id, name FROM "${table}" ORDER BY migration_id`)
      .all()
      .map((row) => ({ id: Number(row.migration_id), name: String(row.name) }));
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {
      // A read-only handle has nothing to flush; the result above already stands.
    }
  }
}

/** Migrations the T3 ledger records, read-only. Older builds recorded Silan ids 99+ here too, so
 * callers that need the post-split view must separate those rows. A missing or new database
 * records none; one that exists but cannot be read is null, since its history is unknown. */
export function recordedMigrations(
  databasePath: string,
): ReadonlyArray<{ readonly id: number; readonly name: string }> | null {
  return recordedLedger(databasePath, "effect_sql_migrations");
}

/** Migrations the Silan ledger records, read-only; the same missing/unreadable contract as
 * {@link recordedMigrations}. */
export function recordedSilanMigrations(
  databasePath: string,
): ReadonlyArray<{ readonly id: number; readonly name: string }> | null {
  return recordedLedger(databasePath, SILAN_MIGRATIONS_TABLE);
}

/** Highest migration the database holds once this build's startup migrations have run, across both
 * tracks. Release checks compare it against the highest migration file id a build ships, so both
 * ledgers count. A newer build may have recorded more than this build knows. Undefined when the
 * database is unreadable. */
export function databaseMigrationHead(databasePath: string): number | undefined {
  const recorded = recordedMigrations(databasePath);
  const recordedSilan = recordedSilanMigrations(databasePath);
  return recorded === null || recordedSilan === null
    ? undefined
    : Math.max(
        BUILD_MIGRATION_HEAD,
        SILAN_BUILD_MIGRATION_HEAD,
        ...recorded.map(({ id }) => id),
        ...recordedSilan.map(({ id }) => id),
      );
}
