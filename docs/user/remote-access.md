# Remote access

Connect another Silan desktop app or browser to a Silan host running on a different machine. That host machine must stay awake and running while you work.

You can connect across networks in two ways:

- **Sign in with Silan Connect (optional, zero network setup):** Sign in to the same account on your devices to discover and reach your machines across NAT without opening firewall ports, configuring a VPN, or copying pairing links.
- **Direct pairing (no account required):** Pair directly over a LAN, Tailscale, EasyTier, or your own domain with a reverse proxy such as Caddy.

## Connect across networks with Silan Connect (optional)

1. Open **Settings** and select **Sign in to Silan Connect** at the bottom of the settings sidebar.
2. On the host computer you want to reach remotely, complete the **Set up Silan Connect** prompt (or open **Settings → Sharing & access** and turn on **Silan Connect**). Silan automatically downloads `cloudflared` into `~/.silan/tools` and starts an outbound encrypted tunnel—no router port forwarding or VPN setup is needed.
3. On your other computer (or at `https://app.silan.io`), sign in with the same account. Published machines appear under **Settings → Linked machines** so you can connect in one click.

Application chat and WebSocket traffic go directly through your machine's tunnel (`https://prod-<hash>.silan.io`), not through the Silan Connect relay Worker; see [Privacy & product usage data](./telemetry.md#optional-silan-connect--relay-privacy) and [Silan Connect troubleshooting](./t3-connect-troubleshooting.md).

### Approve new devices

By default, any device signed in to your Silan Connect account can connect to your published machines. To require explicit host approval for each new device key, open **Settings → Sharing & access** on the host and enable **Require approval for new devices**. New devices will display a short verification code until approved from an already-trusted device on that host.

## Pair over a LAN, Tailscale, or EasyTier (no account)

Use direct pairing when the other device can reach the host's private or overlay network address without signing in.

On the Silan desktop host, open **Settings → Sharing & access**, enable **Network access**, then create a pairing link using an address the other device can reach (such as your LAN IP, Tailscale `100.x` IP, or EasyTier `10.144.x.x` IP). Changing network access restarts Silan. You can turn it off in the same place.

Paste the pairing URL (or host and pairing code) into **Add environment** under **Settings → Linked machines** on the receiving client. A loopback address such as `127.0.0.1` reaches only the machine opening the link.

On another Linux desktop with Silan installed, you can also open a `silan://pair` link directly; Silan asks you to confirm the server address before adding it.

Pairing authorizes that client for future connections. Use a fresh one-time link for each new client; you do not need the original token to reconnect. A client stays signed in while you keep using it, until you revoke it in **Settings → Sharing & access** on the host, or after 30 days of inactivity.

### Reach one machine several ways

A machine can have more than one route, such as a LAN IP, a Tailscale address, an EasyTier overlay address, and a Silan Connect fallback tunnel. To add another address for an already-saved machine, choose **Add route** in the machine's route list under **Settings → Linked machines**.

While connected, Silan automatically learns the host's current LAN, Tailscale, and EasyTier (`easytier*`, `et*`, or Linux `tun*`) addresses when **Network access** is enabled—including EasyTier overlay interfaces on cloud VMs—and switches routes automatically when your network changes.

### Tailscale HTTPS

Join both devices to the same tailnet. In the Silan desktop app on the host, enable **Tailscale HTTPS** in **Settings → Sharing & access**. Turn it off there to remove that route.

Your tailnet needs MagicDNS and HTTPS certificates enabled; see [Tailscale's HTTPS setup](https://tailscale.com/docs/how-to/set-up-https-certificates). On Linux, Silan also needs Tailscale operator permission for non-root users; see [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission).

The pairing link uses an `https://<machine>.<tailnet>.ts.net/` address. To clear a default-port Tailscale Serve mapping manually:

```bash
tailscale serve --https=443 --set-path=/ off
```

## Self-host with your own domain and Caddy (no account)

If you run Silan on a VPS or home server with your own domain, you can expose it over HTTPS with Caddy without using Silan Connect:

1. Bind Silan only to loopback on the server so the backend port is never exposed directly to the public internet:

   ```bash
   silan serve --host 127.0.0.1 --port 3773
   ```

2. Point your domain's DNS `A`/`AAAA` record at the server and add a `Caddyfile` block (`flush_interval -1` keeps WebSocket and streaming responses unbuffered):

   ```caddyfile
   silan.example.com {
       encode zstd gzip
       reverse_proxy 127.0.0.1:3773 {
           flush_interval -1
       }
   }
   ```

3. Reload Caddy (`sudo systemctl reload caddy`), then mint a one-time pairing token on the server:

   ```bash
   silan pair
   ```

4. Open `https://silan.example.com/pair#token=<TOKEN>` in your browser, or enter `https://silan.example.com` and `<TOKEN>` into **Settings → Linked machines → Add environment** in the Silan desktop app.

### Balance new threads across machines

Auto balance is off by default. Enable it in **Settings → Linked machines → Load balancing** once two or more machines are connected to automatically choose an eligible machine for new threads in grouped projects based on available CPU and memory. Each machine can be set to **Prefer**, **Normal**, **Less often**, or **Manual only**.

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

Link two Silan machines so agents on one can launch, message, and wait on threads on the other:

1. Turn on **Settings → Labs → Linked environments** on both machines.
2. Open **Settings → Linked machines → Linked environments**, choose **Link**, and pick a saved machine or enter its address and pairing code from that host's **Settings → Sharing & access**.

Links appear under **Settings → Sharing & access** on the target host and expire after 30 days. Revoke a link there to end access immediately.

## Manage or revoke access

On the host, **Settings → Sharing & access** lets authorized users create pairing links and revoke client sessions. Revoking an unused link prevents new pairings; revoking an active session cuts off that client's access immediately.

Treat pairing URLs and authorization codes like passwords—never include them in screenshots, logs, or bug reports.

## Using the Desktop App as a Remote Only

If a machine should only connect to another Silan host without running local agents, open **Settings → Linked machines** and switch off **Local environment**. Silan restarts without a local server while keeping your saved remote connections. Switch **Local environment** back on to re-enable local execution.
