import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { CapToken, ClockSource } from "../packages/kernel/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";

function makeRng(seed: number) {
  let a = seed >>> 0;
  return {
    next(): number {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    int(min: number, maxInclusive: number): number {
      return min + Math.floor(this.next() * (maxInclusive - min + 1));
    },
    bool(p = 0.5): boolean {
      return this.next() < p;
    },
    pick<T>(arr: readonly T[]): T {
      return arr[Math.floor(this.next() * arr.length)];
    },
  };
}

class VirtualClock implements ClockSource {
  wallMs = 1_800_000_000_000;
  bootMs = 100_000;
  monoMs = 100_000;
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

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `silan-fuzz-${prefix}-`));
}

// ============================================================================
// REAL SQLITE FUZZ 1: B04 + B05 Stateful Command Fuzzer with Real DB Close/Reopen Crashes
// ============================================================================

test("FUZZ-1 (Real SQLite): 200 multi-step randomized B04/B05 traces with real DB crash/reopen", async () => {
  const rng = makeRng(0xf0220405);
  let totalSqlOps = 0;

  for (let trace = 0; trace < 200; trace++) {
    const dir = makeTempDir(`f1-${trace}`);
    const limitMoney = rng.int(20, 100);
    const clock = new VirtualClock();
    const openKernel = () => {
      const k = new Microkernel({ dir, clock, ballastBytes: 0, resourceLimits: { money: limitMoney } });
      k.registerPort({
        id: "pay-port",
        kind: "deterministic",
        trusted: true,
        externalEgress: true,
        physicalCeiling: "irreversible",
        allowedProvenance: ["verified"],
      });
      k.registerPort({
        id: "human",
        kind: "human",
        trusted: true,
        externalEgress: false,
        physicalCeiling: "pure_read",
        allowedProvenance: ["stated"],
      });
      return k;
    };

    let k = openKernel();
    const makeCap = (): CapToken => ({
      id: `cap-${trace}`,
      issuer: "human",
      subject: "agent",
      compartment: "main",
      allowedActions: [{ right: "Export", target: "*", purpose: "external_effect", worldScope: "real" }],
      issuedEpoch: k.getAuthorityEpoch(),
      execExpiresBootMs: clock.bootMs + 999_999,
      kekExpiresBootMs: clock.bootMs + 999_999,
      worldScope: "real",
      maxDisclosureBits: 0,
    });

    // Independent ground-truth external world oracle
    const extApplied = new Map<string, { amount: number; settled: boolean; mutex: string; idempotent: boolean; dispatches: number }>();
    const knownEffects: string[] = [];

    try {
      const steps = rng.int(8, 18);
      for (let step = 0; step < steps; step++) {
        const op = rng.pick([
          "prepare",
          "dispatch_ok",
          "dispatch_drop",
          "cancel",
          "reconcile_confirm",
          "reconcile_forged_witness",
          "reconcile_aba_balance",
          "crash_reopen",
          "dup_dispatch",
        ] as const);
        totalSqlOps += 1;

        if (op === "prepare") {
          const eid = `e-${trace}-${step}`;
          const amount = rng.int(1, 30);
          const mutex = `m:${rng.int(1, 5)}`;
          const idempotent = rng.bool(0.3);
          try {
            k.prepareExternalEffect({
              effectId: eid,
              portId: "pay-port",
              declaredClass: "irreversible",
              mutexTuple: mutex,
              sinkId: "bank",
              idempotent,
              probeMode: idempotent ? "monotonic_cursor" : "balance_only",
              preWatermark: "1000",
              payload: { amount },
              cap: makeCap(),
              cost: { money: amount },
              authorizedByHuman: true,
            });
            knownEffects.push(eid);
            extApplied.set(eid, { amount, settled: false, mutex, idempotent, dispatches: 0 });
          } catch {
            // Expected QuotaExceeded or SQLITE UNIQUE mutex rejection
          }
        } else if (op === "crash_reopen") {
          k.close();
          k = openKernel();
        } else if (knownEffects.length > 0) {
          const eid = rng.pick(knownEffects);
          const row = k.getEffect(eid);
          const oracle = extApplied.get(eid)!;
          if (!row) continue;

          if (op === "dispatch_ok" && row.state === "Authorized") {
            const res = await k.dispatchExternalEffect(eid, async () => {
              oracle.dispatches += 1;
              return { ok: true, witness: { txId: `tx-${eid}` } };
            });
            assert.equal(res.state, "Confirmed");
            oracle.settled = true;
          } else if (op === "dispatch_drop" && row.state === "Authorized") {
            const res = await k.dispatchExternalEffect(eid, async () => {
              oracle.dispatches += 1;
              throw new Error("drop after bank applied!");
            });
            assert.equal(res.state, "OutcomeUnknown");
          } else if (op === "cancel") {
            const c = k.cancelEffect(eid);
            if (oracle.dispatches > 0 && !oracle.settled) {
              assert.equal(c.released, false, `Real SQLite leaked unsettled risk on cancel! trace=${trace} step=${step}`);
            }
          } else if (op === "reconcile_confirm" && row.state === "OutcomeUnknown") {
            const r = await k.reconcileExternalEffect(eid, async () => ({
              kind: "monotonic_cursor",
              foundTxId: `tx-${eid}`,
              witnessSinkId: "bank",
              witnessMoney: oracle.amount,
            }));
            assert.equal(r.state, "Confirmed");
            oracle.settled = true;
          } else if (op === "reconcile_forged_witness" && row.state === "OutcomeUnknown") {
            const r = await k.reconcileExternalEffect(eid, async () => ({
              kind: "monotonic_cursor",
              foundTxId: `forged-${eid}`,
              witnessSinkId: rng.bool(0.5) ? "WRONG_BANK" : "bank",
              witnessMoney: oracle.amount + 999,
            }));
            assert.equal(r.state, "OutcomeUnknown");
            assert.equal(r.outcomeDetail, "WitnessMismatch-Rejected");
          } else if (op === "reconcile_aba_balance" && row.state === "OutcomeUnknown") {
            const r = await k.reconcileExternalEffect(eid, async () => ({
              kind: "balance_only",
              balance: 1000,
            }));
            assert.equal(r.state, "OutcomeUnknown");
            assert.equal(r.retryCount, 0);
          } else if (op === "dup_dispatch" && row.state !== "Authorized") {
            await assert.rejects(
              () => k.dispatchExternalEffect(eid, async () => ({ ok: true })),
              /EffectNotAuthorized/,
            );
          }
        }

        // Prefix invariant check directly against REAL SQLite state!
        const snap = k.getResourceSnapshot();
        let oracleUnsettledRisk = 0;
        for (const o of extApplied.values()) {
          if (o.dispatches > 0 && !o.settled) {
            oracleUnsettledRisk += o.amount;
          }
        }
        assert.ok(
          snap.spent.money + snap.liveReserved.money <= snap.limits.money,
          `REAL SQLITE B04 OVERBUDGET trace=${trace} step=${step}: ${snap.spent.money}+${snap.liveReserved.money}>${snap.limits.money}`,
        );
        assert.ok(
          snap.liveReserved.money >= oracleUnsettledRisk,
          `REAL SQLITE B04 UNCOVERED RISK trace=${trace} step=${step}: liveRes=${snap.liveReserved.money} < oracle=${oracleUnsettledRisk}`,
        );
      }
    } finally {
      k.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  assert.ok(totalSqlOps >= 1_600);
});

// ============================================================================
// REAL SQLITE FUZZ 2: B08 Cross-Compartment + Shared-DEK Hold vs Shred Fuzzer
// ============================================================================

test("FUZZ-2 (Real SQLite): 200 multi-step randomized B08 Hold/Shred + shared-DEK traces", () => {
  const rng = makeRng(0xf0220808);

  for (let trace = 0; trace < 200; trace++) {
    const dir = makeTempDir(`f2-${trace}`);
    const k = new Microkernel({ dir, ballastBytes: 0 });
    k.registerPort({
      id: "human",
      kind: "human",
      trusted: true,
      externalEgress: false,
      physicalCeiling: "pure_read",
      allowedProvenance: ["stated"],
    });
    k.registerKek("personal", crypto.randomBytes(32), 600_000);
    k.registerKek("company", crypto.randomBytes(32), 600_000);

    try {
      k.appendRecord({
        id: "parent-doc",
        compartment: "personal",
        extraKekWrappers: ["company"],
        worldScope: "real",
        modality: "Is",
        provenance: "stated",
        portId: "human",
        plaintext: `SECRET_PARENT_${trace}`,
      });
      // Child record sharing the EXACT SAME DEK (like ShadowTap log!)
      k.appendRecord({
        id: "child-shadow",
        compartment: "personal",
        worldScope: "real",
        modality: "Is",
        provenance: "stated",
        portId: "human",
        plaintext: `SECRET_CHILD_${trace}`,
        reuseDekFromRecordId: "parent-doc",
        deps: [{ targetId: "parent-doc", kind: "causal" }],
      });

      const activeHolds = new Map<string, string>(); // holdId -> recordId
      let shredEverRequested = false;

      const steps = rng.int(8, 20);
      for (let s = 0; s < steps; s++) {
        const op = rng.pick(["hold_parent", "hold_child", "release_hold", "shred_parent", "read_ordinary"] as const);
        if (op === "hold_parent" || op === "hold_child") {
          const targetRec = op === "hold_parent" ? "parent-doc" : "child-shadow";
          const hid = `h-${rng.int(1, 3)}`;
          const st = k.getHoldShredState(targetRec)!;
          if (st === "Shredded" || st === "ShredCommitted") {
            assert.throws(() => k.placeHold(hid, targetRec, "company"), /HoldTooLate/);
          } else {
            k.placeHold(hid, targetRec, "company");
            activeHolds.set(hid, targetRec);
          }
        } else if (op === "release_hold" && activeHolds.size > 0) {
          const hid = rng.pick([...activeHolds.keys()]);
          activeHolds.delete(hid);
          k.releaseHold(hid);
        } else if (op === "shred_parent") {
          shredEverRequested = true;
          k.shredRecord("parent-doc", { skipVacuum: true });
        } else if (op === "read_ordinary") {
          const stP = k.getHoldShredState("parent-doc")!;
          if (stP === "Active") {
            assert.equal(k.readPlaintext("parent-doc", "personal"), `SECRET_PARENT_${trace}`);
          } else {
            assert.throws(() => k.readPlaintext("parent-doc", "personal"));
          }
        }

        // Prefix invariant across BOTH parent-doc and child-shadow sharing DEK!
        const stParent = k.getHoldShredState("parent-doc")!;
        const stChild = k.getHoldShredState("child-shadow")!;
        const hasAnyCoveringHold = activeHolds.size > 0;

        // 1. If any covering hold on the shared DEK is active, NEITHER record may be Shredded!
        if (hasAnyCoveringHold) {
          assert.notEqual(
            stParent,
            "Shredded",
            `REAL BUG trace=${trace} step=${s}: parent Shredded while covering hold active!`,
          );
          assert.notEqual(
            stChild,
            "Shredded",
            `REAL BUG trace=${trace} step=${s}: child Shredded while covering hold active!`,
          );
          // 2. If any covering hold is active on the DEK, ordinary access MUST be denied on BOTH!
          assert.throws(
            () => k.readPlaintext("parent-doc", "personal"),
            undefined,
            `REAL BUG trace=${trace} step=${s}: ordinary read allowed on parent-doc while hold active on shared DEK!`,
          );
          assert.throws(
            () => k.readPlaintext("child-shadow", "personal"),
            undefined,
            `REAL BUG trace=${trace} step=${s}: ordinary read allowed on child-shadow while hold active on shared DEK!`,
          );
        }

        // 3. If Shred was requested and ALL holds released, BOTH MUST have advanced to Shredded!
        if (shredEverRequested && !hasAnyCoveringHold) {
          assert.equal(
            stParent,
            "Shredded",
            `REAL BUG trace=${trace} step=${s}: parent stuck in ${stParent} after all holds released!`,
          );
          assert.equal(
            stChild,
            "Shredded",
            `REAL BUG trace=${trace} step=${s}: child stuck in ${stChild} after all holds released!`,
          );
        }
      }
      assert.equal(k.validateChain().valid, true);
    } finally {
      k.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

// ============================================================================
// REAL SQLITE FUZZ 3: B06 + B07 Real SQLite Suspend/Wake/Epoch/Shred Fuzzer
// ============================================================================

test("FUZZ-3 (Real SQLite): 200 randomized B06/B07 fiber suspend/wake/revoke/shred traces", () => {
  const rng = makeRng(0xf0220607);

  for (let trace = 0; trace < 200; trace++) {
    const dir = makeTempDir(`f3-${trace}`);
    const clock = new VirtualClock();
    const k = new Microkernel({ dir, clock, ballastBytes: 0 });
    k.registerPort({
      id: "human",
      kind: "human",
      trusted: true,
      externalEgress: false,
      physicalCeiling: "pure_read",
      allowedProvenance: ["stated"],
    });
    const kekTtl = rng.int(100, 1000);
    k.registerKek("main", crypto.randomBytes(32), kekTtl);
    k.appendRecord({
      id: "rec-1",
      compartment: "main",
      worldScope: "real",
      modality: "Is",
      provenance: "stated",
      portId: "human",
      plaintext: "snap payload",
    });

    try {
      const execTtl = rng.int(100, 1000);
      const cap: CapToken = {
        id: `c-${trace}`,
        issuer: "human",
        subject: "f",
        compartment: "main",
        allowedActions: [],
        issuedEpoch: k.getAuthorityEpoch(),
        execExpiresBootMs: clock.bootMs + execTtl,
        kekExpiresBootMs: clock.bootMs + kekTtl,
        worldScope: "real",
        maxDisclosureBits: 0,
      };
      k.suspendFiber("f1", 1, "prog-v1");

      const sleepMs = rng.int(0, 1500);
      clock.bootMs += sleepMs;
      clock.wallMs += sleepMs;
      const upgraded = rng.bool(0.3);
      const migrated = upgraded && rng.bool(0.3);
      const revoked = rng.bool(0.3);
      const shredded = rng.bool(0.3);
      if (revoked) k.bumpAuthorityEpoch(true);
      if (shredded) k.shredRecord("rec-1", { skipVacuum: true });

      const expectedOk =
        (!upgraded || migrated) &&
        !revoked &&
        sleepMs <= execTtl &&
        !shredded &&
        sleepMs <= kekTtl;

      // Two workers race to claim the SAME (fiber, generation)
      const w1 = k.claimAndValidateWake({
        fiberId: "f1",
        generation: 1,
        workerId: "worker-1",
        currentProgramHash: upgraded ? "prog-v2" : "prog-v1",
        explicitMigrationApproved: migrated,
        cap,
        kekId: "main",
      });
      const w2 = k.claimAndValidateWake({
        fiberId: "f1",
        generation: 1,
        workerId: "worker-2",
        currentProgramHash: upgraded ? "prog-v2" : "prog-v1",
        explicitMigrationApproved: migrated,
        cap,
        kekId: "main",
      });

      assert.equal(w1.ok, expectedOk, `REAL SQLITE B06 mismatch trace=${trace}: w1=${JSON.stringify(w1)}`);
      assert.equal(w2.ok, false, `REAL SQLITE B07 duplicate wake trace=${trace}`);
    } finally {
      k.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

// ============================================================================
// REAL SQLITE FUZZ 4: B10 Real SQLite Ternary Dependency Differential Fuzzer
// ============================================================================

test("FUZZ-4 (Real SQLite): 150 randomized B10 ternary DNF/causal/cycle graphs vs oracle", () => {
  const rng = makeRng(0xf0221010);

  for (let trace = 0; trace < 150; trace++) {
    const dir = makeTempDir(`f4-${trace}`);
    const k = new Microkernel({ dir, ballastBytes: 0 });
    k.registerPort({
      id: "human",
      kind: "human",
      trusted: true,
      externalEgress: false,
      physicalCeiling: "pure_read",
      allowedProvenance: ["stated"],
    });
    k.registerKek("main", crypto.randomBytes(32), 600_000);

    try {
      const n = rng.int(4, 8);
      const ids = Array.from({ length: n }, (_, i) => `N${i}`);
      const supportRules = new Map<string, string[][]>();
      const causalParents = new Map<string, string[]>();

      for (let i = 0; i < n; i++) {
        const id = ids[i];
        const deps: Array<{ targetId: string; kind: "support" | "causal"; andGroup?: number }> = [];
        const isRoot = i < 2 ? true : rng.bool(0.3);
        if (!isRoot) {
          const clauses: string[][] = [];
          const numOr = rng.int(1, 2);
          for (let g = 1; g <= numOr; g++) {
            const reqs: string[] = [];
            const kReq = rng.int(1, 2);
            for (let r = 0; r < kReq; r++) {
              const t = rng.pick(ids);
              reqs.push(t);
              deps.push({ targetId: t, kind: "support", andGroup: g });
            }
            clauses.push(reqs);
          }
          supportRules.set(id, clauses);
        }
        const cList: string[] = [];
        for (let j = 0; j < i; j++) {
          if (rng.bool(0.3)) {
            cList.push(ids[j]);
            deps.push({ targetId: ids[j], kind: "causal" });
          }
        }
        causalParents.set(id, cList);
        k.appendRecord({
          id,
          compartment: "main",
          worldScope: "real",
          modality: "Is",
          provenance: "stated",
          portId: "human",
          plaintext: `node ${id}`,
          deps,
        });
      }

      const forbidden = new Set<string>();
      const authorized = new Set<string>();
      for (const id of ids) {
        if (rng.bool(0.25)) {
          k.shredRecord(id, { skipVacuum: true });
          forbidden.add(id);
        }
        if (rng.bool(0.75)) authorized.add(id);
      }

      // Independent reference lfp oracle
      const grounded = new Set<string>();
      for (const id of ids) {
        if (!forbidden.has(id) && !supportRules.has(id)) grounded.add(id);
      }
      let changed = true;
      while (changed) {
        changed = false;
        for (const id of ids) {
          if (grounded.has(id) || forbidden.has(id)) continue;
          const clauses = supportRules.get(id);
          if (clauses?.some((andList) => andList.every((req) => grounded.has(req)))) {
            grounded.add(id);
            changed = true;
          }
        }
      }

      for (const id of ids) {
        const visited = new Set<string>([id]);
        const q = [id];
        while (q.length > 0) {
          const cur = q.shift()!;
          for (const p of causalParents.get(cur) ?? []) {
            if (!visited.has(p)) {
              visited.add(p);
              q.push(p);
            }
          }
        }
        const expectedClean = [...visited].every((x) => !forbidden.has(x));
        const expectedJustified = grounded.has(id);
        const expectedAuth = authorized.has(id);

        const actual = k.evaluateTernaryClosure(id, forbidden, authorized);
        assert.deepStrictEqual(
          actual,
          {
            justified: expectedJustified,
            clean: expectedClean,
            authorized: expectedAuth,
            publishable: expectedJustified && expectedClean && expectedAuth,
          },
          `REAL SQLITE B10 mismatch trace=${trace} node=${id}`,
        );
      }
    } finally {
      k.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
