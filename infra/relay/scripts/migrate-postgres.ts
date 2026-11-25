import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as PgDrizzle from "drizzle-orm/effect-postgres";
import { migrate } from "drizzle-orm/effect-postgres/migrator";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import { databaseUrlConfig } from "../src/dbConfig.ts";

// The PlanetScale resources apply these migrations during deploy; a direct
// DATABASE_URL (Neon) has no such resource, so deploy runs this first.
const program = Effect.gen(function* () {
  const url = yield* databaseUrlConfig;
  if (Option.isNone(url)) {
    yield* Console.log("DATABASE_URL not set; PlanetScale applies relay migrations during deploy.");
    return;
  }
  const host = new URL(Redacted.value(url.value)).host;
  // Build the pool in the outer scope; Effect.provide would close it before the queries run.
  const pg = yield* Layer.build(PgClient.layer({ url: url.value }));
  const db = yield* PgDrizzle.makeWithDefaults().pipe(Effect.provideContext(pg));
  yield* migrate(db, {
    migrationsFolder: "./migrations/postgres",
    migrationsTable: "relay_migrations",
  });
  yield* Console.log(`Relay migrations applied to ${host}.`);
});

NodeRuntime.runMain(Effect.scoped(program));
