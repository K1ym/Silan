# Silan Connect Relay

> [!NOTE]
> Sign in to Silan Connect from the app under **Settings > Connections & remote** (or the settings sidebar).

The relay is the hosted control plane for **Silan Connect**. It links user environments to a cloud
account, provisions managed Cloudflare Tunnel endpoints, and mints short-lived DPoP-bound bootstrap
credentials so clients can connect across NAT without manual network configuration.

The relay is not in the hot path for application traffic. After a client exchanges its bootstrap
credential, HTTP and WebSocket sessions flow directly between the client and the environment's
Cloudflare Tunnel hostname. See [Silan Connect](../../docs/user/silan-connect.md) and
[Silan Connect setup](../../docs/operations/connect-setup.md).

## Code Map

- [`alchemy.run.ts`](./alchemy.run.ts) — Alchemy deployment stack (Cloudflare Worker, Hyperdrive, Durable Objects, Queues, DNS/Tunnels, optional Axiom/R2/PlanetScale).
- [`src/dbConfig.ts`](./src/dbConfig.ts) & [`src/db.ts`](./src/db.ts) — Direct `DATABASE_URL` Hyperdrive origin parsing (with optional PlanetScale fallback) and optional integration flags.
- [`src/worker.ts`](./src/worker.ts) — Cloudflare Worker bindings, 5-minute idle-safe tunnel reaper (`*/5 * * * *`), daily expired-state prune (`0 3 * * *`), and HTTP router.
- [`src/http/Api.ts`](./src/http/Api.ts) — Relay HTTP handlers and authentication boundaries.
- [`src/environments`](./src/environments) — Environment linking, credential minting, tunnel provisioning, and idle tunnel cleanup.
- [`src/hooks`](./src/hooks) — Webhook forwarding and opt-in offline webhook holding (`HookInboxObject` SQLite Durable Object).
- [`src/persistence/schema.ts`](./src/persistence/schema.ts) — Drizzle PostgreSQL schema and migrations (`migrations/postgres`).

## Working Locally

From `infra/relay`:

```sh
vp test run
vp run typecheck
```

## Deployment

1. Copy [`infra/relay/.env.example`](./.env.example) to `infra/relay/.env` (never commit `.env`) and provide:
   - `RELAY_API_ZONE_NAME=silan.io` and `RELAY_TUNNEL_ZONE_NAME=silan.io` (serves `https://relay.silan.io` and `https://prod-<hex>.silan.io`)
   - `RELAY_TUNNEL_CLEANUP_MODE=enabled`
   - Optional: `RELAY_TUNNEL_GRACE_MINUTES` (minutes before a down tunnel is reaped; default `5`, max `10080`) and `RELAY_TUNNEL_WARN_COUNT` (live tunnel count, all statuses, that logs a sweep warning before the Cloudflare tunnel quota fills; unset disables)
   - Neon Postgres: run `neon env pull --file .env --services postgres` (project linked in `.neon`, policy in `neon.ts`). It writes `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct). Hyperdrive and migrations use the direct URL when present, since Hyperdrive pools on its own. Any other `DATABASE_URL=postgresql://...` works too; without one the stack provisions PlanetScale.
   - `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, and `CLERK_JWT_AUDIENCE=silan-relay`
   - `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, and `ALCHEMY_PASSWORD` in the deployment shell environment
2. Optional integrations are off by default (`AXIOM_ENABLED=false`, `MOBILE_SOURCEMAPS_ENABLED=false`, `APNS_ENABLED=false`, `FCM_SERVICE_ACCOUNT` unset). When APNs and FCM are disabled, no Cloudflare Queues are provisioned.
3. Export your Cloudflare credentials and deploy the production stage (do **not** pass `--` before `--stage`):

   ```sh
   export CLOUDFLARE_ACCOUNT_ID=...
   export CLOUDFLARE_API_TOKEN=...
   vp run --filter t3code-relay deploy --stage prod --yes
   ```

   With a `DATABASE_URL`, `deploy` first applies `migrations/postgres` (`vp run db:migrate` runs that step alone); PlanetScale applies them itself.

   `PublishClientConfig` writes `T3CODE_RELAY_URL` into the repository-root `.env` automatically.
