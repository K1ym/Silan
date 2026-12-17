import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { CapToken, ClockSource } from "../packages/kernel/src/index.ts";
import { KERNEL_SCHEMA_VERSION, Microkernel, sha256Hex } from "../packages/kernel/src/index.ts";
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

// ============================================================================
// T13–T15: Ring-0 v0.1.1 Security Seam Closure (C1 Payload Hash, C2 Lease, C3 Auth CAS)
// ============================================================================

class ControllableTestClock implements ClockSource {
  wallMs: number;
  bootMs: number;
  monoMs: number;
  constructor(wallMs = 1_800_000_000_000, bootMs = 100_000, monoMs = 100_000) {
    this.wallMs = wallMs;
    this.bootMs = bootMs;
    this.monoMs = monoMs;
  }
  wallNowMs(): number {
    return this.wallMs;
  }
  bootNowMs(): number {
    return this.bootMs;
  }
  monoNowMs(): number {
    return this.monoMs;
  }
}

function makeFileCap(k: Microkernel, target: string, execExpiresBootMs?: number): CapToken {
  const exp = execExpiresBootMs ?? k.clock.bootNowMs() + 60_000;
  return {
    id: `cap-file-${crypto.randomBytes(3).toString("hex")}`,
    issuer: "human",
    subject: "agent",
    compartment: "main",
    allowedActions: [{ right: "Commit", target, purpose: "file_write", worldScope: "real" }],
    issuedEpoch: k.getAuthorityEpoch(),
    execExpiresBootMs: exp,
    kekExpiresBootMs: exp,
    worldScope: "real",
    maxDisclosureBits: 0,
  };
}

