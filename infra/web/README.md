# Hosted Web App (`app.silan.io`)

Hosts the static `apps/web` build on **Cloudflare Workers Static Assets** at `https://app.silan.io` for Silan Connect browser sign-in, CLI `/connect` authorization, and tunnel MCP `/approve-agent` consent.

## Files

- [`wrangler.jsonc`](./wrangler.jsonc) — Workers Static Assets configuration (`silan-app`, SPA fallback to `/index.html`, custom domain `app.silan.io`).
- [`_headers`](./_headers) — Edge cache (`no-cache` for HTML/SPA routes, `immutable` for `/assets/*`) and security headers (`nosniff`, `no-referrer`, `DENY`).
- [`deploy.sh`](./deploy.sh) — Builds `apps/web` in hosted mode (`VITE_HOSTED_APP_CHANNEL=latest`, `VITE_HOSTED_APP_URL=https://app.silan.io`, sourcemaps off), stages `_headers`, and deploys via `wrangler@4`.

## Deployment

Production releases deploy automatically from [`.github/workflows/release.yml`](../../.github/workflows/release.yml) (`deploy_web` job on stable releases, or manual `workflow_dispatch` with `channel=stable` and `targets=web`).

To deploy manually from the repository root:

```sh
export CLOUDFLARE_ACCOUNT_ID=...
export CLOUDFLARE_API_TOKEN=...
bash infra/web/deploy.sh
```

Required public build variables (read from the environment or repository-root `.env` / `.env.local`):

- `T3CODE_CLERK_PUBLISHABLE_KEY` (`pk_live_...`)
- `T3CODE_CLERK_JWT_TEMPLATE` (`silan-relay`)
- `T3CODE_CLERK_CLI_OAUTH_CLIENT_ID` (required for `/connect` CLI browser login)
- `T3CODE_RELAY_URL` (`https://relay.silan.io`)
