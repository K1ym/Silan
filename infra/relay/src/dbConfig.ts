import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

export type RelayDatabaseMode = "shared-database" | "stage-branch";

export function relayDatabaseMode(stage: string): RelayDatabaseMode {
  return stage === "prod" ? "shared-database" : "stage-branch";
}

export class RelayDatabaseUrlError extends Schema.TaggedError<
  RelayDatabaseUrlError,
  { readonly brand: unique symbol }
>()("RelayDatabaseUrlError", {
  reason: Schema.Literals([
    "invalid_url",
    "unsupported_scheme",
    "missing_host",
    "missing_user",
    "missing_password",
    "missing_database",
    "invalid_port",
  ]),
}) {
  override get message(): string {
    return `Invalid DATABASE_URL for relay Hyperdrive (${this.reason}). Expected postgres://user:password@host[:port]/database.`;
  }
}

export const parseHyperdrivePostgresOrigin = Effect.fn("dbConfig.parseHyperdrivePostgresOrigin")(
  function* (
    databaseUrl: Redacted.Redacted<string> | string,
  ): Effect.fn.Return<Cloudflare.Hyperdrive.PublicOrigin, RelayDatabaseUrlError> {
    const raw = (
      typeof databaseUrl === "string" ? databaseUrl : Redacted.value(databaseUrl)
    ).trim();
    const parsed = yield* Effect.try({
      try: () => new URL(raw),
      catch: () => new RelayDatabaseUrlError({ reason: "invalid_url" }),
    });

    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      return yield* new RelayDatabaseUrlError({ reason: "unsupported_scheme" });
    }
    const scheme = parsed.protocol === "postgres:" ? "postgres" : "postgresql";
    const host = parsed.hostname.trim();
    if (!host) {
      return yield* new RelayDatabaseUrlError({ reason: "missing_host" });
    }

    const { user, password, database } = yield* Effect.try({
      try: () => ({
        user: decodeURIComponent(parsed.username),
        password: decodeURIComponent(parsed.password),
        database: decodeURIComponent(parsed.pathname.replace(/^\/+/u, "")),
      }),
      catch: () => new RelayDatabaseUrlError({ reason: "invalid_url" }),
    });

    if (!user) {
      return yield* new RelayDatabaseUrlError({ reason: "missing_user" });
    }
    if (!password) {
      return yield* new RelayDatabaseUrlError({ reason: "missing_password" });
    }
    if (!database || database.includes("/")) {
      return yield* new RelayDatabaseUrlError({ reason: "missing_database" });
    }

    let port: number | undefined;
    if (parsed.port !== "") {
      const parsedPort = Number(parsed.port);
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        return yield* new RelayDatabaseUrlError({ reason: "invalid_port" });
      }
      port = parsedPort;
    }

    return {
      scheme,
      host,
      ...(port === undefined ? {} : { port }),
      database,
      user,
      password: Redacted.make(password),
    };
  },
);

const nonBlankUrl = (name: string) =>
  Config.option(Config.Redacted(name)).pipe(
    Config.map(Option.filter((value) => Redacted.value(value).trim().length > 0)),
  );

// Hyperdrive pools connections itself, so it should reach Neon's direct endpoint
// (`neon env pull` writes it as DATABASE_URL_UNPOOLED) rather than the -pooler one.
export const databaseUrlConfig = Config.all([
  nonBlankUrl("DATABASE_URL_UNPOOLED"),
  nonBlankUrl("DATABASE_URL"),
]).pipe(Config.map(([unpooled, pooled]) => Option.orElse(unpooled, () => pooled)));

export const databaseOriginConfig = databaseUrlConfig.pipe(
  Config.mapEffect((databaseUrl) =>
    Option.isNone(databaseUrl)
      ? Effect.succeed(Option.none<Cloudflare.Hyperdrive.PublicOrigin>())
      : parseHyperdrivePostgresOrigin(databaseUrl.value).pipe(
          Effect.asSome,
          Effect.mapError(
            (error) =>
              new Config.ConfigError(
                new Schema.SchemaError(new SchemaIssue.InvalidValue({ message: error.message })),
              ),
          ),
        ),
  ),
);

export const axiomEnabledConfig = Config.Boolean("AXIOM_ENABLED").pipe(Config.withDefault(false));

export const mobileSourceMapsEnabledConfig = Config.Boolean("MOBILE_SOURCEMAPS_ENABLED").pipe(
  Config.withDefault(false),
);

export const apnsEnabledConfig = Config.Boolean("APNS_ENABLED").pipe(Config.withDefault(false));
