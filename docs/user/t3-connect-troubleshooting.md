# Silan Connect troubleshooting

A Silan Connect connection goes through four parts, in this order:

1. **This device** reaches Silan Connect over the internet.
2. **Silan Connect** checks your sign-in and the host computer's link.
3. **The host's tunnel** (`cloudflared` on the host) carries the request to the host.
4. **Silan on the host** answers.

When a connection fails, open **Settings → Devices, remote access & account**, find the computer,
and select **Details**. The first part marked as failed is the cause. Find its
section below.

To see the host's side, open **Settings → Devices, remote access & account** on the host computer to check
its Silan Connect status and reason. For a problem on one client device, use
**Details** on that device.

## The host's tunnel is offline

Silan Connect could not reach the host's tunnel. This means one of these:

- The host computer is asleep, turned off, or offline.
- Silan is not running on the host computer.
- The host's network blocks the tunnel. See
  [Port 7844 is blocked on the host](#port-7844-is-blocked-on-the-host).

Fix:

1. Make sure the host is awake and Silan is running on it.
2. Open **Settings → Devices, remote access & account** on the host to inspect the local connection status.
3. If the host was offline while idle tunnel cleanup ran, starting Silan on the host
   automatically provisions a replacement tunnel on the same hostname within a few seconds.

## Port 7844 is blocked on the host

The tunnel on the host connects out to Cloudflare on port 7844, with TCP and
UDP. Both tunnel protocols (QUIC and HTTP/2) use this port. When the host's
network blocks it, the tunnel cannot start, but normal web traffic still works.
The host looks online, so this problem is easy to miss.

Common causes:

- **A Tailscale exit node on the host.** All of the host's internet traffic goes
  through the exit node, and that network blocks port 7844. Turn off the exit
  node on the host with `tailscale set --exit-node=`, or allow outbound port
  7844 on the exit node's network.
- **A VPN on the host.** Work VPNs often block unknown ports. Ask for port 7844
  to be allowed, or use a direct route instead (see below).
- **A firewall or strict network.** Allow outbound TCP and UDP port 7844.

If you cannot unblock the port, you can connect without Silan Connect over LAN,
Tailscale, EasyTier, or your own reverse proxy. See
[Reach one computer several ways](./remote-access.md#reach-one-computer-several-ways).

## The tunnel works, but Silan does not answer

The host's tunnel is up, but it cannot reach Silan on the host. Common causes:

- Silan on the host stopped, crashed, or is still starting.
- Silan restarted on a different port and is still reconciling its tunnel origin.
- A self-hosted server binds only one non-loopback network address. The tunnel sends
  requests to `127.0.0.1`, so the server must also listen on loopback or `0.0.0.0`.

Fix: restart Silan on the host.

## The Silan Connect address does not resolve or answer

The host's Silan Connect address did not resolve, refused the connection, failed a
secure (TLS) connection, or did not answer in time.

Fix:

1. Make sure the host is awake and online.
2. If the check fails only on one network, check DNS, VPN, or proxy settings;
   stale negative DNS cache entries normally clear within a few minutes.
3. If the address no longer points to this computer's tunnel, the computer was
   likely removed from your account. Turn **Allow access from other devices** off and back on in
   **Settings → Devices, remote access & account** on the host.

## This device can't reach Silan Connect

The problem is on this device's network, not on the host. This device could
not reach Silan Connect, or it reached Silan Connect but not the host's tunnel
address.

Fix:

1. Check this device's internet connection. On a captive Wi-Fi network, the
   device can look online before portal sign-in completes.
2. A VPN, firewall, ad blocker, or DNS filter on this device can block
   `relay.silan.io` or `*.silan.io`. Turn it off briefly to test.
3. Try another network, or add a direct LAN / Tailscale / EasyTier route to the
   host. See [Reach one computer several ways](./remote-access.md#reach-one-computer-several-ways).

## Sign-in, account, or link problems

This device's Silan Connect sign-in is not ready yet, or Silan Connect does not
have an active link between your account and the host.

- **The host is linked to a different account.** Sign in to the same Silan Connect
  account (with email verification code, GitHub, or Google) on both this device and the host.
- **Silan Connect is off on the host.** On the host, open **Settings → Devices, remote access & account**
  and turn **Allow access from other devices** on.
- **The host was linked, but the server did not apply the link yet.** Quit and
  reopen Silan on the host.
- **This device's sign-in expired, or the host no longer accepts this device.**
  Sign out of Silan Connect and sign in again.
- **The host is waiting for you to approve this device.** Approve the code this
  device shows from a computer already connected to the host. See
  [Approve new devices](./remote-access.md#approve-new-devices).
- **Your account reached its tunnel limit.** Remove an unused computer under
  **Settings → Devices, remote access & account**, then retry on the host.

## The clock is off

Silan Connect signs requests with short-lived DPoP proofs. When the clock on
this device or the host is more than a few minutes off, proofs are rejected.
Enable automatic date and time on both devices, then retry.

## The host runs an older Silan version

Update Silan on both the host and client so their orchestration protocols match.
See [Updating Silan](./updating.md).

## Silan Connect returned an error

| Error                                                     | Fix                                                                                                                                                                            |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `environment_link_limit_exceeded` or managed tunnel limit | Remove an unused computer in **Settings → Devices, remote access & account**, then turn **Allow access from other devices** off and back on on the host.                       |
| `auth_invalid` or `invalid_bearer`                        | Sign out of Silan Connect and sign back in, then restart Silan on the host if needed.                                                                                          |
| Expired or invalid link proof                             | Enable automatic date and time on the host, update Silan, and restart it.                                                                                                      |
| HTTP 403 without a recognized error                       | If the host requires approval for new devices, approve this device's code on the host. Otherwise check proxies and firewall rules; keep any Cloudflare Ray ID for bug reports. |
| HTTP 408, 429, or 5xx                                     | Wait a moment; Silan retries temporary failures automatically.                                                                                                                 |

## Report a problem

If none of this helps, open an issue on
[GitHub](https://github.com/K1ym/Silan/issues). Include:

- The text from **Copy diagnostics** in the computer's **Details**.
- The trace ID, if one is shown.
- If the tunnel dropped earlier, the host's tunnel log, `relay-client.ndjson`
  in the logs folder (`~/.silan/userdata/logs` by default). It records when the
  tunnel connected, warned, exited, and restarted, with the tunnel token
  removed.
