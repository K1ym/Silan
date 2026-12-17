import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Microkernel } from "../packages/kernel/src/index.ts";
import {
  computeMemoryBudgets,
  CrossSpaceMemoryAccessError,
  IncompletePurgeError,
  MemoryProjectionStore,
  MemorySuppressedError,
  MemoryValidationError,
} from "../packages/memory/src/index.ts";

const T0 = 1_765_984_800_000;

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function scanDbFilesForMarker(dir: string, baseName: string, marker: string): number {
  const needle = Buffer.from(marker, "utf8");
  let hits = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    const filePath = path.join(dir, `${baseName}${suffix}`);
    if (!fs.existsSync(filePath)) continue;
    const buf = fs.readFileSync(filePath);
    let idx = buf.indexOf(needle);
    while (idx !== -1) {
      hits += 1;
      idx = buf.indexOf(needle, idx + 1);
    }
  }
  return hits;
}

test("MEM-1: Supports 5 scopes, single-head lineage revisions, bitemporal validity/expiry, and mandatory evidenceQuote", () => {
  let now = T0;
  const store = new MemoryProjectionStore({ nowMs: () => now });
  try {
    const g = store.upsertEntry({
      id: "mem_global_1",
      compartmentId: "cmp_global",
      scope: "global",
      layer: "L0",
      title: "Language preference",
      content: "Use concise factual engineering prose without fluff.",
      provenance: "stated",
      evidenceQuote: "Keep all reports concise and factual.",
      confidence: 0.95,
      pinned: true,
    });
    assert.equal(g.scope, "global");
    assert.equal(g.revision, 1);
    assert.equal(g.isHead, true);

    // Space scope with single-head lineage revision 1 -> 2
    const s1 = store.upsertEntry({
      id: "mem_sp_v1",
      lineageId: "lin_db_choice",
      compartmentId: "cmp_space_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L0",
      title: "Storage Engine",
      content: "Initially considering embedded key-value store.",
      provenance: "claimed",
      evidenceQuote: "Draft 1 suggested KV store.",
      confidence: 0.7,
    });
    assert.equal(s1.revision, 1);

    now += 1000;
    const s2 = store.upsertEntry({
      id: "mem_sp_v2",
      lineageId: "lin_db_choice",
      compartmentId: "cmp_space_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L0",
      title: "Storage Engine",
      content: "Standardized on node:sqlite with FTS5 unicode61 projection.",
      provenance: "verified",
      evidenceQuote: "v0.2-plan.md C-01 selects node:sqlite + FTS5 unicode61.",
      confidence: 0.98,
    });
    assert.equal(s2.revision, 2);
    assert.equal(s2.isHead, true);

    const history = store.getLineageHistory("lin_db_choice");
    assert.equal(history.length, 2);
    assert.equal(history[0].isHead, false);
    assert.ok(history[0].supersededAtMs !== null);
    assert.equal(history[1].isHead, true);
    assert.equal(history[1].supersededAtMs, null);

    // Superseded revision is removed from active FTS5 search; only head matches
    const oldHits = store.searchMemory({ query: "key-value" }, { actorId: "human:lev", spaceId: "spc_a" });
    assert.equal(oldHits.length, 0);
    const newHits = store.searchMemory({ query: "unicode61" }, { actorId: "human:lev", spaceId: "spc_a" });
    assert.equal(newHits.length, 1);
    assert.equal(newHits[0].entry.id, "mem_sp_v2");

    // Lineage cannot be hijacked across compartments or spaces
    assert.throws(
      () =>
        store.upsertEntry({
          id: "mem_sp_hijack",
          lineageId: "lin_db_choice",
          compartmentId: "cmp_space_b",
          scope: "space",
          spaceId: "spc_b",
          layer: "L0",
          title: "Hijacked",
          content: "Should fail",
          provenance: "stated",
          evidenceQuote: "Should fail",
          confidence: 0.9,
        }),
      /LineageBoundaryViolation/,
    );

    // Remaining 3 scopes: conversation, bot, botInSpace
    store.upsertEntry({
      id: "mem_conv_1",
      compartmentId: "cmp_space_a",
      scope: "conversation",
      spaceId: "spc_a",
      conversationId: "conv_1",
      layer: "L1",
      title: "Current thread note",
      content: "Focusing on FTS5 projection tests today.",
      provenance: "stated",
      evidenceQuote: "Let's test FTS5 projection first.",
      confidence: 0.9,
    });
    store.upsertEntry({
      id: "mem_bot_1",
      compartmentId: "cmp_bot",
      scope: "bot",
      botId: "bot_reviewer",
      layer: "L1",
      title: "Bot rubric",
      content: "Always check boundary tests first.",
      provenance: "stated",
      evidenceQuote: "Reviewer checks boundary gates.",
      confidence: 0.9,
    });
    store.upsertEntry({
      id: "mem_bot_sp_1",
      compartmentId: "cmp_space_a",
      scope: "botInSpace",
      botId: "bot_reviewer",
      spaceId: "spc_a",
      layer: "L1",
      title: "Reviewer Space A focus",
      content: "Inspect SQLite vacuum paths in Space A.",
      provenance: "stated",
      evidenceQuote: "Inspect SQLite vacuum paths.",
      confidence: 0.9,
    });

    // Bitemporal validity & explicit expiresAtMs
    store.upsertEntry({
      id: "mem_expiring",
      compartmentId: "cmp_space_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L1",
      title: "Temporary CI freeze",
      content: "Staging cluster maintenance window.",
      validFromMs: now,
      expiresAtMs: now + 5_000,
      provenance: "verified",
      evidenceQuote: "Maintenance ends in 5 seconds.",
      confidence: 0.9,
    });

    assert.equal(
      store.searchMemory({ query: "maintenance" }, { actorId: "human:lev", spaceId: "spc_a", asOfMs: now + 1_000 })
        .length,
      1,
    );
    assert.equal(
      store.searchMemory({ query: "maintenance" }, { actorId: "human:lev", spaceId: "spc_a", asOfMs: now + 6_000 })
        .length,
      0,
    );
    assert.equal(
      store.openMemory("mem_expiring", { actorId: "human:lev", spaceId: "spc_a", asOfMs: now + 6_000 }),
      null,
    );

    // Mandatory evidenceQuote validation fails closed
    assert.throws(() =>
      store.upsertEntry({
        compartmentId: "cmp_global",
        scope: "global",
        layer: "L0",
        title: "Missing evidence",
        content: "Cannot store ungrounded claims",
        provenance: "inferred",
        evidenceQuote: "   ",
        confidence: 0.5,
      }),
    );
  } finally {
    store.close();
  }
});

