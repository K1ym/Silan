import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";
import { setCookie } from "hono/cookie";
import { WebSocket } from "ws";
import { runCli } from "../apps/cli/src/index.ts";
import {
  createDaemon,
  createNodeHonoHandler,
  isOriginAllowed,
  resolveCanonicalOrigin,
  stripIpv6MappedPrefix,
  type DaemonConfig,
} from "../apps/daemon/src/index.ts";
import type { ClockSource } from "../packages/kernel/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMutableClock(startMs = 1_760_000_000_000): ClockSource & { advance(ms: number): void } {
  let now = startMs;
  let mono = 1_000;
  return {
    wallNowMs: () => now,
    bootNowMs: () => mono,
    monoNowMs: () => mono,
    advance(ms: number) {
      now += ms;
      mono += ms;
    },
  };
}

function extractCookiePair(setCookies: readonly string[], name = "silan_session"): string | null {
  for (const sc of setCookies) {
    const first = sc.split(";")[0]?.trim() ?? "";
    if (first.startsWith(`${name}=`)) return first;
  }
  return null;
}

function rawHttpRequest(opts: {
  port: number;
  host?: string;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: opts.host ?? "127.0.0.1",
        port: opts.port,
        method: opts.method,
        path: opts.path,
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

function connectWsRaw(
  url: string,
  headers: Record<string, string> = {},
): Promise<{
  ws: WebSocket;
  messages: Array<Record<string, unknown>>;
  waitFor: (pred: (m: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const messages: Array<Record<string, unknown>> = [];
    const waiters: Array<{ pred: (m: Record<string, unknown>) => boolean; resolve: (m: Record<string, unknown>) => void }> = [];

    ws.on("message", (raw) => {
      const parsed = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      messages.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(parsed)) {
          const w = waiters.splice(i, 1)[0];
          w.resolve(parsed);
        }
      }
    });
    ws.once("open", () => {
      resolve({
        ws,
        messages,
        waitFor(pred, timeoutMs = 3000) {
          const existing = messages.find(pred);
          if (existing) return Promise.resolve(existing);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error("WsWaitTimeout")), timeoutMs);
            waiters.push({
              pred,
              resolve: (m) => {
                clearTimeout(timer);
                res(m);
              },
            });
          });
        },
      });
    });
    ws.once("unexpected-response", (_req, res) => {
      reject(Object.assign(new Error(`UnexpectedWsStatus:${res.statusCode}`), { statusCode: res.statusCode }));
    });
    ws.once("error", reject);
  });
}

async function expectWsRejected(url: string, headers: Record<string, string>, expectedStatus: number): Promise<void> {
  await assert.rejects(
    () => connectWsRaw(url, headers),
    (err: unknown) => (err as { statusCode?: number }).statusCode === expectedStatus,
    `Expected WS upgrade to fail with HTTP ${expectedStatus}`,
  );
}

