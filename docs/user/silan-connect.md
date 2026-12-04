# Silan Connect

**Silan Connect** lets your own computers discover and connect to each other automatically over encrypted tunnels—without configuring ports, IP addresses, or manual pairing codes.

Signing in is completely optional. Silan works locally on your computer without an account, and you can also connect directly over LAN, Tailscale, EasyTier, or your own reverse proxy without signing in (see [Remote access & direct pairing](./remote-access.md)).

## Sign in

Silan Connect supports three sign-in methods:

- **Email verification code**
- **GitHub**
- **Google**

Sign in during first-run setup (**Connect your other computers**), from the sidebar computer switcher (**Manage devices & account…**), or under **Settings → Machines, remote & secrets**.

## Connect a computer

1. Sign in to the same Silan account on each computer you want to reach.
2. Under **Settings → Machines, remote & secrets**, turn on **Allow access from other devices**.
3. Silan prepares the secure connection automatically in one step—you can put setup in the background while you keep working. Once ready, the status shows **Secure connection ready**.
4. Other computers signed in to the same account appear automatically in the sidebar computer switcher with their live status (online, offline, or waiting for approval).

## Headless servers

On a machine without a local browser (or over SSH), sign in using a verification URL and code on another device:

- **One-step setup:** Run `silan connect --headless` to sign in, configure the background service, and verify that other devices can reach the machine.
- **Manual steps:** Run `silan connect login --headless`, then `silan connect link`. Restart Silan (`silan service restart` if the background service is installed, or `silan serve` otherwise) so the link takes effect, then run `silan connect status` to confirm reachability.

## Switch, approve, remove & re-add computers

- **Switch computers:** Open the computer pill in the sidebar header to switch to another online computer, manage your devices and account, or pair another computer directly.
- **Require approval for new devices:** On a host computer, expand **Advanced** under **Settings → Machines, remote & secrets** and turn on **Require approval for new devices**. New devices signed in to your account will then show a short approval code that must be approved on an already connected computer.
- **Copy a pairing link:** Copy a one-time pairing link from **Settings → Machines, remote & secrets** when you want to connect another browser or device directly.
- **Remove or re-add a computer:** Remove an offline or unused computer from your account under **Settings → Machines, remote & secrets** to revoke access and free up its tunnel. You can re-enable access on that computer later at any time.

## Privacy

Chats, notes, source code, diffs, terminal sessions, and provider API keys stay on each computer and travel directly over your computer's encrypted Cloudflare Tunnel—never through the Silan Connect relay. For details, see [Privacy & product usage data](./telemetry.md#optional-silan-connect--relay-privacy).

## Troubleshooting

A Silan Connect connection goes through four parts, in this order:

1. **This device** reaches Silan Connect over the internet.
2. **Silan Connect** checks your sign-in and the host computer's link.
3. **The host's tunnel** (`cloudflared` on the host) carries the request to the host.
4. **Silan on the host** answers.

When a connection fails, open **Settings → Machines, remote & secrets**, find the computer, and select **Details**. The first part marked as failed is the cause. To inspect the host's side, open **Settings → Machines, remote & secrets** on the host computer.

### The host's tunnel is offline

Silan Connect could not reach the host's tunnel. Common causes:

- The host computer is asleep, turned off, or offline.
- Silan is not running on the host computer.
- The host's network blocks the tunnel. See [Port 7844 is blocked on the host](#port-7844-is-blocked-on-the-host).

Fix:

1. Make sure the host is awake and Silan is running on it.
2. Open **Settings → Machines, remote & secrets** on the host to inspect the local connection status.
3. If the host was offline while idle tunnel cleanup ran, starting Silan on the host automatically provisions a replacement tunnel on the same hostname within a few seconds.

### Port 7844 is blocked on the host

The tunnel on the host connects out to Cloudflare on port 7844 (TCP and UDP; both QUIC and HTTP/2 use this port). When the host's network blocks it, the tunnel cannot start even though normal web traffic still works.

Common causes:

