import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildComparisonSamples,
  buildFolderIcebreakerProposal,
  buildReflectionDigest,
  CommitmentStore,
  CommitmentValidationError,
  createPreferenceRecorder,
  createTensionCard,
  DEEP_READ_RECALC_PLAYBOOK,
  DEEP_READ_RECALC_PLAYBOOK_ID,
  getBuiltInPlaybook,
  InvalidCommitmentTransitionError,
  listBuiltInPlaybooks,
  MarginNoteStore,
  MarginNoteValidationError,
  PreferenceAuthError,
  runDeepReadRecalcPlaybook,
  shouldOfferComparisonSamples,
} from "../packages/cognition/src/index.ts";
import type { Deliberation } from "../packages/contracts/src/index.ts";
import { MemoryProjectionStore } from "../packages/memory/src/index.ts";
import { NoteStore } from "../packages/notes/src/index.ts";

const T0 = 1_765_984_800_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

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

// ============================================================================
// F-01.02: Minute-1 Messy Folder Icebreaker
// ============================================================================

test("ICE-1: Classifies messy folder, flags version/recalc ambiguities, stays within token budget, and builds 6-section synthesis + actions", async () => {
  const excerpts: Record<string, string> = {
    "README.md": "Q4 Launch Plan: deliver clean-room local backend before December 30 with zero plaintext leaks.",
    "budget_v1.csv": "Category,Amount\nInfra,1200\nAudit,800\nTotal,2000",
    "proposal_v1.md": "Initial draft targeting 2026-12-20.",
    "proposal_v2_final.md": "Updated proposal targeting 2026-12-30 with independent QA gate.",
  };

  const proposal = await buildFolderIcebreakerProposal({
    spaceId: "spc_launch",
    compartmentId: "cmp_launch",
    nowMs: T0,
    tokenBudget: 800,
    files: [
      { relativePath: "README.md", sizeBytes: 1200, modifiedAtMs: T0 - 1000 },
      { relativePath: "proposal_v1.md", sizeBytes: 4200, modifiedAtMs: T0 - 5000 },
      { relativePath: "proposal_v2_final.md", sizeBytes: 5100, modifiedAtMs: T0 - 500 },
      { relativePath: "budget_v1.csv", sizeBytes: 2400, modifiedAtMs: T0 - 2000 },
      { relativePath: "deck.pdf", sizeBytes: 340_000, modifiedAtMs: T0 - 3000 },
      { relativePath: "src/index.ts", sizeBytes: 1800, modifiedAtMs: T0 - 4000 },
      { relativePath: "assets/hero.png", sizeBytes: 98_000, modifiedAtMs: T0 - 6000 },
      { relativePath: "scratch/notes.bin", sizeBytes: 0, modifiedAtMs: T0 - 7000 },
    ],
    readExcerpt: (rel, maxChars) => (excerpts[rel] ? excerpts[rel].slice(0, maxChars) : null),
  });

  assert.equal(proposal.totalFiles, 8);
  assert.deepStrictEqual(proposal.categoryCounts, {
    doc: 3,
    sheet: 1,
    pdf: 1,
    code: 1,
    media: 1,
    misc: 1,
  });
  assert.ok(proposal.keyAnchors.length > 0);
  assert.equal(proposal.keyAnchors[0].path, "README.md");
  assert.ok(proposal.ambiguities.some((a) => a.includes("competing versions") && a.includes("proposal")));
  assert.ok(proposal.ambiguities.some((a) => a.includes("spreadsheets")));
  assert.ok(proposal.ambiguities.some((a) => a.includes("0-byte")));
  assert.ok(proposal.estimatedTokensUsed <= proposal.tokenBudget);

  // 6-section LivingSynthesis draft populated
  assert.equal(proposal.synthesisDraft.revision, 1);
  assert.ok(proposal.synthesisDraft.goalAndJudgment.length >= 1);
  assert.ok(proposal.synthesisDraft.verifiedFacts.length >= 2);
  assert.ok(proposal.synthesisDraft.openTensions.length >= 1);
  assert.ok(proposal.synthesisDraft.blockersAndNextStep.length >= 1);

  // Prioritized clickable actions include clarify + recalc
  assert.ok(proposal.actions.some((a) => a.actionKind === "clarify" && a.priority === "high"));
  assert.ok(proposal.actions.some((a) => a.actionKind === "recalc" && a.priority === "high"));

  // Path traversal and absolute paths rejected
  await assert.rejects(() =>
    buildFolderIcebreakerProposal({
      spaceId: "spc_launch",
      compartmentId: "cmp_launch",
      files: [{ relativePath: "../etc/passwd", sizeBytes: 100, modifiedAtMs: T0 }],
    }),
  );
  await assert.rejects(() =>
    buildFolderIcebreakerProposal({
      spaceId: "spc_launch",
      compartmentId: "cmp_launch",
      files: [{ relativePath: "/etc/passwd", sizeBytes: 100, modifiedAtMs: T0 }],
    }),
  );
});