test("MEM-2: Enforces strict default Space isolation and logs explicit allowCrossSpace reads in memory_access_log", () => {
  const store = new MemoryProjectionStore({ nowMs: () => T0 });
  try {
    store.upsertEntry({
      id: "m_global",
      compartmentId: "cmp_global",
      scope: "global",
      layer: "L1",
      title: "Global beacon",
      content: "Shared keyword ORBITAL_SIGNAL visible everywhere.",
      provenance: "stated",
      evidenceQuote: "Global fact.",
      confidence: 0.9,
    });
    store.upsertEntry({
      id: "m_space_a",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "space_A",
      layer: "L1",
      title: "Space A note",
      content: "Alpha context ORBITAL_SIGNAL for Space A.",
      provenance: "stated",
      evidenceQuote: "Space A evidence.",
      confidence: 0.9,
    });
    store.upsertEntry({
      id: "m_conv_a",
      compartmentId: "cmp_a",
      scope: "conversation",
      spaceId: "space_A",
      conversationId: "conv_A1",
      layer: "L1",
      title: "Conv A1 note",
      content: "Thread context ORBITAL_SIGNAL for conv A1.",
      provenance: "stated",
      evidenceQuote: "Conv A1 evidence.",
      confidence: 0.9,
    });
    store.upsertEntry({
      id: "m_space_b",
      compartmentId: "cmp_b",
      scope: "space",
      spaceId: "space_B",
      layer: "L1",
      title: "Space B confidential",
      content: "Secret beta ORBITAL_SIGNAL strictly isolated in Space B.",
      provenance: "stated",
      evidenceQuote: "Space B private quote.",
      confidence: 0.95,
    });
    store.upsertEntry({
      id: "m_bot_in_b",
      compartmentId: "cmp_b",
      scope: "botInSpace",
      botId: "bot_1",
      spaceId: "space_B",
      layer: "L1",
      title: "Bot in Space B",
      content: "Bot scoped ORBITAL_SIGNAL in Space B.",
      provenance: "stated",
      evidenceQuote: "Bot in B quote.",
      confidence: 0.95,
    });

    // Default search in Space A returns ONLY global + space(A) + conversation(A1) — never Space B!
    const defaultHits = store.searchMemory(
      { query: "ORBITAL_SIGNAL" },
      { actorId: "agent:work", spaceId: "space_A", conversationId: "conv_A1", botId: "bot_1" },
    );
    const defaultIds = defaultHits.map((h) => h.entry.id).sort();
    assert.deepStrictEqual(defaultIds, ["m_conv_a", "m_global", "m_space_a"]);

    // L1 assembly in Space A also excludes Space B
    const l1A = store.assembleL1(128_000, {
      actorId: "agent:work",
      spaceId: "space_A",
      conversationId: "conv_A1",
    });
    assert.equal(l1A.items.some((i) => i.spaceId === "space_B"), false);

    // Direct openMemory & readMemoryEvidence on Space B without allowCrossSpace MUST fail closed and log
    assert.throws(
      () => store.openMemory("m_space_b", { actorId: "agent:work", spaceId: "space_A" }),
      CrossSpaceMemoryAccessError,
    );
    assert.throws(
      () => store.readMemoryEvidence("m_space_b", { actorId: "agent:work", spaceId: "space_A" }),
      CrossSpaceMemoryAccessError,
    );

    const deniedLogs = store.queryAccessLog({ crossSpaceOnly: true });
    assert.equal(deniedLogs.length, 2);
    assert.equal(deniedLogs.every((l) => l.crossSpace && !l.allowed && l.layer === "L2"), true);

    // Explicit allowCrossSpace: true returns Space B entries AND logs cross_space = 1, allowed = 1
    const crossHits = store.searchMemory(
      { query: "ORBITAL_SIGNAL" },
      {
        actorId: "human:lev",
        spaceId: "space_A",
        conversationId: "conv_A1",
        botId: "bot_1",
        allowCrossSpace: true,
      },
    );
    assert.equal(crossHits.some((h) => h.entry.id === "m_space_b"), true);
    assert.equal(crossHits.some((h) => h.entry.id === "m_bot_in_b"), true);

    const openedCross = store.openMemory("m_space_b", {
      actorId: "human:lev",
      spaceId: "space_A",
      allowCrossSpace: true,
    });
    assert.equal(openedCross?.id, "m_space_b");

    const crossLogs = store.queryAccessLog({ crossSpaceOnly: true, actorId: "human:lev" });
    assert.ok(crossLogs.length >= 3, `Expected >= 3 explicit cross-space audit logs, got ${crossLogs.length}`);
    assert.equal(crossLogs.every((l) => l.crossSpace && l.allowed), true);

    // Empty actorId rejected (real-name audit invariant)
    assert.throws(
      () => store.searchMemory({ query: "ORBITAL_SIGNAL" }, { actorId: "   ", spaceId: "space_A" }),
      MemoryValidationError,
    );
  } finally {
    store.close();
  }
});

