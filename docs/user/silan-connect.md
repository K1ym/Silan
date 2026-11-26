# Silan Connect

**Silan Connect** lets your own computers discover and connect to each other automatically over encrypted tunnels—without configuring ports, IP addresses, or manual pairing codes.

Signing in is completely optional. Silan works locally on your computer without an account, and you can also connect directly over LAN, Tailscale, EasyTier, or your own reverse proxy without signing in (see [Remote access & direct pairing](./remote-access.md)).

## Sign in

Silan Connect supports three sign-in methods:

- **Email verification code**
- **GitHub**
- **Google**

Sign in during first-run setup (**Connect your other computers**), from the sidebar computer switcher (**Manage devices & account…**), or under **Settings → Devices, remote access & account**.

## Connect a computer

1. Sign in to the same Silan account on each computer you want to reach.
2. Under **Settings → Devices, remote access & account**, turn on **Allow access from other devices**.
3. Silan prepares the secure connection automatically in one step—you can put setup in the background while you keep working. Once ready, the status shows **Secure connection ready**.
4. Other computers signed in to the same account appear automatically in the sidebar computer switcher with their live status (online, offline, or waiting for approval).

## Switch, approve, remove & re-add computers

- **Switch computers:** Open the computer pill in the sidebar header to switch to another online computer, manage your devices and account, or pair another computer directly.
- **Require approval for new devices:** On a host computer, expand **Advanced** under **Settings → Devices, remote access & account** and turn on **Require approval for new devices**. New devices signed in to your account will then show a short approval code that must be approved on an already connected computer.
- **Copy a pairing link:** Copy a one-time pairing link from **Settings → Devices, remote access & account** when you want to connect another browser or device directly.
- **Remove or re-add a computer:** Remove an offline or unused computer from your account under **Settings → Devices, remote access & account** to revoke access and free up its tunnel. You can re-enable access on that computer later at any time.

## Privacy & troubleshooting

Chats, notes, source code, diffs, terminal sessions, and provider API keys stay on each computer and travel directly over your computer's encrypted Cloudflare Tunnel—never through the Silan Connect relay. For details, see [Privacy & product usage data](./telemetry.md#optional-silan-connect--relay-privacy).

If a computer shows offline or fails to connect, see [Silan Connect troubleshooting](./t3-connect-troubleshooting.md).
