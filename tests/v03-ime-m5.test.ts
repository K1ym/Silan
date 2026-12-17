import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { capAllows, Microkernel } from "../packages/kernel/src/index.ts";
import { MemoryProjectionStore } from "../packages/memory/src/index.ts";
import { createModelPort } from "../packages/ports/src/model/index.ts";
import {
  buildImeHealthResponse,
  createDpopProof,
  createImeStreamingSanitizer,
  createMemoryStoreImeLookup,
  derToP1363,
  encodeBase64Url,
  formatImeSseEvent,
  ImeAuthError,
  ImeDpopError,
  ImeEventInbox,
  ImePairingError,
  ImePairingService,
  ImeScopeCeilingError,
  InMemoryDpopReplayStore,
  inspectImePayloadSensitivity,
  streamImeAssist,
  verifyDpopProof,
} from "../packages/ports/src/ime/index.ts";
import { OutputRedactor, PreSendSecretScanner } from "../packages/secrets/src/index.ts";

function generateP256KeyPair() {
  return crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
}

test("IME-M5-1: RFC 9449 ES256 P-256 DPoP verifies IEEE P1363 & Android derToP1363, rejects tamper/replay/skew/htu/ath attacks", () => {
  const kp = generateP256KeyPair();
  const replay = new InMemoryDpopReplayStore();
  const nowMs = 1_760_000_000_000;
  const nowSec = Math.floor(nowMs / 1000);
  const url = "https://silan.local/api/ime/assist";
  const token = "slime_at_valid_access_token_1234567890abcdef";

  // 1. Valid direct IEEE P1363 proof with ath
  const proof1 = createDpopProof({
    privateKey: kp.privateKey,
    publicKey: kp.publicKey,
    htm: "POST",
    htu: url,
    iat: nowSec,
    jti: "jti-1",
    accessToken: token,
  });
  const verified1 = verifyDpopProof({
    dpopJwt: proof1,
    expectedMethod: "POST",
    expectedUrl: "https://silan.local:443/api/ime/assist?stream=1#ignored",
    expectedAccessToken: token,
    replayStore: replay,
    nowMs,
  });
  assert.equal(verified1.htm, "POST");
  assert.equal(verified1.htu, url);
  assert.equal(verified1.jti, "jti-1");
  assert.equal(verified1.jkt.length, 43);

  // 2. Android KeyStore DER -> IEEE P1363 conversion path passes strictly
  const proofDerConverted = createDpopProof({
    privateKey: kp.privateKey,
    publicKey: kp.publicKey,
    htm: "POST",
    htu: url,
    iat: nowSec,
    jti: "jti-android-der",
    accessToken: token,
    viaDerConversion: true,
  });
  const verifiedAndroid = verifyDpopProof({
    dpopJwt: proofDerConverted,
    expectedMethod: "POST",
    expectedUrl: url,
    expectedAccessToken: token,
    replayStore: replay,
    nowMs,
  });
  assert.equal(verifiedAndroid.jkt, verified1.jkt);

  // 3. Replaying the same jti is blocked immediately
  assert.throws(
    () =>
      verifyDpopProof({
        dpopJwt: proof1,
        expectedMethod: "POST",
        expectedUrl: url,
        expectedAccessToken: token,
        replayStore: replay,
        nowMs,
      }),
    (err: unknown) => err instanceof ImeDpopError && err.code === "dpop_jti_replayed",
  );

  // 4. Tampering payload fails signature verification AND does NOT burn jti in replay cache
  const [hB64, pB64, sB64] = proof1.split(".");
  const tamperedPayload = encodeBase64Url(
    JSON.stringify({ jti: "jti-fresh-unburned", htm: "POST", htu: url, iat: nowSec, ath: verified1.ath }),
  );
  assert.throws(
    () =>
      verifyDpopProof({
        dpopJwt: `${hB64}.${tamperedPayload}.${sB64}`,
        expectedMethod: "POST",
        expectedUrl: url,
        expectedAccessToken: token,
        replayStore: replay,
        nowMs,
      }),
    (err: unknown) => err instanceof ImeDpopError && err.code === "dpop_signature_invalid",
  );
  // Real proof with jti-fresh-unburned must STILL succeed (invalid proof didn't poison replay store)
  const unburnedProof = createDpopProof({
    privateKey: kp.privateKey,
    htm: "POST",
    htu: url,
    iat: nowSec,
    jti: "jti-fresh-unburned",
    accessToken: token,
  });
  assert.equal(
    verifyDpopProof({
      dpopJwt: unburnedProof,
      expectedMethod: "POST",
      expectedUrl: url,
      expectedAccessToken: token,
      replayStore: replay,
      nowMs,
    }).jti,
    "jti-fresh-unburned",
  );

  // 5. Raw ASN.1 DER signature (not 64-byte IEEE P1363) is rejected
  const rawDerSig = crypto.sign("sha256", Buffer.from(`${hB64}.${pB64}`, "ascii"), {
    key: kp.privateKey,
    dsaEncoding: "der",
  });
  assert.equal(derToP1363(rawDerSig).byteLength, 64);
  assert.throws(
    () =>
      verifyDpopProof({
        dpopJwt: `${hB64}.${pB64}.${encodeBase64Url(rawDerSig)}`,
        expectedMethod: "POST",
        expectedUrl: url,
        expectedAccessToken: token,
        nowMs,
      }),
    (err: unknown) => err instanceof ImeDpopError && err.code === "dpop_invalid_signature_length",
  );

  // 6. Wrong ath / missing ath rejected
  const wrongAthProof = createDpopProof({
    privateKey: kp.privateKey,
    htm: "POST",
    htu: url,
    iat: nowSec,
    jti: "jti-wrong-ath",
    accessToken: "slime_at_different_token_9999999999999999999",
  });
  assert.throws(
    () =>
      verifyDpopProof({
        dpopJwt: wrongAthProof,
        expectedMethod: "POST",
        expectedUrl: url,
        expectedAccessToken: token,
        nowMs,
      }),
    (err: unknown) => err instanceof ImeDpopError && err.code === "dpop_ath_mismatch",
  );

  // 7. htu query/fragment/traversal bypass (including mixed .%2e / %2e.) & iat skew > 60s rejected
  for (const badHtu of [
    "https://silan.local/api/ime/assist?admin=1",
    "https://silan.local/api/ime/assist#frag",
    "https://silan.local/api/ime/../ime/assist",
    "https://silan.local/api/ime/.%2e/ime/assist",
    "https://silan.local/api/ime/%2e./ime/assist",
    "https://silan.local/api/ime/health",
  ]) {
    const p = createDpopProof({
      privateKey: kp.privateKey,
      htm: "POST",
      htu: badHtu,
      iat: nowSec,
      jti: `jti-bad-htu-${crypto.randomUUID()}`,
      accessToken: token,
    });
    assert.throws(
      () =>
        verifyDpopProof({
          dpopJwt: p,
          expectedMethod: "POST",
          expectedUrl: url,
          expectedAccessToken: token,
          nowMs,
        }),
      ImeDpopError,
    );
  }

  const staleProof = createDpopProof({
    privateKey: kp.privateKey,
    htm: "POST",
    htu: url,
    iat: nowSec - 61,
    jti: "jti-stale",
    accessToken: token,
  });
  assert.throws(
    () =>
      verifyDpopProof({
        dpopJwt: staleProof,
        expectedMethod: "POST",
        expectedUrl: url,
        expectedAccessToken: token,
        nowMs,
      }),
    (err: unknown) => err instanceof ImeDpopError && err.code === "dpop_iat_out_of_window",
  );

  // 8. Off-curve P-256 JWK point rejected
  const badHeader = encodeBase64Url(
    JSON.stringify({
      alg: "ES256",
      typ: "dpop+jwt",
      jwk: {
        kty: "EC",
        crv: "P-256",
        x: encodeBase64Url(Buffer.alloc(32, 1)),
        y: encodeBase64Url(Buffer.alloc(32, 2)),
      },
    }),
  );
  assert.throws(
    () =>
      verifyDpopProof({
        dpopJwt: `${badHeader}.${pB64}.${sB64}`,
        expectedMethod: "POST",
        expectedUrl: url,
        expectedAccessToken: token,
        nowMs,
      }),
    (err: unknown) => err instanceof ImeDpopError && err.code === "dpop_invalid_jwk",
  );
});