test("V04W1-1: Browser session auth, Login CSRF, Session Fixation rotation, logout & global failed-login circuit breaker", async () => {
  const dir = makeTempDir("silan-w1-session-");
  const clock = makeMutableClock();
  const daemon = await createDaemon({ dataDir: dir, port: 0, clock });
  try {
    const token = daemon.authToken!;

    // 1. Unauthenticated GET /api/auth/session returns 200 { authenticated: false } with Cache-Control: no-store
    const probeUnauth = await fetch(`${daemon.url}/api/auth/session`);
    assert.equal(probeUnauth.status, 200);
    assert.equal(probeUnauth.headers.get("cache-control"), "no-store");
    assert.deepStrictEqual(await probeUnauth.json(), { authenticated: false });

    // 2. POST /api/auth/session rejects non-JSON Content-Type (415)
    const badCt1 = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: { "content-type": "text/plain", origin: daemon.url },
      body: JSON.stringify({ token }),
    });
    assert.equal(badCt1.status, 415);

    const badCt2 = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: daemon.url },
      body: `token=${token}`,
    });
    assert.equal(badCt2.status, 415);

    // 3. POST /api/auth/session blocks Login CSRF (mismatched Origin and Origin: "null")
    for (const badOrigin of ["https://evil.example", "null", ""]) {
      const res = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: badOrigin },
        body: JSON.stringify({ token }),
      });
      assert.equal(res.status, 403, `Expected 403 for Origin='${badOrigin}'`);
    }

    // 4. Valid login sets HttpOnly; SameSite=Strict; Path=/ cookie via hono/cookie (0 plaintext token)
    const login1 = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: daemon.url },
      body: JSON.stringify({ token }),
    });
    assert.equal(login1.status, 200);
    assert.equal(login1.headers.get("cache-control"), "no-store");
    const login1Raw = await login1.text();
    assert.equal(login1Raw.includes(token), false, "Response must never leak plaintext daemon token");
    assert.deepStrictEqual(JSON.parse(login1Raw), {
      authenticated: true,
      principal: "local-session",
      isHuman: true,
      spaceId: null,
    });
    const setCookies1 = login1.headers.getSetCookie();
    assert.equal(setCookies1.length, 1);
    assert.match(setCookies1[0], /HttpOnly/i);
    assert.match(setCookies1[0], /SameSite=Strict/i);
    assert.match(setCookies1[0], /Path=\//i);
    assert.doesNotMatch(setCookies1[0], /;\s*Secure\b/i, "Plain HTTP loopback login must not set Secure");
    const cookie1 = extractCookiePair(setCookies1)!;
    assert.ok(cookie1 && !cookie1.includes(token));

    // 5. GET /api/auth/session with valid cookie returns authenticated=true (0 plaintext token)
    const probeAuth = await fetch(`${daemon.url}/api/auth/session`, {
      headers: { cookie: cookie1 },
    });
    assert.equal(probeAuth.status, 200);
    const probeAuthText = await probeAuth.text();
    assert.equal(probeAuthText.includes(token), false);
    assert.deepStrictEqual(JSON.parse(probeAuthText), {
      authenticated: true,
      principal: "local-session",
      isHuman: true,
      spaceId: null,
    });

    // 6. Session Fixation defense: re-login rotates session ID and immediately revokes old cookie
    const login2 = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: daemon.url, cookie: cookie1 },
      body: JSON.stringify({ token }),
    });
    assert.equal(login2.status, 200);
    const cookie2 = extractCookiePair(login2.headers.getSetCookie())!;
    assert.ok(cookie2);
    assert.notEqual(cookie2, cookie1, "Re-login must issue a fresh session ID");

    const oldCookieCheck = await fetch(`${daemon.url}/api/spaces`, { headers: { cookie: cookie1 } });
    assert.equal(oldCookieCheck.status, 401, "Prior session cookie must be revoked immediately on re-login");
    const newCookieCheck = await fetch(`${daemon.url}/api/spaces`, { headers: { cookie: cookie2 } });
    assert.equal(newCookieCheck.status, 200);

    // 7. DELETE /api/auth/session blocks cross-origin & missing/null Origin when cookie present
    for (const headers of [
      { cookie: cookie2, origin: "https://evil.example" },
      { cookie: cookie2, origin: "null" },
      { cookie: cookie2 },
    ] as Array<Record<string, string>>) {
      const badLogout = await fetch(`${daemon.url}/api/auth/session`, { method: "DELETE", headers });
      assert.equal(badLogout.status, 403);
    }
    // Cookie2 must still be active after blocked cross-origin logout attempts
    assert.equal((await fetch(`${daemon.url}/api/spaces`, { headers: { cookie: cookie2 } })).status, 200);

    // 8. Same-origin DELETE /api/auth/session revokes session & clears cookie
    const logout = await fetch(`${daemon.url}/api/auth/session`, {
      method: "DELETE",
      headers: { cookie: cookie2, origin: daemon.url },
    });
    assert.equal(logout.status, 200);
    assert.equal(logout.headers.get("cache-control"), "no-store");
    assert.deepStrictEqual(await logout.json(), { authenticated: false });
    const cleared = logout.headers.getSetCookie().join(";");
    assert.match(cleared, /silan_session=;/);
    assert.match(cleared, /Max-Age=0/i);
    assert.equal((await fetch(`${daemon.url}/api/spaces`, { headers: { cookie: cookie2 } })).status, 401);

    // 9. Global failed-login circuit breaker trips after 15 failures in 60s even with rotating client headers
    for (let i = 0; i < 15; i++) {
      const failRes = await fetch(`${daemon.url}/api/auth/session`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: daemon.url,
          "x-forwarded-for": `203.0.113.${i + 1}`,
          "user-agent": `RotatingBot/${i}`,
          cookie: `fake=val_${i}`,
        },
        body: JSON.stringify({ token: `wrong-token-${i}-00000000000000` }),
      });
      assert.equal(failRes.status, 401, `Failure ${i + 1} should return 401`);
    }

    // Attempt #16 trips 429 even with yet another fake client key AND even with valid token
    const blockedRes = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: daemon.url,
        "x-forwarded-for": "198.51.100.99",
        "user-agent": "FreshClient/99",
      },
      body: JSON.stringify({ token }),
    });
    assert.equal(blockedRes.status, 429);

    // Advancing clock beyond 60s resets the circuit breaker cleanly
    clock.advance(61_000);
    const recovered = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: daemon.url },
      body: JSON.stringify({ token }),
    });
    assert.equal(recovered.status, 200);
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("V04W1-2: Cookie CSRF protection, PreferenceRecorder cookie parity & explicit Authorization header precedence", async () => {
  const dir = makeTempDir("silan-w1-csrf-");
  const daemon = await createDaemon({ dataDir: dir, port: 0 });
  try {
    const token = daemon.authToken!;
    const login = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: daemon.url },
      body: JSON.stringify({ token }),
    });
    assert.equal(login.status, 200);
    const cookie = extractCookiePair(login.headers.getSetCookie())!;

    // 1. Cookie POST /api/spaces succeeds with exact same-origin Origin
    const createOk = await fetch(`${daemon.url}/api/spaces`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: daemon.url },
      body: JSON.stringify({ name: "Bakery Finance" }),
    });
    assert.equal(createOk.status, 201);
    const createdSpace = ((await createOk.json()) as { space: { id: string } }).space;

    // 2. Cookie POST /api/spaces FAILS 403 on Origin: "null", mismatched Origin, or Sec-Fetch-Site without valid Origin
    const csrfRejectCases: Array<{ label: string; headers: Record<string, string> }> = [
      { label: "Origin: null", headers: { cookie, origin: "null" } },
      { label: "Origin: null with same-origin Referer", headers: { cookie, origin: "null", referer: `${daemon.url}/spaces` } },
      { label: "Mismatched Origin", headers: { cookie, origin: "https://evil.example" } },
      { label: "Sec-Fetch-Site: same-site alone", headers: { cookie, "sec-fetch-site": "same-site" } },
      { label: "Sec-Fetch-Site: same-origin alone", headers: { cookie, "sec-fetch-site": "same-origin" } },
      { label: "Cross-origin Referer without Origin", headers: { cookie, referer: "https://evil.example/csrf" } },
    ];
    for (const tc of csrfRejectCases) {
      const res = await fetch(`${daemon.url}/api/spaces`, {
        method: "POST",
        headers: { "content-type": "application/json", ...tc.headers },
        body: JSON.stringify({ name: `Blocked-${tc.label}` }),
      });
      assert.equal(res.status, 403, `Expected 403 CsrfOriginMismatch for case: ${tc.label}`);
    }

    // Referer fallback works ONLY when Origin is absent and Referer is exact same-origin
    const createRefererOk = await fetch(`${daemon.url}/api/spaces`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, referer: `${daemon.url}/spaces/new` },
      body: JSON.stringify({ name: "Writer Notes" }),
    });
    assert.equal(createRefererOk.status, 201);

    // 3. PreferenceRecorder Cookie parity: POST /api/spaces/:spaceId/preference-samples + /choose with Cookie ONLY
    const sampleRes = await fetch(`${daemon.url}/api/spaces/${createdSpace.id}/preference-samples`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: daemon.url },
      body: JSON.stringify({
        dimension: "density",
        promptContext: "Summarize daily pastry margin changes",
        topic: "Daily Margin",
      }),
    });
    assert.equal(sampleRes.status, 201);
    const { sampleSet } = (await sampleRes.json()) as {
      sampleSet: { id: string; samples: Array<{ id: string }> };
    };
    const chooseRes = await fetch(`${daemon.url}/api/spaces/${createdSpace.id}/preference-samples/choose`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: daemon.url },
      body: JSON.stringify({
        sampleSetId: sampleSet.id,
        chosenSampleId: sampleSet.samples[0].id,
        userRemark: "Prefer crisp bullet summary",
      }),
    });
    assert.equal(chooseRes.status, 201, "Cookie-authenticated preference choose must pass preferenceRecorder.authorizeCaller");

    // 4. Explicit Authorization: Bearer header ALWAYS takes precedence over stale/invalid cookie (and vice versa)
    const headerOverStaleCookie = await fetch(`${daemon.url}/api/spaces`, {
      headers: {
        authorization: `Bearer ${token}`,
        cookie: `silan_session=${"a".repeat(64)}`,
      },
    });
    assert.equal(headerOverStaleCookie.status, 200);

    const badHeaderDoesNotFallbackToValidCookie = await fetch(`${daemon.url}/api/spaces`, {
      headers: {
        authorization: "Bearer invalid-explicit-token-000000",
        cookie,
      },
    });
    assert.equal(badHeaderDoesNotFallbackToValidCookie.status, 401);
    // 5. Custom authenticator parity with POST /api/auth/session & Cookie auth
    const dirCustom = makeTempDir("silan-w1-custom-auth-");
    const customDaemon = await createDaemon({
      dataDir: dirCustom,
      port: 0,
      authenticator: (req) => {
        if (req.authorization === "Bearer custom-human-secret") {
          return { ok: true, principal: "alice-owner", isHuman: true };
        }
        return { ok: false };
      },
    });
    try {
      const cLogin = await fetch(`${customDaemon.url}/api/auth/session`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: customDaemon.url },
        body: JSON.stringify({ token: "custom-human-secret" }),
      });
      assert.equal(cLogin.status, 200);
      assert.deepStrictEqual(await cLogin.json(), {
        authenticated: true,
        principal: "alice-owner",
        isHuman: true,
        spaceId: null,
      });
      const cCookie = extractCookiePair(cLogin.headers.getSetCookie())!;
      const cSpaces = await fetch(`${customDaemon.url}/api/spaces`, { headers: { cookie: cCookie } });
      assert.equal(cSpaces.status, 200);
    } finally {
      await customDaemon.close();
      fs.rmSync(dirCustom, { recursive: true, force: true });
    }
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("V04W1-3: WsHub Cookie auth, single-use WS tickets, CSWSH Origin checks & non-browser Bearer parity", async () => {
  const dir = makeTempDir("silan-w1-ws-");
  const daemon = await createDaemon({ dataDir: dir, port: 0 });
  try {
    const token = daemon.authToken!;
    const login = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: daemon.url },
      body: JSON.stringify({ token }),
    });
    assert.equal(login.status, 200);
    const cookie = extractCookiePair(login.headers.getSetCookie())!;

    // 1. Browser Cookie WS with valid same-origin Origin succeeds & receives live events
    const wsCookie = await connectWsRaw(daemon.wsUrl, { cookie, origin: daemon.url });
    try {
      await wsCookie.waitFor((m) => m.type === "synced");
      const createSp = await fetch(`${daemon.url}/api/spaces`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie, origin: daemon.url },
        body: JSON.stringify({ name: "Live WS Space" }),
      });
      assert.equal(createSp.status, 201);
      const liveEv = await wsCookie.waitFor(
        (m) => m.type === "event" && (m.event as { type?: string }).type === "space.created",
      );
      assert.ok(liveEv);
    } finally {
      wsCookie.ws.close();
    }

    // 2. Cookie WS without Origin, with Origin: "null", or cross-origin Origin fails 403 (CSWSH defense)
    await expectWsRejected(daemon.wsUrl, { cookie }, 403);
    await expectWsRejected(daemon.wsUrl, { cookie, origin: "null" }, 403);
    await expectWsRejected(daemon.wsUrl, { cookie, origin: "https://evil.example" }, 403);

    // 3. Single-use WS ticket: POST /api/ws/ticket -> connect once -> immediate replay fails 401 -> bad Origin fails 403
    const ticketRes1 = await fetch(`${daemon.url}/api/ws/ticket`, {
      method: "POST",
      headers: { cookie, origin: daemon.url },
    });
    assert.equal(ticketRes1.status, 201);
    assert.equal(ticketRes1.headers.get("cache-control"), "no-store");
    const { ticket: ticket1, expiresAtMs } = (await ticketRes1.json()) as { ticket: string; expiresAtMs: number };
    assert.match(ticket1, /^ws_tkt_[0-9a-f]{64}$/);
    assert.ok(expiresAtMs > Date.now());

    const wsTicket = await connectWsRaw(`${daemon.wsUrl}?ticket=${ticket1}`, { origin: daemon.url });
    try {
      await wsTicket.waitFor((m) => m.type === "synced");
    } finally {
      wsTicket.ws.close();
    }

    // Immediate replay of same ticket fails 401
    await expectWsRejected(`${daemon.wsUrl}?ticket=${ticket1}`, { origin: daemon.url }, 401);

    // Concurrent double-upgrade race on a single ticket: strictly 1 succeeds, 1 fails 401
    const ticketResRace = await fetch(`${daemon.url}/api/ws/ticket`, {
      method: "POST",
      headers: { cookie, origin: daemon.url },
    });
    const { ticket: raceTicket } = (await ticketResRace.json()) as { ticket: string };
    const raceResults = await Promise.allSettled([
      connectWsRaw(`${daemon.wsUrl}?ticket=${raceTicket}`, { origin: daemon.url }),
      connectWsRaw(`${daemon.wsUrl}?ticket=${raceTicket}`, { origin: daemon.url }),
    ]);
    const raceWins = raceResults.filter((r) => r.status === "fulfilled");
    const raceLosses = raceResults.filter((r) => r.status === "rejected");
    assert.equal(raceWins.length, 1, "Exactly one concurrent WS upgrade may consume a single-use ticket");
    assert.equal(raceLosses.length, 1);
    assert.equal((raceLosses[0].reason as { statusCode?: number }).statusCode, 401);
    raceWins[0].value.ws.close();

    // Fresh ticket with mismatched / missing / null Origin fails 403
    const ticketRes2 = await fetch(`${daemon.url}/api/ws/ticket`, {
      method: "POST",
      headers: { cookie, origin: daemon.url },
    });
    const { ticket: ticket2 } = (await ticketRes2.json()) as { ticket: string };
    await expectWsRejected(`${daemon.wsUrl}?ticket=${ticket2}`, { origin: "https://evil.example" }, 403);
    await expectWsRejected(`${daemon.wsUrl}?ticket=${ticket2}`, { origin: "null" }, 403);
    await expectWsRejected(`${daemon.wsUrl}?ticket=${ticket2}`, {}, 403);

    // Tickets must NEVER appear in daemon_events
    const eventsRes = await fetch(`${daemon.url}/api/events?afterCursor=0&limit=500`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const eventsText = await eventsRes.text();
    assert.equal(eventsText.includes(ticket1), false, "WS ticket1 must never appear in daemon_events");
    assert.equal(eventsText.includes(ticket2), false, "WS ticket2 must never appear in daemon_events");

    // 4. Non-browser CLI/Node WS with Authorization: Bearer and NO Origin still connects cleanly
    const wsCli = await connectWsRaw(daemon.wsUrl, { authorization: `Bearer ${token}` });
    try {
      await wsCli.waitFor((m) => m.type === "synced");
    } finally {
      wsCli.ws.close();
    }

    // Header WS WITH mismatched Origin is still blocked 403
    await expectWsRejected(daemon.wsUrl, { authorization: `Bearer ${token}`, origin: "https://evil.example" }, 403);
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("V04W1-4: Multi-Set-Cookie bridge, trustedProxies + ::ffff: stripping & Anti-DNS-Rebinding Host allowlist", async () => {
  // 1. Multi-Set-Cookie preservation in createNodeHonoHandler
  const miniApp = new Hono();
  miniApp.get("/multi-cookie", (c) => {
    setCookie(c, "cookie_a", "alpha", { httpOnly: true, path: "/" });
    setCookie(c, "cookie_b", "beta", { httpOnly: true, path: "/", sameSite: "Strict" });
    return c.json({ ok: true });
  });
  const miniServer = http.createServer(createNodeHonoHandler({ app: miniApp, bindHost: "127.0.0.1" }));
  await new Promise<void>((resolve) => miniServer.listen(0, "127.0.0.1", () => resolve()));
  try {
    const miniPort = (miniServer.address() as AddressInfo).port;
    const multiRes = await fetch(`http://127.0.0.1:${miniPort}/multi-cookie`);
    assert.equal(multiRes.status, 200);
    const setCookies = multiRes.headers.getSetCookie();
    assert.equal(setCookies.length, 2, "http-bridge must preserve all Set-Cookie headers without clobbering");
    assert.ok(setCookies.some((s) => s.startsWith("cookie_a=alpha")));
    assert.ok(setCookies.some((s) => s.startsWith("cookie_b=beta")));
  } finally {
    await new Promise<void>((resolve) => miniServer.close(() => resolve()));
  }

  // 2. Unit verification of stripIpv6MappedPrefix, resolveCanonicalOrigin & isOriginAllowed
  assert.equal(stripIpv6MappedPrefix("::ffff:127.0.0.1"), "127.0.0.1");
  assert.equal(stripIpv6MappedPrefix("::FFFF:7f00:0001"), "127.0.0.1");
  assert.equal(stripIpv6MappedPrefix("::1"), "::1");

  const mappedProxyOrigin = resolveCanonicalOrigin(
    {
      headers: {
        host: "127.0.0.1:4731",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "silan.example.com",
      },
      socket: { remoteAddress: "::ffff:127.0.0.1", localPort: 4731 },
    },
    {
      bindHost: "127.0.0.1",
      localPort: 4731,
      trustedProxies: ["127.0.0.1"],
      publicOrigin: "https://silan.example.com",
    },
  );
  assert.equal(mappedProxyOrigin, "https://silan.example.com");

  // Multi-valued X-Forwarded-Proto / X-Forwarded-Host and untrusted proxies fall back safely
  assert.equal(
    resolveCanonicalOrigin(
      {
        headers: { host: "127.0.0.1:4731", "x-forwarded-proto": "https, http", "x-forwarded-host": "silan.example.com" },
        socket: { remoteAddress: "::ffff:127.0.0.1", localPort: 4731 },
      },
      { bindHost: "127.0.0.1", localPort: 4731, trustedProxies: ["127.0.0.1"], publicOrigin: "https://silan.example.com" },
    ),
    "http://127.0.0.1:4731",
  );
  assert.equal(
    resolveCanonicalOrigin(
      {
        headers: { host: "127.0.0.1:4731", "x-forwarded-proto": "https", "x-forwarded-host": "evil.com" },
        socket: { remoteAddress: "::ffff:127.0.0.1", localPort: 4731 },
      },
      { bindHost: "127.0.0.1", localPort: 4731, trustedProxies: ["127.0.0.1"], publicOrigin: "https://silan.example.com" },
    ),
    "http://127.0.0.1:4731",
  );
  assert.equal(
    resolveCanonicalOrigin(
      {
        headers: { host: "127.0.0.1:4731", "x-forwarded-proto": "https", "x-forwarded-host": "silan.example.com" },
        socket: { remoteAddress: "10.0.0.88", localPort: 4731 },
      },
      { bindHost: "127.0.0.1", localPort: 4731, trustedProxies: ["127.0.0.1"], publicOrigin: "https://silan.example.com" },
    ),
    "http://127.0.0.1:4731",
  );

  // Wildcard 0.0.0.0 anti-DNS-rebinding: rejects arbitrary Host, allows LAN IP / .ts.net / .local
  assert.equal(
    resolveCanonicalOrigin(
      { headers: { host: "evil.com:4731" }, socket: { remoteAddress: "192.168.1.9", localPort: 4731 } },
      { bindHost: "0.0.0.0", localPort: 4731 },
    ),
    "http://0.0.0.0:4731",
  );
  assert.equal(
    resolveCanonicalOrigin(
      { headers: { host: "192.168.1.50:4731" }, socket: { remoteAddress: "192.168.1.9", localPort: 4731 } },
      { bindHost: "0.0.0.0", localPort: 4731 },
    ),
    "http://192.168.1.50:4731",
  );
  assert.equal(
    resolveCanonicalOrigin(
      { headers: { host: "mybox.ts.net:4731" }, socket: { remoteAddress: "100.64.0.2", localPort: 4731 } },
      { bindHost: "0.0.0.0", localPort: 4731 },
    ),
    "http://mybox.ts.net:4731",
  );
  assert.equal(isOriginAllowed("null", "https://silan.example.com"), false);
  assert.equal(isOriginAllowed("https://silan.example.com", "https://silan.example.com"), true);

  // 3. Live daemon behind trustedProxies + publicOrigin (HTTP Secure cookie + WS Origin + DNS-Rebinding block)
  const dir = makeTempDir("silan-w1-proxy-");
  const daemon = await createDaemon({
    dataDir: dir,
    host: "127.0.0.1",
    port: 0,
    trustedProxies: ["127.0.0.1"],
    publicOrigin: "https://silan.example.com",
  });
  try {
    const token = daemon.authToken!;

    // Proxied HTTPS login sets Secure cookie and accepts Origin: https://silan.example.com
    const proxyLogin = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/auth/session",
      headers: {
        host: `127.0.0.1:${daemon.port}`,
        "content-type": "application/json",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "silan.example.com",
        origin: "https://silan.example.com",
      },
      body: JSON.stringify({ token }),
    });
    assert.equal(proxyLogin.status, 200);
    const sc = proxyLogin.headers["set-cookie"] ?? [];
    assert.equal(sc.length, 1);
    assert.match(sc[0], /;\s*Secure\b/i, "HTTPS trusted proxy login must mark cookie Secure");
    const cookie = extractCookiePair(sc)!;

    // Proxied HTTPS cookie-authenticated write succeeds with Origin: https://silan.example.com
    const proxySpace = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/spaces",
      headers: {
        host: `127.0.0.1:${daemon.port}`,
        "content-type": "application/json",
        cookie,
        "x-forwarded-proto": "https",
        "x-forwarded-host": "silan.example.com",
        origin: "https://silan.example.com",
      },
      body: JSON.stringify({ name: "Proxied Space" }),
    });
    assert.equal(proxySpace.status, 201);

    // Proxied HTTPS WS upgrade succeeds with Origin: https://silan.example.com
    const wsProxy = await connectWsRaw(daemon.wsUrl, {
      cookie,
      "x-forwarded-proto": "https",
      "x-forwarded-host": "silan.example.com",
      origin: "https://silan.example.com",
    });
    try {
      await wsProxy.waitFor((m) => m.type === "synced");
    } finally {
      wsProxy.ws.close();
    }

    // DNS-Rebinding attack: Host: evil.com:<port> + Origin: http://evil.com:<port> rejected with 403 on HTTP & WS
    const rebindLogin = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/auth/session",
      headers: {
        host: `evil.com:${daemon.port}`,
        "content-type": "application/json",
        origin: `http://evil.com:${daemon.port}`,
      },
      body: JSON.stringify({ token }),
    });
    assert.equal(rebindLogin.status, 403, "DNS rebinding Host: evil.com must be rejected on login");

    const rebindWrite = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/spaces",
      headers: {
        host: `evil.com:${daemon.port}`,
        "content-type": "application/json",
        cookie,
        origin: `http://evil.com:${daemon.port}`,
      },
      body: JSON.stringify({ name: "Evil Space" }),
    });
    assert.equal(rebindWrite.status, 403, "DNS rebinding Host: evil.com must be rejected on cookie writes");

    await expectWsRejected(
      daemon.wsUrl,
      {
        host: `evil.com:${daemon.port}`,
        cookie,
        origin: `http://evil.com:${daemon.port}`,
      },
      403,
    );

    // Live wildcard 0.0.0.0 daemon ALSO blocks DNS-Rebinding Host: evil.com
    const dirWild = makeTempDir("silan-w1-wildcard-");
    const wildDaemon = await createDaemon({
      dataDir: dirWild,
      host: "0.0.0.0",
      allowNonLoopback: true,
      authToken: "wildcard-test-token-1234567890",
      port: 0,
    });
    try {
      const wildRebind = await rawHttpRequest({
        port: wildDaemon.port,
        method: "POST",
        path: "/api/auth/session",
        headers: {
          host: `evil.com:${wildDaemon.port}`,
          "content-type": "application/json",
          origin: `http://evil.com:${wildDaemon.port}`,
        },
        body: JSON.stringify({ token: "wildcard-test-token-1234567890" }),
      });
      assert.equal(wildRebind.status, 403, "Wildcard 0.0.0.0 daemon must reject arbitrary Host: evil.com");
    } finally {
      await wildDaemon.close();
      fs.rmSync(dirWild, { recursive: true, force: true });
    }
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("V04W1-5: Single-origin --web-dist SPA hosting, asset 404, SVG CSP, traversal/symlink/dotfile defense & CLI flags", async () => {
  const rootTmp = makeTempDir("silan-w1-spa-");
  const dataDir = path.join(rootTmp, "data");
  const webDistDir = path.join(rootTmp, "web-dist");
  const outsideDir = path.join(rootTmp, "outside");
  fs.mkdirSync(path.join(webDistDir, "assets"), { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const outsideSecret = path.join(outsideDir, "secret.txt");
  fs.writeFileSync(outsideSecret, "TOP_SECRET_OUTSIDE_FILE", "utf8");
  fs.writeFileSync(path.join(webDistDir, "index.html"), "<!doctype html><html><body>Silan SPA</body></html>", "utf8");
  fs.writeFileSync(path.join(webDistDir, "assets", "app.js"), "console.log('silan');", "utf8");
  fs.writeFileSync(path.join(webDistDir, "icon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'></svg>", "utf8");
  fs.writeFileSync(path.join(webDistDir, ".env"), "SECRET_ENV=leaked", "utf8");
  fs.symlinkSync(outsideSecret, path.join(webDistDir, "escape.txt"));
  fs.symlinkSync(outsideDir, path.join(webDistDir, "dir-escape"));

  const daemon = await createDaemon({ dataDir, port: 0, webDistDir });
  try {
    const token = daemon.authToken!;

    // 1. Clean SPA routes `/` and `/spaces/demo` serve index.html with no-store & nosniff
    for (const spaPath of ["/", "/spaces/demo", "/bots", "/settings"]) {
      const res = await fetch(`${daemon.url}${spaPath}`);
      assert.equal(res.status, 200, `Expected 200 for SPA route ${spaPath}`);
      assert.match(res.headers.get("content-type") ?? "", /text\/html/i);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.match(await res.text(), /Silan SPA/);
    }

    // HEAD / succeeds with headers and empty body
    const headRes = await fetch(`${daemon.url}/`, { method: "HEAD" });
    assert.equal(headRes.status, 200);
    assert.equal(await headRes.text(), "");

    // 2. Hashed asset `/assets/app.js` serves text/javascript with immutable cache
    const jsRes = await fetch(`${daemon.url}/assets/app.js`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get("content-type") ?? "", /text\/javascript/i);
    assert.match(jsRes.headers.get("cache-control") ?? "", /immutable/i);
    assert.equal(jsRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(await jsRes.text(), "console.log('silan');");

    // 3. Missing `/assets/missing.js` and `/foo.css` strictly return 404 (NEVER 200 text/html!)
    for (const missingPath of ["/assets/missing.js", "/foo.css", "/assets/does-not-exist"]) {
      const res = await fetch(`${daemon.url}${missingPath}`);
      assert.equal(res.status, 404, `Missing static asset ${missingPath} must return 404`);
      assert.doesNotMatch(res.headers.get("content-type") ?? "", /text\/html/i);
    }

    // 4. `/icon.svg` carries strict CSP and nosniff
    const svgRes = await fetch(`${daemon.url}/icon.svg`);
    assert.equal(svgRes.status, 200);
    assert.equal(svgRes.headers.get("content-type"), "image/svg+xml");
    assert.equal(svgRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(svgRes.headers.get("content-security-policy"), "default-src 'none'; style-src 'unsafe-inline'");

    // 5. Symlink escape, dir-symlink escape, dotfile `/.env`, and `/../` traversal are ALL blocked
    for (const attackPath of ["/escape.txt", "/dir-escape/secret.txt", "/.env", "/../outside/secret.txt"]) {
      const res = await rawHttpRequest({ port: daemon.port, method: "GET", path: attackPath });
      assert.ok(
        res.status === 400 || res.status === 403 || res.status === 404,
        `Attack path ${attackPath} must be blocked (got ${res.status})`,
      );
      assert.equal(res.body.includes("TOP_SECRET_OUTSIDE_FILE"), false);
      assert.equal(res.body.includes("SECRET_ENV=leaked"), false);
    }

    // 6. `/api/nonexistent` returns JSON 404 when authenticated (and 401 unauthenticated), NEVER HTML
    const api404 = await fetch(`${daemon.url}/api/nonexistent`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(api404.status, 404);
    assert.match(api404.headers.get("content-type") ?? "", /application\/json/i);
    assert.deepStrictEqual(await api404.json(), { error: "NotFound" });

    const api401 = await fetch(`${daemon.url}/api/nonexistent`);
    assert.equal(api401.status, 401);
    assert.match(api401.headers.get("content-type") ?? "", /application\/json/i);

    // 7. CLI `silan daemon start` wires --web-dist, --public-origin, --allowed-origin, --trusted-proxy
    let capturedConfig: DaemonConfig | null = null;
    const cliRes = await runCli(
      [
        "daemon",
        "start",
        "--data-dir",
        path.join(rootTmp, "cli-data"),
        "--port",
        "0",
        "--web-dist",
        webDistDir,
        "--public-origin",
        "https://silan.example.com/",
        "--allowed-origin",
        "http://localhost:5173",
        "--trusted-proxy",
        "127.0.0.1",
        "--json",
      ],
      {
        createDaemonImpl: async (cfg) => {
          capturedConfig = cfg;
          return { ...daemon, close: async () => {} };
        },
        waitForShutdown: async () => {},
      },
    );
    assert.equal(cliRes.exitCode, 0, `CLI start failed: ${cliRes.stderr}`);
    assert.ok(capturedConfig);
    const cfg = capturedConfig as DaemonConfig;
    assert.equal(cfg.webDistDir, path.resolve(webDistDir));
    assert.equal(cfg.publicOrigin, "https://silan.example.com");
    assert.deepStrictEqual(cfg.allowedOrigins, ["http://localhost:5173"]);
    assert.deepStrictEqual(cfg.trustedProxies, ["127.0.0.1"]);
  } finally {
    await daemon.close();
    fs.rmSync(rootTmp, { recursive: true, force: true });
  }
});
