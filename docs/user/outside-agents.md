# Outside agents (MCP)

Agents that Silan did not start—such as Claude Code or Codex running in your own terminal—can work with a Silan environment through its built-in MCP server. Each external agent signs in once over OAuth, and you choose the maximum permission mode it may use.

## Get the MCP URL

In **Settings → Machines, remote & secrets**, open a saved environment's menu and choose **Copy MCP URL**, or copy it from the **This machine** access section. The endpoint is the environment's address followed by `/mcp`:

```text
https://<environment-address>/mcp
```

MCP clients send credentials only to `localhost` (`http://127.0.0.1:<port>/mcp`) or over `https` (such as [Tailscale HTTPS](./remote-access.md#tailscale-https)). Plain-HTTP LAN addresses allow discovery but MCP clients will refuse OAuth token transmission over unencrypted non-loopback HTTP.

## Approve a sign-in

The first time an outside agent connects, it opens an approval page on your Silan environment:

1. Verify the agent name and callback destination (`localhost` for local CLI agents).
2. Enter a one-time approval code from **Settings → Machines, remote & secrets** (or approve directly from a browser session that already holds access-management permission on that environment).
3. Select the permission ceiling:
   - **Read only**: read projects, threads, providers, and models without modifying anything.
   - **Supervised** through **Full access**: launch, message, and stop threads up to that permission mode.

## What outside agents can call

Thread-scoped UI tools (such as inline browser preview, secret cards, HTML renders, devices, and worktree handoff) require an agent running inside a Silan thread. Outside agents can orchestrate work with `t3_thread_launch`, `t3_thread_send`, `t3_thread_wait`, `t3_thread_read`, `t3_thread_list`, and `t3_thread_search` by passing explicit `projectId` or `threadId` values.

## Claude Code

```sh
claude mcp add --transport http silan https://<environment-address>/mcp
claude mcp login silan
```

Add `--no-browser` on headless sessions to print the approval URL instead of opening a browser automatically.

## Codex

```sh
codex mcp add silan --url https://<environment-address>/mcp
codex mcp login silan
```

## Remove an agent

Approved outside agents appear under **Settings → Machines, remote & secrets**. Revoke an agent's session there to cut off access immediately; sessions otherwise expire after 30 days.