test("T13: dispatchFileEffect rejects tampered payload (PayloadHashMismatch), snapshots bytes, and blocks cross-dispatch", async () => {
  const dir = makeTempDir("t13");
  try {
    const target = path.join(dir, "doc.txt");
    fs.writeFileSync(target, "ORIGINAL_T13\n", "utf8");

    let onFsUuidCheck: (() => void) | undefined;
    const clock = new ControllableTestClock(1_800_000_000_000, 100_000, 100_000);
    const k = new Microkernel({
      dir,
      clock,
      resourceLimits: { money: 500, disk: 1024 * 1024 },
      fsUuidResolver: () => {
        onFsUuidCheck?.();
        return "dev:t13";
      },
    });
    registerStandardPorts(k);
    try {
      const prep = k.prepareFileEffect({
        effectId: "eff-t13-a",
        portId: "det-sys",
        declaredClass: "irreversible",
        targetPath: target,
        newContent: Buffer.from("A"),
        mutexTuple: `file:${target}`,
        cap: makeFileCap(k, target),
      });
      assert.equal(prep.state, "Prepared");
      k.authorizeEffect(prep.effectId, "human");
      assert.equal(k.getEffect(prep.effectId)?.state, "Authorized");

      // Cross-dispatch guard: file effect ID cannot be executed via dispatchExternalEffect
      let extCalls = 0;
      await assert.rejects(
        () =>
          k.dispatchExternalEffect(prep.effectId, async () => {
            extCalls += 1;
            return { ok: true };
          }),
        /InvalidEffectKind/,
      );
      assert.equal(extCalls, 0);
      assert.equal(k.getEffect(prep.effectId)?.state, "Authorized");

      // Tampered payload B must be rejected BEFORE creating temp or touching target
      assert.throws(() => k.dispatchFileEffect(prep.effectId, Buffer.from("B")), /PayloadHashMismatch/);
      assert.equal(fs.readFileSync(target, "utf8"), "ORIGINAL_T13\n");
      assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith(".silan-tmp-")).length, 0);
      assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith(".silan-conflict-")).length, 0);
      assert.equal(k.getEffect(prep.effectId)?.state, "Authorized");
      assert.equal(k.getResourceSnapshot().spent.disk, 0);

      // Post-hash caller Buffer mutation during dispatch must NOT corrupt written file bytes
      const mutBuf = Buffer.from("A");
      onFsUuidCheck = () => {
        mutBuf.write("Z");
      };
      const okRes = k.dispatchFileEffect(prep.effectId, mutBuf);
      onFsUuidCheck = undefined;
      assert.equal(okRes.state, "Confirmed");
      assert.equal(fs.readFileSync(target, "utf8"), "A");

      // Even if target changed externally, tampered payload must throw PayloadHashMismatch (never write ConflictDraft!)
      const prepConflict = k.prepareFileEffect({
        effectId: "eff-t13-conflict",
        portId: "det-sys",
        declaredClass: "irreversible",
        targetPath: target,
        newContent: Buffer.from("APPROVED_A"),
        mutexTuple: `file:${target}`,
        cap: makeFileCap(k, target, clock.bootNowMs() + 1_000),
      });
      k.authorizeEffect(prepConflict.effectId, "human");
      fs.writeFileSync(target, "EXTERNAL_DIRTY_EDIT", "utf8");
      assert.throws(() => k.dispatchFileEffect(prepConflict.effectId, Buffer.from("TAMPERED_B")), /PayloadHashMismatch/);
      assert.equal(fs.readFileSync(target, "utf8"), "EXTERNAL_DIRTY_EDIT");
      assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith(".silan-conflict-")).length, 0);
      assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith(".silan-tmp-")).length, 0);
      assert.equal(k.getEffect(prepConflict.effectId)?.state, "Authorized");

      // Combined expired lease + mismatched payload must still throw PayloadHashMismatch without releasing reservation!
      clock.bootMs += 2_000;
      clock.wallMs += 2_000;
      assert.throws(() => k.dispatchFileEffect(prepConflict.effectId, Buffer.from("WRONG_EXPIRED")), /PayloadHashMismatch/);
      assert.equal(k.getEffect(prepConflict.effectId)?.state, "Authorized");
      assert.equal(k.getResourceSnapshot().liveReserved.disk, Buffer.byteLength("APPROVED_A"));

      // Cross-dispatch guard: external effect ID cannot be executed via dispatchFileEffect
      const extPrep = k.prepareExternalEffect({
        effectId: "eff-t13-ext",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "ext:t13:kind",
        sinkId: "sink-t13",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: {},
        cap: makeCap(k, "sink-t13", "Export"),
        cost: { money: 10 },
        authorizedByHuman: true,
      });
      assert.throws(() => k.dispatchFileEffect(extPrep.effectId, Buffer.from("X")), /InvalidEffectKind/);
      assert.equal(k.getEffect(extPrep.effectId)?.state, "Authorized");

      // Reserved sinkId 'local_fs' rejected at prepareExternalEffect with zero reservation
      const moneyBeforeReserved = k.getResourceSnapshot().liveReserved.money;
      assert.throws(
        () =>
          k.prepareExternalEffect({
            effectId: "eff-t13-reserved-sink",
            portId: "bank-http",
            declaredClass: "irreversible",
            mutexTuple: "ext:t13:reserved",
            sinkId: "local_fs",
            idempotent: false,
            probeMode: "monotonic_cursor",
            preWatermark: "0",
            payload: {},
            cap: makeCap(k, "local_fs", "Export"),
            cost: { money: 15 },
            authorizedByHuman: true,
          }),
        /InvalidEffectKind/,
      );
      assert.equal(k.getResourceSnapshot().liveReserved.money, moneyBeforeReserved);

      // Staged temp file tampered in-place during afterTmpFsync must throw PayloadHashMismatch and leave target untouched
      const stagedTarget = path.join(dir, "staged.txt");
      fs.writeFileSync(stagedTarget, "STAGED_ORIG\n", "utf8");
      const prepStaged = k.prepareFileEffect({
        effectId: "eff-t13-staged-tamper",
        portId: "det-sys",
        declaredClass: "irreversible",
        targetPath: stagedTarget,
        newContent: Buffer.from("GOOD_STAGED"),
        mutexTuple: `file:${stagedTarget}`,
        cap: makeFileCap(k, stagedTarget),
      });
      k.authorizeEffect(prepStaged.effectId, "human");
      assert.throws(
        () =>
          k.dispatchFileEffect(prepStaged.effectId, Buffer.from("GOOD_STAGED"), {
            afterTmpFsync: () => {
              fs.writeFileSync(prepStaged.tmpPath, "EVIL_STAGED");
            },
          }),
        /PayloadHashMismatch/,
      );
      assert.equal(fs.readFileSync(stagedTarget, "utf8"), "STAGED_ORIG\n");
      assert.equal(k.getEffect(prepStaged.effectId)?.state, "Authorized");

      // Staged temp file swapped for symlink to unrelated victim file must throw PayloadHashMismatch WITHOUT truncating victim
      const victimPath = path.join(dir, "victim.txt");
      fs.writeFileSync(victimPath, "UNRELATED_VICTIM_DATA", "utf8");
      const prepSymlink = k.prepareFileEffect({
        effectId: "eff-t13-symlink-swap",
        portId: "det-sys",
        declaredClass: "irreversible",
        targetPath: path.join(dir, "staged2.txt"),
        newContent: Buffer.from("GOOD_2"),
        mutexTuple: `file:${path.join(dir, "staged2.txt")}`,
        cap: makeFileCap(k, path.join(dir, "staged2.txt")),
      });
      k.authorizeEffect(prepSymlink.effectId, "human");
      assert.throws(
        () =>
          k.dispatchFileEffect(prepSymlink.effectId, Buffer.from("GOOD_2"), {
            afterTmpFsync: () => {
              fs.unlinkSync(prepSymlink.tmpPath);
              fs.symlinkSync(victimPath, prepSymlink.tmpPath);
            },
          }),
        /PayloadHashMismatch/,
      );
      assert.equal(fs.readFileSync(victimPath, "utf8"), "UNRELATED_VICTIM_DATA");
      assert.equal(k.getEffect(prepSymlink.effectId)?.state, "Authorized");

      // Extending through reconcileFileEffects() must ALSO leave symlinked victim file 100% intact (0 truncation!)
      k.reconcileFileEffects();
      assert.equal(fs.readFileSync(victimPath, "utf8"), "UNRELATED_VICTIM_DATA");
      // Remove the attacker-planted symlink manually so subsequent temp assertions stay clean
      fs.unlinkSync(prepSymlink.tmpPath);

      // Cancellation during afterTmpFsync must throw EffectNotAuthorized AND clean up staged temp file
      const cancelTarget = path.join(dir, "cancel-tmp.txt");
      fs.writeFileSync(cancelTarget, "CANCEL_ORIG\n", "utf8");
      const prepCancelTmp = k.prepareFileEffect({
        effectId: "eff-t13-cancel-tmp",
        portId: "det-sys",
        declaredClass: "irreversible",
        targetPath: cancelTarget,
        newContent: Buffer.from("CANCEL_NEW"),
        mutexTuple: `file:${cancelTarget}`,
        cap: makeFileCap(k, cancelTarget),
      });
      k.authorizeEffect(prepCancelTmp.effectId, "human");
      assert.throws(
        () =>
          k.dispatchFileEffect(prepCancelTmp.effectId, Buffer.from("CANCEL_NEW"), {
            afterTmpFsync: () => {
              k.cancelEffect(prepCancelTmp.effectId);
            },
          }),
        /EffectNotAuthorized/,
      );
      assert.equal(fs.existsSync(prepCancelTmp.tmpPath), false);
      assert.equal(fs.readFileSync(cancelTarget, "utf8"), "CANCEL_ORIG\n");
    } finally {
      k.close();
    }

    // Staged file tampered during final clock callback (both final rename & conflict rename) must NEVER publish or Confirm
    const dirCb = makeTempDir("t13-cb");
    try {
      let onClockRead: (() => void) | undefined;
      const cbClock: ClockSource = {
        wallNowMs: () => {
          onClockRead?.();
          return 1_800_000_000_000;
        },
        bootNowMs: () => 100_000,
        monoNowMs: () => 100_000,
      };
      const kCb = new Microkernel({ dir: dirCb, clock: cbClock });
      registerStandardPorts(kCb);
      try {
        // Branch A: Final rename path
        const cbTargetA = path.join(dirCb, "cb-final.txt");
        fs.writeFileSync(cbTargetA, "ORIG", "utf8");
        const prepA = kCb.prepareFileEffect({
          effectId: "eff-t13-cb-final",
          portId: "det-sys",
          declaredClass: "irreversible",
          targetPath: cbTargetA,
          newContent: Buffer.from("GOOD"),
          mutexTuple: `file:${cbTargetA}`,
          cap: makeFileCap(kCb, cbTargetA),
        });
        kCb.authorizeEffect(prepA.effectId, "human");
        assert.throws(
          () =>
            kCb.dispatchFileEffect(prepA.effectId, Buffer.from("GOOD"), {
              afterTmpFsync: () => {
                onClockRead = () => {
                  onClockRead = undefined;
                  fs.writeFileSync(prepA.tmpPath, "DIFF");
                };
              },
            }),
          /PayloadHashMismatch/,
        );
        onClockRead = undefined;
        assert.equal(fs.readFileSync(cbTargetA, "utf8"), "ORIG");
        assert.notEqual(kCb.getEffect(prepA.effectId)?.state, "Confirmed");

        // Branch B: Conflict rename path
        const cbTargetB = path.join(dirCb, "cb-conflict.txt");
        fs.writeFileSync(cbTargetB, "ORIG", "utf8");
        const prepB = kCb.prepareFileEffect({
          effectId: "eff-t13-cb-conflict",
          portId: "det-sys",
          declaredClass: "irreversible",
          targetPath: cbTargetB,
          newContent: Buffer.from("GOOD"),
          mutexTuple: `file:${cbTargetB}`,
          cap: makeFileCap(kCb, cbTargetB),
        });
        kCb.authorizeEffect(prepB.effectId, "human");
        assert.throws(
          () =>
            kCb.dispatchFileEffect(prepB.effectId, Buffer.from("GOOD"), {
              afterTmpFsync: () => {
                fs.writeFileSync(cbTargetB, "EXT!");
                onClockRead = () => {
                  onClockRead = undefined;
                  fs.writeFileSync(prepB.tmpPath, "DIFF");
                };
              },
            }),
          /PayloadHashMismatch/,
        );
        onClockRead = undefined;
        assert.equal(fs.readdirSync(dirCb).filter((f) => f.startsWith(".silan-conflict-")).length, 0);
        assert.equal(fs.readFileSync(cbTargetB, "utf8"), "EXT!");

        // Branch C: External edit to target during final clock callback -> ConflictDraft (never overwrites!)
        const cbTargetC = path.join(dirCb, "cb-target-dirty.txt");
        fs.writeFileSync(cbTargetC, "ORIG", "utf8");
        const prepC = kCb.prepareFileEffect({
          effectId: "eff-t13-cb-target-dirty",
          portId: "det-sys",
          declaredClass: "irreversible",
          targetPath: cbTargetC,
          newContent: Buffer.from("GOOD"),
          mutexTuple: `file:${cbTargetC}`,
          cap: makeFileCap(kCb, cbTargetC),
        });
        kCb.authorizeEffect(prepC.effectId, "human");
        const resC = kCb.dispatchFileEffect(prepC.effectId, Buffer.from("GOOD"), {
          afterTmpFsync: () => {
            onClockRead = () => {
              onClockRead = undefined;
              fs.writeFileSync(cbTargetC, "LATE_EXTERNAL_EDIT");
            };
          },
        });
        onClockRead = undefined;
        assert.equal(resC.state, "Reconciled");
        assert.equal(resC.outcomeDetail, "ConflictDraft");
        assert.equal(fs.readFileSync(cbTargetC, "utf8"), "LATE_EXTERNAL_EDIT");
        assert.equal(resC.conflictPath ? fs.readFileSync(resC.conflictPath, "utf8") : "", "GOOD");

        // Recovery must NOT follow a symlink at targetPath to falsely confirm postHash
        const symlinkTarget = path.join(dirCb, "target-link.txt");
        const decoyPost = path.join(dirCb, "decoy-post.txt");
        fs.writeFileSync(symlinkTarget, "ORIG_S", "utf8");
        fs.writeFileSync(decoyPost, "POST_S", "utf8");
        const prepLinkTarget = kCb.prepareFileEffect({
          effectId: "eff-t13-link-target",
          portId: "det-sys",
          declaredClass: "irreversible",
          targetPath: symlinkTarget,
          newContent: Buffer.from("POST_S"),
          mutexTuple: `file:${symlinkTarget}`,
          cap: makeFileCap(kCb, symlinkTarget),
        });
        kCb.authorizeEffect(prepLinkTarget.effectId, "human");
        fs.unlinkSync(symlinkTarget);
        fs.symlinkSync(decoyPost, symlinkTarget);
        const recLink = kCb.reconcileFileEffects().find((r) => r.effectId === prepLinkTarget.effectId);
        assert.equal(recLink?.state, "Reconciled");
        assert.equal(recLink?.outcomeDetail, "Conflict/Diverged");

        // Recovery must NOT falsely confirm an empty payload when targetPath does not exist on disk
        const missingEmptyTarget = path.join(dirCb, "missing-empty.txt");
        const prepEmpty = kCb.prepareFileEffect({
          effectId: "eff-t13-empty-missing",
          portId: "det-sys",
          declaredClass: "irreversible",
          targetPath: missingEmptyTarget,
          newContent: Buffer.alloc(0),
          mutexTuple: `file:${missingEmptyTarget}`,
          cap: makeFileCap(kCb, missingEmptyTarget),
        });
        kCb.authorizeEffect(prepEmpty.effectId, "human");
        const recEmpty = kCb.reconcileFileEffects().find((r) => r.effectId === prepEmpty.effectId);
        assert.equal(recEmpty?.state, "Reconciled");
        assert.equal(recEmpty?.outcomeDetail, "Reconciled-NeverDispatched");
        assert.equal(fs.existsSync(missingEmptyTarget), false);
      } finally {
        kCb.close();
      }
    } finally {
      fs.rmSync(dirCb, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("T14: Expired exec_expires_boot_ms blocks file & external dispatch with Reconciled/LeaseExpiredPreDispatch and 0 side effects", async () => {
  let postCount = 0;
  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/exec") {
      postCount += 1;
      res.writeHead(200).end("OK");
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const dir = makeTempDir("t14");
  const dirV1 = makeTempDir("t14-v1");
  const dirV3 = makeTempDir("t14-v3");
  const dirReboot = makeTempDir("t14-reboot");
  try {
    const clock = new ControllableTestClock(1_800_000_000_000, 100_000, 100_000);
    const target = path.join(dir, "leased.txt");
    fs.writeFileSync(target, "INITIAL_T14\n", "utf8");

    let onFsUuid: (() => string | void) | undefined;
    const k = new Microkernel({
      dir,
      clock,
      resourceLimits: { money: 200, disk: 1024 * 1024 },
      fsUuidResolver: () => {
        const override = onFsUuid?.();
        return typeof override === "string" ? override : "dev:t14";
      },
    });
    registerStandardPorts(k);
    try {
      const t = clock.bootNowMs();
      const leaseExp = t + 1_000;
      const fileContent = Buffer.from("AFTER_LEASE_EXPIRY");

      const filePrep = k.prepareFileEffect({
        effectId: "eff-t14-file",
        portId: "det-sys",
        declaredClass: "irreversible",
        targetPath: target,
        newContent: fileContent,
        mutexTuple: `file:${target}`,
        cap: makeFileCap(k, target, leaseExp),
        cost: { money: 30 },
      });
      k.authorizeEffect(filePrep.effectId, "human");

      const extCap: CapToken = {
        ...makeCap(k, "ext-sink", "Export"),
        execExpiresBootMs: leaseExp,
        kekExpiresBootMs: leaseExp,
      };
      const extPrep = k.prepareExternalEffect({
        effectId: "eff-t14-ext",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "ext:t14:1",
        sinkId: "ext-sink",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: { amt: 70 },
        cap: extCap,
        cost: { money: 70 },
      });
      k.authorizeEffect(extPrep.effectId, "human");

      assert.equal(k.getResourceSnapshot().liveReserved.money, 100);
      assert.equal(k.getResourceSnapshot().liveReserved.disk, fileContent.byteLength);

      // Advance continuous boot clock past execExpiresBootMs (t + 2000 > t + 1000)
      clock.bootMs = t + 2_000;
      clock.monoMs += 2_000;
      clock.wallMs += 2_000;

      const fileRes = k.dispatchFileEffect(filePrep.effectId, fileContent);
      assert.equal(fileRes.state, "Reconciled");
      assert.equal(fileRes.outcomeDetail, "LeaseExpiredPreDispatch");
      assert.equal(fs.readFileSync(target, "utf8"), "INITIAL_T14\n");
      assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith(".silan-tmp-")).length, 0);
      assert.equal(k.getEffect(filePrep.effectId)?.state, "Reconciled");
      assert.equal(k.getEffect(filePrep.effectId)?.exposure_json, "{}");

      const extRes = await k.dispatchExternalEffect(extPrep.effectId, async () => {
        await fetch(`${baseUrl}/exec`, { method: "POST" });
        return { ok: true };
      });
      assert.equal(extRes.state, "Reconciled");
      assert.equal(extRes.outcomeDetail, "LeaseExpiredPreDispatch");
      assert.equal(postCount, 0);
      assert.equal(k.getEffect(extPrep.effectId)?.state, "Reconciled");
      assert.equal(k.getEffect(extPrep.effectId)?.exposure_json, "{}");

      // Reserved quota & unsettled exposure must return to 0 with 0 spend
      const snap = k.getResourceSnapshot();
      assert.equal(snap.liveReserved.money, 0);
      assert.equal(snap.liveReserved.disk, 0);
      assert.equal(snap.unsettledExposure.money, 0);
      assert.equal(snap.unsettledExposure.disk, 0);
      assert.equal(snap.spent.money, 0);
      assert.equal(snap.spent.disk, 0);

      // Mid-dispatch expiry during fsUuidResolver must block BEFORE opening temp file
      const midTarget = path.join(dir, "mid-leased.txt");
      fs.writeFileSync(midTarget, "MID_ORIG\n", "utf8");
      const midExp = clock.bootNowMs() + 500;
      const midPrep = k.prepareFileEffect({
        effectId: "eff-t14-mid-mount",
        portId: "det-sys",
        declaredClass: "irreversible",
        targetPath: midTarget,
        newContent: Buffer.from("MID_NEW"),
        mutexTuple: `file:${midTarget}`,
        cap: makeFileCap(k, midTarget, midExp),
      });
      k.authorizeEffect(midPrep.effectId, "human");
      onFsUuid = () => {
        clock.bootMs = midExp + 100;
        clock.wallMs += 600;
      };
      const midRes = k.dispatchFileEffect(midPrep.effectId, Buffer.from("MID_NEW"));
      onFsUuid = undefined;
      assert.equal(midRes.state, "Reconciled");
      assert.equal(midRes.outcomeDetail, "LeaseExpiredPreDispatch");
      assert.equal(fs.readFileSync(midTarget, "utf8"), "MID_ORIG\n");
      assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith(".silan-tmp-")).length, 0);

      // Mid-dispatch expiry right before rename (during afterTmpFsync) blocks renameSync and cleans up temp
      const preRenExp = clock.bootNowMs() + 500;
      const preRenPrep = k.prepareFileEffect({
        effectId: "eff-t14-mid-rename",
        portId: "det-sys",
        declaredClass: "irreversible",
        targetPath: midTarget,
        newContent: Buffer.from("MID_NEW_2"),
        mutexTuple: `file:${midTarget}`,
        cap: makeFileCap(k, midTarget, preRenExp),
      });
      k.authorizeEffect(preRenPrep.effectId, "human");
      const preRenRes = k.dispatchFileEffect(preRenPrep.effectId, Buffer.from("MID_NEW_2"), {
        afterTmpFsync: () => {
          clock.bootMs = preRenExp + 100;
          clock.wallMs += 600;
        },
      });
      assert.equal(preRenRes.state, "Reconciled");
      assert.equal(preRenRes.outcomeDetail, "LeaseExpiredPreDispatch");
      assert.equal(fs.readFileSync(midTarget, "utf8"), "MID_ORIG\n");
      assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith(".silan-tmp-")).length, 0);

      // Expiry during fsUuidResolver with mount mismatch must reconcile & release quota (not stall in OutcomeUnknown)
      const mmExp = clock.bootNowMs() + 500;
      const mmPrep = k.prepareFileEffect({
        effectId: "eff-t14-mount-exp",
        portId: "det-sys",
        declaredClass: "irreversible",
        targetPath: midTarget,
        newContent: Buffer.from("MM_EXP"),
        mutexTuple: `file:${midTarget}`,
        cap: makeFileCap(k, midTarget, mmExp),
      });
      k.authorizeEffect(mmPrep.effectId, "human");
      onFsUuid = () => {
        clock.bootMs = mmExp + 100;
        clock.wallMs += 600;
        return "dev:DIFFERENT_MOUNT";
      };
      const mmRes = k.dispatchFileEffect(mmPrep.effectId, Buffer.from("MM_EXP"));
      onFsUuid = undefined;
      assert.equal(mmRes.state, "Reconciled");
      assert.equal(mmRes.outcomeDetail, "LeaseExpiredPreDispatch");
      assert.equal(k.getResourceSnapshot().liveReserved.disk, 0);

      // Expiry at early ConflictDraft branch & pre-rename ConflictDraft branch must publish 0 conflict files
      const earlyConflictTarget = path.join(dir, "early-conflict.txt");
      fs.writeFileSync(earlyConflictTarget, "EC_ORIG\n", "utf8");
      const ecExp = clock.bootNowMs() + 500;
      const ecPrep = k.prepareFileEffect({
        effectId: "eff-t14-early-conflict-exp",
        portId: "det-sys",
        declaredClass: "irreversible",
        targetPath: earlyConflictTarget,
        newContent: Buffer.from("EC_NEW"),
        mutexTuple: `file:${earlyConflictTarget}`,
        cap: makeFileCap(k, earlyConflictTarget, ecExp),
      });
      k.authorizeEffect(ecPrep.effectId, "human");
      fs.writeFileSync(earlyConflictTarget, "EC_EXTERNAL_DIRTY\n", "utf8");
      onFsUuid = () => {
        clock.bootMs = ecExp + 100;
        clock.wallMs += 600;
      };
      const ecRes = k.dispatchFileEffect(ecPrep.effectId, Buffer.from("EC_NEW"));
      onFsUuid = undefined;
      assert.equal(ecRes.state, "Reconciled");
      assert.equal(ecRes.outcomeDetail, "LeaseExpiredPreDispatch");
      assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith(".silan-conflict-")).length, 0);

      const prcExp = clock.bootNowMs() + 500;
      const prcPrep = k.prepareFileEffect({
        effectId: "eff-t14-prerename-conflict-exp",
        portId: "det-sys",
        declaredClass: "irreversible",
        targetPath: earlyConflictTarget,
        newContent: Buffer.from("PRC_NEW"),
        mutexTuple: `file:${earlyConflictTarget}`,
        cap: makeFileCap(k, earlyConflictTarget, prcExp),
      });
      k.authorizeEffect(prcPrep.effectId, "human");
      const prcRes = k.dispatchFileEffect(prcPrep.effectId, Buffer.from("PRC_NEW"), {
        afterTmpFsync: () => {
          fs.writeFileSync(earlyConflictTarget, "PRC_EXTERNAL_DIRTY\n", "utf8");
          clock.bootMs = prcExp + 100;
          clock.wallMs += 600;
        },
      });
      assert.equal(prcRes.state, "Reconciled");
      assert.equal(prcRes.outcomeDetail, "LeaseExpiredPreDispatch");
      assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith(".silan-conflict-")).length, 0);
      assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith(".silan-tmp-")).length, 0);

      // Expired Prepared effect rejected at authorizeEffect immediately releases quota & mutex
      const authExp = clock.bootNowMs() + 100;
      const prepExpiredAuth = k.prepareExternalEffect({
        effectId: "eff-t14-auth-exp",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "ext:t14:auth-exp",
        sinkId: "ext-sink",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: {},
        cap: { ...makeCap(k, "ext-sink", "Export"), execExpiresBootMs: authExp, kekExpiresBootMs: authExp },
        cost: { money: 40 },
      });
      assert.equal(k.getResourceSnapshot().liveReserved.money, 40);
      clock.bootMs = authExp + 50;
      clock.wallMs += 150;
      assert.throws(() => k.authorizeEffect(prepExpiredAuth.effectId, "human"), /LeaseExpiredPreDispatch/);
      assert.equal(k.getEffect(prepExpiredAuth.effectId)?.state, "Reconciled");
      assert.equal(k.getResourceSnapshot().liveReserved.money, 0);

      // Unsafe lease value (1e16) rejected at prepare; NaN boot clock fails closed
      assert.throws(
        () =>
          k.prepareExternalEffect({
            effectId: "eff-t14-unsafe-int",
            portId: "bank-http",
            declaredClass: "irreversible",
            mutexTuple: "ext:t14:unsafe",
            sinkId: "ext-sink",
            idempotent: false,
            probeMode: "monotonic_cursor",
            preWatermark: "0",
            payload: {},
            cap: { ...makeCap(k, "ext-sink", "Export"), execExpiresBootMs: 1e16 },
            cost: { money: 1 },
            authorizedByHuman: true,
          }),
        /CapDenied/,
      );
      const savedBoot = clock.bootMs;
      clock.bootMs = Number.NaN;
      assert.throws(() => k.checkClockOrTrap(), /InvalidClockReading/);
      clock.bootMs = savedBoot;
    } finally {
      k.close();
    }

    // Boot-clock reset across simulated reboot must NEVER resurrect persisted deadlines
    const clockBoot1 = new ControllableTestClock(1_800_000_000_000, 100_000, 100_000);
    const kBoot1 = new Microkernel({ dir: dirReboot, clock: clockBoot1, resourceLimits: { money: 200 } });
    registerStandardPorts(kBoot1);
    try {
      kBoot1.prepareExternalEffect({
        effectId: "eff-reboot-1",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "ext:reboot:1",
        sinkId: "ext-sink",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: {},
        cap: { ...makeCap(kBoot1, "ext-sink", "Export"), execExpiresBootMs: 101_000 },
        cost: { money: 25 },
        authorizedByHuman: true,
      });
    } finally {
      kBoot1.close();
    }
    const clockBoot2 = new ControllableTestClock(1_800_000_060_000, 5_000, 5_000);
    const kBoot2 = new Microkernel({ dir: dirReboot, clock: clockBoot2, resourceLimits: { money: 200 } });
    registerStandardPorts(kBoot2);
    try {
      const rebootRes = await kBoot2.dispatchExternalEffect("eff-reboot-1", async () => {
        await fetch(`${baseUrl}/exec`, { method: "POST" });
        return { ok: true };
      });
      assert.equal(rebootRes.state, "Reconciled");
      assert.equal(rebootRes.outcomeDetail, "LeaseExpiredPreDispatch");
      assert.equal(postCount, 0);
      assert.equal(kBoot2.getResourceSnapshot().liveReserved.money, 0);

      // Prepare another effect on boot 2, then simulate reboot where new uptime is higher than prepare bootMs
      // (still <= execExpiresBootMs) while wall time advanced past deadline -> wall bound MUST still fail closed!
      kBoot2.prepareExternalEffect({
        effectId: "eff-reboot-2",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "ext:reboot:2",
        sinkId: "ext-sink",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: {},
        cap: { ...makeCap(kBoot2, "ext-sink", "Export"), execExpiresBootMs: 6_000 },
        cost: { money: 25 },
        authorizedByHuman: true,
      });
    } finally {
      kBoot2.close();
    }
    const clockBoot3 = new ControllableTestClock(1_800_000_120_000, 5_500, 5_500);
    const kBoot3 = new Microkernel({ dir: dirReboot, clock: clockBoot3, resourceLimits: { money: 200 } });
    registerStandardPorts(kBoot3);
    try {
      const rebootRes2 = await kBoot3.dispatchExternalEffect("eff-reboot-2", async () => {
        await fetch(`${baseUrl}/exec`, { method: "POST" });
        return { ok: true };
      });
      assert.equal(rebootRes2.state, "Reconciled");
      assert.equal(rebootRes2.outcomeDetail, "LeaseExpiredPreDispatch");
      assert.equal(postCount, 0);
      assert.equal(kBoot3.getResourceSnapshot().liveReserved.money, 0);
    } finally {
      kBoot3.close();
    }

    // Boot-ID-only change (same bootMs & wallMs) and disagreeing consecutive bootNowMs() readings both fail closed
    const dirClockEdge = makeTempDir("t14-clock-edge");
    try {
      let currentBootId = "boot-uuid-1";
      let scriptedReads: number[] = [];
      let fallbackBootMs = 1_000;
      const erraticClock: ClockSource = {
        wallNowMs: () => 1_800_000_000_000,
        bootNowMs: () => (scriptedReads.length > 0 ? scriptedReads.shift()! : fallbackBootMs),
        monoNowMs: () => 1_000,
        bootSessionId: () => currentBootId,
      };
      const kErratic = new Microkernel({ dir: dirClockEdge, clock: erraticClock, resourceLimits: { money: 200 } });
      registerStandardPorts(kErratic);
      try {
        kErratic.prepareExternalEffect({
          effectId: "eff-erratic-1",
          portId: "bank-http",
          declaredClass: "irreversible",
          mutexTuple: "ext:erratic:1",
          sinkId: "ext-sink",
          idempotent: false,
          probeMode: "monotonic_cursor",
          preWatermark: "0",
          payload: {},
          cap: { ...makeCap(kErratic, "ext-sink", "Export"), execExpiresBootMs: 1_500 },
          cost: { money: 20 },
          authorizedByHuman: true,
        });
        // First dispatch reading is 1600 (> 1500); even if next reading regresses to 1200, dispatch MUST fail closed!
        scriptedReads = [1_600, 1_200];
        fallbackBootMs = 1_200;
        const erraticRes = await kErratic.dispatchExternalEffect("eff-erratic-1", async () => {
          await fetch(`${baseUrl}/exec`, { method: "POST" });
          return { ok: true };
        });
        assert.equal(erraticRes.state, "Reconciled");
        assert.equal(erraticRes.outcomeDetail, "LeaseExpiredPreDispatch");
        assert.equal(postCount, 0);

        // Boot-session-ID-only change with frozen bootMs/wallMs must bump boot_epoch and block dispatch
        scriptedReads = [];
        fallbackBootMs = 2_000;
        kErratic.prepareExternalEffect({
          effectId: "eff-bootid-only",
          portId: "bank-http",
          declaredClass: "irreversible",
          mutexTuple: "ext:bootid:1",
          sinkId: "ext-sink",
          idempotent: false,
          probeMode: "monotonic_cursor",
          preWatermark: "0",
          payload: {},
          cap: { ...makeCap(kErratic, "ext-sink", "Export"), execExpiresBootMs: 9_999 },
          cost: { money: 20 },
          authorizedByHuman: true,
        });
        currentBootId = "boot-uuid-2";
        const bootIdRes = await kErratic.dispatchExternalEffect("eff-bootid-only", async () => {
          await fetch(`${baseUrl}/exec`, { method: "POST" });
          return { ok: true };
        });
        assert.equal(bootIdRes.state, "Reconciled");
        assert.equal(bootIdRes.outcomeDetail, "LeaseExpiredPreDispatch");
        assert.equal(postCount, 0);
      } finally {
        kErratic.close();
      }

      // Wall-clock crossing deadline then regressing within skew tolerance must NOT revive expired lease
      const dirSkew = makeTempDir("t14-skew");
      try {
        const skewClock = new ControllableTestClock(1_800_000_000_000, 100_000, 100_000);
        const kSkew = new Microkernel({ dir: dirSkew, clock: skewClock, resourceLimits: { money: 200 } });
        registerStandardPorts(kSkew);
        try {
          kSkew.prepareExternalEffect({
            effectId: "eff-skew-revive",
            portId: "bank-http",
            declaredClass: "irreversible",
            mutexTuple: "ext:skew:1",
            sinkId: "ext-sink",
            idempotent: false,
            probeMode: "monotonic_cursor",
            preWatermark: "0",
            payload: {},
            cap: { ...makeCap(kSkew, "ext-sink", "Export"), execExpiresBootMs: 100_500 },
            cost: { money: 20 },
            authorizedByHuman: true,
          });
          // Wall crosses deadline (+600ms > 500ms TTL) and updates HWM, then regresses 200ms within 5000ms skew tolerance
          skewClock.wallMs += 600;
          kSkew.checkClockOrTrap();
          skewClock.wallMs -= 200;
          const skewRes = await kSkew.dispatchExternalEffect("eff-skew-revive", async () => {
            await fetch(`${baseUrl}/exec`, { method: "POST" });
            return { ok: true };
          });
          assert.equal(skewRes.state, "Reconciled");
          assert.equal(skewRes.outcomeDetail, "LeaseExpiredPreDispatch");
          assert.equal(postCount, 0);
        } finally {
          kSkew.close();
        }
      } finally {
        fs.rmSync(dirSkew, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(dirClockEdge, { recursive: true, force: true });
    }

    // Verify explicit v1 -> v2 SQLite migration fails closed on legacy undispatched rows
    const v1Db = new DatabaseSync(path.join(dirV1, "kernel.sqlite"));
    v1Db.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO meta(key, value) VALUES ('schema_version', '1'), ('authority_epoch', '1'), ('compartment_epoch', '1'), ('fencing_seq', '1'), ('max_observed_wall_ts', '1800000000000');
      CREATE TABLE effects (
        effect_id TEXT PRIMARY KEY, port_id TEXT NOT NULL, declared_class TEXT NOT NULL, effective_class TEXT NOT NULL,
        state TEXT NOT NULL, mutex_tuple TEXT NOT NULL, sink_id TEXT NOT NULL, idempotent INTEGER NOT NULL DEFAULT 0,
        probe_mode TEXT NOT NULL DEFAULT 'monotonic_cursor', pre_watermark TEXT, target_path TEXT, tmp_path TEXT,
        fs_uuid TEXT, pre_hash TEXT, post_hash TEXT, authorize_epoch INTEGER NOT NULL, fencing_token INTEGER NOT NULL,
        request_out INTEGER NOT NULL DEFAULT 0, response_in INTEGER NOT NULL DEFAULT 0, retry_count INTEGER NOT NULL DEFAULT 0,
        reserved_json TEXT NOT NULL, exposure_json TEXT NOT NULL, witness_json TEXT, outcome_detail TEXT
      );
      INSERT INTO effects(
        effect_id, port_id, declared_class, effective_class, state, mutex_tuple, sink_id,
        authorize_epoch, fencing_token, reserved_json, exposure_json
      ) VALUES ('legacy-v1-eff', 'bank-http', 'irreversible', 'irreversible', 'Authorized', 'm:v1', 'ext-sink', 1, 1, '{"money":50}', '{}');
    `);
    v1Db.close();

    const kMigrated = new Microkernel({ dir: dirV1, clock, resourceLimits: { money: 200 } });
    try {
      assert.equal(KERNEL_SCHEMA_VERSION, 2);
      assert.equal(kMigrated.getMetaInt("schema_version"), 2);
      const legacyRes = await kMigrated.dispatchExternalEffect("legacy-v1-eff", async () => {
        await fetch(`${baseUrl}/exec`, { method: "POST" });
        return { ok: true };
      });
      assert.equal(legacyRes.state, "Reconciled");
      assert.equal(legacyRes.outcomeDetail, "LeaseExpiredPreDispatch");
      assert.equal(postCount, 0);
      assert.equal(kMigrated.getResourceSnapshot().liveReserved.money, 0);
    } finally {
      kMigrated.close();
    }

    // Future schema_version = '3' DB must throw UnsupportedSchemaVersion with ZERO DDL/DML mutations
    const v3Db = new DatabaseSync(path.join(dirV3, "kernel.sqlite"));
    v3Db.exec(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta VALUES ('schema_version', '3');`);
    v3Db.close();
    assert.throws(() => new Microkernel({ dir: dirV3, clock }), /UnsupportedSchemaVersion/);
    const v3Check = new DatabaseSync(path.join(dirV3, "kernel.sqlite"));
    try {
      const tables = v3Check.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>;
      const metaRows = v3Check.prepare(`SELECT key, value FROM meta`).all() as Array<{ key: string; value: string }>;
      assert.deepStrictEqual(tables.map((x) => x.name), ["meta"]);
      assert.deepStrictEqual(
        metaRows.map((x) => [x.key, x.value]),
        [["schema_version", "3"]],
      );
    } finally {
      v3Check.close();
    }
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(dirV1, { recursive: true, force: true });
    fs.rmSync(dirV3, { recursive: true, force: true });
    fs.rmSync(dirReboot, { recursive: true, force: true });
  }
});

