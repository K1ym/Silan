# Remote access

Connect another browser or Silan desktop app to a Silan host running on a different machine over your local network or Tailscale. That host machine must stay running and reachable while you work.

> **Silan 1 scope:** Silan 1 supports direct LAN and Tailscale pairing. Cloud relay tunnels, hosted web apps, and desktop-managed SSH environments are not enabled in Silan 1.

## Pair over a LAN or private network

Use direct pairing when the other device can reach the host's network address.

On the Silan desktop host, open **Settings → Sharing & access**, enable **Network access**, then create a pairing link using an address the other device can reach. Changing network access restarts Silan. You can turn it off in the same place.

Paste the pairing URL (or host and pairing code) into **Add environment** under **Settings → Environments** on the receiving client. A loopback address such as `127.0.0.1` reaches only the machine opening the link.

On another Linux desktop with Silan installed, you can also open a `silan://pair` link directly; Silan asks you to confirm the server address before adding it.

Pairing authorizes that client for future connections. Use a fresh one-time link for each new client; you do not need the original token to reconnect. A client stays signed in while you keep using it, until you revoke it in **Settings → Sharing & access** on the host, or after 30 days of inactivity. Links created in Settings can only be copied while that Sharing & access page stays open.

### Reach one machine several ways

A machine can have more than one direct route, such as a LAN IP and a Tailscale address. Tailscale shares its `100.64.0.0/10` address range with other VPNs, so an address in that range shows as VPN unless the machine confirms it is on Tailscale. To add another address for an already-paired machine, choose **Add route** in the machine's route list under **Settings → Environments**.

While connected through a paired address, Silan also learns the machine's current LAN and Tailscale addresses when **Network access** is enabled and adds them as routes. Silan connects over the first route that answers and switches automatically when your network changes.

Select the route count under the machine's name in **Settings → Environments** to view, reorder, or remove routes, and open **Permissions** beside **Routes** to inspect what the active route is allowed to do.

### Balance new threads across machines

Auto balance is off by default. Enable it in **Settings → Environments → Load balancing** once two or more machines are connected to automatically choose an eligible machine for new threads in grouped projects based on available CPU and memory. Each machine can be set to **Prefer**, **Normal**, **Less often**, or **Manual only**.

### Tailscale HTTPS

Join both devices to the same tailnet. In the Silan desktop app on the host, enable **Tailscale HTTPS** in **Settings → Sharing & access**. Turn it off there to remove that route.

Your tailnet needs MagicDNS and HTTPS certificates enabled; see [Tailscale's HTTPS setup](https://tailscale.com/docs/how-to/set-up-https-certificates). On Linux, Silan also needs Tailscale operator permission for non-root users; see [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission).

The pairing link uses an `https://<machine>.<tailnet>.ts.net/` address. To clear a default-port Tailscale Serve mapping manually:

```bash
tailscale serve --https=443 --set-path=/ off
```

## Browser on a remote environment

Browser preview tabs belong to the environment, so you and your agents see the same tabs from any connected client, and `localhost` addresses reach servers on that host.

The first browser tab downloads a headless Chromium into `~/.silan` (or `SILAN_HOME`). It is shared with [HTML renders](./html-renders.md).

### Local servers

The browser panel lists ports held by processes your terminals and agents started as `http://localhost:<port>`. For an HTTPS server or a specific path, configure **Preview URL** on the project script. Set `T3CODE_PORT_DISCOVERY=0` in the host environment before launching Silan to stop automatic port listing.

### Browser host setup on Linux

Most Linux desktops run the embedded browser directly. Ubuntu 23.10+ and minimal containers can block Chromium's user-namespace sandbox or lack system fonts/libraries. Run Silan as a normal non-root user so Chromium can start its sandbox. If your host kernel blocks unprivileged user namespaces and you cannot enable an AppArmor profile for Chromium, set `T3CODE_SERVER_BROWSER_SANDBOX=0` in the host environment before launching Silan.

## Connect an outside agent

Claude Code, Codex, and other local MCP-capable agents can drive threads on an environment through its MCP server. See [outside agents](./outside-agents.md).

## Link another environment

Link two Silan machines (for example, your workstation and a LAN/Tailscale server) so agents on one can launch, message, and wait on threads on the other:

1. Turn on **Settings → Labs → Linked environments** on both machines.
2. Open **Settings → Environments → Linked environments**, choose **Link**, and pick a saved machine or enter its address and pairing code from that host's **Settings → Sharing & access**.

Links appear under **Settings → Sharing & access** on the target host and expire after 30 days. Revoke a link there to end access immediately.

## Manage or revoke access

On the host, **Settings → Sharing & access** lets authorized users create pairing links and revoke client sessions. Revoking an unused link prevents new pairings; revoking an active session cuts off that client's access immediately.

Treat pairing URLs and authorization codes like passwords—never include them in screenshots, logs, or bug reports.

## Using the Desktop App as a Remote Only

If a machine should only connect to another Silan host without running local agents, open **Settings → Environments** and switch off **Local environment**. Silan restarts without a local server while keeping your saved remote connections. Switch **Local environment** back on to re-enable local execution.