test("IME-M5-2: Narrow QR pairing ceiling, atomic single-use consume, 30-day rolling renewal, Ring-0 CapToken & instant epoch revocation", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-ime-pair-"));
  let currentWallMs = 1_760_000_000_000;
  let currentBootMs = 100_000;
  const clock = {
    wallNowMs: () => currentWallMs,
    bootNowMs: () => currentBootMs,
    monoNowMs: () => currentBootMs,
  };
  const kernel = new Microkernel({ dir: tmpDir, clock, ballastBytes: 0 });
  const pairing = new ImePairingService({ kernel, nowMs: () => currentWallMs, bootNowMs: () => currentBootMs });

  try {
    // 1. Scope ceiling strictly rejects filesystem/shell/admin/full-memory scopes
    for (const forbidden of [["fs:write"], ["shell:exec"], ["memory:all"], ["admin"], ["ime:assist", "*"]]) {
      assert.throws(
        () => pairing.createPairingGrant({ origin: "https://silan.local", scopes: forbidden }),
        ImeScopeCeilingError,
      );
    }

    // 2. Canonical QR URL `<origin>/pair#token=<oneTimeToken>`
    const grant = pairing.createPairingGrant({
      origin: "https://silan.local",
      scopes: ["ime:assist", "ime:memory:write"],
      deviceLabel: "Pixel 9 Pro",
      ttlMs: 60_000,
    });
    assert.match(grant.pairUrl, /^https:\/\/silan\.local\/pair#token=[A-Za-z0-9._-]{16,256}$/);

    // 3. Exchange pairing token with real P-256 key
    const deviceAKp = generateP256KeyPair();
    const deviceBKp = generateP256KeyPair();
    const tokenUrl = "https://silan.local/oauth/token";

    const pairProof = createDpopProof({
      privateKey: deviceAKp.privateKey,
      htm: "POST",
      htu: tokenUrl,
      iat: Math.floor(currentWallMs / 1000),
      viaDerConversion: true,
    });
    const session = pairing.exchangePairingToken({
      pairingToken: grant.oneTimeToken,
      dpopProof: pairProof,
      method: "POST",
      url: tokenUrl,
    });
    assert.equal(session.tokenType, "DPoP");
    assert.deepEqual(session.scopes, ["ime:assist", "ime:memory:write"]);
    assert.equal(session.authorityEpoch, 1);

    // 4. Reusing single-use pairing token is blocked atomically
    const replayPairProof = createDpopProof({
      privateKey: deviceBKp.privateKey,
      htm: "POST",
      htu: tokenUrl,
      iat: Math.floor(currentWallMs / 1000),
    });
    assert.throws(
      () =>
        pairing.exchangePairingToken({
          pairingToken: grant.oneTimeToken,
          dpopProof: replayPairProof,
          method: "POST",
          url: tokenUrl,
        }),
      (err: unknown) => err instanceof ImePairingError && err.code === "pairing_token_consumed",
    );

    // 5. Authenticated API access enforces jkt binding, scope ceiling, and Ring-0 CapToken attenuation
    const healthUrl = "https://silan.local/api/ime/health";
    const healthProof = createDpopProof({
      privateKey: deviceAKp.privateKey,
      htm: "GET",
      htu: healthUrl,
      iat: Math.floor(currentWallMs / 1000),
      accessToken: session.accessToken,
    });
    const authCtx = pairing.verifyDpopAccess({
      authorizationHeader: `DPoP ${session.accessToken}`,
      dpopProof: healthProof,
      method: "GET",
      url: healthUrl,
      requiredScope: "ime:assist",
    });
    assert.equal(authCtx.deviceId, session.deviceId);
    const health = buildImeHealthResponse(authCtx, () => currentWallMs);
    assert.equal(health.ok, true);
    assert.equal(health.protocolVersion, "ime-m5");

    // Verify Ring-0 CapToken NEVER grants Commit/Shred/Export or fs targets
    assert.equal(
      capAllows(
        authCtx.capToken,
        { right: "Commit", target: "fs:/etc/hosts", purpose: "write", worldScope: "real" },
        currentBootMs,
        1,
      ),
      false,
    );
    assert.equal(
      capAllows(
        authCtx.capToken,
        { right: "Propose", target: "ime:voice:transcribe", purpose: "ime:voice:transcribe", worldScope: "real" },
        currentBootMs,
        1,
      ),
      false,
    );

    // Stolen accessToken signed by Device B's key fails with dpop_jkt_mismatch
    const stolenProof = createDpopProof({
      privateKey: deviceBKp.privateKey,
      htm: "GET",
      htu: healthUrl,
      iat: Math.floor(currentWallMs / 1000),
      accessToken: session.accessToken,
    });
    assert.throws(
      () =>
        pairing.verifyDpopAccess({
          authorizationHeader: `DPoP ${session.accessToken}`,
          dpopProof: stolenProof,
          method: "GET",
          url: healthUrl,
          requiredScope: "ime:assist",
        }),
      (err: unknown) => err instanceof ImeAuthError && err.code === "dpop_jkt_mismatch",
    );

    // Requesting ungranted scope ime:voice:transcribe fails with 403 insufficient_scope
    const voiceProof = createDpopProof({
      privateKey: deviceAKp.privateKey,
      htm: "POST",
      htu: "https://silan.local/api/ime/voice/transcribe",
      iat: Math.floor(currentWallMs / 1000),
      accessToken: session.accessToken,
    });
    assert.throws(
      () =>
        pairing.verifyDpopAccess({
          authorizationHeader: `DPoP ${session.accessToken}`,
          dpopProof: voiceProof,
          method: "POST",
          url: "https://silan.local/api/ime/voice/transcribe",
          requiredScope: "ime:voice:transcribe",
        }),
      (err: unknown) => err instanceof ImeAuthError && err.code === "insufficient_scope",
    );

    // 6. 30-day rolling renewal rotates both access & refresh tokens (even after 1h access expiry)
    currentWallMs += 2 * 60 * 60 * 1000; // +2 hours (access expired, within 30d renewal)
    currentBootMs += 2 * 60 * 60 * 1000;
    const expiredAccessProof = createDpopProof({
      privateKey: deviceAKp.privateKey,
      htm: "GET",
      htu: healthUrl,
      iat: Math.floor(currentWallMs / 1000),
      accessToken: session.accessToken,
    });
    assert.throws(
      () =>
        pairing.verifyDpopAccess({
          authorizationHeader: `DPoP ${session.accessToken}`,
          dpopProof: expiredAccessProof,
          method: "GET",
          url: healthUrl,
        }),
      (err: unknown) => err instanceof ImeAuthError && err.code === "access_token_expired",
    );

    const renewProof = createDpopProof({
      privateKey: deviceAKp.privateKey,
      htm: "POST",
      htu: tokenUrl,
      iat: Math.floor(currentWallMs / 1000),
    });
    const renewed = pairing.renewDpopSession({
      refreshToken: session.refreshToken,
      dpopProof: renewProof,
      method: "POST",
      url: tokenUrl,
    });
    assert.notEqual(renewed.accessToken, session.accessToken);
    assert.notEqual(renewed.refreshToken, session.refreshToken);
    assert.ok(renewed.renewalExpiresAtMs > session.renewalExpiresAtMs);

    // Old refresh token is immediately invalidated after rotation
    const oldRefreshProof = createDpopProof({
      privateKey: deviceAKp.privateKey,
      htm: "POST",
      htu: tokenUrl,
      iat: Math.floor(currentWallMs / 1000),
    });
    assert.throws(
      () =>
        pairing.renewDpopSession({
          refreshToken: session.refreshToken,
          dpopProof: oldRefreshProof,
          method: "POST",
          url: tokenUrl,
        }),
      (err: unknown) => err instanceof ImeAuthError && err.code === "refresh_token_invalid",
    );

    // 7. Instant revocation advances epoch and blocks BOTH access token and renewal
    const rev = pairing.revokeDeviceSession(session.deviceId);
    assert.equal(rev.revoked, true);
    assert.equal(rev.revokedEpoch, 2);

    const postRevokeAccessProof = createDpopProof({
      privateKey: deviceAKp.privateKey,
      htm: "GET",
      htu: healthUrl,
      iat: Math.floor(currentWallMs / 1000),
      accessToken: renewed.accessToken,
    });
    assert.throws(
      () =>
        pairing.verifyDpopAccess({
          authorizationHeader: `DPoP ${renewed.accessToken}`,
          dpopProof: postRevokeAccessProof,
          method: "GET",
          url: healthUrl,
        }),
      ImeAuthError,
    );

    const postRevokeRenewProof = createDpopProof({
      privateKey: deviceAKp.privateKey,
      htm: "POST",
      htu: tokenUrl,
      iat: Math.floor(currentWallMs / 1000),
    });
    assert.throws(
      () =>
        pairing.renewDpopSession({
          refreshToken: renewed.refreshToken,
          dpopProof: postRevokeRenewProof,
          method: "POST",
          url: tokenUrl,
        }),
      ImeAuthError,
    );
  } finally {
    pairing.close();
    kernel.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("IME-M5-3: SSE assist runs all 4 tasks via injected ModelPort, enforces 30ms/20ms memory timeout, AbortSignal cancel & chunk-boundary redaction", async () => {
  const pairing = new ImePairingService();
  const memoryStore = new MemoryProjectionStore();
  const redactor = new OutputRedactor();
  redactor.register("vault_prod_key", "TOPSECRET_VAULT_VALUE_98765");
  const scanner = new PreSendSecretScanner();
  scanner.setKnownSecrets([{ name: "vault_prod_key", value: "TOPSECRET_VAULT_VALUE_98765" }]);

  try {
    const grant = pairing.createPairingGrant({ origin: "https://silan.local", allowedSpaceIds: ["spc_deal"] });
    const kp = generateP256KeyPair();
    const session = pairing.exchangePairingToken({
      pairingToken: grant.oneTimeToken,
      dpopProof: createDpopProof({
        privateKey: kp.privateKey,
        htm: "POST",
        htu: "https://silan.local/oauth/token",
      }),
      method: "POST",
      url: "https://silan.local/oauth/token",
    });
    const auth = pairing.verifyDpopAccess({
      authorizationHeader: `DPoP ${session.accessToken}`,
      dpopProof: createDpopProof({
        privateKey: kp.privateKey,
        htm: "POST",
        htu: "https://silan.local/api/ime/assist",
        accessToken: session.accessToken,
      }),
      method: "POST",
      url: "https://silan.local/api/ime/assist",
      requiredScope: "ime:assist",
    });

    // Seed normal, sensitive-tagged, and suppressed memories
    memoryStore.upsertEntry({
      id: "mem_pricing",
      compartmentId: "cmp_spc1",
      scope: "space",
      spaceId: "spc_deal",
      layer: "L2",
      title: "Acme Q4 Pricing Floor",
      content: "Minimum discount floor for Acme Q4 renewal is 15%.",
      provenance: "verified",
      evidenceQuote: "Discount floor is strictly 15%",
      confidence: 0.95,
      tags: ["pricing"],
    });
    memoryStore.upsertEntry({
      id: "mem_secret_tagged",
      compartmentId: "cmp_spc1",
      scope: "space",
      spaceId: "spc_deal",
      layer: "L2",
      title: "Acme Pricing Admin Password",
      content: "Pricing portal password is hidden",
      provenance: "stated",
      evidenceQuote: "Pricing portal password",
      confidence: 0.9,
      tags: ["sensitive", "pricing"],
    });
    memoryStore.upsertEntry({
      id: "mem_suppressed",
      compartmentId: "cmp_spc1",
      scope: "space",
      spaceId: "spc_deal",
      layer: "L2",
      title: "Acme suppressed-beta pricing",
      content: "Should never surface in IME ask_silan",
      provenance: "stated",
      evidenceQuote: "suppressed-beta",
      confidence: 0.9,
    });
    memoryStore.addSuppression({
      compartmentId: "cmp_spc1",
      scope: "space",
      spaceId: "spc_deal",
      topicPattern: "suppressed-beta",
      reason: "user asked to forget",
      createdBy: "human:lev",
      blockAllProvenance: true,
    });

    // 1. Setup injected fauxProvider with zero hardcoded model IDs
    const faux = fauxProvider({
      provider: "user-configured-provider",
      models: [{ id: "user-fast-model" }],
      tokensPerSecond: 100_000,
      tokenSize: { min: 4, max: 8 },
    });
    const models = createModels();
    models.setProvider(faux.provider);
    const modelPort = createModelPort({ models, redactor });

    // Unconfigured modelRoute honestly emits model_unconfigured error
    const unconfEvents = [];
    for await (const ev of streamImeAssist({
      auth,
      request: { task: "rewrite", inputText: "please fix grammar" },
      modelPort,
      modelRoute: null,
    })) {
      unconfEvents.push(ev);
    }
    assert.equal(unconfEvents.length, 1);
    assert.equal(unconfEvents[0].event, "error");
    if (unconfEvents[0].event === "error") assert.equal(unconfEvents[0].code, "model_unconfigured");

    // 2. ask_silan retrieves non-sensitive citations and redacts split-chunk vault + API key secrets
    faux.setResponses([
      fauxAssistantMessage([
        fauxText(
          "Acme floor is 15%. Vault=TOPSECRET_VAULT_VALUE_98765 and key=sk-ant-api03-abcdefghijklmnopqrstuvwx123456.",
        ),
      ]),
    ]);
    const askEvents = [];
    for await (const ev of streamImeAssist({
      auth,
      request: { task: "ask_silan", inputText: "Acme pricing floor", spaceId: "spc_deal" },
      modelPort,
      modelRoute: { provider: "user-configured-provider", modelId: "user-fast-model" },
      memoryLookup: createMemoryStoreImeLookup(memoryStore, { scanner }),
      redactor,
      scanner,
    })) {
      askEvents.push(ev);
    }
    const doneEv = askEvents.find((e) => e.event === "done");
    assert.ok(doneEv && doneEv.event === "done");
    const serializedAsk = JSON.stringify(askEvents);
    assert.equal(serializedAsk.includes("TOPSECRET_VAULT_VALUE_98765"), false, "Vault secret must never appear in SSE");
    assert.equal(
      serializedAsk.includes("sk-ant-api03-abcdefghijklmnopqrstuvwx123456"),
      false,
      "Regex-detected API key must never appear in SSE",
    );
    assert.ok(doneEv.fullText.includes("[REDACTED:"), "Redaction marker expected in final text");
    assert.deepEqual(
      doneEv.citations.map((c) => c.memoryId),
      ["mem_pricing"],
      "Only safe non-sensitive, non-suppressed memory citation may be returned",
    );
    assert.ok(formatImeSseEvent(doneEv).startsWith("event: done\ndata: "));

    // 2b. B-2 regression: unauthorized spaceId is denied at port layer with space_not_authorized
    const unauthEvents = [];
    for await (const ev of streamImeAssist({
      auth,
      request: { task: "ask_silan", inputText: "salary floor", spaceId: "spc_unauthorized_hr" },
      modelPort,
      modelRoute: { provider: "user-configured-provider", modelId: "user-fast-model" },
      memoryLookup: createMemoryStoreImeLookup(memoryStore, { scanner, allowedSpaceIds: auth.allowedSpaceIds }),
      redactor,
      scanner,
    })) {
      unauthEvents.push(ev);
    }
    assert.equal(unauthEvents.length, 1);
    assert.equal(unauthEvents[0].event, "error");
    if (unauthEvents[0].event === "error") assert.equal(unauthEvents[0].code, "space_not_authorized");

    // 3. Hard 30ms memory timeout degrades gracefully without stalling ask_silan
    faux.setResponses([fauxAssistantMessage([fauxText("Fast answer without waiting for slow memory.")])]);
    const slowLookupStart = Date.now();
    const slowEvents = [];
    for await (const ev of streamImeAssist({
      auth,
      request: { task: "ask_silan", inputText: "slow lookup test", spaceId: "spc_deal" },
      modelPort,
      modelRoute: { provider: "user-configured-provider", modelId: "user-fast-model" },
      memoryLookup: {
        search: () =>
          new Promise((resolve) =>
            setTimeout(
              () => resolve([{ title: "Late", content: "Late", citation: { memoryId: "m_late", scope: "global", excerpt: "late" } }]),
              250,
            ),
          ),
      },
      askSilanMemoryTimeoutMs: 30,
    })) {
      slowEvents.push(ev);
    }
    const elapsedMs = Date.now() - slowLookupStart;
    assert.ok(elapsedMs < 200, `Expected bounded 30ms timeout (<200ms total), took ${elapsedMs}ms`);
    const slowDone = slowEvents.find((e) => e.event === "done");
    assert.ok(slowDone && slowDone.event === "done");
    assert.deepEqual(slowDone.citations, [], "Timed-out memory lookup must degrade cleanly to empty citations");

    // 4. All remaining tasks (rewrite, complete, voice_polish) work cleanly
    for (const task of ["rewrite", "complete", "voice_polish"] as const) {
      faux.setResponses([fauxAssistantMessage([fauxText(`Result for ${task}`)])]);
      const evs = [];
      for await (const ev of streamImeAssist({
        auth,
        request: { task, inputText: "test input", appPackage: "com.tencent.mm" },
        modelPort,
        modelRoute: { provider: "user-configured-provider", modelId: "user-fast-model" },
      })) {
        evs.push(ev);
      }
      const d = evs.find((e) => e.event === "done");
      assert.ok(d && d.event === "done" && d.fullText.includes(task));
    }

    // 5. AbortSignal cancels streaming immediately
    const slowFaux = fauxProvider({
      provider: "user-configured-provider",
      models: [{ id: "slow-model" }],
      tokensPerSecond: 10,
      tokenSize: { min: 2, max: 3 },
    });
    slowFaux.setResponses([fauxAssistantMessage([fauxText("word ".repeat(200))])]);
    const slowModels = createModels();
    slowModels.setProvider(slowFaux.provider);
    const slowPort = createModelPort({ models: slowModels });
    const ac = new AbortController();
    const cancelEvents = [];
    for await (const ev of streamImeAssist({
      auth,
      request: { task: "rewrite", inputText: "cancel me" },
      modelPort: slowPort,
      modelRoute: { provider: "user-configured-provider", modelId: "slow-model" },
      signal: ac.signal,
    })) {
      cancelEvents.push(ev);
      if (cancelEvents.length === 1) ac.abort(new Error("user_stopped"));
    }
    assert.ok(cancelEvents.some((e) => e.event === "error"));
  } finally {
    memoryStore.close();
    pairing.close();
  }
});

test("IME-M5-4: Tier-B inbox blocks sensitive/password/OTP/banking/card payloads with 0 DB writes, extracts bilingual commitments, enforces device delete isolation & compartment shred", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-ime-events-"));
  const dbPath = path.join(tmpDir, "ime.sqlite");
  const pairing = new ImePairingService({ dbPath });
  const shreddedExternal: string[] = [];
  const inbox = new ImeEventInbox({
    db: pairing.getDatabase(),
    pairingService: pairing,
    onShredCompartment: (cmpId) => {
      shreddedExternal.push(cmpId);
    },
  });

  try {
    const pairDevice = (label: string, allowedSpaceIds: string[] = []) => {
      const g = pairing.createPairingGrant({ origin: "https://silan.local", deviceLabel: label, allowedSpaceIds });
      const kp = generateP256KeyPair();
      const tok = pairing.exchangePairingToken({
        pairingToken: g.oneTimeToken,
        dpopProof: createDpopProof({ privateKey: kp.privateKey, htm: "POST", htu: "https://silan.local/oauth/token" }),
        method: "POST",
        url: "https://silan.local/oauth/token",
      });
      const auth = pairing.verifyDpopAccess({
        authorizationHeader: `DPoP ${tok.accessToken}`,
        dpopProof: createDpopProof({
          privateKey: kp.privateKey,
          htm: "POST",
          htu: "https://silan.local/api/ime/events",
          accessToken: tok.accessToken,
        }),
        method: "POST",
        url: "https://silan.local/api/ime/events",
        requiredScope: "ime:memory:write",
      });
      return { kp, tok, auth };
    };

    const devA = pairDevice("Phone A", ["spc_sales"]);
    const devB = pairDevice("Phone B");

    // 1. isSensitiveField: true rejected by Zod contract
    assert.throws(() =>
      inbox.ingestImeEvent(devA.auth, {
        clientEventId: "evt_sens_flag",
        type: "typing_capture",
        text: "hello",
        appPackage: "com.tencent.mm",
        capturedAtMs: Date.now(),
        isSensitiveField: true,
      }),
    );

    // 2. Server-side defense-in-depth blocks banking/payment/password apps, OTP, passwords, cards & API keys
    const blockedCases = [
      { appPackage: "com.eg.android.AlipayGphone", text: "转账备注", expected: "blocked_app_package" },
      { appPackage: "com.chase.sig.android", text: "wire transfer note", expected: "blocked_app_package" },
      { appPackage: "com.x8bit.bitwarden", text: "my vault entry", expected: "blocked_app_package" },
      { appPackage: "com.tencent.mm", text: "您的验证码是 492817 请勿泄露", expected: "otp_or_pin" },
      { appPackage: "com.tencent.mm", text: "验证码123456", expected: "otp_or_pin" },
      { appPackage: "com.tencent.mm", text: "验证码123456，5分钟内有效", expected: "otp_or_pin" },
      { appPackage: "com.tencent.mm", text: "Your code is 482913", expected: "otp_or_pin" },
      { appPackage: "com.slack", text: "code 482913", expected: "otp_or_pin" },
      { appPackage: "com.tencent.mm", text: "839201", expected: "otp_or_pin" },
      { appPackage: "com.tencent.mm", text: "登录密码：MySuperPass!99", expected: "password_or_seed" },
      { appPackage: "com.slack", text: "card number 4532 0151 1283 0366", expected: "payment_card" },
      { appPackage: "com.slack", text: "token ghp_1234567890abcdefghijklmnopqrstuv", expected: "secret_pattern" },
    ];
    for (let i = 0; i < blockedCases.length; i++) {
      const c = blockedCases[i];
      const check = inspectImePayloadSensitivity({ isSensitiveField: false, appPackage: c.appPackage, text: c.text });
      assert.equal(check.blocked, true);
      assert.equal(check.reasonCode, c.expected);

      const res = inbox.ingestImeEvent(devA.auth, {
        clientEventId: `blocked_${i}`,
        type: "typing_capture",
        text: c.text,
        appPackage: c.appPackage,
        capturedAtMs: Date.now(),
        isSensitiveField: false,
      });
      assert.equal(res.accepted, false);
      assert.equal(res.blocked, true);
      assert.equal(res.blockReason, c.expected);
    }
    assert.equal(inbox.listDeviceEvents(devA.auth.deviceId).length, 0, "Zero blocked payloads may ever touch SQLite");

    // 3. Normal bilingual commitment capture + clientEventId idempotency
    const zhRes = inbox.ingestImeEvent(devA.auth, {
      clientEventId: "evt_zh_1",
      type: "typing_capture",
      text: "好的，我明天发给你最新报价单，周五前确认合同。",
      appPackage: "com.tencent.mm",
      capturedAtMs: Date.now(),
      spaceId: "spc_sales",
      isSensitiveField: false,
    });
    assert.equal(zhRes.accepted, true);
    assert.equal(zhRes.deduplicated, false);
    assert.ok(zhRes.commitmentCandidate, "Chinese commitment candidate should be extracted");
    assert.equal(zhRes.commitmentCandidate.direction, "owed_by_me");
    assert.ok(zhRes.commitmentCandidate.dueHint);

    // Replay same clientEventId -> idempotent dedup
    const zhDup = inbox.ingestImeEvent(devA.auth, {
      clientEventId: "evt_zh_1",
      type: "typing_capture",
      text: "好的，我明天发给你最新报价单，周五前确认合同。",
      appPackage: "com.tencent.mm",
      capturedAtMs: Date.now(),
      spaceId: "spc_sales",
      isSensitiveField: false,
    });
    assert.equal(zhDup.deduplicated, true);
    assert.equal(zhDup.eventId, zhRes.eventId);

    const enRes = inbox.ingestImeEvent(devB.auth, {
      clientEventId: "evt_en_1",
      type: "typing_capture",
      text: "Sure, I'll send the updated launch memo by Friday.",
      appPackage: "com.slack",
      capturedAtMs: Date.now(),
      isSensitiveField: false,
    });
    assert.equal(enRes.accepted, true);
    assert.ok(enRes.commitmentCandidate);
    assert.equal(enRes.commitmentCandidate.direction, "owed_by_me");
    assert.match(enRes.commitmentCandidate.dueHint ?? "", /friday/i);

    // 4. Device-level delete isolation: Device A CANNOT delete Device B's event
    const crossDel = inbox.deleteDeviceEvent(devA.auth, { eventId: enRes.eventId });
    assert.equal(crossDel.deleted, false);
    assert.equal(inbox.listDeviceEvents(devB.auth.deviceId).length, 1);

    // Device A deletes its own event cleanly
    const ownDel = inbox.deleteDeviceEvent(devA.auth, { eventId: zhRes.eventId });
    assert.equal(ownDel.deleted, true);
    assert.equal(inbox.listDeviceEvents(devA.auth.deviceId).length, 0);

    // 5. Cross-device disconnect is denied; self-disconnect revokes + shreds compartment to 0 disk bytes
    await assert.rejects(
      () => inbox.disconnectDevice(devA.auth, { deviceId: devB.auth.deviceId, shredCompartment: true }),
      (err: unknown) => err instanceof ImeAuthError && err.code === "cross_device_disconnect_denied",
    );

    const sentinel = "UNIQUE_SHRED_MARKER_IME_948271";
    inbox.ingestImeEvent(devB.auth, {
      clientEventId: "evt_shred_marker",
      type: "typing_capture",
      text: `我明天发给你 ${sentinel}`,
      appPackage: "com.tencent.mm",
      capturedAtMs: Date.now(),
      isSensitiveField: false,
    });

    const disc = await inbox.disconnectDevice(devB.auth, {
      deviceId: devB.auth.deviceId,
      shredCompartment: true,
    });
    assert.equal(disc.disconnected, true);
    assert.equal(disc.shredded, true);
    assert.equal(disc.revokedEpoch, 2);
    assert.deepEqual(shreddedExternal, [devB.auth.compartmentId]);
    assert.equal(inbox.listDeviceEvents(devB.auth.deviceId).length, 0);

    // Verify 0 sentinel bytes remain in SQLite file or WAL after compartment shred
    const dbBytes = fs.readFileSync(dbPath);
    assert.equal(dbBytes.includes(Buffer.from(sentinel, "utf8")), false, "Shredded marker must not persist in DB bytes");
    const walPath = `${dbPath}-wal`;
    if (fs.existsSync(walPath)) {
      assert.equal(fs.readFileSync(walPath).includes(Buffer.from(sentinel, "utf8")), false);
    }

    // Revoked device token is rejected immediately
    assert.throws(
      () =>
        pairing.verifyDpopAccess({
          authorizationHeader: `DPoP ${devB.tok.accessToken}`,
          dpopProof: createDpopProof({
            privateKey: devB.kp.privateKey,
            htm: "GET",
            htu: "https://silan.local/api/ime/health",
            accessToken: devB.tok.accessToken,
          }),
          method: "GET",
          url: "https://silan.local/api/ime/health",
        }),
      ImeAuthError,
    );
  } finally {
    inbox.close();
    pairing.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("IME-M5-5 (B1 Regression): Streaming sanitizer redacts every secret kind (incl. sk_live_, PEM body & >300-char URL) across chunk sizes 1, 3, 7", () => {
  const secretCases: Array<{ name: string; secret: string; needle: string }> = [
    { name: "stripe_sk_live", secret: "sk_live_51HxYz1234567890abcdefghij", needle: "51HxYz1234567890" },
    { name: "stripe_rk_live", secret: "rk_live_99AbCd1234567890abcdefghij", needle: "99AbCd1234567890" },
    { name: "anthropic", secret: "sk-ant-api03-abcdefghijklmnopqrstuvwx123456", needle: "abcdefghijklmnopqrstuvwx" },
    { name: "openai_proj", secret: "sk-proj-1234567890abcdefghijklmnopqrstuv", needle: "1234567890abcdefghij" },
    { name: "github_classic", secret: "ghp_1234567890abcdefghijklmnopqrstuv", needle: "1234567890abcdefghij" },
    { name: "github_fine", secret: "github_pat_11ABCDEFGH0123456789_abcdefghij", needle: "11ABCDEFGH0123456789" },
    { name: "aws_key", secret: "AKIAIOSFODNN7EXAMPLE", needle: "IOSFODNN7EXAMPLE" },
    { name: "google_key", secret: "AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe", needle: "DaGmWKa4JsXZ-HjGw7" },
    { name: "slack_token", secret: "xoxb-123456789012-123456789012-abcdefGHIJKL", needle: "abcdefGHIJKL" },
    {
      name: "long_credentialed_url",
      secret: `postgresql://adminuser:${"P@ssw0rdSecretTail".repeat(14)}@db.internal.example.com:5432/prod`,
      needle: "P@ssw0rdSecretTail",
    },
    {
      name: "pem_full_block",
      secret:
        "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCSECRETBODY12345\nSECONDLINEOFSECRETKEYBODY67890==\n-----END PRIVATE KEY-----",
      needle: "SECRETBODY12345",
    },
    {
      name: "pem_unterminated",
      secret: "-----BEGIN EC PRIVATE KEY-----\nMHcCAQEEIUNTERMINATED_SECRET_BODY_99999",
      needle: "UNTERMINATED_SECRET_BODY_99999",
    },
  ];

  for (const sc of secretCases) {
    const fullText = `Prefix text before secret: ${sc.secret} trailing clean text.`;
    for (const chunkSize of [1, 3, 7]) {
      const sanitizer = createImeStreamingSanitizer();
      const deltas: string[] = [];
      for (let i = 0; i < fullText.length; i += chunkSize) {
        const out = sanitizer.push(fullText.slice(i, i + chunkSize));
        if (out) deltas.push(out);
      }
      const tail = sanitizer.flush();
      if (tail) deltas.push(tail);

      const combined = deltas.join("");
      assert.equal(
        combined.includes(sc.needle),
        false,
        `Secret '${sc.name}' leaked at chunkSize=${chunkSize}: ${combined}`,
      );
      assert.ok(combined.includes("[REDACTED:"), `Expected [REDACTED:...] marker for '${sc.name}' at chunkSize=${chunkSize}`);
      assert.ok(combined.includes("Prefix text before secret:"));
    }
  }
});

test("IME-M5-6 (B3 Regression): Routine Ring-0 global epoch bump cuts off 1h access token while preserving 30-day rolling renewal; IME revocation kills renewal", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-ime-b3-"));
  let currentWallMs = 1_760_000_000_000;
  let currentBootMs = 50_000;
  const clock = {
    wallNowMs: () => currentWallMs,
    bootNowMs: () => currentBootMs,
    monoNowMs: () => currentBootMs,
  };
  const kernel = new Microkernel({ dir: tmpDir, clock, ballastBytes: 0 });
  const pairing = new ImePairingService({ kernel, nowMs: () => currentWallMs, bootNowMs: () => currentBootMs });

  try {
    const kp = generateP256KeyPair();
    const grant = pairing.createPairingGrant({ origin: "https://silan.local" });
    const session = pairing.exchangePairingToken({
      pairingToken: grant.oneTimeToken,
      dpopProof: createDpopProof({
        privateKey: kp.privateKey,
        htm: "POST",
        htu: "https://silan.local/oauth/token",
        iat: Math.floor(currentWallMs / 1000),
      }),
      method: "POST",
      url: "https://silan.local/oauth/token",
    });

    // Routine global mandate/deliberation flip bumps Ring-0 authority_epoch (1 -> 2)
    const newGlobalEpoch = kernel.bumpAuthorityEpoch(true);
    assert.equal(newGlobalEpoch, 2);

    // 1. Existing 1h access token is immediately cut off (fail-closed)
    assert.throws(
      () =>
        pairing.verifyDpopAccess({
          authorizationHeader: `DPoP ${session.accessToken}`,
          dpopProof: createDpopProof({
            privateKey: kp.privateKey,
            htm: "GET",
            htu: "https://silan.local/api/ime/health",
            iat: Math.floor(currentWallMs / 1000),
            accessToken: session.accessToken,
          }),
          method: "GET",
          url: "https://silan.local/api/ime/health",
          requiredScope: "ime:assist",
        }),
      (err: unknown) => err instanceof ImeAuthError && err.code === "ring0_capability_denied",
    );

    // 2. 30-day rolling renewal STILL SUCCEEDS and re-mints CapToken at epoch 2 (no forced QR re-pair!)
    const renewed = pairing.renewDpopSession({
      refreshToken: session.refreshToken,
      dpopProof: createDpopProof({
        privateKey: kp.privateKey,
        htm: "POST",
        htu: "https://silan.local/oauth/token",
        iat: Math.floor(currentWallMs / 1000),
      }),
      method: "POST",
      url: "https://silan.local/oauth/token",
    });
    const verifiedAfterRenew = pairing.verifyDpopAccess({
      authorizationHeader: `DPoP ${renewed.accessToken}`,
      dpopProof: createDpopProof({
        privateKey: kp.privateKey,
        htm: "GET",
        htu: "https://silan.local/api/ime/health",
        iat: Math.floor(currentWallMs / 1000),
        accessToken: renewed.accessToken,
      }),
      method: "GET",
      url: "https://silan.local/api/ime/health",
      requiredScope: "ime:assist",
    });
    assert.equal(verifiedAfterRenew.capToken.issuedEpoch, 2);

    // 3. bumpGlobalKernelEpoch without signedByHumanPort: true is refused
    assert.throws(
      () => pairing.revokeDeviceSession(session.deviceId, { bumpGlobalKernelEpoch: true }),
      (err: unknown) => err instanceof ImeAuthError && err.code === "human_port_required",
    );

    // 4. Dedicated IME-wide revokeAllImeDevices kills BOTH access token AND 30-day renewal immediately
    const allRev = pairing.revokeAllImeDevices();
    assert.equal(allRev.revokedCount, 1);
    assert.equal(allRev.newImeEpoch, 2);
    assert.throws(
      () =>
        pairing.renewDpopSession({
          refreshToken: renewed.refreshToken,
          dpopProof: createDpopProof({
            privateKey: kp.privateKey,
            htm: "POST",
            htu: "https://silan.local/oauth/token",
            iat: Math.floor(currentWallMs / 1000),
          }),
          method: "POST",
          url: "https://silan.local/oauth/token",
        }),
      ImeAuthError,
    );

    // 5. InMemoryDpopReplayStore fails closed when capacity is full (never evicts unexpired jti)
    const boundedStore = new InMemoryDpopReplayStore(100);
    for (let i = 0; i < 100; i++) {
      assert.equal(boundedStore.claim(`k:${i}`, currentWallMs + 60_000, currentWallMs), true);
    }
    assert.throws(
      () => boundedStore.claim("k:overflow", currentWallMs + 60_000, currentWallMs),
      (err: unknown) => err instanceof ImeDpopError && err.code === "dpop_replay_cache_full",
    );
  } finally {
    pairing.close();
    kernel.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
