import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxProvider } from "@earendil-works/pi-ai";
import {
  AsrUnconfiguredError,
  AudioMemoPort,
  AudioValidationError,
  cleanSpokenTranscript,
  extractMeetingHighlights,
} from "../packages/ports/src/audio/index.ts";
import {
  classifyIpAddress,
  ClipperFetchError,
  ClipperSsrfBlockedError,
  defaultClipperHttpTransport,
  extractReadableContent,
  WebClipperPort,
} from "../packages/ports/src/clipper/index.ts";
import {
  BudgetExceededError,
  classifyOperationAvailability,
  createModelPort,
  mapModelErrorToPlainInfo,
  probeConfiguredProviders,
} from "../packages/ports/src/model/index.ts";
import { CredentialVault, OutputRedactor } from "../packages/secrets/src/index.ts";

function makeMinimalWavBuffer(payloadBytes = 32): Buffer {
  const buf = Buffer.alloc(44 + payloadBytes, 0);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + payloadBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16_000, 24);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(payloadBytes, 40);
  return buf;
}

test("CLIPPER-1: SSRF guard blocks loopback, RFC1918, metadata, IPv6 ULA/link-local, IPv4-mapped IPv6, DNS private records & redirect SSRF", async () => {
  // 1. Direct IP classifier checks
  const blockedIps = [
    "127.0.0.1",
    "127.255.255.254",
    "0.0.0.0",
    "10.0.0.1",
    "172.16.0.1",
    "172.31.255.254",
    "192.168.1.10",
    "100.64.0.1",
    "169.254.169.254",
    "::1",
    "::",
    "fe80::1",
    "fe80::1%eth0",
    "fc00::1",
    "fd12:3456::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:169.254.169.254",
    "::ffff:10.0.0.1",
    "::ffff:192.168.0.1",
    "64:ff9b::127.0.0.1",
    "2002:7f00:0001::1",
    "2001:0000:4136:e378::1",
  ];
  for (const ip of blockedIps) {
    assert.equal(classifyIpAddress(ip).blocked, true, `Expected IP '${ip}' to be blocked`);
  }
  assert.equal(classifyIpAddress("93.184.216.34").blocked, false);
  assert.equal(classifyIpAddress("2606:2800:220:1:248:1893:25c8:1946").blocked, false);

  let transportCalls = 0;
  const clipper = new WebClipperPort({
    dnsLookup: async (host) => {
      if (host === "evil-rebind.example") {
        return [
          { address: "93.184.216.34", family: 4 },
          { address: "169.254.169.254", family: 4 },
        ];
      }
      if (host === "redirect-attacker.example") {
        return [{ address: "93.184.216.34", family: 4 }];
      }
      return [{ address: "93.184.216.34", family: 4 }];
    },
    transport: async (req) => {
      transportCalls += 1;
      if (req.url.pathname === "/to-metadata") {
        return {
          statusCode: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/iam/security-credentials/" },
          body: Buffer.alloc(0),
        };
      }
      if (req.url.pathname === "/to-ipv4-mapped") {
        return {
          statusCode: 302,
          headers: { location: "http://[::ffff:127.0.0.1]:8080/internal" },
          body: Buffer.alloc(0),
        };
      }
      if (req.url.pathname.startsWith("/hop/")) {
        const n = Number(req.url.pathname.split("/").pop());
        return {
          statusCode: 302,
          headers: { location: `https://redirect-attacker.example/hop/${n + 1}` },
          body: Buffer.alloc(0),
        };
      }
      return { statusCode: 200, headers: { "content-type": "text/html" }, body: Buffer.from("<html></html>") };
    },
  });

  try {
    // 2. Direct blocked URLs never touch transport
    const blockedUrls = [
      "file:///etc/passwd",
      "ftp://example.com/file.txt",
      "gopher://127.0.0.1:6379/_INFO",
      "https://user:pass@example.com/secret",
      "http://localhost/admin",
      "http://api.localhost/admin",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://127.0.0.1:4731/health",
      "http://2130706433/admin", // decimal 127.0.0.1
      "http://169.254.169.254/latest/meta-data/",
      "http://10.1.2.3/internal",
      "http://192.168.1.1/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:7f00:1]/",
      "https://evil-rebind.example/page",
    ];
    for (const u of blockedUrls) {
      await assert.rejects(() => clipper.clipUrl({ url: u, spaceId: "spc_1" }), ClipperSsrfBlockedError, `Must block ${u}`);
    }
    assert.equal(transportCalls, 0, "Transport must NEVER be called for directly blocked URLs");

    // 3. Redirect SSRF to AWS metadata IP blocked on hop 2
    await assert.rejects(
      () => clipper.clipUrl({ url: "https://redirect-attacker.example/to-metadata", spaceId: "spc_1" }),
      ClipperSsrfBlockedError,
    );
    assert.equal(transportCalls, 1, "Transport must only be called for hop 1, never for redirected metadata IP");

    // 4. Redirect SSRF to IPv4-mapped IPv6 loopback blocked on hop 2
    await assert.rejects(
      () => clipper.clipUrl({ url: "https://redirect-attacker.example/to-ipv4-mapped", spaceId: "spc_1" }),
      ClipperSsrfBlockedError,
    );
    assert.equal(transportCalls, 2);

    // 5. Redirect chain exceeding 3 hops rejected
    await assert.rejects(
      () => clipper.clipUrl({ url: "https://redirect-attacker.example/hop/0", spaceId: "spc_1" }),
      (err: unknown) => err instanceof ClipperFetchError && err.code === "too_many_redirects",
    );
  } finally {
    clipper.close();
  }
});

