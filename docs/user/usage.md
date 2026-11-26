# Usage and quotas

Open **Settings → Usage** from Settings, use the command palette, or press `mod+u` when the
terminal is not focused (customizable under `usage.open` in **Settings → Shortcuts**). Navigating to
`/usage` redirects to `/settings/usage`.

## Unified usage overview

**Settings → Usage** combines token usage and estimated spend across:

- **Silan conversations** (her direct chat & dispatch model)
- **Bot tasks** (specialist Bots running coding delegations)
- **Local coding CLI providers** (Codex, Claude Code, Grok Build, OpenCode, Antigravity, Pi, Muse
  Code, and Cursor session transcripts, when enabled under **Data sources & quota hubs**)

Use the controls at the top of the page to switch the time window (**24 hours**, **7 days**, or
**30 days**), select a connected machine, or click **Refresh** to rescan session history and
subscription quotas.

### Spend and token overview

The overview card shows total tokens, run count, cache hit rate, estimated cache savings, and an
API-equivalent spend estimate (not your subscription bill). When models do not report pricing,
Silan switches to token-only reporting rather than fabricating `$0.00`.

Scrub or click bars on the trend chart to inspect the breakdown for any time bucket.

### Breakdown

Switch the breakdown view to inspect where tokens and estimated spend went:

- **By actor & source:** Silan, individual Bots, and local coding CLIs.
- **By model:** Per-model token volume, call counts, and estimated cost (unpriced models are marked
  **Unpriced**).
- **By space:** Activity grouped by Space, unassigned topics, and local coding CLI sessions.

## Subscription quotas

The **Subscription quotas** section shows remaining subscription allowances per coding provider
across your connected environments and configured quota hubs:

- Each quota bar shows remaining percentage, a pace marker for elapsed cycle time, and the reset
  countdown when reported by the provider.
- The same account signed in on more than one environment or reported by a hub counts once.
- Codex and Claude accounts with banked reset credits display a **Use reset** action (Claude resets
  are unavailable when the server runs on macOS, where Claude stores its login in Keychain).
- Providers that only expose web-based quota dashboards (such as ChatGPT) include an **Open** link,
  and temporary probe errors offer **Retry reading**.

You can also send `/usage-limits` in the composer to view the current coding provider's cached
quota snapshot without leaving the conversation.

### Provider quota notes

- **OpenCode Go:** Reports session, weekly, and monthly allowances when OpenCode runs locally with
  an OpenCode Go API key (or `OPENCODE_API_KEY` in the OpenCode instance's environment variables).
  External OpenCode servers and Console browser sign-ins alone do not report limits.
- **Cursor:** Reports monthly allowance (Auto and API usage) using `CURSOR_AUTH_TOKEN`, your signed-in
  Cursor account, or `CURSOR_API_KEY` on Cursor's default API endpoint.
- **Grok:** Reports remaining subscription allowance after signing in with `grok login`. Explicit
  `XAI_API_KEY` and custom endpoint configurations do not report limits.
- **Muse Code:** Reports session and weekly windows once the Muse CLI has run in a session (readings
  are not kept across server restarts).
- API-key accounts and proxy configurations such as `ANTHROPIC_AUTH_TOKEN` generally do not report
  subscription quotas.

## Token breakdown and custom reference prices

Expand **Token breakdown & reference prices** to inspect **Cache read**, **Uncached input**,
**Output tokens**, and **Est. cache savings**.

Select **Edit reference prices** to add, edit, map, or reset custom USD per-million-token rates for
any model ID (including models without public pricing):

- Leave cache read and cache write rates blank to reuse the input rate, or enter `0` for free
  tokens.
- Use **Map to** to count a preview or alias model ID under another model's name and pricing.
- Choose **Save changes** to apply overrides to the selected environments, or **Reset to automatic**
  to restore built-in pricing.

## Data sources and quota hubs

Expand **Data sources & quota hubs** at the bottom of **Settings → Usage** to manage what is
included:

- **Include local coding CLI usage:** Toggle whether session transcripts from local coding providers
  (Codex, Claude Code, Cursor, OpenCode, Antigravity, Pi, Muse Code, Grok Build) are merged into
  your totals.
- **Quota aggregation hubs (CLI Proxy):** Choose **Add hub** and enter a CLI Proxy hub's URL and
  management key to track pooled Codex, Claude, Grok, and Antigravity accounts under **Subscription
  quotas**. Select **Remove** beside a hub to delete its stored management key from the server and
  disconnect it.

### Local history retention and filtering

- **Retention:** The server keeps scanned coding CLI usage history for 92 days by default (useful
  because Claude Code prunes its own transcripts after 30 days). To change retention, set
  `usageHistoryRetentionDays` in `<Silan home>/userdata/settings.json` to a number of days (for
  example `365`) or `"unlimited"`.
- **Custom provider directories:** OpenCode reads its SQLite and JSON history (`OPENCODE_DATA_DIR`),
  Antigravity reads its local databases (`ANTIGRAVITY_DATA_DIR`), Codex/Claude/Grok follow their
  configured home or `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`, Pi reads
  `~/.pi/agent/sessions` (`PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR`), and Muse Code
  follows its configured CLI home (`XDG_DATA_HOME`). Use absolute or `~/` paths in provider
  environment settings.
- **Stable host identity:** The server stores its first hostname in `<Silan home>/usage-host-id` so
  recreated containers keep their usage identity when `~/.silan` is persisted. Set `T3CODE_HOST_ID`
  to override it explicitly.
- **Model filter:** To include or exclude specific CLI models, add `usageModelFilter` to
  `<Silan home>/userdata/settings.json`:

```json
{
  "usageModelFilter": {
    "include": [{ "provider": "claude", "model": "orbit-1" }, { "model": "orbit-2" }],
    "exclude": [{ "model": "drift-9" }]
  }
}
```

`provider` can be `claude`, `codex`, `cursor`, `grok`, `opencode`, `antigravity`, `pi`, or `muse`
(omit it to match any provider). Filters apply before **Map to**. Remove the key to show all models
again.
