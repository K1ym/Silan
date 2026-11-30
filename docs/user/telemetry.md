# Privacy & product usage data

Silan is local-first. Your conversations, notes, source code, and provider credentials live on the computers you run Silan on, and you can use Silan locally or over direct pairing without creating an account.

Silan **never** sends telemetry, crash reports, or connection traces to T3's ingest or relay services.

## Optional Silan Connect & relay privacy

Signing in to **Silan Connect** is optional. When you do not sign in, Silan makes zero requests to Clerk or the Silan Connect relay.

### What signing in stores

- **Account identity (Clerk):** When you create or sign in to a Silan account, Clerk processes your email address, display name, profile image, user ID, sign-in method (email verification code, GitHub, or Google), and session tokens.
- **Computer & tunnel metadata (Silan Connect relay):** When you turn on **Allow access from other devices** on a computer, the relay database stores only the control-plane records needed to discover and reach your computer:
  - Your account user ID, computer ID, the label you gave the computer, and its public key.
  - Managed tunnel allocation metadata: tunnel hostname (`https://prod-<hash>.silan.io`), Cloudflare tunnel ID, DNS record ID, and your server's local loopback port.
  - SHA-256 hashes of relay credentials (never plaintext tokens) and short-lived DPoP proof nonces (`jti`) pruned automatically within minutes.
  - **Optional offline webhook holding (off by default):** Only if you turn on **Hold external notifications while offline** under **Settings → Machines, remote & secrets** (**Advanced**) does a Durable Object temporarily hold undelivered webhook requests (up to 24 hours, deleted upon delivery, removal, or turning holding off).

### What the relay sees vs. never sees

- **What the relay Worker sees:** Which computers are linked to your account, whether a computer responds to health checks, and your client's DPoP public-key thumbprint when minting a one-time bootstrap credential.
- **What never passes through the relay Worker:** **Your chat messages, prompts, assistant responses, notes, memory entries, source code, file contents, git diffs, terminal input/output, model provider API keys, and exchanged session tokens.**
  - After the one-time bootstrap credential is exchanged directly with your computer, all HTTP and WebSocket application traffic flows directly between your client and your computer's Cloudflare Tunnel endpoint—not through the relay Worker.
  - **Optional host-side device approval:** Turn on **Require approval for new devices** under **Settings → Machines, remote & secrets** (**Advanced**) so newly signed-in devices wait for explicit approval on an already connected computer before any session can be established.
- **Removing a computer:** Turning off **Allow access from other devices** on a computer or removing it from your account revokes relay access and tears down its managed tunnel.

## How product usage data works in Silan

- **Unconfigured and source builds (default off):** When Silan is built without `SILAN_TELEMETRY_KEY` and `SILAN_TELEMETRY_HOST`, telemetry is completely disabled (`telemetryConfigured: false`). Silan buffers zero events and makes zero outbound telemetry requests.
- **Configured official builds:** When an official Silan release is built with Silan's own telemetry endpoint configured, the local server batches anonymous operational events and sanitized error reports only to that Silan endpoint (browser and desktop UI clients never connect directly to the analytics endpoint):
  - Provider kind, public model name (only when listed in a provider's public catalog), reasoning effort, and permission mode.
  - Turn and request outcomes, durations, token counts, app version, OS, and CPU architecture.
  - Unhandled error and crash reports containing the error type, scrubbed message, and Silan-internal stack frames only (home directories, project paths, URL queries, and token-like strings are stripped before leaving your machine).
  - Pseudonymous installation and hashed provider/device identifiers used only to deduplicate installations.
- **What is never collected:** Automatic product and error events **never** include your prompts, assistant replies, Silan conversations, notes, memory entries, source code, file contents, raw file paths, conversation IDs, raw provider payloads, or API keys/secrets.
- **In-app feedback (sent only when you submit):** You can send bug reports or suggestions from **Settings → About Silan → Send feedback** (or **Send feedback** in the command palette). Submitting feedback sends the message and optional contact info you typed verbatim, even when background telemetry is turned off. **Attach diagnostic info** is unchecked by default, previews the exact redacted summary before sending, and never includes chats, notes, or keys.

## Turn off product usage data

When telemetry is configured in your build, it can be turned off at any time:

1. **In the app:** Open **Settings → About Silan** (**Privacy & telemetry**) and turn off **Anonymous usage telemetry**. Silan immediately stops recording events and clears any unsent batch in memory.
2. **Environment variable:** Set `SILAN_TELEMETRY_ENABLED=false` in the environment before starting Silan (or export it in your login shell profile such as `~/.bashrc` or `~/.zshrc` and restart Silan).
3. **Managed policy:** Administrators can lock telemetry off across a computer with `"telemetry": false` under `limits` in a [managed policy](./managed-policy.md#other-capabilities).

## Export diagnostics to your own receiver

To send OpenTelemetry traces, metrics, or logs to your own collector, open **Settings → Maintenance & diagnostics**, choose **View diagnostics**, open **OpenTelemetry export**, select a computer, and enter each signal's OTLP HTTP endpoint (for example `http://localhost:4318/v1/traces`). Save, then restart Silan on that computer.

**Test** sends an empty export from the server to check an endpoint before or after you save it. Checks send authentication headers only to the signal's currently running endpoint and do not follow redirects.

`T3CODE_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` environment variables override saved settings. Set `T3CODE_OTLP_HEADERS` (or `OTEL_EXPORTER_OTLP_HEADERS`) for receivers that require authentication and `T3CODE_OTLP_PROTOCOL=http/protobuf` (or `OTEL_EXPORTER_OTLP_PROTOCOL`) for receivers that do not accept JSON.
