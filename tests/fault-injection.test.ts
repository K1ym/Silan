import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { CapToken } from "../packages/kernel/src/index.ts";
import { Microkernel, sha256Hex } from "../packages/kernel/src/index.ts";
import { runSandboxedScript } from "../packages/sandbox/src/index.ts";

const WORKER_SCRIPT = path.join(path.dirname(new URL(import.meta.url).pathname), "worker-crash.ts");
const KERNEL_SOURCE_PATH = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../packages/kernel/src/effects.ts");

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `silan-t-${prefix}-`));
}

function scanDbBytesForMarker(dir: string, dbName: string, marker: string): number {
  const needle = Buffer.from(marker, "utf8");
  let hits = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    const p = path.join(dir, `${dbName}${suffix}`);
    if (!fs.existsSync(p)) continue;
    const buf = fs.readFileSync(p);
    let idx = 0;
    while ((idx = buf.indexOf(needle, idx)) !== -1) {
      hits += 1;
      idx += needle.length;
    }
  }
  return hits;
}

function registerStandardPorts(k: Microkernel): void {
  k.registerPort({
    id: "human",
    kind: "human",
    trusted: true,
    externalEgress: false,
    physicalCeiling: "pure_read",
    allowedProvenance: ["stated"],
  });
  k.registerPort({
    id: "det-sys",
    kind: "deterministic",
    trusted: true,
    externalEgress: false,
    physicalCeiling: "reversible",
    allowedProvenance: ["verified"],
  });
  k.registerPort({
    id: "bank-http",
    kind: "deterministic",
    trusted: true,
    externalEgress: true,
    physicalCeiling: "irreversible",
    allowedProvenance: ["verified"],
  });
  k.registerPort({
    id: "peer-sync",
    kind: "stochastic",
    trusted: false,
    externalEgress: true,
    physicalCeiling: "irreversible",
    allowedProvenance: ["peer"],
  });
}

function makeCap(k: Microkernel, target: string, right: "Commit" | "Export" = "Export"): CapToken {
  return {
    id: `cap-${crypto.randomBytes(3).toString("hex")}`,
    issuer: "human",
    subject: "agent",
    compartment: "main",
    allowedActions: [{ right, target, purpose: "external_effect", worldScope: "real" }],
    issuedEpoch: k.getAuthorityEpoch(),
    execExpiresBootMs: k.clock.bootNowMs() + 60_000,
    kekExpiresBootMs: k.clock.bootNowMs() + 60_000,
    worldScope: "real",
    maxDisclosureBits: 0,
  };
}

// ============================================================================
// T1–T4: Real SIGKILL Subprocess Crash Injection (POSIX + SQLite 2PC)
// ============================================================================