test("T15: authorizeEffect enforces state='Prepared' CAS and blocks replay on Confirmed/Reconciled/Authorized/OutcomeUnknown", async () => {
  const dir = makeTempDir("t15");
  try {
    const target1 = path.join(dir, "f1.txt");
    const target2 = path.join(dir, "f2.txt");
    const target3 = path.join(dir, "f3.txt");
    fs.writeFileSync(target1, "ORIG_1\n", "utf8");
    fs.writeFileSync(target2, "ORIG_2\n", "utf8");
    fs.writeFileSync(target3, "ORIG_3\n", "utf8");

    const k = new Microkernel({ dir, resourceLimits: { money: 500 } });
    registerStandardPorts(k);
    try {
      // 1. Confirmed effect cannot be re-authorized
      const prepConfirmed = k.prepareFileEffect({
        effectId: "eff-t15-confirmed",
        portId: "det-sys",
        declaredClass: "irreversible",
        targetPath: target1,
        newContent: Buffer.from("DONE_1\n"),
        mutexTuple: `file:${target1}`,
        cap: makeFileCap(k, target1),
      });
      k.authorizeEffect(prepConfirmed.effectId, "human");
      const confRes = k.dispatchFileEffect(prepConfirmed.effectId, Buffer.from("DONE_1\n"));
      assert.equal(confRes.state, "Confirmed");
      assert.throws(() => k.authorizeEffect(prepConfirmed.effectId, "human"), /InvalidEffectTransition/);
      assert.equal(k.getEffect(prepConfirmed.effectId)?.state, "Confirmed");

      // 2. Reconciled effect cannot be re-authorized
      const prepReconciled = k.prepareFileEffect({
        effectId: "eff-t15-reconciled",
        portId: "det-sys",
        declaredClass: "irreversible",
        targetPath: target2,
        newContent: Buffer.from("CANCELLED_2\n"),
        mutexTuple: `file:${target2}`,
        cap: makeFileCap(k, target2),
      });
      const canc = k.cancelEffect(prepReconciled.effectId);
      assert.equal(canc.state, "Reconciled");
      assert.throws(() => k.authorizeEffect(prepReconciled.effectId, "human"), /InvalidEffectTransition/);
      assert.equal(k.getEffect(prepReconciled.effectId)?.state, "Reconciled");

      // 3. Already-Authorized effect rejects duplicate authorizeEffect replay
      const prepAuth = k.prepareFileEffect({
        effectId: "eff-t15-auth",
        portId: "det-sys",
        declaredClass: "irreversible",
        targetPath: target3,
        newContent: Buffer.from("AUTH_3\n"),
        mutexTuple: `file:${target3}`,
        cap: makeFileCap(k, target3),
      });
      k.authorizeEffect(prepAuth.effectId, "human");
      assert.throws(() => k.authorizeEffect(prepAuth.effectId, "human"), /InvalidEffectTransition/);
      assert.equal(k.getEffect(prepAuth.effectId)?.state, "Authorized");

      // 4. OutcomeUnknown external effect cannot be reverted to Authorized via authorizeEffect replay
      const prepUnknown = k.prepareExternalEffect({
        effectId: "eff-t15-unknown",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "ext:t15:unknown",
        sinkId: "bank-A",
        idempotent: false,
        probeMode: "balance_only",
        preWatermark: "500",
        payload: { amount: 25 },
        cap: makeCap(k, "bank-A", "Export"),
        cost: { money: 25 },
        authorizedByHuman: true,
      });
      const unkRes = await k.dispatchExternalEffect(prepUnknown.effectId, async () => {
        throw new Error("network drop after request_out");
      });
      assert.equal(unkRes.state, "OutcomeUnknown");
      assert.throws(() => k.authorizeEffect(prepUnknown.effectId, "human"), /InvalidEffectTransition/);
      assert.equal(k.getEffect(prepUnknown.effectId)?.state, "OutcomeUnknown");
    } finally {
      k.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("T16: reconcileExternalEffect enforces state CAS, blocks replay double-spend, unauthorized bypass, file-kind mismatch & races", async () => {
  const dir = makeTempDir("t16");
  try {
    const k = new Microkernel({ dir, resourceLimits: { money: 1_000, disk: 1024 * 1024 } });
    registerStandardPorts(k);
    try {
      // Case B: Unauthorized Prepared, Authorized, and Reconciled external effects MUST throw InvalidEffectTransition with spent=0
      const prepUnauth = k.prepareExternalEffect({
        effectId: "eff-t16-unauth",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "ext:t16:unauth",
        sinkId: "bank-A",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: { amount: 80 },
        cap: makeCap(k, "bank-A", "Export"),
        cost: { money: 80 },
      });
      assert.equal(prepUnauth.state, "Prepared");

      let probeCalls = 0;
      const forgedProbe = async () => {
        probeCalls += 1;
        return { kind: "monotonic_cursor" as const, foundTxId: "tx-forged", witnessSinkId: "bank-A", witnessMoney: 80 };
      };

      // B1: Prepared -> throws InvalidEffectTransition, probe never called, state stays Prepared, spent.money === 0
      await assert.rejects(() => k.reconcileExternalEffect(prepUnauth.effectId, forgedProbe), /InvalidEffectTransition/);
      assert.equal(probeCalls, 0);
      assert.equal(k.getEffect(prepUnauth.effectId)?.state, "Prepared");
      assert.equal(k.getResourceSnapshot().spent.money, 0);

      // B2: Authorized (not dispatched) -> throws InvalidEffectTransition, state stays Authorized, spent.money === 0
      k.authorizeEffect(prepUnauth.effectId, "human");
      await assert.rejects(() => k.reconcileExternalEffect(prepUnauth.effectId, forgedProbe), /InvalidEffectTransition/);
      assert.equal(probeCalls, 0);
      assert.equal(k.getEffect(prepUnauth.effectId)?.state, "Authorized");
      assert.equal(k.getResourceSnapshot().spent.money, 0);

      // B3: Reconciled (cancelled) -> throws InvalidEffectTransition, state stays Reconciled, spent.money === 0
      const canc = k.cancelEffect(prepUnauth.effectId);
      assert.equal(canc.state, "Reconciled");
      await assert.rejects(() => k.reconcileExternalEffect(prepUnauth.effectId, forgedProbe), /InvalidEffectTransition/);
      assert.equal(probeCalls, 0);
      assert.equal(k.getEffect(prepUnauth.effectId)?.state, "Reconciled");
      assert.equal(k.getResourceSnapshot().spent.money, 0);

      // Case A: Confirmed external effect replayed 3x -> rejected each time, spent.money charged strictly once (100, never 400!)
      const prepConf = k.prepareExternalEffect({
        effectId: "eff-t16-confirmed",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "ext:t16:confirmed",
        sinkId: "bank-A",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: { amount: 100 },
        cap: makeCap(k, "bank-A", "Export"),
        cost: { money: 100 },
        authorizedByHuman: true,
      });
      const dispConf = await k.dispatchExternalEffect(prepConf.effectId, async () => ({
        ok: true,
        witness: { txId: "tx-orig-100" },
      }));
      assert.equal(dispConf.state, "Confirmed");
      assert.equal(k.getResourceSnapshot().spent.money, 100);

      for (let i = 0; i < 3; i++) {
        await assert.rejects(
          () =>
            k.reconcileExternalEffect(prepConf.effectId, async () => {
              probeCalls += 1;
              return { kind: "monotonic_cursor", foundTxId: `tx-replay-${i}`, witnessSinkId: "bank-A", witnessMoney: 100 };
            }),
          /InvalidEffectTransition/,
        );
      }
      assert.equal(probeCalls, 0);
      assert.equal(k.getEffect(prepConf.effectId)?.state, "Confirmed");
      assert.equal(k.getResourceSnapshot().spent.money, 100);

      // Case C: Non-external file effect (local_fs) MUST throw InvalidEffectKind before probing
      const fileTarget = path.join(dir, "t16-file.txt");
      fs.writeFileSync(fileTarget, "ORIG\n", "utf8");
      const prepFile = k.prepareFileEffect({
        effectId: "eff-t16-file",
        portId: "det-sys",
        declaredClass: "reversible",
        targetPath: fileTarget,
        newContent: Buffer.from("NEW\n"),
        mutexTuple: `file:${fileTarget}`,
        cap: makeFileCap(k, fileTarget),
      });
      await assert.rejects(() => k.reconcileExternalEffect(prepFile.effectId, forgedProbe), /InvalidEffectKind/);
      assert.equal(probeCalls, 0);
      k.cancelEffect(prepFile.effectId);

      // Case D1: Dual concurrent reconcileExternalEffect race on OutcomeUnknown -> strictly 1 Confirmed, spent += 60 (never 120)
      const prepRaceRec = k.prepareExternalEffect({
        effectId: "eff-t16-race-rec",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "ext:t16:race-rec",
        sinkId: "bank-A",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: { amount: 60 },
        cap: makeCap(k, "bank-A", "Export"),
        cost: { money: 60 },
        authorizedByHuman: true,
      });
      const unkRace = await k.dispatchExternalEffect(prepRaceRec.effectId, async () => {
        throw new Error("drop");
      });
      assert.equal(unkRace.state, "OutcomeUnknown");

      let releaseGate!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
      const r1 = k.reconcileExternalEffect(prepRaceRec.effectId, async () => {
        await gate;
        return { kind: "monotonic_cursor", foundTxId: "tx-race-1", witnessSinkId: "bank-A", witnessMoney: 60 };
      });
      const r2 = k.reconcileExternalEffect(prepRaceRec.effectId, async () => {
        await gate;
        return { kind: "monotonic_cursor", foundTxId: "tx-race-2", witnessSinkId: "bank-A", witnessMoney: 60 };
      });
      releaseGate();
      const settledRace = await Promise.allSettled([r1, r2]);
      const fulfilled = settledRace.filter((s) => s.status === "fulfilled");
      const rejected = settledRace.filter((s) => s.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.match(String((rejected[0] as PromiseRejectedResult).reason), /InvalidEffectTransition/);
      assert.equal(k.getResourceSnapshot().spent.money, 160); // 100 + 60, NOT 220!
      assert.equal(k.getResourceSnapshot().liveReserved.money, 0);

      // Case D2: Concurrent reconcile during in-flight Dispatched + transport later resolves ok -> spent += 50 strictly once
      const prepRaceDisp = k.prepareExternalEffect({
        effectId: "eff-t16-race-disp",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "ext:t16:race-disp",
        sinkId: "bank-A",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: { amount: 50 },
        cap: makeCap(k, "bank-A", "Export"),
        cost: { money: 50 },
        authorizedByHuman: true,
      });
      let resumeTransportOk!: () => void;
      const transportOkGate = new Promise<void>((resolve) => {
        resumeTransportOk = resolve;
      });
      const dispPromiseOk = k.dispatchExternalEffect(prepRaceDisp.effectId, async () => {
        await transportOkGate;
        return { ok: true, witness: { txId: "tx-disp-ok" } };
      });
      assert.equal(k.getEffect(prepRaceDisp.effectId)?.state, "Dispatched");
      const recMidDisp = await k.reconcileExternalEffect(prepRaceDisp.effectId, async () => ({
        kind: "monotonic_cursor",
        foundTxId: "tx-rec-mid",
        witnessSinkId: "bank-A",
        witnessMoney: 50,
      }));
      assert.equal(recMidDisp.state, "Confirmed");
      assert.equal(k.getResourceSnapshot().spent.money, 210); // 160 + 50
      resumeTransportOk();
      const dispFinalOk = await dispPromiseOk;
      assert.equal(dispFinalOk.state, "Confirmed");
      assert.equal(k.getResourceSnapshot().spent.money, 210); // Must NOT double-spend to 260!

      // Case D3: Concurrent reconcile confirms while transport later throws -> MUST stay Confirmed (never revert to OutcomeUnknown!)
      const prepRaceDrop = k.prepareExternalEffect({
        effectId: "eff-t16-race-drop",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "ext:t16:race-drop",
        sinkId: "bank-A",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: { amount: 40 },
        cap: makeCap(k, "bank-A", "Export"),
        cost: { money: 40 },
        authorizedByHuman: true,
      });
      let resumeTransportFail!: () => void;
      const transportFailGate = new Promise<void>((resolve) => {
        resumeTransportFail = resolve;
      });
      const dispPromiseFail = k.dispatchExternalEffect(prepRaceDrop.effectId, async () => {
        await transportFailGate;
        throw new Error("late timeout after reconcile already confirmed");
      });
      assert.equal(k.getEffect(prepRaceDrop.effectId)?.state, "Dispatched");
      const recMidDrop = await k.reconcileExternalEffect(prepRaceDrop.effectId, async () => ({
        kind: "monotonic_cursor",
        foundTxId: "tx-rec-drop",
        witnessSinkId: "bank-A",
        witnessMoney: 40,
      }));
      assert.equal(recMidDrop.state, "Confirmed");
      resumeTransportFail();
      const dispFinalFail = await dispPromiseFail;
      assert.equal(dispFinalFail.state, "Confirmed");
      assert.equal(k.getEffect(prepRaceDrop.effectId)?.state, "Confirmed");
      assert.equal(k.getResourceSnapshot().spent.money, 250); // 210 + 40
      assert.equal(k.getResourceSnapshot().liveReserved.money, 0);

      // Case D4: Post-dispatch revocation during Dispatched->reconcile->transport race MUST preserve RevokedPostDispatch:CompensationRequired without double-spend
      const prepRevRace = k.prepareExternalEffect({
        effectId: "eff-t16-rev-race",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "ext:t16:rev-race",
        sinkId: "bank-A",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: { amount: 30 },
        cap: makeCap(k, "bank-A", "Export"),
        cost: { money: 30 },
        authorizedByHuman: true,
      });
      let resumeRevTransport!: () => void;
      const revTransportGate = new Promise<void>((resolve) => {
        resumeRevTransport = resolve;
      });
      const dispRevPromise = k.dispatchExternalEffect(prepRevRace.effectId, async () => {
        await revTransportGate;
        return { ok: true, witness: { txId: "tx-rev-disp" } };
      });
      assert.equal(k.getEffect(prepRevRace.effectId)?.state, "Dispatched");
      k.bumpAuthorityEpoch(true); // Revoked while in-flight
      const recRevRes = await k.reconcileExternalEffect(prepRevRace.effectId, async () => ({
        kind: "monotonic_cursor",
        foundTxId: "tx-rev-rec",
        witnessSinkId: "bank-A",
        witnessMoney: 30,
      }));
      assert.equal(recRevRes.state, "Confirmed");
      assert.equal(recRevRes.outcomeDetail, "RevokedPostDispatch:CompensationRequired");
      resumeRevTransport();
      const dispRevFinal = await dispRevPromise;
      assert.equal(dispRevFinal.state, "Confirmed");
      assert.equal(dispRevFinal.outcomeDetail, "RevokedPostDispatch:CompensationRequired");
      assert.equal(k.getEffect(prepRevRace.effectId)?.outcome_detail, "RevokedPostDispatch:CompensationRequired");
      assert.equal(k.getResourceSnapshot().spent.money, 280); // 250 + 30 strictly once!

      // Case D5: Slow non-confirming probe (balance_only / witness-mismatch) overlapping concurrent confirm rejects with InvalidEffectTransition
      const prepSlowProbe = k.prepareExternalEffect({
        effectId: "eff-t16-slow-probe",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "ext:t16:slow-probe",
        sinkId: "bank-A",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: { amount: 20 },
        cap: makeCap(k, "bank-A", "Export"),
        cost: { money: 20 },
        authorizedByHuman: true,
      });
      await k.dispatchExternalEffect(prepSlowProbe.effectId, async () => {
        throw new Error("drop");
      });
      let releaseSlowProbe!: () => void;
      const slowProbeGate = new Promise<void>((resolve) => {
        releaseSlowProbe = resolve;
      });
      const slowBalPromise = k.reconcileExternalEffect(prepSlowProbe.effectId, async () => {
        await slowProbeGate;
        return { kind: "balance_only", balance: 500 };
      });
      const slowMismatchPromise = k.reconcileExternalEffect(prepSlowProbe.effectId, async () => {
        await slowProbeGate;
        return { kind: "monotonic_cursor", foundTxId: "tx-forged", witnessSinkId: "WRONG", witnessMoney: 999 };
      });
      const winConfirm = await k.reconcileExternalEffect(prepSlowProbe.effectId, async () => ({
        kind: "monotonic_cursor",
        foundTxId: "tx-slow-win",
        witnessSinkId: "bank-A",
        witnessMoney: 20,
      }));
      assert.equal(winConfirm.state, "Confirmed");
      releaseSlowProbe();
      await assert.rejects(() => slowBalPromise, /InvalidEffectTransition/);
      await assert.rejects(() => slowMismatchPromise, /InvalidEffectTransition/);
      assert.equal(k.getResourceSnapshot().spent.money, 300); // 280 + 20 strictly once!

      // Case D6 (Ordering B): reconcile confirms BEFORE revoke, then revoke fires before transport resolves ok -> MUST upgrade outcome_detail without double-spend
      const prepRevOrderB = k.prepareExternalEffect({
        effectId: "eff-t16-rev-order-b",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "ext:t16:rev-order-b",
        sinkId: "bank-A",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: { amount: 25 },
        cap: makeCap(k, "bank-A", "Export"),
        cost: { money: 25 },
        authorizedByHuman: true,
      });
      let resumeOrderB!: () => void;
      const orderBGate = new Promise<void>((resolve) => {
        resumeOrderB = resolve;
      });
      const dispOrderBPromise = k.dispatchExternalEffect(prepRevOrderB.effectId, async () => {
        await orderBGate;
        return { ok: true, witness: { txId: "tx-order-b-disp" } };
      });
      assert.equal(k.getEffect(prepRevOrderB.effectId)?.state, "Dispatched");
      const recOrderB = await k.reconcileExternalEffect(prepRevOrderB.effectId, async () => ({
        kind: "monotonic_cursor",
        foundTxId: "tx-order-b-rec",
        witnessSinkId: "bank-A",
        witnessMoney: 25,
      }));
      assert.equal(recOrderB.state, "Confirmed");
      assert.equal(recOrderB.outcomeDetail, "ConfirmedViaMonotonicCursor");
      k.bumpAuthorityEpoch(true); // Revoked AFTER reconcile confirmed, BEFORE transport resolves
      resumeOrderB();
      const dispOrderBFinal = await dispOrderBPromise;
      assert.equal(dispOrderBFinal.state, "Confirmed");
      assert.equal(dispOrderBFinal.outcomeDetail, "RevokedPostDispatch:CompensationRequired");
      assert.equal(k.getEffect(prepRevOrderB.effectId)?.outcome_detail, "RevokedPostDispatch:CompensationRequired");
      assert.equal(k.getResourceSnapshot().spent.money, 325); // 300 + 25 strictly once!

      // Case D7 (Ordering C): dispatch drops -> OutcomeUnknown -> revoke -> reconcile confirms -> MUST emit RevokedPostDispatch:CompensationRequired
      const prepRevOrderC = k.prepareExternalEffect({
        effectId: "eff-t16-rev-order-c",
        portId: "bank-http",
        declaredClass: "irreversible",
        mutexTuple: "ext:t16:rev-order-c",
        sinkId: "bank-A",
        idempotent: false,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: { amount: 15 },
        cap: makeCap(k, "bank-A", "Export"),
        cost: { money: 15 },
        authorizedByHuman: true,
      });
      const unkOrderC = await k.dispatchExternalEffect(prepRevOrderC.effectId, async () => {
        throw new Error("drop");
      });
      assert.equal(unkOrderC.state, "OutcomeUnknown");
      k.bumpAuthorityEpoch(true); // Revoked after drop, before reconciliation
      const recOrderC = await k.reconcileExternalEffect(prepRevOrderC.effectId, async () => ({
        kind: "monotonic_cursor",
        foundTxId: "tx-order-c-rec",
        witnessSinkId: "bank-A",
        witnessMoney: 15,
      }));
      assert.equal(recOrderC.state, "Confirmed");
      assert.equal(recOrderC.outcomeDetail, "RevokedPostDispatch:CompensationRequired");
      assert.equal(k.getEffect(prepRevOrderC.effectId)?.outcome_detail, "RevokedPostDispatch:CompensationRequired");
      assert.equal(k.getResourceSnapshot().spent.money, 340); // 325 + 15 strictly once!
    } finally {
      k.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