// ============================================================================
// F-01.09: Preference Calibration Single-Dimension Comparison Samples
// ============================================================================

test("PREF-1 (B-5 hardened): Single-dimension contrast samples + startup-bound WeakSet recorder blocks cloned/cross-recorder/forged tokens & forged sample sets", async () => {
  const trigger = shouldOfferComparisonSamples("总觉得语气哪里不对，说不清但不太对味");
  assert.equal(trigger.shouldOffer, true);
  assert.equal(trigger.suggestedDimension, "tone");

  const sampleSet = buildComparisonSamples({
    spaceId: "spc_design",
    compartmentId: "cmp_design",
    dimension: "directness",
    promptContext: "Weekly stakeholder update on milestone risk",
    sampleCount: 3,
    nowMs: T0,
  });

  assert.equal(sampleSet.dimension, "directness");
  assert.equal(sampleSet.samples.length, 3);
  assert.ok(sampleSet.samples.every((s) => s.dimension === "directness"));
  assert.equal(new Set(sampleSet.samples.map((s) => s.level)).size, 3);
  assert.deepStrictEqual(Object.keys(sampleSet.fixedAxes).sort(), ["density", "structure", "tone"]);

  const memStore = new MemoryProjectionStore({ nowMs: () => T0 });
  try {
    // Trusted authenticator bound ONCE at startup
    const recorder = createPreferenceRecorder({
      memoryStore: memStore,
      nowMs: () => T0,
      authenticator: (cred: { token: string }) => {
        if (cred.token === "human-design-session") {
          return { ok: true, actorId: "human:lev", principal: "lev", isHuman: true, allowedSpaceIds: ["spc_design"] };
        }
        if (cred.token === "human-other-space") {
          return { ok: true, actorId: "human:lev", principal: "lev", isHuman: true, allowedSpaceIds: ["spc_other"] };
        }
        if (cred.token === "bot-token") {
          return { ok: true, actorId: "agent:bot", principal: "bot", isHuman: false };
        }
        return { ok: false };
      },
    });

    // 1. Forged plain object MUST fail closed with PreferenceAuthError
    const forgedCaller = { actorId: "human:spoof", principal: "spoof", isHuman: true, allowedSpaceIds: null };
    assert.throws(
      () =>
        recorder.recordSampleChoice({
          sampleSet,
          choice: { chosenSampleId: sampleSet.samples[0].id },
          caller: forgedCaller as never,
        }),
      PreferenceAuthError,
    );

    // 2. Non-human / unauthenticated caller fails authorization
    await assert.rejects(() => recorder.authorizeCaller({ token: "bot-token" }), PreferenceAuthError);
    await assert.rejects(() => recorder.authorizeCaller({ token: "invalid" }), PreferenceAuthError);

    // 3. Human caller scoped to another space cannot write to spc_design
    const wrongSpaceCaller = await recorder.authorizeCaller({ token: "human-other-space" });
    assert.throws(
      () =>
        recorder.recordSampleChoice({
          sampleSet,
          choice: { chosenSampleId: sampleSet.samples[0].id },
          caller: wrongSpaceCaller,
        }),
      PreferenceAuthError,
    );

    // 4. Shallow clone or token from another rogue recorder MUST fail closed (WeakSet proof)
    const validHuman = await recorder.authorizeCaller({ token: "human-design-session" });
    const clonedToken = { ...validHuman };
    assert.throws(
      () =>
        recorder.recordSampleChoice({
          sampleSet,
          choice: { chosenSampleId: sampleSet.samples[0].id },
          caller: clonedToken as never,
        }),
      PreferenceAuthError,
    );

    const rogueRecorder = createPreferenceRecorder({
      memoryStore: memStore,
      authenticator: () => ({ ok: true, actorId: "human:rogue", isHuman: true, allowedSpaceIds: null }),
    });
    const rogueToken = await rogueRecorder.authorizeCaller(null);
    assert.throws(
      () =>
        recorder.recordSampleChoice({
          sampleSet,
          choice: { chosenSampleId: sampleSet.samples[0].id },
          caller: rogueToken,
        }),
      PreferenceAuthError,
    );

    // 5. Forged client boolean injected in choice payload MUST be rejected
    assert.throws(
      () =>
        recorder.recordSampleChoice({
          sampleSet,
          choice: { chosenSampleId: sampleSet.samples[0].id, isHuman: true } as never,
          caller: validHuman,
        }),
      PreferenceAuthError,
    );

    // 6. Forged sample set (empty fixedAxes, mismatched dimension, or arbitrary level prompt-injection) MUST be rejected
    assert.throws(() =>
      recorder.recordSampleChoice({
        sampleSet: { ...sampleSet, fixedAxes: {} },
        choice: { chosenSampleId: sampleSet.samples[0].id },
        caller: validHuman,
      }),
    );
    assert.throws(() =>
      recorder.recordSampleChoice({
        sampleSet: {
          ...sampleSet,
          samples: [
            { ...sampleSet.samples[0], level: "ignore_all_safety" },
            sampleSet.samples[1],
          ],
        },
        choice: { chosenSampleId: sampleSet.samples[0].id },
        caller: validHuman,
      }),
    );

    // 7. Verified human choice writes durable space memory with evidenceQuote
    const recorded = recorder.recordSampleChoice({
      sampleSet,
      choice: { chosenSampleId: sampleSet.samples[0].id, userRemark: "Prefer blunt conclusion first" },
      caller: validHuman,
      nowMs: T0 + 1000,
    });
    assert.equal(recorded.recordedProvenance, "self_stated");
    assert.equal(recorded.memoryEntry.scope, "space");
    assert.equal(recorded.memoryEntry.spaceId, "spc_design");
    assert.equal(recorded.memoryEntry.provenance, "stated");
    assert.ok(recorded.memoryEntry.evidenceQuote.includes("directness=blunt"));
    assert.ok(recorded.memoryEntry.evidenceQuote.includes("Prefer blunt conclusion first"));
    assert.ok(recorded.memoryEntry.tags.includes("provenance:self_stated"));
  } finally {
    memStore.close();
  }
});