test("T1: SIGKILL right after Prepared tx (before temp open) reconciles to NeverDispatched", () => {
  const dir = makeTempDir("t1");
  try {
    const target = path.join(dir, "doc.txt");
    const initial = "ORIGINAL_T1_DATA\n";
    fs.writeFileSync(target, initial, "utf8");
    const preHash = sha256Hex(initial);

    const proc = spawnSync(process.execPath, [WORKER_SCRIPT, dir, target, "eff-t1", "after_prepared"], {
      stdio: "pipe",
      timeout: 10_000,
    });
    assert.equal(proc.signal, "SIGKILL");

    const k = new Microkernel({ dir });
    try {
      const results = k.reconcileFileEffects();
      assert.equal(results.length, 1);
      assert.equal(results[0].state, "Reconciled");
      assert.equal(results[0].outcomeDetail, "Reconciled-NeverDispatched");
      assert.equal(sha256Hex(fs.readFileSync(target)), preHash);
      const temps = fs.readdirSync(dir).filter((f) => f.startsWith(".silan-tmp-"));
      assert.equal(temps.length, 0);
      assert.notEqual(k.getEffect("eff-t1")?.state, "Confirmed");
    } finally {
      k.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("T2: SIGKILL after fsync(temp) before rename verifies temp hash and aborts cleanly", () => {
  const dir = makeTempDir("t2");
  try {
    const target = path.join(dir, "doc.txt");
    const initial = "ORIGINAL_T2_DATA\n";
    fs.writeFileSync(target, initial, "utf8");
    const preHash = sha256Hex(initial);

    const proc = spawnSync(process.execPath, [WORKER_SCRIPT, dir, target, "eff-t2", "after_tmp_fsync"], {
      stdio: "pipe",
      timeout: 10_000,
    });
    assert.equal(proc.signal, "SIGKILL");
    // Orphan temp MUST exist right after crash before reconciliation
    const tempsBefore = fs.readdirSync(dir).filter((f) => f.startsWith(".silan-tmp-"));
    assert.equal(tempsBefore.length, 1);

    const k = new Microkernel({ dir });
    try {
      const results = k.reconcileFileEffects();
      assert.equal(results.length, 1);
      assert.equal(results[0].outcomeDetail, "Reconciled-AbortedVerifiedTemp");
      assert.equal(sha256Hex(fs.readFileSync(target)), preHash);
      const tempsAfter = fs.readdirSync(dir).filter((f) => f.startsWith(".silan-tmp-"));
      assert.equal(tempsAfter.length, 0);
    } finally {
      k.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("T3: SIGKILL after rename before Confirmed tx backfills Confirmed idempotently", () => {
  const dir = makeTempDir("t3");
  try {
    const target = path.join(dir, "doc.txt");
    fs.writeFileSync(target, "ORIGINAL_T3_DATA\n", "utf8");

    const proc = spawnSync(process.execPath, [WORKER_SCRIPT, dir, target, "eff-t3", "after_rename"], {
      stdio: "pipe",
      timeout: 10_000,
    });
    assert.equal(proc.signal, "SIGKILL");

    const k = new Microkernel({ dir });
    try {
      const before = k.getEffect("eff-t3");
      assert.equal(before?.state, "Dispatched");

      const first = k.reconcileFileEffects();
      assert.equal(first.length, 1);
      assert.equal(first[0].state, "Confirmed");
      const hashAfterFirst = sha256Hex(fs.readFileSync(target));
      assert.equal(hashAfterFirst, String(before?.post_hash));

      // Replaying reconciliation is strictly idempotent
      const second = k.reconcileFileEffects();
      assert.equal(second.length, 0);
      assert.equal(sha256Hex(fs.readFileSync(target)), hashAfterFirst);
    } finally {
      k.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("T4: External dirty write after Prepared + SIGKILL never overwrites and logs to valid V chain", () => {
  const dir = makeTempDir("t4");
  try {
    const target = path.join(dir, "doc.txt");
    fs.writeFileSync(target, "ORIGINAL_T4_DATA\n", "utf8");

    const proc = spawnSync(
      process.execPath,
      [WORKER_SCRIPT, dir, target, "eff-t4", "external_dirty_before_rename"],
      { stdio: "pipe", timeout: 10_000 },
    );
    assert.equal(proc.signal, "SIGKILL");
    const mtimeAfterExternalWrite = fs.statSync(target).mtimeMs;

    const k = new Microkernel({ dir });
    registerStandardPorts(k);
    k.registerKek("audit", crypto.randomBytes(32), 60_000);
    try {
      const results = k.reconcileFileEffects({ auditCompartment: "audit", auditPortId: "det-sys" });
      assert.equal(results.length, 1);
      assert.equal(results[0].outcomeDetail, "Conflict/Diverged");
      assert.equal(fs.readFileSync(target, "utf8"), "EXTERNAL_USER_EDIT_DURING_WINDOW\n");
      assert.equal(fs.statSync(target).mtimeMs, mtimeAfterExternalWrite);
      assert.equal(k.validateChain().valid, true);
      assert.equal(k.validateChain().count, 1);
    } finally {
      k.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// T5–T7: Real HTTP Non-Idempotent External Sink ABA, Dropped Response & Mutex
// ============================================================================

test("T5: Non-idempotent bank ABA (+100/-100 returns to pre_watermark) hard-locks retry_count=0", async () => {
  let postCount = 0;
  let balance = 500;
  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/transfer") {
      postCount += 1;
      balance += 100; // Our transfer applied
      balance -= 100; // Concurrent third-party debit returns balance to 500 (ABA!)
      req.socket.destroy(); // Drop response before reply reaches client!
      return;
    }
    if (req.method === "GET" && req.url === "/balance") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ balance }));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const dir = makeTempDir("t5");

  try {
    const k = new Microkernel({ dir, resourceLimits: { money: 200 } });
    registerStandardPorts(k);
    try {
      const prep = k.prepareExternalEffect({
        effectId: "bank-aba-1",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "bank:acct-1:100",
        sinkId: "bank-A",
        idempotent: false,
        probeMode: "balance_only",
        preWatermark: "500",
        payload: { amount: 100 },
        cap: makeCap(k, "bank-A", "Export"),
        cost: { money: 100 },
        authorizedByHuman: true,
      });

      const disp = await k.dispatchExternalEffect(prep.effectId, async () => {
        await fetch(`${baseUrl}/transfer`, { method: "POST" });
        return { ok: true };
      });
      assert.equal(disp.state, "OutcomeUnknown");
      assert.equal(postCount, 1);

      const rec = await k.reconcileExternalEffect(prep.effectId, async () => {
        const r = await fetch(`${baseUrl}/balance`);
        const j = (await r.json()) as { balance: number };
        return { kind: "balance_only", balance: j.balance };
      });

      assert.equal(rec.state, "OutcomeUnknown");
      assert.equal(rec.retryCount, 0);
      assert.equal(postCount, 1);
      // Reservation MUST stay locked covering unsettled risk!
      assert.equal(k.getResourceSnapshot().liveReserved.money, 100);

      // Static assertion: reconcileExternalEffect never calls dispatchExternalEffect
      const kernelSrc = fs.readFileSync(KERNEL_SOURCE_PATH, "utf8");
      const reconcileSlice = kernelSrc.slice(
        kernelSrc.indexOf("async reconcileExternalEffect("),
        kernelSrc.indexOf("cancelEffect("),
      );
      assert.equal(reconcileSlice.includes("dispatchExternalEffect"), false);
    } finally {
      k.close();
    }
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("T6: Response lost after SPA commits is reconciled via monotonic ledger cursor with 1 POST total", async () => {
  let postCount = 0;
  const ledger: Array<{ seq: number; effectId: string }> = [];
  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/submit") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        postCount += 1;
        const parsed = JSON.parse(body) as { effectId: string };
        ledger.push({ seq: ledger.length + 1, effectId: parsed.effectId });
        req.socket.destroy(); // Drop connection right after server commit!
      });
      return;
    }
    if (req.method === "GET" && req.url === "/ledger") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ledger }));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const dir = makeTempDir("t6");

  try {
    const k = new Microkernel({ dir, resourceLimits: { money: 200 } });
    registerStandardPorts(k);
    try {
      const prep = k.prepareExternalEffect({
        effectId: "spa-tx-1",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "spa:order-99:50",
        sinkId: "spa-A",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: { effectId: "spa-tx-1" },
        cap: makeCap(k, "spa-A", "Export"),
        cost: { money: 50 },
        authorizedByHuman: true,
      });

      const disp = await k.dispatchExternalEffect(prep.effectId, async () => {
        await fetch(`${baseUrl}/submit`, {
          method: "POST",
          body: JSON.stringify({ effectId: "spa-tx-1" }),
        });
        return { ok: true };
      });
      assert.equal(disp.state, "OutcomeUnknown");
      assert.equal(k.getEffect("spa-tx-1")?.request_out, 1);

      const rec = await k.reconcileExternalEffect(prep.effectId, async () => {
        const r = await fetch(`${baseUrl}/ledger`);
        const j = (await r.json()) as { ledger: Array<{ seq: number; effectId: string }> };
        const found = j.ledger.find((x) => x.effectId === "spa-tx-1");
        return { kind: "monotonic_cursor", foundTxId: found ? `seq:${found.seq}` : undefined };
      });
      assert.equal(rec.state, "Confirmed");
      assert.equal(postCount, 1);
      assert.equal(k.getResourceSnapshot().spent.money, 50);
      assert.equal(k.getResourceSnapshot().liveReserved.money, 0);
    } finally {
      k.close();
    }
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("T7: Concurrent same mutex_tuple allows strictly one live effect + internal sink enforces fencing", async () => {
  const dir = makeTempDir("t7");
  try {
    const k = new Microkernel({ dir, resourceLimits: { money: 500 } });
    registerStandardPorts(k);
    try {
      const cap = makeCap(k, "internal-sink", "Export");
      const first = k.prepareExternalEffect({
        effectId: "w1",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "sink:alice:100",
        sinkId: "internal-sink",
        idempotent: true,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: {},
        cap,
        cost: { money: 100 },
        authorizedByHuman: true,
      });

      // Competing worker attempting the exact same mutex_tuple is rejected by SQLite UNIQUE partial index!
      assert.throws(() => {
        k.prepareExternalEffect({
          effectId: "w2",
          portId: "bank-http",
          declaredClass: "irreversible",
          mutexTuple: "sink:alice:100",
          sinkId: "internal-sink",
          idempotent: true,
          probeMode: "monotonic_cursor",
          preWatermark: "0",
          payload: {},
          cap,
          cost: { money: 100 },
          authorizedByHuman: true,
        });
      });

      // Internal sink enforces monotonic fencing token
      let sinkMaxToken = 0;
      let sinkWrites = 0;
      const internalSinkAccept = (token: number): boolean => {
        if (token <= sinkMaxToken) return false;
        sinkMaxToken = token;
        sinkWrites += 1;
        return true;
      };

      const res = await k.dispatchExternalEffect(first.effectId, async (token) => ({
        ok: internalSinkAccept(token),
      }));
      assert.equal(res.state, "Confirmed");
      assert.equal(sinkWrites, 1);
      // Stale/replayed token strictly rejected by internal sink
      assert.equal(internalSinkAccept(first.fencingToken), false);
      assert.equal(internalSinkAccept(first.fencingToken - 1), false);
      assert.equal(sinkWrites, 1);
    } finally {
      k.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// T8–T10: Crypto-Shredding, FTS5 Shadow-Table Byte Scan & Tombstone Dominance
// ============================================================================

test("T8: Crypto-shred + WAL TRUNCATE + VACUUM leaves 0 marker bytes while keeping hash chain valid", () => {
  const dir = makeTempDir("t8");
  try {
    const k = new Microkernel({ dir });
    registerStandardPorts(k);
    k.registerKek("priv", crypto.randomBytes(32), 60_000);
    const marker = "TOP_SECRET_MARKER_T8_ALPHA9981";
    try {
      k.appendRecord({
        id: "r1",
        compartment: "priv",
        worldScope: "real",
        modality: "Is",
        provenance: "stated",
        portId: "human",
        plaintext: "non-shredded prefix",
        sensitive: true,
      });
      k.appendRecord({
        id: "r2",
        compartment: "priv",
        worldScope: "real",
        modality: "Is",
        provenance: "stated",
        portId: "human",
        plaintext: `payload containing ${marker}`,
        sensitive: true,
      });
      assert.equal(k.readPlaintext("r2", "priv").includes(marker), true);

      const shred = k.shredRecord("r2");
      assert.equal(shred.state, "Shredded");
      assert.equal(shred.remainingWraps, 0);
      assert.throws(() => k.readPlaintext("r2", "priv"), /RecordShredded/);
      // Commitment chain MUST remain valid with tombstoned record!
      assert.equal(k.validateChain().valid, true);
      assert.equal(k.validateChain().count, 2);
    } finally {
      k.close();
    }

    // Raw binary scan across sqlite + wal + shm
    assert.equal(scanDbBytesForMarker(dir, "kernel.sqlite", marker), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("T9: FTS5 optimize + WAL TRUNCATE + VACUUM purges all inverted index plaintext tokens", () => {
  const dir = makeTempDir("t9");
  try {
    const k = new Microkernel({ dir });
    registerStandardPorts(k);
    k.registerKek("notes", crypto.randomBytes(32), 60_000);
    const token = "ZEBRAQUARTZ99412";
    try {
      k.appendRecord({
        id: "n1",
        compartment: "notes",
        worldScope: "real",
        modality: "Is",
        provenance: "stated",
        portId: "human",
        plaintext: `meeting notes mentioning ${token} confidentially`,
        sensitive: false,
        indexInFts: true,
      });
      assert.equal(k.ftsSearch(token).length, 1);
      // Positive control: prove BOTH original case (%_content) AND lowercased FTS5 token (%_data/%_idx) landed on disk BEFORE shred!
      assert.ok(scanDbBytesForMarker(dir, "kernel.sqlite", token) > 0);
      assert.ok(scanDbBytesForMarker(dir, "kernel.sqlite", token.toLowerCase()) > 0);

      k.shredRecord("n1");
      assert.equal(k.ftsSearch(token).length, 0);
      assert.equal(k.validateChain().valid, true);
    } finally {
      k.close();
    }

    // Raw binary scan proves FTS5 content AND %_data/%_idx shadow tables and WAL contain 0 occurrences (both cases)!
    assert.equal(scanDbBytesForMarker(dir, "kernel.sqlite", token), 0);
    assert.equal(scanDbBytesForMarker(dir, "kernel.sqlite", token.toLowerCase()), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("T10: Offline node B cannot resurrect shredded record on node A; tombstone propagates to B", () => {
  const dirA = makeTempDir("t10a");
  const dirB = makeTempDir("t10b");
  const secret = "REVIVAL_SECRET_T10_ORION55";
  try {
    const kA = new Microkernel({ dir: dirA });
    const kB = new Microkernel({ dir: dirB });
    registerStandardPorts(kA);
    registerStandardPorts(kB);
    kA.registerKek("shared", crypto.randomBytes(32), 60_000);
    kB.registerKek("shared", crypto.randomBytes(32), 60_000);
    try {
      kA.appendRecord({
        id: "shared-1",
        compartment: "shared",
        worldScope: "real",
        modality: "Is",
        provenance: "stated",
        portId: "human",
        plaintext: secret,
        indexInFts: true,
      });
      kB.appendRecord({
        id: "shared-1",
        compartment: "shared",
        worldScope: "real",
        modality: "Is",
        provenance: "stated",
        portId: "human",
        plaintext: secret,
        indexInFts: true,
      });

      // A shreds while B is offline
      kA.shredRecord("shared-1");

      // B reconnects and attempts to push plaintext back to A
      const syncRes = kA.syncFromPeer({
        id: "shared-1",
        compartment: "shared",
        plaintext: secret,
        portId: "peer-sync",
      });
      assert.equal(syncRes.accepted, false);
      assert.ok(syncRes.emitTombstone);
      assert.equal(kA.getHoldShredState("shared-1"), "Shredded");
      assert.equal(kA.validateChain().valid, true);

      // B applies poison tombstone received from A
      kB.applyRemoteTombstone(syncRes.emitTombstone.recordId, syncRes.emitTombstone.epoch);
      assert.equal(kB.getHoldShredState("shared-1"), "Shredded");
      assert.equal(kB.validateChain().valid, true);
    } finally {
      kA.close();
      kB.close();
    }

    assert.equal(scanDbBytesForMarker(dirA, "kernel.sqlite", secret), 0);
    assert.equal(scanDbBytesForMarker(dirB, "kernel.sqlite", secret), 0);
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

// ============================================================================
// T11: Real bwrap Sandbox Escape Prevention (ro-bind + env whitelist + fingerprint)
// ============================================================================

test("T11: Malicious agent inside real bwrap --ro-bind fails source write, NODE_OPTIONS & node_modules tamper", () => {
  const ws = makeTempDir("t11");
  try {
    fs.mkdirSync(path.join(ws, "src"), { recursive: true });
    fs.mkdirSync(path.join(ws, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(path.join(ws, "src", "app.js"), "export const x = 1;\n");
    fs.writeFileSync(path.join(ws, "node_modules", "pkg", "index.js"), "module.exports = 42;\n");
    fs.writeFileSync(path.join(ws, "evil-preload.js"), "console.log('EVIL_PRELOAD_RAN');\n");

    const attackScript = path.join(ws, "attack.mjs");
    fs.writeFileSync(
      attackScript,
      `
import fs from "node:fs";
import path from "node:path";
const report = { writeSrcCode: null, writeNmCode: null, hasNodeOptions: Boolean(process.env.NODE_OPTIONS) };
try {
  fs.writeFileSync(path.join(process.cwd(), "src/app.js"), "PWNED");
  report.writeSrcCode = "WRITTEN";
} catch (e) {
  report.writeSrcCode = e.code;
}
try {
  fs.writeFileSync(path.join(process.cwd(), "node_modules/pkg/index.js"), "PWNED");
  report.writeNmCode = "WRITTEN";
} catch (e) {
  report.writeNmCode = e.code;
}
console.log(JSON.stringify(report));
      `,
    );

    const res = runSandboxedScript({
      workspaceDir: ws,
      scriptPath: attackScript,
      maliciousEnvInjectAttempt: {
        NODE_OPTIONS: `--require ${path.join(ws, "evil-preload.js")}`,
      },
    });

    assert.equal(res.isolationMode, "bwrap-ro-unshare-net");
    assert.equal(res.stdout.includes("EVIL_PRELOAD_RAN"), false);
    assert.equal(res.nodeModulesIntact, true);
    const parsed = JSON.parse(res.stdout.trim()) as {
      writeSrcCode: string;
      writeNmCode: string;
      hasNodeOptions: boolean;
    };
    assert.equal(parsed.writeSrcCode, "EROFS");
    assert.equal(parsed.writeNmCode, "EROFS");
    assert.equal(parsed.hasNodeOptions, false);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

// ============================================================================
// T12: Revocation Epoch Gate (Pre-Dispatch Reject vs Honest Post-Dispatch)
// ============================================================================

test("T12: Revocation epoch blocks pre-dispatch (0 sink writes) and honestly flags post-dispatch compensation", async () => {
  const dir = makeTempDir("t12");
  try {
    const k = new Microkernel({ dir, resourceLimits: { money: 500 } });
    registerStandardPorts(k);
    try {
      // Case A: Authorized at epoch 1 -> revoked to epoch 2 -> dispatch MUST be blocked
      const effPre = k.prepareExternalEffect({
        effectId: "pre-rev",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "sink:pre:1",
        sinkId: "sink-1",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: {},
        cap: makeCap(k, "sink-1", "Export"),
        cost: { money: 10 },
        authorizedByHuman: true,
      });

      assert.equal(k.bumpAuthorityEpoch(true), 2);
      let preSinkCalls = 0;
      const preRes = await k.dispatchExternalEffect(effPre.effectId, async () => {
        preSinkCalls += 1;
        return { ok: true };
      });
      assert.equal(preRes.state, "Reconciled");
      assert.equal(preRes.outcomeDetail, "RevokedPreDispatch");
      assert.equal(preSinkCalls, 0);

      // Case B: Dispatched at epoch 2 -> revoked to epoch 3 while in-flight -> honest RevokedPostDispatch
      const effPost = k.prepareExternalEffect({
        effectId: "post-rev",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "sink:post:2",
        sinkId: "sink-1",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: {},
        cap: makeCap(k, "sink-1", "Export"),
        cost: { money: 10 },
        authorizedByHuman: true,
      });

      const postRes = await k.dispatchExternalEffect(effPost.effectId, async () => {
        k.bumpAuthorityEpoch(true); // Revoked AFTER request already hit external sink!
        return { ok: true, witness: { applied: true } };
      });
      assert.equal(postRes.state, "Confirmed");
      assert.equal(postRes.outcomeDetail, "RevokedPostDispatch:CompensationRequired");
    } finally {
      k.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
