# Remote access & direct pairing

Silan runs locally on your computer and can also be reached from another computer or web browser—either automatically through [Silan Connect](./silan-connect.md) or directly over your own network (LAN, Tailscale, EasyTier, or a reverse proxy).

## Choose how to connect

- **Automatic across your computers ([Silan Connect](./silan-connect.md)):** Sign in to the same Silan account on each computer under **Settings → Devices, remote access & account**. Each computer sets up an encrypted tunnel automatically and appears in your computer switcher without entering addresses or pairing codes.
- **Direct pairing (no account required):** Copy a pairing link or pairing code from **Settings → Devices, remote access & account** on the host computer, then add that computer from another Silan client on your LAN, Tailscale, EasyTier, or reverse-proxied domain.

Application traffic—conversations, notes, code, diffs, and terminal sessions—flows directly between your client and your host computer, never through the Silan Connect relay service. See [Privacy & product usage data](./telemetry.md#optional-silan-connect--relay-privacy).

## Pair another computer directly

1. On the host computer running Silan, open **Settings → Devices, remote access & account**.
2. Copy a pairing link or one-time pairing code (or expose the host over your LAN, Tailscale, EasyTier, or HTTPS reverse proxy).
3. On the other computer (or browser), open **Connect another computer…** from the sidebar computer switcher or **Settings → Devices, remote access & account**, and enter the pairing link or address and code.

Pairing links and codes are single-use. If a code expires or has already been used, copy a fresh one from the host computer.

## Approve new devices

When using Silan Connect, you can require host-side approval before any newly signed-in device can connect:

1. On the host computer, open **Settings → Devices, remote access & account**.
2. Expand **Advanced** and turn on **Require approval for new devices**.

When a new device tries to connect, it displays a short approval code. Approve or deny that request from a computer already connected to the host.

## Reach one computer several ways

A single Silan computer can be reached over more than one route—for example, a direct Tailscale or LAN address when you are on the same network, plus Silan Connect when you are away.

Open **Settings → Devices, remote access & account** and add another address for that computer. Silan remembers all configured routes and prefers reachable direct connections when available.

## Self-hosted server CLI (from source)

Silan 1 desktop does not install a standalone `silan` server CLI command. If you run the server directly from a source checkout (or the underlying server package) on a headless Linux host:

- The server CLI binary is currently `t3` (for example, `node apps/server/src/bin.ts` in a checkout, or `t3` from the built server package).
- Bind to a reachable address (such as `--host 0.0.0.0` or your Tailscale IP) and keep loopback reachable if you also use Silan Connect's tunnel.
- Mint a fresh one-time pairing token with `t3 pair` (or `node apps/server/src/bin.ts pair` in a checkout).

To inspect or revoke active paired devices on a host, open **Settings → Devices, remote access & account**.

## Troubleshooting

If a Silan Connect tunnel or remote connection fails to connect, see [Silan Connect troubleshooting](./t3-connect-troubleshooting.md).
