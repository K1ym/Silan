import { describe, expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";

import {
  apnsEnabledConfig,
  axiomEnabledConfig,
  databaseUrlConfig,
  mobileSourceMapsEnabledConfig,
  parseHyperdrivePostgresOrigin,
  relayDatabaseMode,
} from "./dbConfig.ts";

const withEnv = <A, E>(
  effect: Effect.Effect<A, E>,
  env: Readonly<Record<string, string>>,
): Effect.Effect<A, E> =>
  effect.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))));

describe("parseHyperdrivePostgresOrigin", () => {
  it.effect(
    "parses Neon/Postgres connection URLs with URL-encoded credentials and query params",
    () =>
      Effect.gen(function* () {
        const origin = yield* parseHyperdrivePostgresOrigin(
          Redacted.make(
            "postgresql://neondb_owner:p%40ss%3Aword%231@ep-cool-grass.us-east-2.aws.neon.tech:5432/silan_relay?sslmode=require",
          ),
        );

        expect(origin.scheme).toBe("postgresql");
        expect(origin.host).toBe("ep-cool-grass.us-east-2.aws.neon.tech");
        expect(origin.port).toBe(5432);
        expect(origin.database).toBe("silan_relay");
        expect(origin.user).toBe("neondb_owner");
        expect(Redacted.value(origin.password)).toBe("p@ss:word#1");
      }),
  );

  it.effect("omits port when the connection URL uses the default Postgres port", () =>
    Effect.gen(function* () {
      const origin = yield* parseHyperdrivePostgresOrigin(
        "postgres://silan:secret@db.silan.internal/relay",
      );

      expect(origin.scheme).toBe("postgres");
      expect(origin.port).toBeUndefined();
      expect(origin.database).toBe("relay");
    }),
  );

  it.effect(
    "rejects malformed or non-Postgres URLs without leaking secrets in the error message",
    () =>
      Effect.gen(function* () {
        for (const [url, expectedReason] of [
          ["not-a-url", "invalid_url"],
          ["https://user:secret@example.com/db", "unsupported_scheme"],
          ["postgresql://:secret@example.com/db", "missing_user"],
          ["postgresql://user@example.com/db", "missing_password"],
          ["postgresql://user:secret@example.com/", "missing_database"],
          ["postgresql://user:secret@example.com/a/b", "missing_database"],
        ] as const) {
          const result = yield* Effect.result(parseHyperdrivePostgresOrigin(url));
          expect(Result.isFailure(result)).toBe(true);
          if (Result.isFailure(result)) {
            expect(result.failure.reason).toBe(expectedReason);
            expect(result.failure.message).not.toContain("secret");
          }
        }
      }),
  );
});

describe("optional relay feature flags", () => {
  it.effect(
    "defaults Axiom, mobile source maps, and APNs to disabled and ignores blank DATABASE_URL",
    () =>
      Effect.gen(function* () {
        const flags = yield* withEnv(
          Effect.all({
            databaseUrl: databaseUrlConfig,
            axiomEnabled: axiomEnabledConfig,
            mobileSourceMapsEnabled: mobileSourceMapsEnabledConfig,
            apnsEnabled: apnsEnabledConfig,
          }),
          { DATABASE_URL: "   " },
        );

        expect(Option.isNone(flags.databaseUrl)).toBe(true);
        expect(flags.axiomEnabled).toBe(false);
        expect(flags.mobileSourceMapsEnabled).toBe(false);
        expect(flags.apnsEnabled).toBe(false);
        expect(relayDatabaseMode("prod")).toBe("shared-database");
        expect(relayDatabaseMode("dev_local")).toBe("stage-branch");
      }),
  );

  it.effect("enables optional integrations when explicitly configured", () =>
    Effect.gen(function* () {
      const flags = yield* withEnv(
        Effect.all({
          databaseUrl: databaseUrlConfig,
          axiomEnabled: axiomEnabledConfig,
          mobileSourceMapsEnabled: mobileSourceMapsEnabledConfig,
          apnsEnabled: apnsEnabledConfig,
        }),
        {
          DATABASE_URL: "postgresql://u:p@localhost:5432/silan",
          AXIOM_ENABLED: "true",
          MOBILE_SOURCEMAPS_ENABLED: "true",
          APNS_ENABLED: "true",
        },
      );

      expect(Option.isSome(flags.databaseUrl)).toBe(true);
      const neonUrls = yield* withEnv(databaseUrlConfig, {
        DATABASE_URL: "postgresql://u:p@ep-x-pooler.neon.tech/silan",
        DATABASE_URL_UNPOOLED: "postgresql://u:p@ep-x.neon.tech/silan",
      });
      expect(Option.map(neonUrls, Redacted.value)).toEqual(
        Option.some("postgresql://u:p@ep-x.neon.tech/silan"),
      );
      expect(flags.axiomEnabled).toBe(true);
      expect(flags.mobileSourceMapsEnabled).toBe(true);
      expect(flags.apnsEnabled).toBe(true);
    }),
  );
});