test("CLIPPER-2: Clean HTML extraction, SHA-256 per-space dedup, and <= 2MB real HTTP streaming byte ceiling", async () => {
  // Spin up a real local HTTP server and wire a test-only transport adapter that routes the pinned public test IP
  // to the local server socket, exercising defaultClipperHttpTransport's real streaming byte cap & timeout logic.
  const server = http.createServer((req, res) => {
    if (req.url === "/oversize") {
      res.writeHead(200, { "Content-Type": "text/html" });
      // Stream 2.5 MB without Content-Length to test chunked stream abort
      const chunk = Buffer.alloc(64 * 1024, "A");
      for (let i = 0; i < 40; i++) res.write(chunk);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
      <html>
        <head>
          <title>Local-First Architecture &amp; Sovereignty</title>
          <link rel="canonical" href="https://articles.example/local-first" />
          <style>body { color: red; }</style>
          <script>alert("secret_xss_script_noise")</script>
        </head>
        <body>
          <nav>Home | Pricing | Login</nav>
          <article>
            <h1>Local-First Design</h1>
            <p>Users own their data with <a href="https://articles.example/spec">open formats</a>.</p>
            <ul><li>Zero lock-in</li><li>Fast offline writes</li></ul>
          </article>
          <footer>Copyright footer noise</footer>
        </body>
      </html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  const clipper = new WebClipperPort({
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    transport: (req) =>
      defaultClipperHttpTransport({
        ...req,
        url: new URL(`http://127.0.0.1:${port}${req.url.pathname}`),
        pinnedAddress: { address: "127.0.0.1", family: 4 },
      }),
  });

  try {
    const first = await clipper.clipUrl({
      url: "https://articles.example/post?utm_source=test",
      spaceId: "spc_research",
      compartmentId: "cmp_research",
    });
    assert.equal(first.deduplicated, false);
    assert.equal(first.readOnly, true);
    assert.equal(first.title, "Local-First Architecture & Sovereignty");
    assert.equal(first.canonicalUrl, "https://articles.example/local-first");
    assert.ok(first.markdown.includes("# Local-First Design"));
    assert.ok(first.markdown.includes("[open formats](https://articles.example/spec)"));
    assert.equal(first.markdown.includes("secret_xss_script_noise"), false);
    assert.equal(first.markdown.includes("Home | Pricing"), false);
    assert.equal(first.markdown.includes("Copyright footer noise"), false);

    // Same space + same content -> SHA-256 deduplicated
    const dup = await clipper.clipUrl({
      url: "https://articles.example/post-mirror",
      spaceId: "spc_research",
    });
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.id, first.id);

    // Different space -> independent non-dedup record
    const otherSpace = await clipper.clipUrl({
      url: "https://articles.example/post",
      spaceId: "spc_other",
    });
    assert.equal(otherSpace.deduplicated, false);
    assert.notEqual(otherSpace.id, first.id);

    // Streaming response > 2MB aborted immediately
    await assert.rejects(
      () => clipper.clipUrl({ url: "https://articles.example/oversize", spaceId: "spc_research" }),
      (err: unknown) => err instanceof ClipperFetchError && err.code === "response_too_large",
    );

    // Plain markdown extraction sanity
    const plain = extractReadableContent({
      rawBody: "# Hello\nSimple text",
      contentType: "text/markdown",
      finalUrl: "https://articles.example/readme.md",
    });
    assert.equal(plain.title, "Hello");
  } finally {
    clipper.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("CLIPPER-3 (B2 & SSRF Hardening Regression): 2MB unclosed HTML extracts in linear time (<500ms); blocks https->http downgrade, hung DNS & gzip encoding", async () => {
  // 1. 2 MB of repeated unclosed <li> tags must stay strictly O(n) (never quadratic ReDoS!)
  const adversarial2Mb = `<html><head><title>Stress</title></head><body>${"<li>x".repeat(400_000)}</body></html>`;
  assert.ok(adversarial2Mb.length >= 2_000_000);
  const t0 = Date.now();
  const extracted = extractReadableContent({
    rawBody: adversarial2Mb,
    contentType: "text/html",
    finalUrl: "https://stress.example/page",
  });
  const elapsedMs = Date.now() - t0;
  assert.equal(extracted.title, "Stress");
  assert.ok(elapsedMs < 500, `Expected linear-time <500ms on 2MB unclosed HTML, took ${elapsedMs}ms`);

  // 2. HTTPS -> HTTP downgrade on redirect is blocked
  const downgradeClipper = new WebClipperPort({
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    transport: async () => ({
      statusCode: 302,
      headers: { location: "http://articles.example/insecure" },
      body: Buffer.alloc(0),
    }),
  });
  try {
    await assert.rejects(
      () => downgradeClipper.clipUrl({ url: "https://articles.example/start", spaceId: "spc_1" }),
      (err: unknown) => err instanceof ClipperSsrfBlockedError && err.code === "https_downgrade_blocked",
    );
  } finally {
    downgradeClipper.close();
  }

  // 3. Hung DNS lookup respects timeoutMs ceiling
  const slowDnsClipper = new WebClipperPort({
    dnsLookup: () => new Promise(() => {}), // hangs forever
  });
  try {
    const dnsStart = Date.now();
    await assert.rejects(
      () => slowDnsClipper.clipUrl({ url: "https://hung-dns.example/page", spaceId: "spc_1", timeoutMs: 220 }),
      (err: unknown) => err instanceof ClipperFetchError && err.code === "request_timeout",
    );
    assert.ok(Date.now() - dnsStart < 1000);
  } finally {
    slowDnsClipper.close();
  }

  // 4. Non-identity Content-Encoding rejected cleanly
  const gzipClipper = new WebClipperPort({
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    transport: async () => ({
      statusCode: 200,
      headers: { "content-type": "text/html", "content-encoding": "gzip" },
      body: Buffer.from([0x1f, 0x8b, 0x08]),
    }),
  });
  try {
    await assert.rejects(
      () => gzipClipper.clipUrl({ url: "https://gzip.example/page", spaceId: "spc_1" }),
      (err: unknown) => err instanceof ClipperFetchError && err.code === "unsupported_content_encoding",
    );
  } finally {
    gzipClipper.close();
  }
});

test("AUDIO-1: Unconfigured ASR honestly returns asr_unconfigured, validates MIME/size/header, cleans spoken fillers & extracts decisions/commitments", async () => {
  const wav = makeMinimalWavBuffer(64);
  const unconfiguredPort = new AudioMemoPort();
  assert.equal(unconfiguredPort.isConfigured(), false);

  // 1. Unconfigured port NEVER fabricates transcripts
  await assert.rejects(
    () => unconfiguredPort.transcribeAndDistill({ audio: wav, mimeType: "audio/wav" }),
    (err: unknown) => err instanceof AsrUnconfiguredError && err.code === "asr_unconfigured",
  );
  await assert.rejects(
    () =>
      unconfiguredPort.transcribeImeVoice({
        audioBase64: wav.toString("base64"),
        mimeType: "audio/wav",
        polish: true,
      }),
    (err: unknown) => err instanceof AsrUnconfiguredError && err.code === "asr_unconfigured",
  );

  // Provider returning isConfigured() === false also returns asr_unconfigured
  const disabledPort = new AudioMemoPort({
    provider: {
      name: "disabled-cloud-asr",
      isConfigured: () => false,
      transcribe: async () => ({ transcript: "must never run" }),
    },
  });
  await assert.rejects(
    () => disabledPort.transcribeAndDistill({ audio: wav, mimeType: "audio/wav" }),
    (err: unknown) => err instanceof AsrUnconfiguredError && err.code === "asr_unconfigured",
  );

  // 2. Audio validation catches unsupported MIME, empty bytes, oversize, and bogus magic header
  await assert.rejects(
    () => unconfiguredPort.transcribeAndDistill({ audio: wav, mimeType: "application/pdf" }),
    (err: unknown) => err instanceof AudioValidationError && err.code === "unsupported_mime_type",
  );
  await assert.rejects(
    () => unconfiguredPort.transcribeAndDistill({ audio: Buffer.alloc(0), mimeType: "audio/wav" }),
    (err: unknown) => err instanceof AudioValidationError && err.code === "audio_empty",
  );
  await assert.rejects(
    () => unconfiguredPort.transcribeAndDistill({ audio: Buffer.from("NOT_A_WAV_FILE_HEADER"), mimeType: "audio/wav" }),
    (err: unknown) => err instanceof AudioValidationError && err.code === "invalid_audio_header",
  );
  await assert.rejects(
    () => unconfiguredPort.transcribeAndDistill({ audio: makeMinimalWavBuffer(2048), mimeType: "audio/wav", maxBytes: 1024 }),
    (err: unknown) => err instanceof AudioValidationError && err.code === "audio_too_large",
  );

  // 3. Configured pluggable provider transcribes, cleans fillers & distills decisions/commitments
  const rawSpoken =
    "嗯，那个那个，我们最终决定采用本地 SQLite 方案，预算不超过 200 美元。然后呢，我明天发给你完整接口文档。Um, you know, we decided to freeze the kernel API, and I'll send the release checklist by Friday.";
  const configuredPort = new AudioMemoPort({
    provider: {
      name: "local-whisper-stub",
      isConfigured: () => true,
      transcribe: async () => ({
        transcript: rawSpoken,
        durationMs: 12_500,
        language: "zh",
      }),
    },
  });

  const memo = await configuredPort.transcribeAndDistill({ audio: wav, mimeType: "audio/wav", locale: "zh-CN" });
  assert.equal(memo.providerName, "local-whisper-stub");
  assert.equal(memo.durationMs, 12_500);
  assert.ok(memo.cleanedTranscript.includes("200 美元"), "Must preserve exact numeric facts");
  assert.equal(memo.cleanedTranscript.includes("那个那个"), false, "Must remove repeated stutters");
  assert.equal(/\byou know\b/i.test(memo.cleanedTranscript), false, "Must clean English spoken fillers");
  assert.ok(memo.decisions.length >= 2, `Expected >=2 decisions, got ${memo.decisions.length}`);
  assert.ok(memo.commitments.length >= 2, `Expected >=2 commitments, got ${memo.commitments.length}`);

  const cleanedDirect = cleanSpokenTranscript("呃，那个，明天 10 点开会。");
  assert.equal(cleanedDirect, "明天 10 点开会。");
  assert.ok(extractMeetingHighlights(cleanedDirect).summaryBullets.length === 1);

  const imeVoice = await configuredPort.transcribeImeVoice({
    audioBase64: wav.toString("base64"),
    mimeType: "audio/wav",
    polish: true,
  });
  assert.equal(imeVoice.transcript, rawSpoken);
  assert.equal(imeVoice.polishedText, memo.cleanedTranscript);
});

test("PROBE-DEGRADE-1: Model probe returns boolean presence & redacted source with 0 plaintext key echo; error mapping produces plain guidance with 0 stack/secret leakage", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-probe-"));
  const vault = new CredentialVault({ dataDir: tmpDir });
  const envOpenAiKey = "sk-proj-ENV_RAW_OPENAI_KEY_MUST_NEVER_LEAK_123456";
  const vaultAnthropicKey = "sk-ant-api03-VAULT_RAW_ANTHROPIC_KEY_MUST_NEVER_LEAK_654321";
  const envGoogleKey = "AIzaSyFAKEGOOGLEKEY1234567890abcdefghijk";

  try {
    vault.storeSecret({
      name: "anthropic_api_key",
      spaceId: null,
      kind: "api_key",
      value: vaultAnthropicKey,
    });
    vault.storeSecret({
      name: "openai_api_key",
      spaceId: null,
      kind: "api_key",
      value: "sk-proj-VAULT_OPENAI_KEY_MUST_NEVER_LEAK_999999",
    });

    const probe = await probeConfiguredProviders({
      env: {
        OPENAI_API_KEY: envOpenAiKey,
        GEMINI_API_KEY: envGoogleKey,
      },
      vault,
    });

    assert.equal(probe.anyConfigured, true);
    const byProvider = new Map(probe.providers.map((p) => [p.provider, p]));
    assert.equal(byProvider.get("openai")?.source, "env_and_vault");
    assert.deepEqual(byProvider.get("openai")?.envVarsPresent, ["OPENAI_API_KEY"]);
    assert.deepEqual(byProvider.get("openai")?.vaultSecretNames, ["openai_api_key"]);
    assert.equal(byProvider.get("anthropic")?.source, "vault");
    assert.equal(byProvider.get("google")?.source, "env");
    assert.equal(byProvider.get("deepseek")?.configured, false);
    assert.equal(byProvider.get("deepseek")?.source, "none");

    // Strict zero-plaintext check across entire serialized probe overview
    const probeJson = JSON.stringify(probe);
    assert.equal(probeJson.includes(envOpenAiKey), false);
    assert.equal(probeJson.includes(vaultAnthropicKey), false);
    assert.equal(probeJson.includes(envGoogleKey), false);
    assert.equal(probeJson.includes("VAULT_OPENAI_KEY_MUST_NEVER_LEAK"), false);

    // Live reachability probe failure that echoes an API key in upstream error MUST still leak 0 key bytes
    const failingFaux = fauxProvider({
      provider: "anthropic",
      models: [{ id: "user-anthropic-model" }],
    });
    const failingModels = createModels();
    failingModels.setProvider(failingFaux.provider);
    const modelPort = createModelPort({ models: failingModels });
    // Force probe error by passing a custom modelPort stub that simulates 401 containing key & stack
    const liveProbe = await probeConfiguredProviders({
      env: {},
      vault,
      checkReachability: true,
      probeModels: { anthropic: "user-anthropic-model" },
      modelPort: {
        probeModel: async () => ({
          ok: false,
          provider: "anthropic",
          modelId: "user-anthropic-model",
          contextWindow: { contextWindow: 128_000, source: "fallback", modelId: "user-anthropic-model" },
          latencyMs: 12,
          error: `HTTP 401 Unauthorized for key ${vaultAnthropicKey}\n    at Object.fetch (/app/secret.ts:99:1)`,
        }),
      },
    });
    const liveJson = JSON.stringify(liveProbe);
    assert.equal(liveJson.includes(vaultAnthropicKey), false);
    assert.equal(liveJson.includes("/app/secret.ts"), false);
    const anthropicLive = liveProbe.providers.find((p) => p.provider === "anthropic");
    assert.equal(anthropicLive?.reachable, false);
    assert.equal(anthropicLive?.errorCategory, "auth_invalid");
    assert.ok(modelPort);

    // Error mapping matrix (401, 403, 429 + Retry-After, 503, offline, budget, unknown)
    const redactor = new OutputRedactor();
    redactor.register("custom_secret", "MY_SUPER_PRIVATE_KEY_7777");

    const e401 = mapModelErrorToPlainInfo(
      Object.assign(new Error("401 Unauthorized: invalid key MY_SUPER_PRIVATE_KEY_7777\n    at secret.ts:12"), { status: 401 }),
      { provider: "openai", fallbackProviders: ["openai", "anthropic", "google"], redactor },
    );
    assert.equal(e401.category, "auth_invalid");
    assert.equal(e401.retryable, false);
    assert.equal(e401.suggestFallbackProvider, true);
    assert.deepEqual(e401.recommendedFallbackProviders, ["anthropic", "google"]);
    assert.equal(JSON.stringify(e401).includes("MY_SUPER_PRIVATE_KEY_7777"), false);
    assert.equal(JSON.stringify(e401).includes("at secret.ts"), false);

    const e403 = mapModelErrorToPlainInfo(Object.assign(new Error("Forbidden"), { status: 403 }), { provider: "openai" });
    assert.equal(e403.category, "permission_denied");
    assert.equal(e403.suggestFallbackProvider, true);

    const e429 = mapModelErrorToPlainInfo(
      Object.assign(new Error("Too Many Requests"), { status: 429, headers: { "Retry-After": "15" } }),
      { provider: "openai", fallbackProviders: ["anthropic"] },
    );
    assert.equal(e429.category, "rate_limited");
    assert.equal(e429.retryable, true);
    assert.equal(e429.retryAfterMs, 15_000);
    assert.equal(e429.suggestFallbackProvider, true);

    const e503 = mapModelErrorToPlainInfo(Object.assign(new Error("Service Unavailable"), { status: 503 }), {
      provider: "anthropic",
    });
    assert.equal(e503.category, "provider_outage");
    assert.equal(e503.retryable, true);

    const eOffline = mapModelErrorToPlainInfo(
      Object.assign(new Error("getaddrinfo ENOTFOUND api.openai.com"), { code: "ENOTFOUND" }),
      { provider: "openai", locale: "en" },
    );
    assert.equal(eOffline.category, "network_offline");
    assert.equal(eOffline.localWorkAvailable, true);
    assert.equal(eOffline.retryable, true);

    const eBudget = mapModelErrorToPlainInfo(new BudgetExceededError("daily", 25.01, 25.0), { provider: "openai" });
    assert.equal(eBudget.category, "budget_exceeded");
    assert.equal(eBudget.retryable, false);
    assert.equal(eBudget.localWorkAvailable, true);

    // Oversized err.code (> 64 chars) is clamped cleanly without throwing schema error
    const eLongCode = mapModelErrorToPlainInfo(
      Object.assign(new Error("socket failed"), { code: "E".repeat(120) }),
      { provider: "openai" },
    );
    assert.ok(eLongCode.code.length <= 64);

    // Offline vs cloud operation availability helper
    assert.equal(classifyOperationAvailability("note_edit").availableOffline, true);
    assert.equal(classifyOperationAvailability("folder_write").availableOffline, true);
    assert.equal(classifyOperationAvailability("memory_search").availableOffline, true);
    assert.equal(classifyOperationAvailability("cloud_llm_turn").availableOffline, false);
    assert.equal(classifyOperationAvailability("web_clip").canQueueForReconnect, true);
  } finally {
    vault.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