- **A Tailscale exit node on the host:** Turn off the exit node with `tailscale set --exit-node=`, or allow outbound port 7844 on the exit node's network.
- **A VPN on the host:** Allow outbound TCP and UDP port 7844, or use a direct route instead.
- **A firewall or strict network:** Allow outbound TCP and UDP port 7844.

If you cannot unblock port 7844, connect directly over LAN, Tailscale, EasyTier, or your own reverse proxy. See [Reach one computer several ways](./remote-access.md#reach-one-computer-several-ways).

### The tunnel works, but Silan does not answer

The host's tunnel is up, but it cannot reach Silan on the host:

- Silan on the host stopped, crashed, or is still starting.
- Silan restarted on a different port and is still reconciling its tunnel origin.
- A self-hosted server binds only one non-loopback address. The tunnel forwards to `127.0.0.1`, so the server must listen on loopback or `0.0.0.0`.

Fix: restart Silan on the host.

### The Silan Connect address does not resolve or answer

The host's Silan Connect address did not resolve, refused the connection, failed TLS, or timed out.

Fix:

1. Make sure the host is awake and online.
2. If the check fails only on one network, check DNS, VPN, or proxy settings; stale negative DNS cache entries normally clear within a few minutes.
3. If the computer was removed from your account, turn **Allow access from other devices** off and back on in **Settings → Machines, remote & secrets** on the host.

### This device can't reach Silan Connect

The problem is on this device's network rather than on the host.

Fix:

1. Check this device's internet connection (including captive Wi-Fi portal sign-in).
2. Check whether a VPN, firewall, ad blocker, or DNS filter on this device blocks `relay.silan.io` or `*.silan.io`.
3. Try another network, or add a direct LAN / Tailscale / EasyTier route to the host. See [Reach one computer several ways](./remote-access.md#reach-one-computer-several-ways).

### Sign-in, account, or link problems

- **Different account:** Sign in to the same Silan Connect account on both this device and the host.
- **Silan Connect is off on the host:** Turn **Allow access from other devices** on under **Settings → Machines, remote & secrets** on the host.
- **Link not yet applied:** Quit and reopen Silan on the host.
- **Expired sign-in or revoked device:** Sign out of Silan Connect and sign in again.
- **Waiting for device approval:** Approve the code shown on this device from an already connected computer. See [Approve new devices](./remote-access.md#approve-new-devices).
- **Tunnel limit reached:** Remove an unused computer under **Settings → Machines, remote & secrets**, then retry on the host.

### The clock is off

Silan Connect signs requests with short-lived DPoP proofs. When the clock on this device or the host is more than a few minutes off, proofs are rejected. Enable automatic date and time on both devices, then retry.

### The host runs an older Silan version

Update Silan on both the host and client so their protocols match. See [Updating Silan](./updating.md).

### Silan Connect returned an error

| Error                                                     | Fix                                                                                                                                                                            |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `environment_link_limit_exceeded` or managed tunnel limit | Remove an unused computer in **Settings → Machines, remote & secrets**, then turn **Allow access from other devices** off and back on on the host.                             |
| `auth_invalid` or `invalid_bearer`                        | Sign out of Silan Connect and sign back in, then restart Silan on the host if needed.                                                                                          |
| Expired or invalid link proof                             | Enable automatic date and time on the host, update Silan, and restart it.                                                                                                      |
| HTTP 403 without a recognized error                       | If the host requires approval for new devices, approve this device's code on the host. Otherwise check proxies and firewall rules; keep any Cloudflare Ray ID for bug reports. |
| HTTP 408, 429, or 5xx                                     | Wait a moment; Silan retries temporary failures automatically.                                                                                                                 |

### Report a problem

If none of this helps, open an issue on [GitHub](https://github.com/K1ym/Silan/issues) and include:

- The text from **Copy diagnostics** in the computer's **Details**.
- The trace ID, if one is shown.
- If the tunnel dropped earlier, `relay-client.ndjson` from the host's logs folder (`~/.silan/userdata/logs` by default), which omits the tunnel token.
