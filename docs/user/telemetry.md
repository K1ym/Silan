# Product usage data

Silan **never** sends telemetry, crash reports, or connection traces to T3's ingest or relay services (or Axiom).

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
