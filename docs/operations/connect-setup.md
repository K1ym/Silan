# Silan Connect setup

Deployment and client build configuration for **Silan Connect**. See
[environment authentication](../internals/environment-auth.md) for the session trust boundary and
the [relay README](../../infra/relay/README.md#deployment) for deploying `infra/relay`.

## Public application configuration

Silan Connect is disabled in a fresh clone when public Clerk and relay identifiers are unset.
To build Silan with optional sign-in and cross-network tunnels enabled, set these public values in
the repository-root `.env` or `.env.local` (see `.env.example`):

```dotenv
T3CODE_CLERK_PUBLISHABLE_KEY=pk_live_...
T3CODE_CLERK_JWT_TEMPLATE=silan-relay
T3CODE_CLERK_CLI_OAUTH_CLIENT_ID=<public OAuth application client ID>
T3CODE_RELAY_URL=https://relay.silan.io
T3CODE_HOSTED_APP_URL=https://app.silan.io
```

Process variables take precedence over `.env.local`, then `.env`. These values are public
identifiers embedded into client and bundled-server builds. **`CLERK_SECRET_KEY`,
`CLOUDFLARE_API_TOKEN`, `ALCHEMY_PASSWORD`, and `DATABASE_URL` are server-side secrets and must
never be placed in root `.env` or client builds.**

## Domain layout (`silan.io`, single-zone Plan A)

Sharing the `silan.io` Cloudflare zone across the relay API and managed tunnel hostnames keeps
every tunnel hostname at one subdomain level so Cloudflare Universal SSL covers it at no extra cost:

- Relay API: `https://relay.silan.io` (`RELAY_API_ZONE_NAME=silan.io`)
- Hosted web client & `/connect` OAuth bridge: `https://app.silan.io`
- Managed environment tunnels: `https://prod-<16-hex>.silan.io` (`RELAY_TUNNEL_ZONE_NAME=silan.io`)
- Clerk custom Frontend API domain: `clerk.silan.io` / `accounts.silan.io`

## Clerk configuration

### 1. Sign-in methods & custom domain

1. Create a Clerk production instance bound to `silan.io` and add the CNAME records Clerk provides
   to Cloudflare DNS (**DNS Only / grey cloud**).
2. Enable **Email** (verification code / magic link or password) and optional **Passkeys** / OAuth
   providers under **User & Authentication**.
3. Under **Customization → Branding**, set the application name to `Silan` and upload the Silan icon.

### 2. JWT template

Create a Clerk JWT template named `silan-relay` with claims:

```json
{ "aud": "silan-relay" }
```

Set `T3CODE_CLERK_JWT_TEMPLATE=silan-relay` for client builds and `CLERK_JWT_AUDIENCE=silan-relay`
in `infra/relay/.env`.

### 3. CLI / OAuth application

In Clerk's **OAuth applications** settings:

1. Create a **Public** OAuth application using authorization-code exchange with PKCE.
2. Allow the loopback redirect URI `http://127.0.0.1:34338/callback`.
3. Enable the `openid`, `profile`, `email`, and `offline_access` scopes.
4. Enable **Device authorization grant** if headless CLI authorization will be used.
5. Set `T3CODE_CLERK_CLI_OAUTH_CLIENT_ID` to the generated public client ID.

### 4. Desktop OAuth redirects

Enable Clerk's **Native API** and add Silan's desktop protocol URLs to its SSO redirect allowlist:

```text
silan-dev://app/
silan://app/
```

Also add `silan-dev://app` and `silan://app` to the Clerk instance's `allowed_origins` array via
`PATCH https://api.clerk.com/v1/instance` using `CLERK_SECRET_KEY` (preserving any existing origins
such as `https://app.silan.io`).

### 5. Passkeys across surfaces

- **Hosted web (`https://app.silan.io`):** Browser WebAuthn passkeys work directly once the RP
  domain matches the Clerk production domain (`silan.io` / `clerk.silan.io`).
- **Linux desktop:** `@clerk/electron-passkeys` ships native binaries only for macOS and Windows, so
  Linux Electron builds sign in via email verification code or system-browser OAuth redirect.
- **macOS desktop (when shipping signed macOS builds):** Requires an Apple Developer App ID with
  **Associated Domains**, a provisioning profile, and registering `<TEAM_ID>.io.silan.desktop` in
  Clerk's Native API settings. Override `T3CODE_CLERK_PASSKEY_RP_DOMAINS` only when the RP domain
  differs from the Clerk Frontend API hostname.

## Relay database & optional integrations

Copy `infra/relay/.env.example` to `infra/relay/.env` (gitignored) when deploying:

- **Postgres (`DATABASE_URL`):** Setting `DATABASE_URL=postgresql://...` (for example a Neon free-tier
  Postgres database) connects Cloudflare Hyperdrive directly to that Postgres instance without
  provisioning PlanetScale. Leave `DATABASE_URL` unset only if using the optional PlanetScale
  provisioning path.
- **Idle tunnel cleanup:** Set `RELAY_TUNNEL_CLEANUP_MODE=enabled` so tunnels for offline hosts are
  reclaimed after 5 minutes (keeping active tunnel count within Cloudflare's 1,000-tunnel free tier)
  and transparently re-provisioned on host reconnect.
- **Optional services (all `false` by default):** `AXIOM_ENABLED`, `MOBILE_SOURCEMAPS_ENABLED`, and
  `APNS_ENABLED` default to `false` so deployments require no Axiom, R2, or Apple Push credentials.
