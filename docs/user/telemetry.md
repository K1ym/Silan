# Privacy & product usage data

Silan is local-first. Your conversations, notes, source code, and provider credentials live on the machines you run Silan on, and you can use Silan locally or over direct pairing without creating an account.

Silan **never** sends telemetry, crash reports, or connection traces to T3's ingest or relay services.

## Optional Silan Connect & relay privacy

Signing in to **Silan Connect** is optional. When you do not sign in, Silan makes zero requests to Clerk or the Silan Connect relay.

### What signing in stores

- **Account identity (Clerk):** When you create or sign in to a Silan account, Clerk processes your email address, display name, profile image, user ID, sign-in method (such as email verification code, OAuth provider, or passkey public key), and session tokens.
- **Environment & tunnel metadata (Silan Connect relay):** When you publish an environment to your account, the relay database stores only the control-plane records needed to discover and reach your machine:
  - Your account user ID, environment ID, the label you gave the machine, and the environment's public key.
  - Managed tunnel allocation metadata: tunnel hostname (`https://prod-<hash>.silan.io`), Cloudflare tunnel ID, DNS record ID, and your server's local loopback port.
  - SHA-256 hashes of environment relay credentials (never plaintext tokens) and short-lived DPoP proof nonces (`jti`) pruned automatically within minutes.
  - **Optional offline webhook holding (off by default):** Only if you turn on **Hold webhooks while offline** for an environment does a Durable Object temporarily hold undelivered scheduled-task webhook requests (up to 24 hours, deleted upon delivery, unlinking, or turning holding off).

### What the relay sees vs. never sees

- **What the relay Worker sees:** Which environments are linked to your account, whether an environment responds to health checks, and your client's DPoP public-key thumbprint when minting a one-time bootstrap credential.
- **What never passes through the relay Worker:** **Your chat messages, prompts, assistant responses, notes, memory entries, source code, file contents, git diffs, terminal input/output, model provider API keys, and exchanged environment session tokens.**
  - After the one-time bootstrap credential is exchanged directly with your machine, all HTTP and WebSocket application traffic flows directly between your client and your machine's Cloudflare Tunnel endpoint—not through the relay Worker.
  - **Optional host-side device approval:** Turn on **Require approval for new devices** in **Settings → Sharing & access** so new devices signed in to your account still wait for explicit approval on a trusted device before any session can be established.
- **Unlinking:** Turning off **Silan Connect** on a host or deregistering the environment from your account revokes relay access and tears down its managed tunnel.

## How product usage data works in Silan

- **Unconfigured and source builds (default off):** When Silan is built without `SILAN_TELEMETRY_KEY` and `SILAN_TELEMETRY_HOST`, telemetry is completely disabled (`telemetryConfigured: false`). Silan buffers zero events and makes zero outbound telemetry requests.
- **Configured official builds:** When an official Silan release is built with Silan's own telemetry endpoint configured, the local server batches anonymous operational events only to that Silan endpoint:
  - Provider kind, public model name (only when listed in a provider's public catalog), reasoning effort, and permission mode.
  - Turn and request outcomes, durations, token counts, app version, OS, and CPU architecture.
  - Pseudonymous installation and hashed provider/device identifiers used only to deduplicate installations.
- **What is never collected:** Product events **never** include your prompts, assistant replies, Silan conversations, notes, memory entries, source code, file contents, file paths, conversation IDs, raw provider payloads, or API keys/secrets.

## Turn off product usage data

When telemetry is configured in your build, it is enabled by default and can be turned off at any time:

1. **In the app:** Open **Settings** and turn off the usage data / telemetry switch (`telemetryEnabled: false`). Silan immediately stops recording events and clears any unsent batch in memory.
2. **Environment variable:** Set `SILAN_TELEMETRY_ENABLED=false` in the environment before starting Silan (or export it in your login shell profile such as `~/.bashrc` or `~/.zshrc` and restart Silan).
3. **Managed policy:** Administrators can lock telemetry off across a machine with `"telemetry": false` under `limits` in a [managed policy](./managed-policy.md#other-capabilities).

## Export diagnostics to your own receiver

To send OpenTelemetry traces, metrics, or logs to your own collector, open **Settings → Maintenance → Diagnostics**, select an environment, and enter each signal's OTLP HTTP endpoint under **OpenTelemetry export** (for example `http://localhost:4318/v1/traces`). Save, then restart that environment's server.

**Test** sends an empty export from the server to check an endpoint before or after you save it. Checks send authentication headers only to the signal's currently running endpoint and do not follow redirects.

`T3CODE_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` environment variables override saved settings. Set `T3CODE_OTLP_HEADERS` (or `OTEL_EXPORTER_OTLP_HEADERS`) for receivers that require authentication and `T3CODE_OTLP_PROTOCOL=http/protobuf` (or `OTEL_EXPORTER_OTLP_PROTOCOL`) for receivers that do not accept JSON.
