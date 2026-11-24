# Managed policy

A managed policy lets an administrator configure Silan for every user on a machine. It sets defaults and locks for settings, and limits such as the broadest permission mode, allowed providers, or telemetry. The embedded server enforces the policy for every connected client.

## Roll out a policy

1. Write the policy as JSON, starting from the [example](#write-a-policy).
2. Deploy the policy file to `/etc/t3code/policy.json` on Linux, writable only by administrators.
3. Restart Silan on the machine. The server reads the policy when it starts.

## Write a policy

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "supportUrl": "https://it.example.com/silan",
  "settings": {
    "defaultRuntimeMode": { "value": "approval-required", "locked": false },
    "enableAgentBrowserAccess": { "value": false, "locked": true }
  },
  "limits": {
    "maxRuntimeMode": "auto-accept-edits",
    "clients": ["desktop", "local-browser"],
    "telemetry": false
  }
}
```

`schemaVersion` and `organization` are required. Users see the organization's name in Settings and beside each locked control, with a link to `supportUrl` when provided. Every user on the machine can read the policy file, so never place credentials in it.

## When Silan refuses to start

Silan refuses to start rather than run with a policy it cannot fully enforce, including unreadable or malformed JSON, unknown keys, or invalid value types. Remove or fix the policy file and restart Silan.

## Settings

Each key under `settings` is a setting's path in `~/.silan/userdata/settings.json` (such as `storageCleanup.logsAfterDays` or `telemetryEnabled`):

- `"locked": false` sets a default where the user has not chosen a value.
- `"locked": true` locks the value so users and agents cannot change it. Removing the policy restores the user's saved value.

`observability` cannot be managed by policy, and `providerInstances.<id>` locks must apply to a whole instance (or use `limits.providers.instances` to pin individual fields).

## Limits

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "limits": {
    "maxRuntimeMode": "auto-accept-edits",
    "clients": ["desktop"],
    "webhookTasks": false,
    "browserCookieImport": false,
    "telemetry": false,
    "providers": {
      "allowedDrivers": ["claudeAgent", "codex"],
      "instances": {
        "claudeAgent": {
          "locked": true,
          "environment": [{ "name": "CLAUDE_CODE_USE_BEDROCK", "value": "1" }]
        }
      }
    },
    "updates": { "mode": "off" }
  }
}
```

### Permission modes

`maxRuntimeMode` caps the broadest [permission mode](./permission-modes.md) any thread may use (`approval-required`, `auto-accept-edits`, `auto`, or `full-access`), and locks provider launch settings (`binaryPath`, `launchArgs`, `configHome`, and environment variables) unless pinned in `providers.instances`.

### Clients

`clients` controls how the server may be reached:

- `desktop`: the desktop app's local server (keep `desktop` included on desktop installs).
- `local-browser`: browsers on the same machine (`127.0.0.1` / `localhost`).
- `remote`: other computers or browsers paired over LAN or Tailscale. Without `remote`, network access and Tailscale Serve stay off and existing remote pairings are signed out.

### Other capabilities

- `webhookTasks: false`: disables webhook-triggered scheduled tasks.
- `browserCookieImport: false`: disables importing cookies from external browsers.
- `telemetry: false`: disables all [product usage data](./telemetry.md) from the server and desktop app. A policy cannot force telemetry on when unconfigured or disabled by the user's environment.

### Providers and updates

- `providers.allowedDrivers` restricts which provider drivers may run (`codex`, `claudeAgent`, `cursor`, `grok`, `opencode`, `antigravity`, `fx`, `kiro`, `pi`, `muse`, `acpRegistry`).
- `providers.instances` pins or defaults fields across every instance of a provider.
- `updates`: set `{ "mode": "off" }` on managed machines (automatic updates are already off by default in Silan 1).

## What a policy does not cover

Managed policy governs Silan's own processes; provider CLIs run on the host under your OS user and must be restricted with their own managed settings if required.
