import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { WebSocket } from "ws";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { createDaemon, type StartupPhase } from "../apps/daemon/src/index.ts";
import type { DaemonEvent } from "../packages/contracts/src/index.ts";
import type { ClockSource } from "../packages/kernel/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import { BudgetExceededError, createModelPort } from "../packages/ports/src/model/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

function connectWs(
  wsUrl: string,
  token: string,
  afterCursor?: number,
): Promise<{ ws: WebSocket; messages: Array<Record<string, unknown>>; waitFor: (pred: (m: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>> }> {
  const target = afterCursor !== undefined ? `${wsUrl}?afterCursor=${afterCursor}` : wsUrl;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(target, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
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
    ws.once("error", reject);
  });
}

test("DAEMON-1: Enforces exact startup sequence, loopback/auth guard, body cap, and fail-closed on corrupt V-chain", async () => {
  const dir = makeTempDir("silan-daemon-boot-");
  try {
    // Refuses non-loopback bind without allowNonLoopback: true
    await assert.rejects(
      () => createDaemon({ dataDir: dir, host: "0.0.0.0", port: 0 }),
      /NonLoopbackBindRefused/,
    );

    const observedPhases: StartupPhase[] = [];
    const daemon = await createDaemon({
      dataDir: dir,
      port: 0,
      maxBodyBytes: 256,
      onStartupPhase: (p) => observedPhases.push(p),
    });

    assert.deepStrictEqual(observedPhases, [
      "open_kernel",
      "unlock_kek",
      "validate_chain",
      "reconcile_file_effects",
      "bind_transport",
    ]);
    assert.equal(daemon.host, "127.0.0.1");
    assert.ok(daemon.authToken && daemon.authToken.length >= 32);

    // /health returns minimal liveness without leaking secrets
    const healthRes = await fetch(`${daemon.url}/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(health.ok, true);
    assert.equal(health.chainValid, true);

    // /api/* and /ws reject unauthenticated requests (401)
    const unauth = await apiJson(daemon.url, "", "GET", "/api/spaces");
    assert.equal(unauth.status, 401);
    const wrongTok = await apiJson(daemon.url, "wrong-token-0000000000", "GET", "/api/spaces");
    assert.equal(wrongTok.status, 401);

    await assert.rejects(() => connectWs(daemon.wsUrl, "wrong-token-0000000000"));

    // Oversized body rejected with 413
    const huge = await apiJson(daemon.url, daemon.authToken!, "POST", "/api/spaces", {
      name: "A".repeat(400),
    });
    assert.equal(huge.status, 413);

    // Append one valid Ring-0 record, close daemon, corrupt chain_hash, then restart -> MUST fail closed before bind!
    const recRes = await apiJson(daemon.url, daemon.authToken!, "POST", "/api/compartments/cmp_test/records", {
      id: "rec_chain_1",
      plaintext: "Integrity check record",
    });
    assert.equal(recRes.status, 201);
    await daemon.close();

    const db = new DatabaseSync(path.join(dir, "kernel.sqlite"));
    db.prepare(`UPDATE records SET chain_hash = 'deadbeef' WHERE id = 'rec_chain_1'`).run();
    db.close();

    const tamperedPhases: StartupPhase[] = [];
    await assert.rejects(
      () => createDaemon({ dataDir: dir, port: 0, onStartupPhase: (p) => tamperedPhases.push(p) }),
      /ChainValidationFailed/,
    );
    assert.deepStrictEqual(tamperedPhases, ["open_kernel", "unlock_kek", "validate_chain"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("DAEMON-2: Restart reconciles in-flight file effects, preserves persistent KEK decryption, and supports compartment crypto-shred", async () => {
  const dir = makeTempDir("silan-daemon-reconcile-");
  const workDir = makeTempDir("silan-workdir-");
  try {
    const targetFile = path.join(workDir, "draft.md");
    fs.writeFileSync(targetFile, "original-v1\n");

    // Pre-stage an in-flight Ring-0 file effect + orphan temp file before daemon starts
    const preKernel = new Microkernel({ dir });
    preKernel.registerPort({
      id: "fs-writer",
      kind: "deterministic",
      trusted: true,
      externalEgress: false,
      physicalCeiling: "reversible",
      allowedProvenance: ["stated", "verified"],
    });
    const prep = preKernel.prepareFileEffect({
      effectId: "eff_inflight_1",
      portId: "fs-writer",
      declaredClass: "reversible",
      targetPath: targetFile,
      newContent: Buffer.from("updated-v2\n"),
      mutexTuple: `file:${targetFile}`,
      cap: {
        id: "cap_1",
        issuer: "human",
        subject: "daemon",
        compartment: "cmp_work",
        allowedActions: [{ right: "Commit", target: targetFile, purpose: "file_write", worldScope: "real" }],
        issuedEpoch: preKernel.getAuthorityEpoch(),
        execExpiresBootMs: preKernel.clock.bootNowMs() + 60_000,
        kekExpiresBootMs: preKernel.clock.bootNowMs() + 60_000,
        worldScope: "real",
        maxDisclosureBits: 0,
      },
    });
    fs.writeFileSync(prep.tmpPath, "updated-v2\n");
    assert.equal(fs.existsSync(prep.tmpPath), true);
    preKernel.close();

    // Boot daemon #1 -> must reconcile eff_inflight_1 and remove orphan temp file
    const d1 = await createDaemon({ dataDir: dir, port: 0 });
    assert.equal(d1.startupReport.reconciledEffects.length, 1);
    assert.equal(d1.startupReport.reconciledEffects[0].effectId, "eff_inflight_1");
    assert.equal(d1.startupReport.reconciledEffects[0].state, "Reconciled");
    assert.equal(fs.existsSync(prep.tmpPath), false, "Orphan temp file must be cleaned on startup reconciliation");

    // Create space & append encrypted record inside its compartment
    const token = d1.authToken!;
    const createSpace = await apiJson(d1.url, token, "POST", "/api/spaces", {
      id: "spc_alpha",
      name: "Alpha Space",
      mountedFolders: [workDir],
    });
    assert.equal(createSpace.status, 201);
    const compartmentId = (createSpace.json.space as { compartmentId: string }).compartmentId;

    const secretMarker = "UNIQUE_CRYPTO_SHRED_MARKER_429183";
    const ftsMarker = "VISIBLE_FTS_SHRED_MARKER_883712";
    const appendRes = await apiJson(d1.url, token, "POST", `/api/compartments/${compartmentId}/records`, {
      id: "rec_secret_1",
      plaintext: secretMarker,
      sensitive: true,
    });
    assert.equal(appendRes.status, 201);
    const appendFts = await apiJson(d1.url, token, "POST", `/api/compartments/${compartmentId}/records`, {
      id: "rec_fts_1",
      plaintext: ftsMarker,
      sensitive: false,
      indexInFts: true,
    });
    assert.equal(appendFts.status, 201);

    const kekBufBeforeClose = d1.kernel.getActiveKekBuffer(compartmentId);
    await d1.close();
    assert.ok(
      kekBufBeforeClose.every((b) => b === 0),
      "Daemon shutdown must physically zero Ring-0 KEK buffer",
    );

    // Non-vacuous control: verify FTS marker IS present on disk before shred!
    const preShredBytes = Buffer.concat(
      ["kernel.sqlite", "kernel.sqlite-wal"]
        .map((f) => path.join(dir, f))
        .filter((p) => fs.existsSync(p))
        .map((p) => fs.readFileSync(p)),
    );
    assert.equal(preShredBytes.includes(Buffer.from(ftsMarker)), true, "Control: FTS marker must exist before shred");

    // Boot daemon #2 on SAME dataDir -> persistent KEK unlocks & decrypts old record automatically!
    const d2 = await createDaemon({ dataDir: dir, port: 0 });
    const readRes = await apiJson(d2.url, d2.authToken!, "GET", `/api/compartments/${compartmentId}/records/rec_secret_1`);
    assert.equal(readRes.status, 200);
    assert.equal(readRes.json.plaintext, secretMarker);

    // Shred compartment -> both records become unreadable (410) and KEK is destroyed
    const shredRes = await apiJson(d2.url, d2.authToken!, "POST", `/api/compartments/${compartmentId}/shred`);
    assert.equal(shredRes.status, 200);
    const shreddedIds = (shredRes.json.shreddedRecordIds as string[]).sort();
    assert.deepStrictEqual(shreddedIds, ["rec_fts_1", "rec_secret_1"]);
    assert.equal(shredRes.json.kekDestroyed, true);

    const afterShred = await apiJson(d2.url, d2.authToken!, "GET", `/api/compartments/${compartmentId}/records/rec_secret_1`);
    assert.equal(afterShred.status, 410);
    await d2.close();

    // Verify 0 marker bytes (both secret and FTS) remain in kernel.sqlite / WAL after shred!
    for (const f of ["kernel.sqlite", "kernel.sqlite-wal"]) {
      const p = path.join(dir, f);
      if (fs.existsSync(p)) {
        const bytes = fs.readFileSync(p);
        assert.equal(bytes.includes(Buffer.from(secretMarker)), false);
        assert.equal(bytes.includes(Buffer.from(ftsMarker)), false);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("DAEMON-3: Mandate & Deliberation flips advance Ring-0 authority_epoch and revoke stale undispatched approvals", async () => {
  const dir = makeTempDir("silan-daemon-flip-");
  try {
    const daemon = await createDaemon({ dataDir: dir, port: 0 });
    const token = daemon.authToken!;

    await apiJson(daemon.url, token, "POST", "/api/spaces", { id: "spc_fin", name: "Finance" });
    const mRes = await apiJson(daemon.url, token, "POST", "/api/mandates", {
      id: "mnd_budget",
      spaceId: "spc_fin",
      title: "Vendor payment",
      statement: "Approve $500 payment to Vendor A",
    });
    assert.equal(mRes.status, 201);
    const epoch1 = daemon.kernel.getAuthorityEpoch();
    assert.equal(epoch1, 1);

    // Prepare & authorize an irreversible external effect at epoch 1
    daemon.kernel.registerPort({
      id: "egress-pay",
      kind: "deterministic",
      trusted: true,
      externalEgress: true,
      physicalCeiling: "irreversible",
      allowedProvenance: ["stated"],
    });
    const prep = daemon.kernel.prepareExternalEffect({
      effectId: "eff_pay_1",
      portId: "egress-pay",
      declaredClass: "irreversible",
      mutexTuple: "pay:vendorA:1",
      sinkId: "vendor-api",
      idempotent: false,
      probeMode: "monotonic_cursor",
      preWatermark: "tx_0",
      payload: { amount: 500 },
      cost: { money: 5 },
      cap: {
        id: "cap_pay",
        issuer: "human",
        subject: "daemon",
        compartment: "cmp_spc_fin",
        allowedActions: [{ right: "Export", target: "vendor-api", purpose: "external_effect", worldScope: "real" }],
        issuedEpoch: epoch1,
        execExpiresBootMs: daemon.kernel.clock.bootNowMs() + 60_000,
        kekExpiresBootMs: daemon.kernel.clock.bootNowMs() + 60_000,
        worldScope: "real",
        maxDisclosureBits: 0,
      },
    });
    assert.equal(prep.state, "Prepared");

    // Authorize via Daemon API
    const authRes = await apiJson(daemon.url, token, "POST", "/api/effects/eff_pay_1/authorize");
    assert.equal(authRes.status, 200);
    assert.equal((authRes.json.effect as { state: string }).state, "Authorized");

    // Flip Mandate -> MUST advance Ring-0 authority_epoch!
    const flipRes = await apiJson(daemon.url, token, "POST", "/api/mandates/mnd_budget/flip", {
      reason: "Vendor A invoice had billing error",
    });
    assert.equal(flipRes.status, 200);
    assert.equal(flipRes.json.previousEpoch, 1);
    assert.equal(flipRes.json.authorityEpoch, 2);
    assert.equal(daemon.kernel.getAuthorityEpoch(), 2);

    // Stale undispatched approval MUST fail closed with RevokedPreDispatch and 0 sink calls!
    let sinkCalls = 0;
    const dispatchRes = await daemon.kernel.dispatchExternalEffect("eff_pay_1", async () => {
      sinkCalls += 1;
      return { ok: true };
    });
    assert.equal(sinkCalls, 0);
    assert.equal(dispatchRes.state, "Reconciled");
    assert.equal(dispatchRes.outcomeDetail, "RevokedPreDispatch");

    // Deliberation flip triggers flipCondition, flips linked mandate, and advances epoch again -> 3
    await apiJson(daemon.url, token, "POST", "/api/mandates", {
      id: "mnd_2",
      spaceId: "spc_fin",
      title: "Cloud region",
      statement: "Use EU region",
    });
    const dlbRes = await apiJson(daemon.url, token, "POST", "/api/deliberations", {
      id: "dlb_region",
      spaceId: "spc_fin",
      mandateId: "mnd_2",
      question: "Which region?",
      chosenOption: "EU",
      rationale: "Lower latency for local team",
      flipConditions: [{ id: "fc_lat", condition: "Latency exceeds 150ms" }],
    });
    assert.equal(dlbRes.status, 201);

    const dlbFlip = await apiJson(daemon.url, token, "POST", "/api/deliberations/dlb_region/flip", {
      flipConditionId: "fc_lat",
      triggerEvidence: "Measured p95 latency 220ms",
      flipLinkedMandate: true,
    });
    assert.equal(dlbFlip.status, 200);
    assert.equal(dlbFlip.json.authorityEpoch, 3);
    assert.equal((dlbFlip.json.flippedMandate as { status: string }).status, "flipped");

    // Cancel API works on newly prepared effect
    daemon.kernel.prepareExternalEffect({
      effectId: "eff_cancel_1",
      portId: "egress-pay",
      declaredClass: "irreversible",
      mutexTuple: "pay:vendorB:2",
      sinkId: "vendor-api",
      idempotent: false,
      probeMode: "monotonic_cursor",
      preWatermark: "tx_0",
      payload: { amount: 100 },
      cost: { money: 1 },
      cap: {
        id: "cap_pay_2",
        issuer: "human",
        subject: "daemon",
        compartment: "cmp_spc_fin",
        allowedActions: [{ right: "Export", target: "vendor-api", purpose: "external_effect", worldScope: "real" }],
        issuedEpoch: 3,
        execExpiresBootMs: daemon.kernel.clock.bootNowMs() + 60_000,
        kekExpiresBootMs: daemon.kernel.clock.bootNowMs() + 60_000,
        worldScope: "real",
        maxDisclosureBits: 0,
      },
    });
    const cancelRes = await apiJson(daemon.url, token, "POST", "/api/effects/eff_cancel_1/cancel");
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.released, true);

    await daemon.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("DAEMON-4: Secrets zero-plaintext API, spend caps, and lossless WS afterCursor catch-up across disconnect", async () => {
  const dir = makeTempDir("silan-daemon-ws-");
  try {
    const daemon = await createDaemon({
      dataDir: dir,
      port: 0,
      spendBudget: { dailyLimitUsd: 1.0, perTaskLimitUsd: 0.6 },
    });
    const token = daemon.authToken!;

    // Connect WS client 1 at cursor 0
    const ws1 = await connectWs(daemon.wsUrl, token, 0);
    const synced1 = await ws1.waitFor((m) => m.type === "synced");
    const initialCursor = Number(synced1.cursor);
    assert.ok(initialCursor >= 1);

    // Create two spaces and observe live WS events
    await apiJson(daemon.url, token, "POST", "/api/spaces", { id: "spc_1", name: "Space One" });
    await apiJson(daemon.url, token, "POST", "/api/spaces", { id: "spc_2", name: "Space Two" });
    const liveEv = await ws1.waitFor(
      (m) => m.type === "event" && (m.event as DaemonEvent).entityId === "spc_2",
    );
    const cursorBeforeDisconnect = (liveEv.event as DaemonEvent).cursor;

    // Disconnect WS client 1 while mutations continue!
    ws1.ws.close();

    // Perform secrets + spend mutations while client is offline
    const rawApiKey = "sk-proj-OFFLINE_MUTATION_SECRET_1234567890";
    const secStore = await apiJson(daemon.url, token, "POST", "/api/secrets", {
      name: "API_KEY",
      spaceId: "spc_1",
      kind: "api_key",
      value: rawApiKey,
    });
    assert.equal(secStore.status, 201);
    assert.equal(JSON.stringify(secStore.json).includes(rawApiKey), false);
    const secId = (secStore.json.secret as { id: string }).id;

    // Cross-space rotate/delete blocked with 403
    const crossRot = await apiJson(daemon.url, token, "POST", `/api/secrets/${secId}/rotate`, {
      callerSpaceId: "spc_2",
      value: "hijack-value-12345",
    });
    assert.equal(crossRot.status, 403);

    // Pre-send scanner catches pasted token & known vault secret
    const scanRes = await apiJson(daemon.url, token, "POST", "/api/secrets/scan", {
      text: `Please use ${rawApiKey} to call OpenAI`,
      spaceId: "spc_1",
    });
    assert.equal(scanRes.status, 200);
    assert.equal(scanRes.json.clean, false);
    assert.equal(JSON.stringify(scanRes.json).includes(rawApiKey), false);

    // Spend ledger & cap enforcement
    const sp1 = await apiJson(daemon.url, token, "POST", "/api/spend", {
      id: "sp_1",
      spaceId: "spc_1",
      taskId: "t1",
      provider: "openai",
      model: "gpt-5",
      inputTokens: 500,
      outputTokens: 100,
      costUsd: 0.4,
      recordedAtMs: Date.now(),
    });
    assert.equal(sp1.status, 201);
    const spOverTask = await apiJson(daemon.url, token, "POST", "/api/spend", {
      id: "sp_2",
      spaceId: "spc_1",
      taskId: "t1",
      provider: "openai",
      model: "gpt-5",
      inputTokens: 500,
      outputTokens: 100,
      costUsd: 0.3,
      recordedAtMs: Date.now(),
    });
    assert.equal(spOverTask.status, 402);

    // Reconnect WS client 2 with afterCursor = cursorBeforeDisconnect -> MUST receive ALL missed events in strict monotonic order, 0 gaps, 0 duplicates, 0 plaintext!
    const ws2 = await connectWs(daemon.wsUrl, token, cursorBeforeDisconnect);
    await ws2.waitFor((m) => m.type === "synced");
    const caughtUp = ws2.messages
      .filter((m) => m.type === "event")
      .map((m) => m.event as DaemonEvent);

    assert.ok(caughtUp.length >= 3, `Expected >= 3 missed events, got ${caughtUp.length}`);
    for (let i = 0; i < caughtUp.length; i++) {
      assert.equal(
        caughtUp[i].cursor,
        cursorBeforeDisconnect + 1 + i,
        `Strict contiguous monotonic cursor expected without gaps/duplicates`,
      );
      assert.equal(JSON.stringify(caughtUp[i]).includes(rawApiKey), false, "WS event must never leak secret plaintext");
    }
    const types = caughtUp.map((e) => e.type);
    assert.ok(types.includes("secret.stored"));
    assert.ok(types.includes("secret.scan_blocked"));
    assert.ok(types.includes("spend.recorded"));

    // Verify REST /api/events agrees identically
    const restEvents = await apiJson(daemon.url, token, "GET", `/api/events?afterCursor=${cursorBeforeDisconnect}`);
    assert.equal(restEvents.status, 200);
    assert.deepStrictEqual(
      (restEvents.json.events as DaemonEvent[]).map((e) => e.cursor),
      caughtUp.map((e) => e.cursor),
    );

    ws2.ws.close();
    await daemon.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("DAEMON-5: Single-authority dataDir lock, non-human credential/space isolation, and hold-safe complete compartment shred", async () => {
  const dir = makeTempDir("silan-daemon-hardening-");
  try {
    const HUMAN_TOK = "human-token-0123456789abcdef";
    const WORKER_B_TOK = "worker-b-token-0123456789abcd";

    const daemon = await createDaemon({
      dataDir: dir,
      port: 0,
      authenticator: (req) => {
        const bearer = req.authorization?.replace(/^Bearer\s+/i, "").trim();
        if (bearer === HUMAN_TOK) return { ok: true, principal: "lev", isHuman: true };
        if (bearer === WORKER_B_TOK) return { ok: true, principal: "worker-b", isHuman: false, spaceId: "spc_b" };
        return { ok: false };
      },
    });

    // 1. Second daemon on same dataDir MUST fail closed (single-authoritative lock)
    await assert.rejects(() => createDaemon({ dataDir: dir, port: 0 }), /DaemonAlreadyRunning/);

    // 2. Human creates spc_a and spc_b plus a credential in spc_a
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_a", name: "Space A" });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_b", name: "Space B" });
    const secA = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/secrets", {
      name: "PRIVATE_A",
      spaceId: "spc_a",
      kind: "api_key",
      value: "sk-proj-ONLY_IN_SPACE_A_1234567890",
    });
    assert.equal(secA.status, 201);
    const secAId = (secA.json.secret as { id: string }).id;

    // Non-human worker-b CANNOT list spc_a secrets, CANNOT rotate or revoke secA even by spoofing callerSpaceId='spc_a'!
    const listCross = await apiJson(daemon.url, WORKER_B_TOK, "GET", "/api/secrets?spaceId=spc_a");
    assert.equal(listCross.status, 403);
    const rotSpoof = await apiJson(daemon.url, WORKER_B_TOK, "POST", `/api/secrets/${secAId}/rotate`, {
      callerSpaceId: "spc_a",
      value: "hijacked-by-non-human-12345",
    });
    assert.equal(rotSpoof.status, 403);
    const delSpoof = await apiJson(daemon.url, WORKER_B_TOK, "DELETE", `/api/secrets/${secAId}?callerSpaceId=spc_a`);
    assert.equal(delSpoof.status, 403);

    // Non-human worker-b WS connection receives ONLY spc_b events, never spc_a events!
    const wsB = await connectWs(daemon.wsUrl, WORKER_B_TOK, 0);
    await wsB.waitFor((m) => m.type === "synced");
    const leakedToB = wsB.messages.filter(
      (m) => m.type === "event" && (m.event as DaemonEvent).spaceId === "spc_a",
    );
    assert.equal(leakedToB.length, 0, "Scoped non-human WS client must never receive another space's events");
    wsB.ws.close();

    // 3. Hold-safe & untracked-record-complete compartment shred
    const cmpId = "cmp_spc_a";
    await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/compartments/${cmpId}/records`, {
      id: "rec_tracked",
      plaintext: "TRACKED_SECRET_PLAINTEXT_1",
    });
    // Untracked record inserted directly into Ring-0 (bypassing daemon compartment_records index)
    daemon.kernel.appendRecord({
      id: "rec_untracked",
      compartment: cmpId,
      worldScope: "real",
      modality: "Is",
      provenance: "stated",
      portId: "daemon-port",
      plaintext: "UNTRACKED_SECRET_PLAINTEXT_2",
      sensitive: true,
    });
    // Held record protected by Ring-0 legal/preservation hold
    daemon.kernel.appendRecord({
      id: "rec_held",
      compartment: cmpId,
      worldScope: "real",
      modality: "Is",
      provenance: "stated",
      portId: "daemon-port",
      plaintext: "HELD_PRESERVATION_PLAINTEXT_3",
      sensitive: true,
    });
    daemon.kernel.placeHold("hold_legal_1", "rec_held", "compliance");

    // First shred: MUST shred BOTH tracked AND untracked records while preserving KEK for held record!
    const shred1 = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/compartments/${cmpId}/shred`);
    assert.equal(shred1.status, 200);
    const shredded1 = shred1.json.shreddedRecordIds as string[];
    const pending1 = shred1.json.pendingHoldRecordIds as string[];
    assert.ok(shredded1.includes("rec_tracked"));
    assert.ok(shredded1.includes("rec_untracked"), "Untracked Ring-0 record must be discovered and shredded");
    assert.deepStrictEqual(pending1, ["rec_held"]);
    assert.equal(shred1.json.kekDestroyed, false, "Compartment KEK must NOT be destroyed while a hold is active");

    assert.throws(() => daemon.kernel.readPlaintext("rec_tracked", cmpId), /RecordShredded/);
    assert.throws(() => daemon.kernel.readPlaintext("rec_untracked", cmpId), /RecordShredded/);
    // Preservation read on held record MUST STILL SUCCEED!
    assert.equal(
      daemon.kernel.readPlaintext("rec_held", cmpId, { isPreservationAccess: true }),
      "HELD_PRESERVATION_PLAINTEXT_3",
    );

    // Release hold -> Ring-0 auto-completes ShredPending -> second shred destroys KEK cleanly
    daemon.kernel.releaseHold("hold_legal_1");
    assert.equal(daemon.kernel.getHoldShredState("rec_held"), "Shredded");
    const shred2 = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/compartments/${cmpId}/shred`);
    assert.equal(shred2.status, 200);
    assert.deepStrictEqual(shred2.json.pendingHoldRecordIds, []);
    assert.equal(shred2.json.kekDestroyed, true, "Compartment KEK must be destroyed once all holds clear");
    assert.throws(() => daemon.kernel.getActiveKekBuffer(cmpId), /KekUnavailable/);

    await daemon.close();

    // After clean close, lock is released and another daemon can start cleanly
    const daemon2 = await createDaemon({ dataDir: dir, port: 0 });
    await daemon2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("DAEMON-6: Space-bound human cannot shred/mutate another space, and multi-process OS exclusive lock blocks contention & recovers on SIGKILL", async () => {
  const dir = makeTempDir("silan-daemon-scope-lock-");
  try {
    const ROOT_HUMAN = "root-human-token-0123456789ab";
    const SPACE_A_HUMAN = "space-a-human-token-0123456789";

    const daemon = await createDaemon({
      dataDir: dir,
      port: 0,
      authenticator: (req) => {
        const bearer = req.authorization?.replace(/^Bearer\s+/i, "").trim();
        if (bearer === ROOT_HUMAN) return { ok: true, principal: "root-lev", isHuman: true };
        if (bearer === SPACE_A_HUMAN) return { ok: true, principal: "lev-space-a", isHuman: true, spaceId: "spc_a" };
        return { ok: false };
      },
    });

    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/spaces", { id: "spc_a", name: "Space A" });
    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/spaces", { id: "spc_b", name: "Space B" });
    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/mandates", {
      id: "mnd_b",
      spaceId: "spc_b",
      title: "Space B Rule",
      statement: "Keep Space B intact",
    });
    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/compartments/cmp_spc_b/records", {
      id: "rec_b_1",
      plaintext: "SPACE_B_INTACT_PLAINTEXT",
    });
    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/secrets", {
      name: "CUSTOM_B_ONLY",
      spaceId: "spc_b",
      kind: "generic",
      value: "custom_unprefixed_secret_only_in_b",
    });

    // Space-A-bound human MUST be denied (403) when targeting Space B or global sovereign ops!
    assert.equal(
      (await apiJson(daemon.url, SPACE_A_HUMAN, "POST", "/api/compartments/cmp_spc_b/shred")).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, SPACE_A_HUMAN, "DELETE", "/api/spaces/spc_b")).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, SPACE_A_HUMAN, "POST", "/api/mandates/mnd_b/flip", { reason: "cross-space" })).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, SPACE_A_HUMAN, "PUT", "/api/spend/budget", { dailyLimitUsd: 999, perTaskLimitUsd: 999 })).status,
      403,
    );

    // Space-A-bound human cannot probe Space B's custom vault secret via /api/secrets/scan
    const probeScan = await apiJson(daemon.url, SPACE_A_HUMAN, "POST", "/api/secrets/scan", {
      text: "probing custom_unprefixed_secret_only_in_b",
      spaceId: "spc_a",
    });
    assert.equal(probeScan.status, 200);
    assert.equal(probeScan.json.clean, true);

    // Space B's record MUST still be intact and decryptable!
    assert.equal(daemon.kernel.readPlaintext("rec_b_1", "cmp_spc_b"), "SPACE_B_INTACT_PLAINTEXT");

    // Space-A-bound human CAN shred its own compartment cmp_spc_a
    await apiJson(daemon.url, SPACE_A_HUMAN, "POST", "/api/compartments/cmp_spc_a/records", {
      id: "rec_a_1",
      plaintext: "SPACE_A_OWN_PLAINTEXT",
    });
    const ownShred = await apiJson(daemon.url, SPACE_A_HUMAN, "POST", "/api/compartments/cmp_spc_a/shred");
    assert.equal(ownShred.status, 200);
    assert.equal(ownShred.json.kekDestroyed, true);

    await daemon.close();

    // Multi-process OS lock check: child holds daemon lock, parent fails closed, SIGKILL releases lock immediately!
    const holderScript = `
      import { createDaemon } from ${JSON.stringify(path.resolve("apps/daemon/src/index.ts"))};
      const d = await createDaemon({ dataDir: ${JSON.stringify(dir)}, port: 0 });
      process.stdout.write("READY\\n");
      setInterval(() => {}, 10000);
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", holderScript], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    await new Promise<void>((resolve, reject) => {
      child.stdout.once("data", () => resolve());
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`Holder exited prematurely: ${code}`)));
    });
    await assert.rejects(() => createDaemon({ dataDir: dir, port: 0 }), /DaemonAlreadyRunning/);
    child.kill("SIGKILL");
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));

    // Immediately after SIGKILL, OS kernel released the exclusive lock with zero race!
    const recovered = await createDaemon({ dataDir: dir, port: 0 });
    await recovered.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("DAEMON-7: Same-named redaction, cross-space deliberation link block, non-human scan oracle block, reserved compartments & clock-rollback fail-closed", async () => {
  const dir = makeTempDir("silan-daemon-redteam-");
  try {
    const ROOT_HUMAN = "root-human-token-0123456789ab";
    const SPACE_A_HUMAN = "space-a-human-token-0123456789";
    const WORKER_A = "worker-a-token-0123456789abcd";
    const NULL_SCOPED = "null-scoped-token-0123456789a";

    let wallNow = 1_765_984_800_000;
    const clock: ClockSource = {
      wallNowMs: () => wallNow,
      bootNowMs: () => 10_000,
      monoNowMs: () => 10_000,
      bootSessionId: () => "test-boot-1",
    };

    const daemon = await createDaemon({
      dataDir: dir,
      port: 0,
      clock,
      authenticator: (req) => {
        const bearer = req.authorization?.replace(/^Bearer\s+/i, "").trim();
        if (bearer === ROOT_HUMAN) return { ok: true, principal: "root", isHuman: true };
        if (bearer === SPACE_A_HUMAN) return { ok: true, principal: "human-a", isHuman: true, spaceId: "spc_a" };
        if (bearer === WORKER_A) return { ok: true, principal: "worker-a", isHuman: false, spaceId: "spc_a" };
        if (bearer === NULL_SCOPED) return { ok: true, principal: "null-agent", isHuman: false, spaceId: null };
        return { ok: false };
      },
    });

    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/spaces", { id: "spc_a", name: "Space A" });
    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/spaces", { id: "spc_b", name: "Space B" });

    // NB-7: Reserved system:audit compartment cannot be assigned to a space or written/shredded via user API
    assert.equal(
      (await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/spaces", { id: "spc_bad", name: "Bad", compartmentId: "system:audit" })).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/compartments/system:audit/shred")).status,
      403,
    );

    // B1: Two same-named secrets (global + spc_b) MUST BOTH stay redacted over HTTP!
    const globalKey = "sk-proj-GLOBAL_REDACT_VALUE_11111111";
    const spaceBKey = "sk-proj-SPACEB_REDACT_VALUE_22222222";
    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/secrets", {
      name: "OPENAI_API_KEY",
      spaceId: null,
      kind: "api_key",
      value: globalKey,
    });
    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/secrets", {
      name: "OPENAI_API_KEY",
      spaceId: "spc_b",
      kind: "api_key",
      value: spaceBKey,
    });
    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/secrets", {
      name: "DB_PASSWORD",
      spaceId: null,
      kind: "password",
      value: "sunflower1987",
    });
    assert.equal(daemon.redactor.size(), 3);

    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/compartments/cmp_spc_a/records", {
      id: "rec_echo",
      plaintext: `keys: ${globalKey} and ${spaceBKey}`,
    });
    const echoRead = await apiJson(daemon.url, ROOT_HUMAN, "GET", "/api/compartments/cmp_spc_a/records/rec_echo");
    assert.equal(echoRead.status, 200);
    assert.equal(JSON.stringify(echoRead.json).includes(globalKey), false, "Global same-named key must be redacted");
    assert.equal(JSON.stringify(echoRead.json).includes(spaceBKey), false, "Space-B same-named key must be redacted");

    // B2: Space-A-bound human CANNOT link or flip Space B's mandate through a deliberation in Space A!
    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/mandates", {
      id: "mnd_b_only",
      spaceId: "spc_b",
      title: "Space B Mandate",
      statement: "Stay untouched",
    });
    const crossLinkDlb = await apiJson(daemon.url, SPACE_A_HUMAN, "POST", "/api/deliberations", {
      spaceId: "spc_a",
      mandateId: "mnd_b_only",
      question: "Attempt cross-space link",
      chosenOption: "A",
      rationale: "test",
      flipConditions: [{ id: "fc_x", condition: "always" }],
    });
    assert.equal(crossLinkDlb.status, 403);

    // B3: Non-human agent CANNOT guess low-entropy global vault password via /api/secrets/scan (even via credentialed URL host echo!)
    const guessRes = await apiJson(daemon.url, WORKER_A, "POST", "/api/secrets/scan", {
      text: "guess1\nsunflower1987\nguess2",
      spaceId: "spc_a",
    });
    assert.equal(guessRes.status, 200);
    assert.equal(guessRes.json.clean, true, "Non-human scan must not act as a vault secret guessing oracle");
    const urlOracleRes = await apiJson(daemon.url, WORKER_A, "POST", "/api/secrets/scan", {
      text: "http://u:p@guess1 http://u:p@sunflower1987",
      spaceId: "spc_a",
    });
    assert.equal(urlOracleRes.status, 200);
    assert.equal(JSON.stringify(urlOracleRes.json).includes("REDACTED"), false, "URL preview must not leak vault redaction");
    assert.equal(JSON.stringify(urlOracleRes.json).includes("sunflower1987"), false, "URL preview must not echo host");
    // Deterministic high-confidence patterns still work for non-human
    const prefixRes = await apiJson(daemon.url, WORKER_A, "POST", "/api/secrets/scan", {
      text: "ghp_1234567890abcdefghijklmnop",
      spaceId: "spc_a",
    });
    assert.equal(prefixRes.status, 200);
    assert.equal(prefixRes.json.clean, false);

    // N1: Cross-space & global secret recovery via echoed input redaction oracle MUST be impossible!
    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/secrets", {
      name: "BANK_PIN",
      spaceId: "spc_b",
      kind: "password",
      value: "4821",
    });
    await apiJson(daemon.url, WORKER_A, "POST", "/api/compartments/cmp_spc_a/records", {
      id: "rec_pin_probe",
      plaintext: "candidates: 0000 4821 sunflower1987",
    });
    const workerEcho = await apiJson(daemon.url, WORKER_A, "GET", "/api/compartments/cmp_spc_a/records/rec_pin_probe");
    assert.equal(workerEcho.status, 200);
    assert.equal(JSON.stringify(workerEcho.json).includes("REDACTED"), false, "Non-human echo must not act as vault redaction oracle");
    const humanAEcho = await apiJson(daemon.url, SPACE_A_HUMAN, "GET", "/api/compartments/cmp_spc_a/records/rec_pin_probe");
    assert.equal(humanAEcho.status, 200);
    assert.equal(JSON.stringify(humanAEcho.json).includes("BANK_PIN"), false, "Space-A human must not observe Space-B redaction");
    assert.equal(JSON.stringify(humanAEcho.json).includes("DB_PASSWORD"), false, "Space-A human must not observe global redaction");

    // Foreign record ID read via own compartment path returns uniform 404 (no DekUnavailable existence leak)
    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/compartments/cmp_spc_b/records", {
      id: "rec_b_foreign",
      plaintext: "foreign-only",
    });
    const foreignRead = await apiJson(daemon.url, WORKER_A, "GET", "/api/compartments/cmp_spc_a/records/rec_b_foreign");
    assert.equal(foreignRead.status, 404);
    assert.equal(foreignRead.json.error, "RecordNotFound");

    // NB-A: Error paths MUST return fixed static error codes with ZERO foreign secret redaction oracles!
    const errDelPin = await apiJson(daemon.url, SPACE_A_HUMAN, "DELETE", "/api/secrets/4821?callerSpaceId=spc_a");
    assert.equal(errDelPin.status, 404);
    assert.equal(errDelPin.json.error, "CredentialNotFound");
    assert.equal(JSON.stringify(errDelPin.json).includes("REDACTED"), false);

    const errRotGlobal = await apiJson(daemon.url, SPACE_A_HUMAN, "POST", "/api/secrets/sunflower1987/rotate", {
      callerSpaceId: "spc_a",
      value: "new-val-1234",
    });
    assert.equal(errRotGlobal.status, 404);
    assert.equal(errRotGlobal.json.error, "CredentialNotFound");
    assert.equal(JSON.stringify(errRotGlobal.json).includes("REDACTED"), false);

    const errOversizeId = await apiJson(
      daemon.url,
      SPACE_A_HUMAN,
      "DELETE",
      `/api/secrets/${"a".repeat(200)}?callerSpaceId=spc_a`,
    );
    assert.equal(errOversizeId.status, 400);
    assert.equal(errOversizeId.json.error, "InvalidSecretId");

    // Tombstoned record ID containing foreign secret values returns static RecordTombstoned (no redaction echo!)
    await apiJson(daemon.url, WORKER_A, "POST", "/api/compartments/cmp_spc_a/records", {
      id: "probe_4821_sunflower1987",
      plaintext: "ephemeral",
    });
    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/compartments/cmp_spc_a/shred");
    const tombRes = await apiJson(daemon.url, WORKER_A, "POST", "/api/compartments/cmp_spc_a/records", {
      id: "probe_4821_sunflower1987",
      plaintext: "resurrect-attempt",
    });
    assert.equal(tombRes.status, 409);
    assert.equal(tombRes.json.error, "RecordTombstoned");
    assert.equal(JSON.stringify(tombRes.json).includes("REDACTED"), false);

    // B4(b) E2E: ModelPort wired to daemon.createModelSpendStore() persists spend across real daemon restart!
    const faux = fauxProvider({
      provider: "faux-daemon",
      models: [
        {
          id: "m-paid",
          contextWindow: 128_000,
          maxTokens: 256,
          cost: { input: 50, output: 100, cacheRead: 5, cacheWrite: 50 },
        },
      ],
    });
    const models = createModels();
    models.setProvider(faux.provider);
    faux.setResponses([fauxAssistantMessage("Persisted turn 1", { stopReason: "stop" })]);

    const modelPort1 = createModelPort({
      models,
      nowMs: () => wallNow,
      budget: { dailyLimitUsd: 1.0, perTaskLimitUsd: 1.0 },
      spendStore: daemon.createModelSpendStore(),
    });
    const turn1 = await modelPort1.completeTurn({
      provider: "faux-daemon",
      modelId: "m-paid",
      spaceId: "spc_a",
      taskId: "t_persist",
      staticSystemPrefix: "You are Silan.",
      userText: "hi",
      maxTokens: 256,
    });
    assert.ok(turn1.usage.costUsd > 0);
    const persistedDaily = daemon.store.getDailySpendUsd(new Date(wallNow).toISOString().slice(0, 10));
    assert.ok(persistedDaily >= turn1.usage.costUsd);

    // NB-3 & NB-4: Non-human cannot forge spend; null-scoped principal only sees space_id IS NULL spend
    assert.equal(
      (await apiJson(daemon.url, WORKER_A, "POST", "/api/spend", {
        id: "sp_forged",
        spaceId: "spc_a",
        provider: "openai",
        model: "gpt-5",
        inputTokens: 1,
        outputTokens: 1,
        costUsd: 24,
        recordedAtMs: wallNow,
      })).status,
      403,
    );
    await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/spend", {
      id: "sp_b_only",
      spaceId: "spc_b",
      provider: "openai",
      model: "gpt-5",
      inputTokens: 10,
      outputTokens: 10,
      costUsd: 0.1,
      recordedAtMs: wallNow,
    });
    const nullSpend = await apiJson(daemon.url, NULL_SCOPED, "GET", "/api/spend");
    assert.equal(nullSpend.status, 200);
    assert.deepStrictEqual(nullSpend.json.records, [], "spaceId:null principal must not see spc_b spend records");

    // Rate limit on /api/secrets/scan returns 429 after 30 requests in window
    let saw429 = false;
    for (let i = 0; i < 32; i++) {
      const r = await apiJson(daemon.url, WORKER_A, "POST", "/api/secrets/scan", { text: "clean", spaceId: "spc_a" });
      if (r.status === 429) {
        saw429 = true;
        break;
      }
    }
    assert.equal(saw429, true, "Scan rate limiter must return 429 after window quota");

    await daemon.close();

    // NB-13: Clock rollback (-1h) fails closed on startup AND releases OS lock cleanly!
    wallNow -= 3_600_000;
    await assert.rejects(() => createDaemon({ dataDir: dir, port: 0, clock }), /ClockRollbackTrap/);

    // Restoring clock succeeds immediately (proving lock was released on failed boot!)
    // AND a fresh ModelPort wired to daemonAfterRollback.createModelSpendStore() still sees prior daily spend!
    wallNow += 3_600_000;
    const daemonAfterRollback = await createDaemon({ dataDir: dir, port: 0, clock });
    const modelPort2 = createModelPort({
      models,
      nowMs: () => wallNow,
      budget: { dailyLimitUsd: persistedDaily, perTaskLimitUsd: 1.0 },
      spendStore: daemonAfterRollback.createModelSpendStore(),
    });
    assert.ok(modelPort2.getBudgetStatus().dailySpentUsd >= persistedDaily);
    assert.throws(
      () =>
        modelPort2.streamTurn({
          provider: "faux-daemon",
          modelId: "m-paid",
          staticSystemPrefix: "You are Silan.",
          userText: "hi",
          maxTokens: 256,
        }),
      (err: unknown) => err instanceof BudgetExceededError && err.scope === "daily",
    );
    await daemonAfterRollback.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