test("MEM-3: Ring-0 coupled purgeCompartmentProjection leaves 0 plaintext bytes across SQLite/WAL/FTS5 and selectively invalidates checkpoints", () => {
  const dir = makeTempDir("silan-mem-shred-");
  const secretMarker = "QUARTZ_OBSIDIAN_SECRET_77419";
  const secretCjk = "机密碎钥验证令牌玖捌柒";
  const keepMarker = "SURVIVING_COMPARTMENT_TOKEN_331";

  try {
    const kernel = new Microkernel({ dir });
    kernel.registerPort({
      id: "human",
      kind: "human",
      trusted: true,
      externalEgress: false,
      physicalCeiling: "pure_read",
      allowedProvenance: ["stated", "verified"],
    });
    kernel.registerKek("cmp_secret", crypto.randomBytes(32), 60_000);
    kernel.registerKek("cmp_keep", crypto.randomBytes(32), 60_000);

    const memDbPath = path.join(dir, "memory.sqlite");
    const memStore = new MemoryProjectionStore({ dbPath: memDbPath, nowMs: () => T0 });

    try {
      // Write truth records in Ring-0 + projections in Ring-1.5
      kernel.appendRecord({
        id: "rec_sec_1",
        compartment: "cmp_secret",
        worldScope: "real",
        modality: "Is",
        provenance: "stated",
        portId: "human",
        plaintext: `Sensitive strategy containing ${secretMarker} and ${secretCjk}`,
        sensitive: false,
        indexInFts: true,
      });
      kernel.appendRecord({
        id: "rec_keep_1",
        compartment: "cmp_keep",
        worldScope: "real",
        modality: "Is",
        provenance: "stated",
        portId: "human",
        plaintext: `Public roadmap note with ${keepMarker}`,
        sensitive: false,
        indexInFts: true,
      });

      memStore.upsertEntry({
        id: "mem_sec_v1",
        lineageId: "lin_sec",
        compartmentId: "cmp_secret",
        scope: "space",
        spaceId: "spc_secret",
        conversationId: "conv_producer",
        layer: "L0",
        title: `Initial ${secretMarker}`,
        content: `Draft mentioning ${secretMarker} ${secretCjk}`,
        provenance: "stated",
        evidenceQuote: `Quote: ${secretMarker}`,
        confidence: 0.9,
        tags: [secretMarker],
        truthRecordId: "rec_sec_1",
      });
      memStore.upsertEntry({
        id: "mem_sec_v2",
        lineageId: "lin_sec",
        compartmentId: "cmp_secret",
        scope: "space",
        spaceId: "spc_secret",
        conversationId: "conv_producer",
        layer: "L0",
        title: `Revised ${secretMarker}`,
        content: `Final note with ${secretMarker} and ${secretCjk}`,
        provenance: "stated",
        evidenceQuote: `Final quote: ${secretCjk}`,
        confidence: 0.95,
        tags: ["secret", secretCjk],
        truthRecordId: "rec_sec_1",
      });
      memStore.addSuppression({
        compartmentId: "cmp_secret",
        scope: "space",
        spaceId: "spc_secret",
        topicPattern: secretMarker,
        reason: "Do not re-infer secret",
        createdBy: "human:lev",
      });

      memStore.upsertEntry({
        id: "mem_keep_1",
        compartmentId: "cmp_keep",
        scope: "space",
        spaceId: "spc_keep",
        layer: "L0",
        title: "Keep space entry",
        content: `Active note with ${keepMarker}`,
        provenance: "stated",
        evidenceQuote: `Keep quote ${keepMarker}`,
        confidence: 0.9,
        truthRecordId: "rec_keep_1",
      });

      // Conversation 1: produced memory in cmp_secret
      memStore.saveCheckpoint({
        conversationId: "conv_producer",
        spaceId: "spc_secret",
        summaryText: `Produced checkpoint containing ${secretMarker}`,
        snapshot: { note: secretCjk },
      });

      // Conversation 2: in another space, explicitly read cmp_secret cross-space
      const readRes = memStore.openMemory("mem_sec_v2", {
        actorId: "human:lev",
        spaceId: "spc_keep",
        conversationId: "conv_cross_reader",
        allowCrossSpace: true,
      });
      assert.equal(readRes?.id, "mem_sec_v2");
      memStore.saveCheckpoint({
        conversationId: "conv_cross_reader",
        spaceId: "spc_keep",
        summaryText: `Cross-read checkpoint citing ${secretMarker}`,
      });

      // Conversation 3: unrelated conversation that only touched cmp_keep (plus a DENIED cross-space probe)
      memStore.openMemory("mem_keep_1", {
        actorId: "agent:work",
        spaceId: "spc_keep",
        conversationId: "conv_unrelated",
      });
      assert.throws(
        () =>
          memStore.openMemory("mem_sec_v2", {
            actorId: "agent:work",
            spaceId: "spc_keep",
            conversationId: "conv_unrelated",
          }),
        CrossSpaceMemoryAccessError,
      );
      memStore.saveCheckpoint({
        conversationId: "conv_unrelated",
        spaceId: "spc_keep",
        summaryText: `Unrelated checkpoint with ${keepMarker}`,
      });

      // Pre-shred positive control: markers exist in search
      assert.equal(
        memStore.searchMemory(
          { query: secretMarker },
          { actorId: "human:lev", spaceId: "spc_secret", conversationId: "conv_producer" },
        ).length,
        1,
      );

      // Execute Ring-0 shred + Ring-1.5 atomic projection purge
      const shredRes = kernel.shredRecord("rec_sec_1");
      assert.equal(shredRes.state, "Shredded");
      assert.equal(kernel.validateChain().valid, true);

      const purgeRes = memStore.purgeCompartmentProjection("cmp_secret");
      assert.equal(purgeRes.deletedEntries, 2);
      assert.equal(purgeRes.deletedFtsRows, 1);
      assert.equal(purgeRes.deletedSuppressions, 1);
      assert.deepStrictEqual(purgeRes.invalidatedConversationIds, ["conv_cross_reader", "conv_producer"]);

      // Affected checkpoints invalidated and scrubbed; unrelated checkpoint intact
      const cpProducer = memStore.getCheckpoint("conv_producer");
      assert.equal(cpProducer?.valid, false);
      assert.equal(cpProducer?.summaryText, null);
      assert.equal(cpProducer?.snapshot, null);
      assert.equal(cpProducer?.invalidatedReason, "compartment_shred");

      const cpReader = memStore.getCheckpoint("conv_cross_reader");
      assert.equal(cpReader?.valid, false);
      assert.equal(cpReader?.summaryText, null);

      const cpUnrelated = memStore.getCheckpoint("conv_unrelated");
      assert.equal(cpUnrelated?.valid, true);
      assert.ok(cpUnrelated?.summaryText?.includes(keepMarker));

      // Non-shredded compartment remains fully intact
      const keepHits = memStore.searchMemory(
        { query: keepMarker },
        { actorId: "agent:work", spaceId: "spc_keep" },
      );
      assert.equal(keepHits.length, 1);
    } finally {
      memStore.close();
      kernel.close();
    }

    // Raw binary byte scan across BOTH kernel.sqlite* and memory.sqlite* (main + WAL + SHM + FTS5 shadows)
    assert.equal(scanDbFilesForMarker(dir, "kernel.sqlite", secretMarker), 0);
    assert.equal(scanDbFilesForMarker(dir, "kernel.sqlite", secretCjk), 0);
    assert.equal(scanDbFilesForMarker(dir, "memory.sqlite", secretMarker), 0);
    assert.equal(scanDbFilesForMarker(dir, "memory.sqlite", secretCjk), 0);
    // Positive control: keepMarker still exists in memory.sqlite
    assert.ok(scanDbFilesForMarker(dir, "memory.sqlite", keepMarker) > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("MEM-4: memory_suppressions blocks forbidden inferences while honoring scope boundaries", () => {
  const store = new MemoryProjectionStore({ nowMs: () => T0 });
  try {
    store.addSuppression({
      id: "sup_salary",
      compartmentId: "cmp_hr",
      scope: "space",
      spaceId: "spc_work",
      topicPattern: "compensation band",
      reason: "User forbade inferring salary bands",
      createdBy: "human:lev",
    });

    // Inferred memory matching pattern in spc_work is rejected
    assert.throws(
      () =>
        store.upsertEntry({
          compartmentId: "cmp_hr",
          scope: "space",
          spaceId: "spc_work",
          layer: "L1",
          title: "Estimated compensation band",
          content: "Inferred senior compensation band from public postings.",
          provenance: "inferred",
          evidenceQuote: "Public posting range.",
          confidence: 0.6,
        }),
      MemorySuppressedError,
    );

    // Explicit stated entry is allowed when blockAllProvenance=false
    const stated = store.upsertEntry({
      compartmentId: "cmp_hr",
      scope: "space",
      spaceId: "spc_work",
      layer: "L1",
      title: "Explicit compensation band policy",
      content: "User directly stated the published compensation band.",
      provenance: "stated",
      evidenceQuote: "Published handbook page 4.",
      confidence: 0.95,
    });
    assert.equal(stated.provenance, "stated");

    // Retroactive suppression hides previously stored inferred memory from search
    store.upsertEntry({
      id: "mem_retro_inf",
      compartmentId: "cmp_hr",
      scope: "space",
      spaceId: "spc_work",
      layer: "L1",
      title: "Personality inference",
      content: "Inferred Myers-Briggs temperament profile.",
      provenance: "inferred",
      evidenceQuote: "Observed phrasing.",
      confidence: 0.5,
    });
    assert.equal(
      store.searchMemory({ query: "temperament" }, { actorId: "agent:work", spaceId: "spc_work" }).length,
      1,
    );
    store.addSuppression({
      compartmentId: "cmp_hr",
      scope: "global",
      topicPattern: "temperament",
      reason: "No psychological profiling",
      createdBy: "human:lev",
    });
    assert.equal(
      store.searchMemory({ query: "temperament" }, { actorId: "agent:work", spaceId: "spc_work" }).length,
      0,
    );
  } finally {
    store.close();
  }
});

test("MEM-5: L0/L1/L2 dynamic window budgets clamp exact formulas, emit compact L1 + truncatedCount, and handle FTS5 special chars + CJK", () => {
  // Exact window budget scaling formulas:
  // L0 = clamp(round(W * 0.01), 300, 1200)
  // L1 = clamp(round(W * 0.015), 400, 2400)
  assert.deepStrictEqual(computeMemoryBudgets(8_000), {
    contextWindowTokens: 8_000,
    l0BudgetTokens: 300,
    l1BudgetTokens: 400,
  });
  assert.deepStrictEqual(computeMemoryBudgets(100_000), {
    contextWindowTokens: 100_000,
    l0BudgetTokens: 1000,
    l1BudgetTokens: 1500,
  });
  assert.deepStrictEqual(computeMemoryBudgets(128_000), {
    contextWindowTokens: 128_000,
    l0BudgetTokens: 1200,
    l1BudgetTokens: 1920,
  });
  assert.deepStrictEqual(computeMemoryBudgets(200_000), {
    contextWindowTokens: 200_000,
    l0BudgetTokens: 1200,
    l1BudgetTokens: 2400,
  });
  assert.deepStrictEqual(computeMemoryBudgets(1_048_576), {
    contextWindowTokens: 1_048_576,
    l0BudgetTokens: 1200,
    l1BudgetTokens: 2400,
  });

  const store = new MemoryProjectionStore({ nowMs: () => T0 });
  try {
    // Populate 20 L0 entries and 45 L1 entries to force budget truncation on small window W=8000
    for (let i = 1; i <= 20; i++) {
      store.upsertEntry({
        id: `l0_${i}`,
        compartmentId: "cmp_s",
        scope: "space",
        spaceId: "spc_budget",
        layer: "L0",
        title: `Core Constraint ${i}`,
        content: `Always uphold strict invariant number ${i} with deterministic auditability across restarts.`,
        provenance: "stated",
        evidenceQuote: `Invariant ${i} approved in architecture review.`,
        confidence: 0.9 - i * 0.01,
        pinned: i <= 2,
      });
    }
    for (let i = 1; i <= 45; i++) {
      store.upsertEntry({
        id: `l1_${i}`,
        compartmentId: "cmp_s",
        scope: "space",
        spaceId: "spc_budget",
        layer: "L1",
        title: `Project Milestone ${i}\nWith Newline`,
        content: `Detailed status note ${i} covering architecture milestones, 联动碎钥测试, and validation gates.`,
        provenance: "verified",
        evidenceQuote: `Milestone ${i} log entry.`,
        confidence: 0.95 - i * 0.01,
        tags: [`tag${i}`, "v02"],
      });
    }

    const l0Small = store.assembleL0(8_000, { actorId: "agent:work", spaceId: "spc_budget" });
    assert.equal(l0Small.budgetTokens, 300);
    assert.ok(l0Small.usedTokens <= 300, `L0 usedTokens ${l0Small.usedTokens} exceeded 300`);
    assert.ok(l0Small.entries.length > 0);
    assert.ok(l0Small.truncatedCount > 0);
    // Pinned items appear first
    assert.equal(l0Small.entries[0].pinned, true);

    const l1Small = store.assembleL1(8_000, { actorId: "agent:work", spaceId: "spc_budget" });
    assert.equal(l1Small.budgetTokens, 400);
    assert.ok(l1Small.usedTokens <= 400, `L1 usedTokens ${l1Small.usedTokens} exceeded 400`);
    assert.ok(l1Small.items.length > 0);
    assert.ok(l1Small.truncatedCount > 0);
    assert.equal(l1Small.items.length + l1Small.truncatedCount, 45);
    assert.ok(l1Small.overflowHint?.includes(`+${l1Small.truncatedCount}`));
    // Every L1 catalog item is strictly single-line
    for (const item of l1Small.items) {
      assert.equal(item.line.includes("\n"), false);
    }

    // Larger model window yields strictly more L1 items
    const l1Large = store.assembleL1(200_000, { actorId: "agent:work", spaceId: "spc_budget" });
    assert.equal(l1Large.budgetTokens, 2400);
    assert.ok(l1Large.usedTokens <= 2400);
    assert.ok(l1Large.items.length > l1Small.items.length);

    // L2 tools: FTS5 special syntax characters never crash, CJK substring works, readMemoryEvidence returns quote
    const specialHits = store.searchMemory(
      { query: `milestone: (1) OR NOT "invalid*` },
      { actorId: "agent:work", spaceId: "spc_budget" },
    );
    assert.ok(specialHits.length > 0);

    const cjkHits = store.searchMemory(
      { query: "联动碎钥" },
      { actorId: "agent:work", spaceId: "spc_budget" },
    );
    assert.ok(cjkHits.length > 0);

    const evidence = store.readMemoryEvidence("l1_1", { actorId: "agent:work", spaceId: "spc_budget" });
    assert.equal(evidence?.evidenceQuote, "Milestone 1 log entry.");
    assert.equal(evidence?.revision, 1);

    // Real-name audit log captures L0, L1, and L2 operations
    const allLogs = store.queryAccessLog({ actorId: "agent:work" });
    const layers = new Set(allLogs.map((l) => l.layer));
    assert.deepStrictEqual([...layers].sort(), ["L0", "L1", "L2"]);
  } finally {
    store.close();
  }
});

test("MEM-6: Blocks foreign-spaceId global/bot leaks, preserves conversation/bot isolation under allowCrossSpace, and hides superseded rows on direct read", () => {
  let now = T0;
  const store = new MemoryProjectionStore({ nowMs: () => now });
  try {
    // B1: global and bot entries carrying a foreign spaceId MUST NOT leak into Space A without allowCrossSpace
    store.upsertEntry({
      id: "m_bot_foreign_space",
      compartmentId: "cmp_b",
      scope: "bot",
      botId: "bot_1",
      spaceId: "space_B",
      layer: "L1",
      title: "Bot note tagged space B",
      content: "ZEBRA_ISOLATION_TOKEN from Space B bot scope",
      provenance: "stated",
      evidenceQuote: "Space B bot evidence",
      confidence: 0.9,
    });
    store.upsertEntry({
      id: "m_global_foreign_space",
      compartmentId: "cmp_b",
      scope: "global",
      spaceId: "space_B",
      layer: "L0",
      title: "Global note tagged space B",
      content: "ZEBRA_ISOLATION_TOKEN from Space B global scope",
      provenance: "stated",
      evidenceQuote: "Space B global evidence",
      confidence: 0.9,
    });

    const ctxA = { actorId: "agent:work", spaceId: "space_A", conversationId: "conv_me", botId: "bot_1" };
    assert.deepStrictEqual(
      store.searchMemory({ query: "ZEBRA_ISOLATION_TOKEN" }, ctxA).map((h) => h.entry.id),
      [],
    );
    assert.deepStrictEqual(
      store.assembleL0(128_000, ctxA).entries.map((e) => e.id),
      [],
    );
    assert.deepStrictEqual(
      store.assembleL1(128_000, ctxA).items.map((i) => i.id),
      [],
    );
    assert.throws(() => store.openMemory("m_bot_foreign_space", ctxA), CrossSpaceMemoryAccessError);
    assert.throws(() => store.openMemory("m_global_foreign_space", ctxA), CrossSpaceMemoryAccessError);

    // Explicit allowCrossSpace: true accesses them AND logs cross_space = 1
    const crossHits = store.searchMemory(
      { query: "ZEBRA_ISOLATION_TOKEN" },
      { ...ctxA, allowCrossSpace: true },
    );
    assert.deepStrictEqual(
      crossHits.map((h) => h.entry.id).sort(),
      ["m_bot_foreign_space", "m_global_foreign_space"],
    );
    assert.ok(store.queryAccessLog({ crossSpaceOnly: true }).some((l) => l.allowed && l.targetMemoryId === "m_bot_foreign_space"));

    // B2: allowCrossSpace MUST NOT bypass conversation or bot scope within the same space
    store.upsertEntry({
      id: "m_conv_other",
      compartmentId: "cmp_a",
      scope: "conversation",
      spaceId: "space_A",
      conversationId: "conv_other",
      layer: "L1",
      title: "Other convo private",
      content: "CONVO_PRIVATE_DATA",
      provenance: "stated",
      evidenceQuote: "Other conversation quote",
      confidence: 0.9,
    });
    store.upsertEntry({
      id: "m_bot_other",
      compartmentId: "cmp_a",
      scope: "botInSpace",
      spaceId: "space_A",
      botId: "bot_other",
      layer: "L1",
      title: "Other bot private",
      content: "BOT_PRIVATE_DATA",
      provenance: "stated",
      evidenceQuote: "Other bot quote",
      confidence: 0.9,
    });
    assert.equal(store.openMemory("m_conv_other", { ...ctxA, allowCrossSpace: true }), null);
    assert.equal(store.openMemory("m_bot_other", { ...ctxA, allowCrossSpace: true }), null);
    assert.equal(store.readMemoryEvidence("m_conv_other", { ...ctxA, allowCrossSpace: true }), null);
    assert.equal(store.readMemoryEvidence("m_bot_other", { ...ctxA, allowCrossSpace: true }), null);

    // Superseded revision does not resurface via openMemory unless includeHistory: true
    store.upsertEntry({
      id: "m_hist_v1",
      lineageId: "lin_hist",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "space_A",
      layer: "L1",
      title: "Old version",
      content: "Superseded value",
      provenance: "stated",
      evidenceQuote: "v1 quote",
      confidence: 0.8,
    });
    now += 1000;
    store.upsertEntry({
      id: "m_hist_v2",
      lineageId: "lin_hist",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "space_A",
      layer: "L1",
      title: "New version",
      content: "Current head value",
      provenance: "stated",
      evidenceQuote: "v2 quote",
      confidence: 0.95,
    });
    assert.equal(store.openMemory("m_hist_v1", ctxA), null);
    assert.equal(store.openMemory("m_hist_v1", ctxA, { includeHistory: true })?.id, "m_hist_v1");
    assert.equal(store.openMemory("m_hist_v2", ctxA)?.id, "m_hist_v2");
  } finally {
    store.close();
  }
});

test("MEM-7: purgeCompartmentProjection fails closed with IncompletePurgeError when a concurrent reader blocks WAL truncation, then succeeds on retry with 0 bytes left", () => {
  const dir = makeTempDir("silan-mem-wal-busy-");
  const dbPath = path.join(dir, "memory.sqlite");
  const marker = "CONCURRENT_READER_WAL_MARKER_88214";

  try {
    const store = new MemoryProjectionStore({ dbPath, nowMs: () => T0 });
    const reader = new DatabaseSync(dbPath);
    try {
      store.upsertEntry({
        id: "m_wal_1",
        compartmentId: "cmp_busy",
        scope: "global",
        layer: "L0",
        title: "Busy WAL entry",
        content: `Sensitive payload ${marker}`,
        provenance: "stated",
        evidenceQuote: `Evidence ${marker}`,
        confidence: 0.9,
      });

      // Hold an open read transaction on a second connection to block WAL TRUNCATE
      reader.exec("BEGIN");
      reader.prepare("SELECT COUNT(*) FROM memory_entries").get();

      assert.throws(() => store.purgeCompartmentProjection("cmp_busy"), IncompletePurgeError);

      // Once concurrent reader releases its snapshot, idempotent retry completes cleanly
      reader.exec("COMMIT");
      reader.close();

      const retryRes = store.purgeCompartmentProjection("cmp_busy");
      assert.equal(retryRes.compartmentId, "cmp_busy");
    } finally {
      store.close();
    }

    assert.equal(scanDbFilesForMarker(dir, "memory.sqlite", marker), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
