import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { IME_PAIRING_GRANT_TYPE } from "../packages/contracts/src/index.ts";
import {
  createModelPort,
  DEFAULT_OPENAI_COMPATIBLE_PROVIDER,
  normalizeOpenAiCompatibleBaseUrl,
} from "../packages/ports/src/model/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function base64Url(buf: Buffer | string): string {
  return Buffer.from(buf).toString("base64url");
}

function createEs256DpopKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pubJwk = publicKey.export({ format: "jwk" }) as { kty: "EC"; crv: "P-256"; x: string; y: string };
  const jwk = { kty: pubJwk.kty, crv: pubJwk.crv, x: pubJwk.x, y: pubJwk.y };
  const signProof = (params: { method: string; url: string; accessToken?: string; nowSec?: number }) => {
    const header = { typ: "dpop+jwt", alg: "ES256", jwk };
    const payload: Record<string, unknown> = {
      jti: `jti_${crypto.randomUUID()}`,
      htm: params.method.toUpperCase(),
      htu: params.url.split("?")[0].split("#")[0],
      iat: params.nowSec ?? Math.floor(Date.now() / 1000),
    };
    if (params.accessToken) {
      payload.ath = crypto.createHash("sha256").update(params.accessToken, "utf8").digest("base64url");
    }
    const signingInput = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(payload))}`;
    const sig = crypto.sign("sha256", Buffer.from(signingInput, "utf8"), {
      key: privateKey,
      dsaEncoding: "ieee-p1363",
    });
    return `${signingInput}.${sig.toString("base64url")}`;
  };
  return { jwk, signProof };
}

function makeMinimalPng(): Buffer {
  // Valid PNG magic header + IHDR chunk (1x1)
  const buf = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(1, 16);
  buf.writeUInt32BE(1, 20);
  return buf;
}

test("STOPLOSS-1 (NB-R4-1 & NB-R4-2 & IME range delete): Durable shred intent before revoke, unconditional WAL flush on delete retry, and DELETE ?range=24h|all isolation", async () => {
  const dataDir = makeTempDir("silan-sl1-");
  let clockMs = 1_770_000_000_000;
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock: {
      wallNowMs: () => clockMs,
      bootNowMs: () => clockMs - 1_769_999_000_000,
      monoNowMs: () => clockMs - 1_769_999_000_000,
      bootSessionId: () => "boot-sl1",
    },
  });

  try {
    const authHeaders = {
      Authorization: `Bearer ${daemon.authToken}`,
      "Content-Type": "application/json",
    };

    // Pair two independent devices A and B
    const pairDevice = async (label: string) => {
      const grantRes = await fetch(`${daemon.url}/api/auth/pairing-token`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ deviceLabel: label }),
      });
      assert.equal(grantRes.status, 201);
      const grant = (await grantRes.json()) as { pairUrl: string };
      const oneTimeToken = new URL(grant.pairUrl).hash.replace(/^#token=/, "");
      const kp = createEs256DpopKeypair();
      const tokenUrl = `${daemon.url}/oauth/token`;
      const exRes = await fetch(tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", DPoP: kp.signProof({ method: "POST", url: tokenUrl, nowSec: Math.floor(clockMs / 1000) }) },
        body: JSON.stringify({ grant_type: IME_PAIRING_GRANT_TYPE, pairing_token: oneTimeToken, device_label: label }),
      });
      assert.equal(exRes.status, 200);
      const tok = (await exRes.json()) as { accessToken: string; deviceId: string; compartmentId: string };
      return { ...tok, signProof: kp.signProof };
    };

    const devA = await pairDevice("Pixel-A");
    const devB = await pairDevice("Pixel-B");
    const eventsUrl = `${daemon.url}/api/ime/events`;

    const postEvent = async (dev: typeof devA, clientEventId: string, text: string, capturedAtMs: number) => {
      const res = await fetch(eventsUrl, {
        method: "POST",
        headers: {
          Authorization: `DPoP ${dev.accessToken}`,
          DPoP: dev.signProof({ method: "POST", url: eventsUrl, accessToken: dev.accessToken, nowSec: Math.floor(clockMs / 1000) }),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          clientEventId,
          type: "typing_capture",
          text,
          appPackage: "com.example.notes",
          capturedAtMs,
          isSensitiveField: false,
        }),
      });
      assert.equal(res.status, 201);
      return (await res.json()) as { eventId: string };
    };

    // NB-R4-2: Delete under busy WAL reader -> 503 (row deleted, canary lingers in WAL); retry -> 200 deleted:false MUST still truncate WAL to 0 bytes!
    const canaryText = "CANARY_NBR4_2_UNIQUE_99118822";
    const evRetry = await postEvent(devA, "ce_retry_1", canaryText, clockMs);

    const imeDbPath = path.join(dataDir, "ime.sqlite");
    const readerDb = new DatabaseSync(imeDbPath);
    readerDb.exec("BEGIN;");
    readerDb.prepare("SELECT COUNT(*) FROM ime_events").get();
    try {
      const del1 = await fetch(`${eventsUrl}?eventId=${encodeURIComponent(evRetry.eventId)}`, {
        method: "DELETE",
        headers: {
          Authorization: `DPoP ${devA.accessToken}`,
          DPoP: devA.signProof({ method: "DELETE", url: eventsUrl, accessToken: devA.accessToken, nowSec: Math.floor(clockMs / 1000) }),
        },
      });
      assert.equal(del1.status, 503);
    } finally {
      readerDb.exec("COMMIT;");
      readerDb.close();
    }

    // Retry delete after reader releases lock -> deleted:false, yet WAL MUST be truncated with 0 canary bytes!
    const del2 = await fetch(`${eventsUrl}?eventId=${encodeURIComponent(evRetry.eventId)}`, {
      method: "DELETE",
      headers: {
        Authorization: `DPoP ${devA.accessToken}`,
        DPoP: devA.signProof({ method: "DELETE", url: eventsUrl, accessToken: devA.accessToken, nowSec: Math.floor(clockMs / 1000) }),
      },
    });
    assert.equal(del2.status, 200);
    const del2Body = (await del2.json()) as { deleted: boolean };
    assert.equal(del2Body.deleted, false);
    for (const suffix of ["", "-wal", "-shm"]) {
      const p = `${imeDbPath}${suffix}`;
      if (fs.existsSync(p)) {
        assert.equal(fs.readFileSync(p).includes(Buffer.from(canaryText)), false, `Canary lingered in ${p}`);
      }
    }

    // DELETE /api/ime/events?range=24h|all: device-scoped & cutoff-accurate
    const oldText = "OLD_DEV_A_EVENT_48H_AGO";
    const recentText = "RECENT_DEV_A_EVENT_1H_AGO";
    const devBText = "DEV_B_ISOLATED_EVENT_KEEP";
    await postEvent(devA, "ce_old", oldText, clockMs - 48 * 3_600_000);
    await postEvent(devA, "ce_recent", recentText, clockMs - 3_600_000);
    await postEvent(devB, "ce_b_1", devBText, clockMs - 1_000);

    const del24h = await fetch(`${eventsUrl}?range=24h`, {
      method: "DELETE",
      headers: {
        Authorization: `DPoP ${devA.accessToken}`,
        DPoP: devA.signProof({ method: "DELETE", url: eventsUrl, accessToken: devA.accessToken, nowSec: Math.floor(clockMs / 1000) }),
      },
    });
    assert.equal(del24h.status, 200);
    assert.deepStrictEqual(await del24h.json(), { range: "24h", deletedCount: 1 });
    assert.equal(daemon.imeInbox.listDeviceEvents(devA.deviceId).length, 1);
    assert.equal(daemon.imeInbox.listDeviceEvents(devB.deviceId).length, 1);

    const delAll = await fetch(`${eventsUrl}?range=all`, {
      method: "DELETE",
      headers: {
        Authorization: `DPoP ${devA.accessToken}`,
        DPoP: devA.signProof({ method: "DELETE", url: eventsUrl, accessToken: devA.accessToken, nowSec: Math.floor(clockMs / 1000) }),
      },
    });
    assert.equal(delAll.status, 200);
    assert.deepStrictEqual(await delAll.json(), { range: "all", deletedCount: 1 });
    assert.equal(daemon.imeInbox.listDeviceEvents(devA.deviceId).length, 0);
    assert.equal(daemon.imeInbox.listDeviceEvents(devB.deviceId).length, 1, "Device B events must remain untouched");

    // NB-R4-1: Hold write lock on daemon.sqlite -> disconnect with shred MUST fail with 503 BEFORE revoking devB!
    const daemonDbPath = path.join(dataDir, "daemon.sqlite");
    const lockDb = new DatabaseSync(daemonDbPath);
    lockDb.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE;");
    const disconnectUrl = `${daemon.url}/api/ime/disconnect`;
    try {
      const discBlocked = await fetch(disconnectUrl, {
        method: "POST",
        headers: {
          Authorization: `DPoP ${devB.accessToken}`,
          DPoP: devB.signProof({ method: "POST", url: disconnectUrl, accessToken: devB.accessToken, nowSec: Math.floor(clockMs / 1000) }),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ deviceId: devB.deviceId, shredCompartment: true }),
      });
      assert.equal(discBlocked.status, 503);
    } finally {
      lockDb.exec("ROLLBACK;");
      lockDb.close();
    }

    // Because NB-R4-1 persisted intent BEFORE revoking, devB is STILL authenticated and can retry cleanly!
    const healthUrl = `${daemon.url}/api/ime/health`;
    const stillAlive = await fetch(healthUrl, {
      method: "GET",
      headers: {
        Authorization: `DPoP ${devB.accessToken}`,
        DPoP: devB.signProof({ method: "GET", url: healthUrl, accessToken: devB.accessToken, nowSec: Math.floor(clockMs / 1000) }),
      },
    });
    assert.equal(stillAlive.status, 200);

    const discOk = await fetch(disconnectUrl, {
      method: "POST",
      headers: {
        Authorization: `DPoP ${devB.accessToken}`,
        DPoP: devB.signProof({ method: "POST", url: disconnectUrl, accessToken: devB.accessToken, nowSec: Math.floor(clockMs / 1000) }),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ deviceId: devB.deviceId, shredCompartment: true }),
    });
    assert.equal(discOk.status, 200);
    assert.equal(daemon.imeInbox.listDeviceEvents(devB.deviceId).length, 0);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("STOPLOSS-2 (NB-R4-3): Shredding Space B NEVER deletes Space A's externally hard-linked undo preimage snapshot", async () => {
  const dataDir = makeTempDir("silan-sl2-");
  const mountA = makeTempDir("silan-sl2-mountA-");
  const mountB = makeTempDir("silan-sl2-mountB-");
  const backupCopyDir = makeTempDir("silan-sl2-hlcopy-");
  const daemon = await createDaemon({ dataDir, port: 0 });

  try {
    const authHeaders = {
      Authorization: `Bearer ${daemon.authToken}`,
      "Content-Type": "application/json",
    };

    const spA = ((await (await fetch(`${daemon.url}/api/spaces`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "Space A", mountedFolders: [mountA] }),
    })).json()) as { space: { id: string; compartmentId: string } }).space;

    const spB = ((await (await fetch(`${daemon.url}/api/spaces`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "Space B", mountedFolders: [mountB] }),
    })).json()) as { space: { id: string; compartmentId: string } }).space;

    const fileA = path.join(mountA, "notes.txt");
    fs.writeFileSync(fileA, "original-A", "utf8");
    const writeA = await fetch(`${daemon.url}/api/spaces/${spA.id}/files/write`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: fileA, content: "updated-A" }),
    });
    assert.equal(writeA.status, 200);
    const { effectId: effA } = (await writeA.json()) as { effectId: string };

    // Simulate `cp -al` hard-linking Space A's preimage snapshot into an external backup folder
    const preimageDir = path.join(dataDir, "preimages");
    const preimageFiles = fs.readdirSync(preimageDir).filter((f) => f.endsWith(".preimage.json"));
    assert.equal(preimageFiles.length, 1);
    const preA = path.join(preimageDir, preimageFiles[0]);
    const hlCopy = path.join(backupCopyDir, preimageFiles[0]);
    fs.linkSync(preA, hlCopy);

    // Shred Space B -> MUST NOT touch Space A's hard-linked preimage!
    const shredB = await fetch(`${daemon.url}/api/compartments/${encodeURIComponent(spB.compartmentId)}/shred`, {
      method: "POST",
      headers: authHeaders,
    });
    assert.equal(shredB.status, 200);
    assert.equal(fs.existsSync(preA), true, "Space A preimage MUST survive Space B shred");

    // Once the external backup link is removed, Space A undo succeeds cleanly (not 404 PreimageNotFound)!
    fs.unlinkSync(hlCopy);
    const undoA = await fetch(`${daemon.url}/api/spaces/${spA.id}/files/undo`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ effectId: effA }),
    });
    assert.equal(undoA.status, 200);
    assert.equal(fs.readFileSync(fileA, "utf8"), "original-A");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountA, { recursive: true, force: true });
    fs.rmSync(mountB, { recursive: true, force: true });
    fs.rmSync(backupCopyDir, { recursive: true, force: true });
  }
});

test("STOPLOSS-3 (F-03.01 Multimodal & F-08.06 Plain Error Mapping on /api/runtime/turn & /api/attachments/parse)", async () => {
  const dataDir = makeTempDir("silan-sl3-");
  const models = createModels();
  const faux = fauxProvider();
  faux.setResponses([
    (ctx) => {
      const userMsg = ctx.messages[ctx.messages.length - 1];
      const parts = Array.isArray(userMsg.content) ? userMsg.content : [];
      const hasImg = parts.some((p) => p.type === "image");
      const textBody = parts
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join("\n");
      return fauxAssistantMessage([
        fauxText(`RECEIVED_IMAGE=${hasImg} HAS_CSV_TABLE=${textBody.includes("| Revenue |")} HAS_PDF_TEXT=${textBody.includes("Quarterly Audit")}`),
      ]);
    },
    () => {
      const err = new Error("HTTP 429 rate limit exceeded with leaked sk-proj-SECRETVALUE1234567890abcd");
      throw Object.assign(err, { status: 429, retryAfter: "12" });
    },
  ]);
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: faux.provider.id, modelId: faux.getModel().id },
  });

  try {
    const authHeaders = {
      Authorization: `Bearer ${daemon.authToken}`,
      "Content-Type": "application/json",
    };
    const sp = ((await (await fetch(`${daemon.url}/api/spaces`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "Multimodal Space" }),
    })).json()) as { space: { id: string } }).space;

    const pngB64 = makeMinimalPng().toString("base64");
    const simplePdf = Buffer.from("%PDF-1.4\nBT (Quarterly Audit) Tj ET\n%%EOF", "latin1").toString("base64");
    const csvText = "Item,Revenue\nAlpha,1200\nBeta,800\n";

    // 1. Standalone parse route
    const parseRes = await fetch(`${daemon.url}/api/attachments/parse`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        attachments: [
          { kind: "image", mimeType: "image/png", dataBase64: pngB64, filename: "chart.png" },
          { kind: "table", text: csvText, filename: "q4.csv" },
          { kind: "pdf", dataBase64: simplePdf, filename: "audit.pdf" },
        ],
      }),
    });
    assert.equal(parseRes.status, 200);
    const parsed = (await parseRes.json()) as { imageCount: number; attachments: Array<{ kind: string }> };
    assert.equal(parsed.imageCount, 1);
    assert.equal(parsed.attachments.length, 3);

    // 2. Multimodal /api/runtime/turn forwards images & parsed table/PDF into ModelPort!
    const turnRes = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        spaceId: sp.id,
        prompt: "Check these attachments",
        attachments: [
          { kind: "image", mimeType: "image/png", dataBase64: pngB64, filename: "chart.png" },
          { kind: "table", text: csvText, filename: "q4.csv" },
          { kind: "pdf", dataBase64: simplePdf, filename: "audit.pdf" },
        ],
      }),
    });
    assert.equal(turnRes.status, 200);
    const turn = (await turnRes.json()) as { replyText: string; turnWeight: string; attachments: unknown[] };
    assert.equal(turn.turnWeight, "heavyweight");
    assert.equal(turn.attachments.length, 3);
    assert.match(turn.replyText, /RECEIVED_IMAGE=true HAS_CSV_TABLE=true HAS_PDF_TEXT=true/);

    // 3. Secret pasted inside CSV attachment is blocked with 400 SecretPasteBlocked
    const blockedCsv = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        spaceId: sp.id,
        prompt: "Summarize table",
        attachments: [{ kind: "table", text: "k,v\ntoken,sk-ant-api03-1234567890abcdefghijklmnopqr\n", filename: "bad.csv" }],
      }),
    });
    assert.equal(blockedCsv.status, 400);
    assert.equal(((await blockedCsv.json()) as { error: string }).error, "SecretPasteBlocked");

    // 4. F-08.06: /api/runtime/turn returns structured plain-language errorInfo & availability on 429 with 0 raw key leak
    const errRes = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ spaceId: sp.id, prompt: "Trigger rate limit", locale: "zh" }),
    });
    assert.equal(errRes.status, 429);
    const errBody = (await errRes.json()) as {
      degraded: boolean;
      errorInfo: { category: string; retryable: boolean; plainMessage: string };
      availability: { availableOffline: boolean };
    };
    assert.equal(errBody.degraded, true);
    assert.equal(errBody.errorInfo.category, "rate_limited");
    assert.equal(errBody.errorInfo.retryable, true);
    assert.equal(errBody.availability.availableOffline, false);
    assert.equal(JSON.stringify(errBody).includes("SECRETVALUE1234567890abcd"), false);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("STOPLOSS-4 (F-05.01 OpenAI-Compatible Gateway & Missing v0.3 CLI Commands)", async () => {
  // 1. URL normalization + credential rejection
  assert.equal(normalizeOpenAiCompatibleBaseUrl("https://api.example.com/"), "https://api.example.com/v1");
  assert.equal(normalizeOpenAiCompatibleBaseUrl("https://api.example.com/v1/"), "https://api.example.com/v1");
  assert.throws(() => normalizeOpenAiCompatibleBaseUrl("https://user:pass@api.example.com/v1"), /embedded credentials/);

  // 2. Local OpenAI-compatible SSE mock server verifying real pi-ai openAICompletionsApi dispatch
  const mockServer = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      const chunk1 = {
        id: "chatcmpl-sl4",
        object: "chat.completion.chunk",
        created: 1770000000,
        model: "custom-frontier-model",
        choices: [{ index: 0, delta: { role: "assistant", content: "COMPAT_OK" }, finish_reason: null }],
      };
      const chunk2 = {
        id: "chatcmpl-sl4",
        object: "chat.completion.chunk",
        created: 1770000000,
        model: "custom-frontier-model",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
      };
      res.write(`data: ${JSON.stringify(chunk1)}\n\ndata: ${JSON.stringify(chunk2)}\n\ndata: [DONE]\n\n`);
      res.end();
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
  const mockPort = (mockServer.address() as AddressInfo).port;

  const dataDir = makeTempDir("silan-sl4-");
  const attachFile = path.join(dataDir, "metrics.csv");
  fs.writeFileSync(attachFile, "Metric,Value\nARR,500\n", "utf8");

  const daemon = await createDaemon({ dataDir, port: 0 });
  try {
    const port = createModelPort({
      openAiCompatible: {
        baseUrl: `http://127.0.0.1:${mockPort}`,
        apiKey: "sk-local-test-key-000000",
      },
    });
    const turn = await port.completeTurn({
      provider: DEFAULT_OPENAI_COMPATIBLE_PROVIDER,
      modelId: "custom-frontier-model",
      staticSystemPrefix: "Reply concisely.",
      userText: "Ping",
      maxTokens: 32,
    });
    assert.equal(turn.text.trim(), "COMPAT_OK");
    assert.equal(turn.usage.totalTokens, 16);

    // 3. New CLI subcommands: memory consolidate/conflicts, margin, pref, chat --attach
    const cliDeps = { daemon, env: { SILAN_TOKEN: daemon.authToken! } };
    const spRes = await runCli(["space", "create", "CLI Extra Space", "--json"], cliDeps);
    assert.equal(spRes.exitCode, 0);
    const spaceId = (spRes.data as { space: { id: string } }).space.id;

    // Seed memory & test `silan memory consolidate` + `silan memory conflicts`
    await runCli(
      ["memory", "add", "--space", spaceId, "--layer", "L2", "--title", "Budget Rule", "--content", "Never exceed $500 per month on cloud spend.", "--quote", "Never exceed $500", "--json"],
      cliDeps,
    );
    const cons = await runCli(["memory", "consolidate", "--space", spaceId, "--json"], cliDeps);
    assert.equal(cons.exitCode, 0);
    const conf = await runCli(["memory", "conflicts", "--space", spaceId, "--json"], cliDeps);
    assert.equal(conf.exitCode, 0);

    // Create note & test `silan margin trigger` + `silan margin list` + `silan margin accept`
    const noteRes = await runCli(
      ["note", "create", "--space", spaceId, "--title", "Pricing Memo", "--markdown", "# Plan\n\nBudget target is 500 USD.", "--json"],
      cliDeps,
    );
    assert.equal(noteRes.exitCode, 0);
    const noteId = (noteRes.data as { note: { id: string } }).note.id;

    const mTrig = await runCli(
      ["margin", "trigger", "--space", spaceId, "--note", noteId, "--summary", "New invoice", "--text", "Budget target changed to 750 USD.", "--json"],
      cliDeps,
    );
    assert.equal(mTrig.exitCode, 0);
    const marginId = (mTrig.data as { marginNote: { id: string } }).marginNote.id;
    const mList = await runCli(["margin", "list", "--space", spaceId, "--json"], cliDeps);
    assert.equal(mList.exitCode, 0);
    const mAcc = await runCli(["margin", "accept", marginId, "--json"], cliDeps);
    assert.equal(mAcc.exitCode, 0);

    // Test `silan pref sample` + `silan pref choose`
    const pSam = await runCli(
      ["pref", "sample", "--space", spaceId, "--context", "Weekly executive update", "--dimension", "density", "--json"],
      cliDeps,
    );
    assert.equal(pSam.exitCode, 0);
    const sampleSet = (pSam.data as { sampleSet: { id: string; samples: Array<{ id: string }> } }).sampleSet;
    const pChoose = await runCli(
      ["pref", "choose", "--space", spaceId, "--set", sampleSet.id, "--sample", sampleSet.samples[0].id, "--json"],
      cliDeps,
    );
    assert.equal(pChoose.exitCode, 0);

    // Test `silan chat --attach <csv>`
    const chatAttach = await runCli(
      ["chat", "--space", spaceId, "Review attached metrics", "--attach", attachFile, "--json"],
      cliDeps,
    );
    assert.equal(chatAttach.exitCode, 0);
    assert.equal((chatAttach.data as { attachments: unknown[] }).attachments.length, 1);
  } finally {
    await daemon.close();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