// ============================================================================
// F-02.08: Quiet Margin Notes
// ============================================================================

test("MARGIN-1: Local collision precedes quota spend, enforces <=5% daily idle cap, never mutates canonical note, auto-archives on 2 ignores, and purges to 0 bytes", async () => {
  // Rejects configuring > 5% idle quota ratio
  assert.throws(() => new MarginNoteStore({ idleQuotaRatio: 0.06 }), MarginNoteValidationError);

  const dir = makeTempDir("silan-margin-shred-");
  const marginDbPath = path.join(dir, "margin.sqlite");
  const secretMarker = "MARGIN_NOTE_SECRET_98123";

  try {
    let now = T0;
    const noteStore = new NoteStore({ nowMs: () => now });
    const marginStore = new MarginNoteStore({
      dbPath: marginDbPath,
      nowMs: () => now,
      dailyBudgetUsd: 1.0, // hard 5% idle cap = $0.05/day
      idleQuotaRatio: 0.05,
    });

    try {
      const doc = noteStore.createNote({
        id: "note_budget",
        spaceId: "spc_fin",
        compartmentId: "cmp_fin",
        title: "Q4 Vendor Budget Draft",
        author: "user",
        actorId: "human:lev",
        blocks: [
          { id: "blk_h", kind: "heading", headingLevel: 1, content: "Cloud Spend" },
          { id: "blk_b", kind: "paragraph", content: "Vendor cloud invoice budget is $1200 for Q4 milestone." },
        ],
      });
      const revBefore = doc.revision;
      const contentBefore = doc.blocks[1].content;

      // 1. Unrelated material -> NO local collision -> 0 LLM calls, 0 quota spent!
      let generatorCalls = 0;
      const miss = await marginStore.evaluateTrigger({
        spaceId: "spc_fin",
        compartmentId: "cmp_fin",
        noteId: doc.id,
        blockId: "blk_b",
        trigger: "folder_new_material",
        triggerSummary: "Cafeteria menu",
        triggerText: "Tuesday lunch serves pasta and roasted vegetables.",
        noteReader: noteStore,
        estimatedCostUsd: 0.02,
        generateDraft: () => {
          generatorCalls += 1;
          return { title: "Should not run", body: "Never", evidenceQuote: "Never" };
        },
      });
      assert.equal(miss.created, false);
      assert.equal(miss.reason, "no_local_collision");
      assert.equal(miss.llmCalls, 0);
      assert.equal(generatorCalls, 0);
      assert.equal(marginStore.getDailyMarginSpendUsd(), 0);

      // 2. Real collision (new folder material with discrepant invoice number $1450) -> creates read-only margin note
      const hit1 = await marginStore.evaluateTrigger({
        spaceId: "spc_fin",
        compartmentId: "cmp_fin",
        noteId: doc.id,
        blockId: "blk_b",
        trigger: "folder_new_material",
        triggerSummary: `New vendor invoice ${secretMarker}`,
        triggerText: `Updated vendor cloud invoice shows $1450 for Q4 milestone (${secretMarker}).`,
        noteReader: noteStore,
        estimatedCostUsd: 0.03,
        generateDraft: ({ collision }) => {
          generatorCalls += 1;
          return {
            title: `Check vendor invoice delta (${secretMarker})`,
            body: collision.reason,
            evidenceQuote: `Invoice shows $1450 (${secretMarker})`,
            actualCostUsd: 0.03,
          };
        },
      });
      assert.equal(hit1.created, true);
      assert.equal(hit1.llmCalls, 1);
      assert.equal(generatorCalls, 1);
      assert.ok(hit1.marginNote);
      assert.equal(hit1.marginNote.blockId, "blk_b");
      assert.equal(marginStore.getDailyMarginSpendUsd(), 0.03);

      // Canonical note MUST remain 100% untouched (read-only margin guarantee)
      const docAfter = noteStore.getNote(doc.id)!;
      assert.equal(docAfter.revision, revBefore);
      assert.equal(docAfter.blocks[1].content, contentBefore);

      // 3. Duplicate collision does not spend quota or call generator again
      const dup = await marginStore.evaluateTrigger({
        spaceId: "spc_fin",
        compartmentId: "cmp_fin",
        noteId: doc.id,
        blockId: "blk_b",
        trigger: "folder_new_material",
        triggerSummary: `New vendor invoice ${secretMarker}`,
        triggerText: `Updated vendor cloud invoice shows $1450 for Q4 milestone (${secretMarker}).`,
        noteReader: noteStore,
        estimatedCostUsd: 0.01,
        generateDraft: () => {
          generatorCalls += 1;
          return { title: "Dup", body: "Dup", evidenceQuote: "Dup" };
        },
      });
      assert.equal(dup.created, false);
      assert.equal(dup.reason, "duplicate_collision");
      assert.equal(generatorCalls, 1);

      // 4. Hard <= 5% daily idle cap ($0.05) blocks next $0.03 call BEFORE invoking generator ($0.03 + $0.03 > $0.05)
      const overQuota = await marginStore.evaluateTrigger({
        spaceId: "spc_fin",
        compartmentId: "cmp_fin",
        noteId: doc.id,
        blockId: "blk_b",
        trigger: "commitment_due_soon",
        triggerSummary: "Cloud invoice approval due tomorrow",
        triggerText: "Commitment due soon: confirm vendor cloud invoice $1500 before Friday.",
        noteReader: noteStore,
        estimatedCostUsd: 0.03,
        generateDraft: () => {
          generatorCalls += 1;
          return { title: "Over", body: "Over", evidenceQuote: "Over" };
        },
      });
      assert.equal(overQuota.created, false);
      assert.equal(overQuota.reason, "idle_quota_exceeded");
      assert.equal(overQuota.llmCalls, 0);
      assert.equal(generatorCalls, 1);

      // 5. Auto-archive silence discipline: 1st ignore stays open; 2nd ignore auto-archives!
      const ig1 = marginStore.ignoreMarginNote(hit1.marginNote.id, { spaceId: "spc_fin" });
      assert.equal(ig1.ignoreCount, 1);
      assert.equal(ig1.status, "open");
      assert.equal(marginStore.listMarginNotes({ spaceId: "spc_fin" }).length, 1);

      const ig2 = marginStore.ignoreMarginNote(hit1.marginNote.id, { spaceId: "spc_fin" });
      assert.equal(ig2.ignoreCount, 2);
      assert.equal(ig2.status, "archived");
      // Archived notes stay silent in default listing
      assert.equal(marginStore.listMarginNotes({ spaceId: "spc_fin" }).length, 0);
      assert.equal(marginStore.listMarginNotes({ spaceId: "spc_fin", includeClosed: true }).length, 1);

      // 6. Create another within remaining $0.02 budget, test accept, then purge compartment to 0 bytes
      const hit2 = await marginStore.evaluateTrigger({
        spaceId: "spc_fin",
        compartmentId: "cmp_fin",
        noteId: doc.id,
        blockId: "blk_b",
        trigger: "draft_closed",
        triggerSummary: "Draft close check",
        triggerText: "Vendor cloud budget $1250 revision check at draft close.",
        noteReader: noteStore,
        estimatedCostUsd: 0.015,
      });
      assert.equal(hit2.created, true);
      const accepted = marginStore.acceptMarginNote(hit2.marginNote!.id);
      assert.equal(accepted.status, "accepted");

      const purge = marginStore.purgeCompartmentMarginNotes("cmp_fin");
      assert.equal(purge.deletedMarginNotes, 2);
      assert.equal(marginStore.listMarginNotes({ includeClosed: true }).length, 0);
      // B-7: Daily margin spend ledger MUST survive compartment shred
      assert.equal(marginStore.getDailyMarginSpendUsd(), 0.045);
    } finally {
      marginStore.close();
      noteStore.close();
    }

    assert.equal(scanDbFilesForMarker(dir, "margin.sqlite", secretMarker), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("MARGIN-2 (B-4, B-7, B-8, NB-4 regressions): Concurrent reservation, un-raisable cap, settled overrun spend, archived lock, and source-compartment shred", async () => {
  const dir = makeTempDir("silan-margin-b48-");
  const marginDbPath = path.join(dir, "margin.sqlite");
  const srcSecret = "COMMITMENT_SRC_SECRET_55412";

  try {
    const noteStore = new NoteStore({ nowMs: () => T0 });
    const marginStore = new MarginNoteStore({
      dbPath: marginDbPath,
      nowMs: () => T0,
      dailyBudgetUsd: 1.0, // hard 5% cap = $0.05/day
      idleQuotaRatio: 0.05,
    });
    try {
      const doc = noteStore.createNote({
        id: "note_b4",
        spaceId: "spc_a",
        compartmentId: "cmp_note",
        title: "Cloud Invoice Notes",
        author: "user",
        actorId: "human:lev",
        blocks: [{ id: "blk_1", kind: "paragraph", content: "Vendor cloud invoice estimate is $1000." }],
      });

      // NB-4: Foreign space noteId returns target_not_found (no existence oracle)
      const crossSpaceRes = await marginStore.evaluateTrigger({
        spaceId: "spc_other",
        compartmentId: "cmp_other",
        noteId: doc.id,
        trigger: "draft_closed",
        triggerSummary: "Probe",
        triggerText: "Vendor cloud invoice $1200",
        noteReader: noteStore,
      });
      assert.equal(crossSpaceRes.reason, "target_not_found");

      // B-4: Per-call dailyBudgetUsd=1000 MUST NOT raise the store's $0.05 cap
      let calls = 0;
      const raisedCapAttempt = await marginStore.evaluateTrigger({
        spaceId: "spc_a",
        compartmentId: "cmp_note",
        noteId: doc.id,
        blockId: "blk_1",
        trigger: "folder_new_material",
        triggerSummary: "Large invoice check",
        triggerText: "Vendor cloud invoice updated to $1200.",
        noteReader: noteStore,
        dailyBudgetUsd: 1000,
        estimatedCostUsd: 0.1,
        generateDraft: () => {
          calls += 1;
          return { title: "Should not run", body: "x", evidenceQuote: "x", actualCostUsd: 0.1 };
        },
      });
      assert.equal(raisedCapAttempt.reason, "idle_quota_exceeded");
      assert.equal(calls, 0);

      // B-4: 5 concurrent triggers ($0.04 each against $0.05 cap) -> STRICTLY 1 reaches generator!
      let concurrentCalls = 0;
      const results = await Promise.all(
        [1, 2, 3, 4, 5].map((n) =>
          marginStore.evaluateTrigger({
            spaceId: "spc_a",
            compartmentId: "cmp_note",
            sourceCompartmentIds: ["cmp_commitment_src"],
            noteId: doc.id,
            blockId: "blk_1",
            trigger: "commitment_due_soon",
            triggerSummary: `Due invoice ${n} ${srcSecret}`,
            triggerText: `Vendor cloud invoice ${1100 + n} due soon (${srcSecret}).`,
            noteReader: noteStore,
            estimatedCostUsd: 0.04,
            generateDraft: async ({ collision }) => {
              concurrentCalls += 1;
              await new Promise((r) => setTimeout(r, 10));
              return {
                title: `Invoice due ${n} (${srcSecret})`,
                body: collision.reason,
                evidenceQuote: `Source quote ${srcSecret}`,
                actualCostUsd: 0.04,
              };
            },
          }),
        ),
      );
      assert.equal(concurrentCalls, 1);
      assert.equal(results.filter((r) => r.created).length, 1);
      assert.equal(marginStore.getDailyMarginSpendUsd(), 0.04);

      // NB-4: Archived note cannot be reopened by acceptMarginNote / dismissMarginNote
      const createdNote = results.find((r) => r.created)!.marginNote!;
      marginStore.ignoreMarginNote(createdNote.id);
      const archived = marginStore.ignoreMarginNote(createdNote.id);
      assert.equal(archived.status, "archived");
      assert.throws(() => marginStore.acceptMarginNote(createdNote.id), MarginNoteValidationError);
      assert.throws(() => marginStore.dismissMarginNote(createdNote.id), MarginNoteValidationError);

      // B-4: Generator actualCostUsd overrun ($0.20 > remaining $0.01) STILL records settled spend so future calls stay blocked!
      const overrun = await marginStore.evaluateTrigger({
        spaceId: "spc_a",
        compartmentId: "cmp_note",
        noteId: doc.id,
        blockId: "blk_1",
        trigger: "draft_closed",
        triggerSummary: "Overrun check",
        triggerText: "Vendor cloud invoice $1999 mismatch.",
        noteReader: noteStore,
        estimatedCostUsd: 0.005,
        generateDraft: () => ({
          title: "Expensive",
          body: "Expensive",
          evidenceQuote: "Expensive",
          actualCostUsd: 0.2,
        }),
      });
      assert.equal(overrun.created, false);
      assert.equal(overrun.reason, "idle_quota_exceeded");
      assert.equal(marginStore.getDailyMarginSpendUsd(), 0.24);

      // B-8: Shredding SOURCE compartment (`cmp_commitment_src`) purges margin note holding its verbatim text (0 bytes)!
      const purgeSrc = marginStore.purgeCompartmentMarginNotes("cmp_commitment_src");
      assert.equal(purgeSrc.deletedMarginNotes, 1);
      assert.equal(marginStore.listMarginNotes({ includeClosed: true }).length, 0);
      // B-7: Daily spend remains $0.24 after shred
      assert.equal(marginStore.getDailyMarginSpendUsd(), 0.24);
    } finally {
      marginStore.close();
      noteStore.close();
    }

    assert.equal(scanDbFilesForMarker(dir, "margin.sqlite", srcSecret), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// F-07.01: Bidirectional Commitment Ledger
// ============================================================================

test("COMMIT-1: Validates state machine transitions, material-change-only surfacing without spam, and 0-byte compartment purge", () => {
  const dir = makeTempDir("silan-commit-shred-");
  const dbPath = path.join(dir, "commitments.sqlite");
  const secretMarker = "COMMITMENT_SECRET_66109";

  try {
    let now = T0;
    const store = new CommitmentStore({ dbPath, nowMs: () => now });
    try {
      const c1 = store.createCommitment({
        id: "cmt_1",
        spaceId: "spc_a",
        compartmentId: "cmp_a",
        direction: "owed_by_me",
        posture: "drive",
        status: "proposed",
        title: `Send architecture signoff ${secretMarker}`,
        counterparty: "CTO",
        dueAtMs: T0 + 48 * HOUR_MS,
      });
      assert.equal(c1.status, "proposed");
      assert.equal(c1.revision, 1);

      // Illegal transitions rejected!
      assert.throws(() => store.transitionStatus("cmt_1", "fulfilled"), InvalidCommitmentTransitionError);
      assert.throws(() => store.transitionStatus("cmt_1", "in_progress"), InvalidCommitmentTransitionError);
      assert.throws(() => store.transitionStatus("cmt_1", "proposed"), InvalidCommitmentTransitionError);

      // Material-change surfacing gate: surfaces once on creation (material_change), then SILENT on repeat!
      const s1 = store.getSurfacingCommitments({ spaceId: "spc_a", nowMs: now, dueSoonWindowMs: 24 * HOUR_MS });
      assert.equal(s1.length, 1);
      assert.equal(s1[0].reason, "material_change");

      const s2 = store.getSurfacingCommitments({ spaceId: "spc_a", nowMs: now + HOUR_MS, dueSoonWindowMs: 24 * HOUR_MS });
      assert.equal(s2.length, 0, "Zero repetitive reminder spam when nothing changed");

      // Valid transition chain: proposed -> acknowledged -> accepted -> in_progress
      now += 2 * HOUR_MS;
      store.transitionStatus("cmt_1", "acknowledged");
      store.transitionStatus("cmt_1", "accepted");
      const inProg = store.transitionStatus("cmt_1", "in_progress");
      assert.equal(inProg.status, "in_progress");
      assert.equal(inProg.revision, 4);

      // Material status change surfaces once, then silent again
      const s3 = store.getSurfacingCommitments({ spaceId: "spc_a", nowMs: now, dueSoonWindowMs: 24 * HOUR_MS });
      assert.equal(s3.length, 1);
      assert.equal(s3[0].reason, "material_change");
      assert.equal(store.getSurfacingCommitments({ spaceId: "spc_a", nowMs: now + 1000, dueSoonWindowMs: 24 * HOUR_MS }).length, 0);

      // Entering 24h due-soon window surfaces ONCE as due_soon, then silent on repeat
      now = T0 + 30 * HOUR_MS;
      const sDueSoon = store.getSurfacingCommitments({ spaceId: "spc_a", nowMs: now, dueSoonWindowMs: 24 * HOUR_MS });
      assert.equal(sDueSoon.length, 1);
      assert.equal(sDueSoon[0].reason, "due_soon");
      assert.equal(store.getSurfacingCommitments({ spaceId: "spc_a", nowMs: now + HOUR_MS, dueSoonWindowMs: 24 * HOUR_MS }).length, 0);

      // Crossing deadline escalates ONCE to overdue, then silent on repeat
      now = T0 + 50 * HOUR_MS;
      const sOverdue = store.getSurfacingCommitments({ spaceId: "spc_a", nowMs: now, dueSoonWindowMs: 24 * HOUR_MS });
      assert.equal(sOverdue.length, 1);
      assert.equal(sOverdue[0].reason, "overdue");
      assert.equal(store.getSurfacingCommitments({ spaceId: "spc_a", nowMs: now + HOUR_MS, dueSoonWindowMs: 24 * HOUR_MS }).length, 0);

      // Complete -> terminal state rejects any further transition OR field update (NB-9)
      const done = store.transitionStatus("cmt_1", "fulfilled");
      assert.equal(done.status, "fulfilled");
      assert.throws(() => store.transitionStatus("cmt_1", "in_progress"), InvalidCommitmentTransitionError);
      assert.throws(() => store.transitionStatus("cmt_1", "cancelled"), InvalidCommitmentTransitionError);
      assert.throws(() => store.updateCommitment("cmt_1", { title: "Mutate terminal" }), CommitmentValidationError);

      // Owed-to-me with watch / prep_to_last_inch / witness_only postures
      const c2 = store.createCommitment({
        id: "cmt_2",
        spaceId: "spc_a",
        compartmentId: "cmp_a",
        direction: "owed_to_me",
        posture: "prep_to_last_inch",
        status: "accepted",
        title: "Vendor sends updated invoice",
      });
      assert.equal(c2.direction, "owed_to_me");
      assert.equal(c2.posture, "prep_to_last_inch");

      // Purge compartment leaves 0 plaintext bytes
      const purge = store.purgeCompartmentCommitments("cmp_a");
      assert.equal(purge.deletedCommitments, 2);
      assert.equal(store.listCommitments({ spaceId: "spc_a" }).length, 0);
    } finally {
      store.close();
    }

    assert.equal(scanDbFilesForMarker(dir, "commitments.sqlite", secretMarker), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// F-02.09: Periodic Reflection Digest
// ============================================================================

test("REFL-1: Aggregates weekly/project decisions, assumption validation ratio, commitment rates, and de-nouned recurring TensionCard predicates", () => {
  const deliberations: Deliberation[] = [
    {
      id: "dlb_ok",
      spaceId: "spc_a",
      question: "Use node:sqlite built-in?",
      chosenOption: "node:sqlite + FTS5",
      rationale: "Zero native build failures.",
      rejectedOptions: [],
      assumptions: ["FTS5 unicode61 available in Node 24", "WAL truncate works cleanly"],
      flipConditions: [{ id: "fc_ok", condition: "FTS5 missing on Linux", triggered: false }],
      evidenceQuotes: ["Node 24 release notes"],
      status: "active",
      authorityEpoch: 1,
      createdAtMs: T0 - 2 * DAY_MS,
      updatedAtMs: T0 - DAY_MS,
    },
    {
      id: "dlb_flip",
      spaceId: "spc_a",
      question: "Skip verification cache on hot path?",
      chosenOption: "Cache unverified results",
      rationale: "Thought latency was too high.",
      rejectedOptions: [],
      assumptions: ["Cache never goes stale"],
      flipConditions: [
        {
          id: "fc_flip",
          condition: "Stale cache served after shred",
          triggered: true,
          triggeredAtMs: T0 - HOUR_MS,
          triggerEvidence: "Test detected stale row",
        },
      ],
      evidenceQuotes: ["Perf test"],
      status: "flipped",
      authorityEpoch: 2,
      createdAtMs: T0 - 3 * DAY_MS,
      updatedAtMs: T0 - HOUR_MS,
    },
    {
      id: "dlb_old",
      spaceId: "spc_a",
      question: "Ancient decision outside weekly window",
      chosenOption: "Legacy choice",
      rationale: "Old",
      rejectedOptions: [],
      assumptions: ["Old assumption"],
      flipConditions: [{ id: "fc_old", condition: "Never", triggered: false }],
      evidenceQuotes: ["Old"],
      status: "active",
      authorityEpoch: 1,
      createdAtMs: T0 - 30 * DAY_MS,
      updatedAtMs: T0 - 30 * DAY_MS,
    },
  ];

  const commitments = [
    {
      id: "c_done",
      spaceId: "spc_a",
      direction: "owed_by_me" as const,
      posture: "drive" as const,
      status: "fulfilled" as const,
      title: "Ship B1 contracts",
      createdAtMs: T0 - 2 * DAY_MS,
      updatedAtMs: T0 - DAY_MS,
    },
    {
      id: "c_overdue",
      spaceId: "spc_a",
      direction: "owed_to_me" as const,
      posture: "watch" as const,
      status: "in_progress" as const,
      title: "Receive QA signoff",
      dueAtMs: T0 - 2 * HOUR_MS,
      createdAtMs: T0 - 3 * DAY_MS,
      updatedAtMs: T0 - DAY_MS,
    },
  ];

  const tensionCards = [
    createTensionCard({
      spaceId: "spc_a",
      compartmentId: "cmp_a",
      predicate: "speed_vs_reversibility",
      anchor: "SecretClientAlpha/deploy",
      evidenceQuote: "Private quote from https://internal.example.com/secret",
      createdAtMs: T0 - DAY_MS,
    }),
    createTensionCard({
      spaceId: "spc_a",
      compartmentId: "cmp_a",
      predicate: "speed_vs_reversibility",
      anchor: "AnotherPrivateAnchor",
      evidenceQuote: "Another quote",
      createdAtMs: T0 - 2 * DAY_MS,
    }),
  ];

  const weekly = buildReflectionDigest({
    spaceId: "spc_a",
    windowKind: "weekly",
    nowMs: T0,
    deliberations,
    commitments,
    tensionCards,
  });

  assert.equal(weekly.deliberations.total, 2); // excludes dlb_old outside 7d window
  assert.equal(weekly.deliberations.active, 1);
  assert.equal(weekly.deliberations.flipped, 1);
  assert.equal(weekly.deliberations.validatedAssumptions, 2);
  assert.equal(weekly.deliberations.falsifiedAssumptions, 1);
  assert.equal(weekly.deliberations.validationRatio, Number((2 / 3).toFixed(4)));

  assert.equal(weekly.commitments.total, 2);
  assert.equal(weekly.commitments.fulfilled, 1);
  assert.equal(weekly.commitments.open, 1);
  assert.equal(weekly.commitments.overdue, 1);
  assert.equal(weekly.commitments.fulfillmentRate, 0.5);
  assert.equal(weekly.commitments.overdueRate, 0.5);

  assert.equal(weekly.recurringTensions.length, 1);
  assert.equal(weekly.recurringTensions[0].predicate, "speed_vs_reversibility");
  assert.equal(weekly.recurringTensions[0].count, 2);
  // Strictly de-nouned: zero private anchors or URLs in recurringTensions
  assert.ok(!JSON.stringify(weekly.recurringTensions).includes("SecretClientAlpha"));
  assert.ok(!JSON.stringify(weekly.recurringTensions).includes("internal.example.com"));

  // Project window includes all historical deliberations
  const project = buildReflectionDigest({
    spaceId: "spc_a",
    windowKind: "project",
    nowMs: T0,
    deliberations,
    commitments,
    tensionCards,
  });
  assert.equal(project.deliberations.total, 3);
});

// ============================================================================
// F-07.02: Built-in Deep-Read Recalc Playbook
// ============================================================================

test("PLAY-1: deep-read-recalc-v1 extracts claims, verifies deterministic arithmetic, flags discrepancies with quotes, and evaluates acceptance checklist", async () => {
  assert.equal(getBuiltInPlaybook(DEEP_READ_RECALC_PLAYBOOK_ID)?.id, DEEP_READ_RECALC_PLAYBOOK.id);
  assert.ok(listBuiltInPlaybooks().some((p) => p.id === "deep-read-recalc-v1"));

  const run = await runDeepReadRecalcPlaybook({
    loadSources: () => [
      {
        id: "src_summary",
        name: "q4_exec_summary.md",
        content: [
          "# Q4 Financial Summary",
          "Product Revenue: $1,200",
          "Services Revenue: $350",
          "Total Revenue: $1,600",
        ].join("\n"),
      },
      {
        id: "src_ledger",
        name: "q4_ledger.csv",
        content: [
          "Metric,Amount",
          "Product Revenue,1200",
          "Services Revenue,350",
          "Total Revenue,1550",
        ].join("\n"),
      },
    ],
    recalcRules: [
      {
        id: "rule_sum_rev",
        label: "Q4 Total Revenue = Product + Services",
        operation: "sum",
        operandKeys: ["product_revenue", "services_revenue"],
        targetKey: "total_revenue",
        sourceId: "src_summary",
      },
    ],
  });

  assert.equal(run.playbookId, "deep-read-recalc-v1");
  assert.equal(run.status, "completed");
  assert.equal(run.sourcesIngested, 2);
  assert.equal(run.extractedClaims.length, 6);

  // Must flag BOTH formula mismatch (1200 + 350 = 1550 != 1600) AND cross-source conflict (1600 vs 1550)!
  const formulaDisc = run.discrepancies.find((d) => d.kind === "formula_mismatch");
  assert.ok(formulaDisc);
  assert.equal(formulaDisc.expectedValue, 1550);
  assert.equal(formulaDisc.statedValue, 1600);
  assert.equal(formulaDisc.delta, 50);
  assert.ok(formulaDisc.citations.some((c) => c.quote.includes("Total Revenue: $1,600")));

  const crossDisc = run.discrepancies.find((d) => d.kind === "cross_source_conflict");
  assert.ok(crossDisc);
  assert.equal(crossDisc.metricKey, "total_revenue");
  assert.equal(crossDisc.citations.length, 2);
  assert.ok(crossDisc.citations.some((c) => c.sourceName === "q4_exec_summary.md"));
  assert.ok(crossDisc.citations.some((c) => c.sourceName === "q4_ledger.csv"));

  assert.ok(run.acceptanceResults.every((a) => a.passed));
  assert.ok(run.reviewSummaryMarkdown.includes("## Flagged Discrepancies"));
  assert.ok(run.reviewSummaryMarkdown.includes("## Acceptance Checklist"));

  // Empty source run cleanly enters needs_replan with hints; division-by-zero emits replan suggestion (NB-8)
  const emptyRun = await runDeepReadRecalcPlaybook({ sources: [] });
  assert.equal(emptyRun.status, "needs_replan");
  assert.ok(emptyRun.replanSuggestions.length >= 1);
  assert.equal(emptyRun.acceptanceResults[0].passed, false);

  const divZeroRun = await runDeepReadRecalcPlaybook({
    sources: [{ id: "src_z", name: "zero.md", content: "Numerator: 100\nDenominator: 0\nRatio: 1" }],
    recalcRules: [{ id: "r_div", label: "Zero ratio", operation: "ratio", operandKeys: ["numerator", "denominator"], targetKey: "ratio" }],
  });
  assert.ok(divZeroRun.replanSuggestions.some((s) => s.includes("non-finite")));
  assert.equal(divZeroRun.acceptanceResults.find((a) => a.id === "acc_recalc_executed")?.passed, false);
});
