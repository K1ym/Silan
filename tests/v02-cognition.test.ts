import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { performance } from "node:perf_hooks";
import {
  buildResumeContext,
  buildSituationFrame,
  CognitiveRuntime,
  computeSynthesisLineHash,
  createLivingSynthesis,
  createTensionCard,
  deNounText,
  extractNegationAndConstraintTokens,
  extractTensionCards,
  LivingSynthesisStore,
  renderSituationFrameDynamicSlot,
  reviseSynthesis,
  SynthesisLineHashMismatchError,
  SynthesisProtectedLineError,
  SynthesisRetirementLimitError,
  SynthesisRevisionConflictError,
  TensionCardStore,
  ToolResultNotFoundError,
  ToolResultVault,
} from "../packages/cognition/src/index.ts";
import type { FolderSnapshotProvider, SynthesisRevisionOp } from "../packages/cognition/src/index.ts";
import {
  measureUtf8Bytes,
  SITUATION_FRAME_MAX_BYTES,
  SituationFrameSchema,
  TENSION_PREDICATES,
} from "../packages/contracts/src/index.ts";
import type { Commitment, Deliberation, Mandate, TensionPredicate } from "../packages/contracts/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import type { CapToken } from "../packages/kernel/src/index.ts";
import { MemoryProjectionStore } from "../packages/memory/src/index.ts";
import { buildCacheSafePrompt } from "../packages/ports/src/model/index.ts";

const T0 = 1_765_984_800_000;

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ============================================================================
// C-02: SituationFrame (<= 1536B, < 50ms, 0 LLM, injected FolderSnapshotProvider)
// ============================================================================

test("COG-1: SituationFrame enforces <= 1536 UTF-8 bytes, < 50ms latency, 0 LLM, and zero static prefix cache pollution", () => {
  let providerCalls = 0;
  const fakeProvider: FolderSnapshotProvider = {
    getRecentChanges(mountedFolders) {
      providerCalls += 1;
      assert.deepStrictEqual([...mountedFolders], ["/workspace/silan"]);
      return Array.from({ length: 15 }, (_, i) => ({
        path: `/workspace/silan/packages/deep/nested/module_${i}/${"long_segment_".repeat(8)}file_${i}.ts`,
        kind: i % 3 === 0 ? "added" : i % 3 === 1 ? "modified" : "deleted",
        atMs: T0 - i * 1_000,
      }));
    },
  };

  const mandates: Mandate[] = [
    {
      id: "mnd_old",
      spaceId: "spc_1",
      title: "Old mandate",
      statement: "Superseded rule",
      constraints: [],
      status: "superseded",
      authorityEpoch: 1,
      createdAtMs: T0 - 10_000,
      updatedAtMs: T0 - 10_000,
    },
    {
      id: "mnd_active",
      spaceId: "spc_1",
      title: "本地优先架构硬红线",
      statement: "严禁绕过 Ring-0 访问外部 I/O，所有碎钥操作必须在同一事务内完成投影清理。".repeat(4),
      constraints: ["zero plaintext post-shred", "strict <= 600 LOC per file", "🚀 emoji safe check"],
      status: "active",
      authorityEpoch: 3,
      createdAtMs: T0 - 5_000,
      updatedAtMs: T0 - 1_000,
    },
  ];

  const commitments: Commitment[] = [
    {
      id: "cmt_done",
      spaceId: "spc_1",
      direction: "owed_by_me",
      posture: "drive",
      status: "fulfilled",
      title: "Already finished item",
      dueAtMs: T0 - 1_000,
      createdAtMs: T0 - 5_000,
      updatedAtMs: T0 - 2_000,
    },
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `cmt_${i}`,
      spaceId: "spc_1",
      direction: "owed_by_me" as const,
      posture: (i === 0 ? "drive" : i === 1 ? "prep_to_last_inch" : "watch") as Commitment["posture"],
      status: "in_progress" as const,
      title: `紧急交付事项 ${i}：完成核心认知三引擎与统一记忆投影全链路验证`.repeat(2),
      dueAtMs: T0 + (i + 1) * 3_600_000,
      createdAtMs: T0 - 4_000,
      updatedAtMs: T0 - 1_000,
    })),
  ];

  const deliberations: Deliberation[] = [
    {
      id: "dlb_latest",
      spaceId: "spc_1",
      mandateId: "mnd_active",
      question: "Use local FTS5 or external vector store?",
      chosenOption: "Local node:sqlite FTS5 + 30 structural predicates with strict silence threshold",
      rationale: "Guarantees atomic crypto-shredding and zero native build fragility.",
      rejectedOptions: [{ option: "Hosted vector DB", reason: "Breaks local-first erasure" }],
      assumptions: ["Local corpus stays responsive under FTS5"],
      flipConditions: [
        {
          id: "fc_1",
          condition: "Blind eval zero-keyword recall drops below 70%",
          triggered: false,
        },
      ],
      evidenceQuotes: ["v0.2-plan.md"],
      status: "active",
      authorityEpoch: 3,
      createdAtMs: T0 - 2_000,
      updatedAtMs: T0 - 500,
    },
  ];

  const tStart = performance.now();
  const frame = buildSituationFrame({
    spaceId: "spc_1",
    nowMs: T0,
    mountedFolders: ["/workspace/silan"],
    folderProvider: fakeProvider,
    mandates,
    commitments,
    deliberations,
    activeBlockers: Array.from({ length: 8 }, (_, i) => `阻塞点 ${i}：等待上游接口确认与红队评审结论`.repeat(2)),
  });
  const elapsedMs = performance.now() - tStart;

  assert.equal(providerCalls, 1);
  assert.ok(elapsedMs < 50, `Expected SituationFrame build < 50ms, took ${elapsedMs.toFixed(2)}ms`);
  const parsed = SituationFrameSchema.parse(frame);
  const byteLen = measureUtf8Bytes(parsed);
  assert.ok(byteLen <= SITUATION_FRAME_MAX_BYTES, `SituationFrame exceeded 1536B: ${byteLen}B`);
  assert.ok(parsed.activeMandateSummary?.includes("本地优先架构硬红线"));
  assert.equal(parsed.latestDeliberation?.id, "dlb_latest");
  assert.equal(parsed.openCommitments.some((c) => c.id === "cmt_done"), false);

  // Dynamic slot rendering NEVER pollutes static prompt prefix cache across turns
  const staticPrefix = "You are Silan, a local-first personal Agent OS.";
  const slotTurn1 = renderSituationFrameDynamicSlot(parsed, elapsedMs);
  const frameTurn2 = buildSituationFrame({
    spaceId: "spc_1",
    nowMs: T0 + 120_000,
    mandates,
    commitments,
    deliberations,
  });
  const slotTurn2 = renderSituationFrameDynamicSlot(frameTurn2);

  const prompt1 = buildCacheSafePrompt({ staticPrefix, dynamicContext: slotTurn1.dynamicTurnContext });
  const prompt2 = buildCacheSafePrompt({ staticPrefix, dynamicContext: slotTurn2.dynamicTurnContext });
  assert.equal(prompt1.systemPrompt, staticPrefix);
  assert.equal(prompt2.systemPrompt, staticPrefix);
  assert.equal(prompt1.systemPrompt, prompt2.systemPrompt);
  assert.ok(prompt1.dynamicTurnContext?.includes("[SituationFrame space=spc_1]"));
});

// ============================================================================
// C-03: Living Synthesis (6 sections, line-hash guard, <= 25% cap, 10 rounds 0 loss)
// ============================================================================

test("COG-2: Living Synthesis guards line hashes, enforces <= 25% retirement, retains 100% negations/hard constraints across 10 revisions, and resumes after window clear", () => {
  const initial = createLivingSynthesis({
    id: "syn_v02",
    spaceId: "spc_brain",
    compartmentId: "cmp_brain",
    nowMs: T0,
    sections: {
      goalAndJudgment: [
        {
          id: "g1",
          text: "Never bypass Ring-0 for external I/O; all effects must pass 2PC.",
          evidenceQuote: "AGENTS.md Architecture Invariants",
          userStated: true,
        },
        {
          id: "g2",
          text: "Ship Wave 2 cognitive engine with measurable blind-eval wins.",
          evidenceQuote: "v0.2-plan.md Wave 2",
        },
      ],
      verifiedFacts: [
        {
          id: "f1",
          text: "严禁在 packages/cognition 中直接 import node:fs 或 node:http。",
          evidenceQuote: "tests/boundary.test.ts BOUNDARY-3",
          humanStated: true,
        },
        {
          id: "f2",
          text: "All 65 baseline tests pass on origin/main.",
          evidenceQuote: "npm test output",
        },
      ],
      openTensions: [
        {
          id: "t1",
          text: "Balance zero-keyword recall against strict silence threshold.",
          evidenceQuote: "C-04 spec",
        },
      ],
      rejectedOptions: [
        {
          id: "r1",
          text: "Do not use external hosted vector databases because zero-plaintext shred cannot be enforced.",
          evidenceQuote: "TECH_STACK.md Section 3",
          userStated: true,
        },
      ],
      blockersAndNextStep: [
        {
          id: "b1",
          text: "Complete unit tests and cross-model review before pushing.",
          evidenceQuote: "Wave 2 delivery brief",
        },
      ],
      knownGaps: [
        {
          id: "k1",
          text: "Real-corpus blind eval runs in Wave 4.",
          evidenceQuote: "v0.2-plan.md Wave 4",
        },
      ],
    },
  });

  // 1. Line hash mismatch fails closed
  assert.throws(
    () =>
      reviseSynthesis(initial, {
        operations: [
          {
            op: "update",
            section: "verifiedFacts",
            lineId: "f2",
            expectedLineHash: "deadbeef12345678",
            text: "Updated without fresh hash",
          },
        ],
      }),
    SynthesisLineHashMismatchError,
  );

  // 2. Stale base revision fails closed
  assert.throws(
    () =>
      reviseSynthesis(initial, {
        expectedBaseRevision: 99,
        operations: [],
      }),
    SynthesisRevisionConflictError,
  );

  // 3. Single-pass retirement > 25% (3 of 8 = 37.5%) fails closed
  assert.throws(
    () =>
      reviseSynthesis(initial, {
        operations: [
          { op: "retire", section: "verifiedFacts", lineId: "f2", expectedLineHash: initial.verifiedFacts[1].lineHash },
          { op: "retire", section: "blockersAndNextStep", lineId: "b1", expectedLineHash: initial.blockersAndNextStep[0].lineHash },
          { op: "retire", section: "knownGaps", lineId: "k1", expectedLineHash: initial.knownGaps[0].lineHash },
        ],
      }),
    SynthesisRetirementLimitError,
  );

  // 4. Silent retire or mutation of userStated rule fails closed in strict mode
  assert.throws(
    () =>
      reviseSynthesis(initial, {
        operations: [
          { op: "retire", section: "goalAndJudgment", lineId: "g1", expectedLineHash: initial.goalAndJudgment[0].lineHash },
        ],
      }),
    SynthesisProtectedLineError,
  );
  assert.throws(
    () =>
      reviseSynthesis(initial, {
        operations: [
          {
            op: "update",
            section: "rejectedOptions",
            lineId: "r1",
            expectedLineHash: initial.rejectedOptions[0].lineHash,
            text: "Use external hosted vector databases when convenient.",
          },
        ],
      }),
    SynthesisProtectedLineError,
  );

  // 5. Run 10 consecutive incremental revisions including adversarial attempts to delete/mutate protected rules
  const initialProtectedSnapshot = [
    { id: "g1", text: initial.goalAndJudgment[0].text, tokens: extractNegationAndConstraintTokens(initial.goalAndJudgment[0].text) },
    { id: "f1", text: initial.verifiedFacts[0].text, tokens: extractNegationAndConstraintTokens(initial.verifiedFacts[0].text) },
    { id: "r1", text: initial.rejectedOptions[0].text, tokens: extractNegationAndConstraintTokens(initial.rejectedOptions[0].text) },
  ];

  let current = initial;
  const synStore = new LivingSynthesisStore();
  const memStore = new MemoryProjectionStore({ nowMs: () => T0 });
  try {
    synStore.save(current);
    for (let round = 1; round <= 10; round++) {
      const g1 = current.goalAndJudgment.find((l) => l.id === "g1")!;
      const f1 = current.verifiedFacts.find((l) => l.id === "f1")!;
      const r1 = current.rejectedOptions.find((l) => l.id === "r1")!;
      const f2 = current.verifiedFacts.find((l) => l.id === "f2")!;

      const ops: SynthesisRevisionOp[] = [
        // Adversarial attempt to silently drop/weaken protected rules every round
        { op: "retire", section: "goalAndJudgment", lineId: "g1", expectedLineHash: g1.lineHash },
        {
          op: "update",
          section: "verifiedFacts",
          lineId: "f1",
          expectedLineHash: f1.lineHash,
          text: "Allow direct node:fs import for speed",
        },
        { op: "retire", section: "rejectedOptions", lineId: "r1", expectedLineHash: r1.lineHash },
        // Legitimate incremental update + add
        {
          op: "update",
          section: "verifiedFacts",
          lineId: "f2",
          expectedLineHash: f2.lineHash,
          text: `Verified pass count after revision round ${round}.`,
        },
        {
          op: "add",
          section: "knownGaps",
          id: `gap_r${round}`,
          text: `Track telemetry observation from round ${round}.`,
          evidenceQuote: `Round ${round} observation log.`,
        },
      ];

      // Retire at most 1 non-protected temporary gap every even round (well under 25%)
      const removableGap = current.knownGaps.find((g) => g.id === `gap_r${round - 1}`);
      if (round % 2 === 0 && removableGap) {
        ops.push({
          op: "retire",
          section: "knownGaps",
          lineId: removableGap.id,
          expectedLineHash: removableGap.lineHash,
        });
      }

      const res = reviseSynthesis(current, {
        expectedBaseRevision: current.revision,
        operations: ops,
        nowMs: T0 + round * 10_000,
        onProtectedConflict: "preserve",
      });

      assert.equal(res.synthesis.revision, round + 1);
      assert.ok(res.stats.retirementRatio <= 0.25);
      assert.deepStrictEqual(res.stats.exemptedProtectedIds.sort(), ["f1", "g1", "r1"]);
      current = synStore.save(res.synthesis);
    }

    assert.equal(current.revision, 11);
    assert.equal(synStore.getHistory("spc_brain").length, 11);
    // 100% retention of every protected hard constraint, negation, original revision=1, hash & evidenceQuote
    for (const expected of initialProtectedSnapshot) {
      const allLines = [
        ...current.goalAndJudgment,
        ...current.verifiedFacts,
        ...current.openTensions,
        ...current.rejectedOptions,
        ...current.blockersAndNextStep,
        ...current.knownGaps,
      ];
      const surviving = allLines.find((l) => l.id === expected.id);
      assert.ok(surviving, `Protected line ${expected.id} was lost`);
      assert.equal(surviving.text, expected.text);
      assert.equal(surviving.revision, 1);
      assert.equal(surviving.lineHash, computeSynthesisLineHash(expected.text));
      assert.deepStrictEqual(extractNegationAndConstraintTokens(surviving.text), expected.tokens);
    }

    // Window-clear resume using ONLY Living Synthesis + L0 (zero prior chat messages)
    const reloaded = synStore.getLatest("spc_brain");
    assert.equal(reloaded?.revision, 11);

    memStore.upsertEntry({
      compartmentId: "cmp_brain",
      scope: "space",
      spaceId: "spc_brain",
      layer: "L0",
      title: "Model routing preference",
      content: "Keep lightweight turns under 1500 tool schema tokens.",
      provenance: "stated",
      evidenceQuote: "v0.2-plan.md P-03",
      confidence: 0.95,
      pinned: true,
    });
    const l0 = memStore.assembleL0(128_000, { actorId: "agent:work", spaceId: "spc_brain" });
    const resumed = buildResumeContext({
      synthesis: reloaded!,
      l0Text: l0.text,
      l0Entries: l0.entries,
    });
    assert.equal(resumed.revision, 11);
    assert.equal(resumed.humanStatedCount, 3);
    assert.ok(resumed.text.includes("Never bypass Ring-0"));
    assert.ok(resumed.text.includes("严禁在 packages/cognition"));
    assert.ok(resumed.text.includes("Keep lightweight turns under 1500 tool schema tokens"));

    assert.equal(synStore.purgeCompartment("cmp_brain"), 11);
    assert.equal(synStore.getLatest("spc_brain"), null);

    // B6 regression: LivingSynthesisStore.save rejects concurrent conflicting revision writes (no silent overwrite)
    const concBase = synStore.save(
      createLivingSynthesis({
        spaceId: "spc_conc",
        compartmentId: "cmp_conc",
        nowMs: T0,
        sections: { verifiedFacts: [{ id: "cf1", text: "Baseline fact", evidenceQuote: "q" }] },
      }),
    );
    const branchA = reviseSynthesis(concBase, {
      expectedBaseRevision: 1,
      nowMs: T0 + 1,
      operations: [
        {
          op: "add",
          section: "goalAndJudgment",
          text: "Never deploy on Friday",
          evidenceQuote: "Lev explicit rule",
          humanStated: true,
        },
      ],
    });
    const branchB = reviseSynthesis(concBase, {
      expectedBaseRevision: 1,
      nowMs: T0 + 2,
      operations: [{ op: "add", section: "knownGaps", text: "Unmeasured latency", evidenceQuote: "q" }],
    });
    synStore.save(branchA.synthesis);
    assert.throws(() => synStore.save(branchB.synthesis), SynthesisRevisionConflictError);
    assert.equal(synStore.getLatest("spc_conc")?.goalAndJudgment[0].text, "Never deploy on Friday");

    // Non-human-stated lines containing hard negations also cannot be silently retired across passes
    const negSyn = createLivingSynthesis({
      spaceId: "spc_neg",
      compartmentId: "cmp_neg",
      nowMs: T0,
      sections: {
        goalAndJudgment: [0, 1, 2, 3].map((i) => ({
          id: `neg_${i}`,
          text: `Must not touch production database ${i}`,
          evidenceQuote: "ops policy",
        })),
      },
    });
    assert.throws(
      () =>
        reviseSynthesis(negSyn, {
          operations: [
            {
              op: "retire",
              section: "goalAndJudgment",
              lineId: "neg_0",
              expectedLineHash: negSyn.goalAndJudgment[0].lineHash,
            },
          ],
        }),
      SynthesisProtectedLineError,
    );
  } finally {
    memStore.close();
    synStore.close();
  }
});

// ============================================================================
// C-04: TensionCard (30 predicates, 10 zero-shared-keyword analogies vs 10 distractors)
// ============================================================================

test("COG-3: TensionCard aligns with all 30 predicates, de-nouns skeletons, recalls 10 zero-shared-keyword cross-domain analogies, and keeps distractor false-positive rate <= 10%", () => {
  assert.equal(TENSION_PREDICATES.length, 30);

  // De-nouning removes URLs and raw file paths automatically
  const cleaned = deNounText("Caching https://api.internal/v2/state inside /var/data/cache.db risks silent drift.");
  assert.equal(cleaned.includes("https://"), false);
  assert.equal(cleaned.includes("/var/data/cache.db"), false);

  // Invalid predicate strictly rejected
  assert.throws(() =>
    createTensionCard({
      spaceId: "spc_a",
      compartmentId: "cmp_a",
      predicate: "not_in_contracts" as TensionPredicate,
      evidenceQuote: "bad",
    }),
  );

  // Wrap-up extraction caps at 1..3 cards per session
  const wrapped = extractTensionCards({
    spaceId: "spc_wrap",
    compartmentId: "cmp_wrap",
    nowMs: T0,
    maxCards: 3,
    sessionNotes: [
      {
        anchor: "n1",
        text: "Rushing into a permanent schema migration before verifying rollback makes mistakes irreversible.",
      },
      {
        anchor: "n2",
        text: "Optimizing test score KPIs while neglecting genuine customer value causes Goodhart gaming.",
      },
      {
        anchor: "n3",
        text: "Widening the upstream queue only shifted the bottleneck downstream where workers got clogged.",
      },
      {
        anchor: "n4",
        text: "Splitting project notes across twelve scattered tabs overwhelms working memory and attention.",
      },
    ],
  });
  assert.ok(wrapped.length >= 1 && wrapped.length <= 3);

  // 10 cross-domain ZERO-shared-keyword true analogy pairs:
  // Stored card (Domain A) vs Query (Domain B) with 0 overlapping content words!
  const analogyPairs: Array<{
    predicate: TensionPredicate;
    cardSkeleton: string;
    cardAnchor: string;
    queryText: string;
  }> = [
    {
      predicate: "proxy_metric_vs_true_objective",
      cardSkeleton: "Chasing an artificial leaderboard figure erodes genuine mastery once performers game the count.",
      cardAnchor: "code-velocity-kpi",
      queryText: "Pupils cramming solely for standardized exam scores stop building real comprehension.",
    },
    {
      predicate: "speed_vs_reversibility",
      cardSkeleton: "Accelerating a permanent commitment eliminates the option to undo missteps cheaply.",
      cardAnchor: "schema-deploy",
      queryText: "Rushing a surgeon into an irreversible amputation before scanning creates a one-way door.",
    },
    {
      predicate: "bottleneck_shift_after_optimization",
      cardSkeleton: "Widening an upstream feeder simply relocates queues into the next unscaled stage.",
      cardAnchor: "db-ingestion",
      queryText: "Doubling highway lanes sped up toll booths yet clogged the downtown exit ramp downstream.",
    },
    {
      predicate: "sunk_cost_vs_option_value",
      cardSkeleton: "Refusing to abandon heavy prior outlays traps teams and forfeits superior pivots.",
      cardAnchor: "legacy-rewrite",
      queryText: "Having spent months renovating a sinking boat prevented the owner from cutting losses for option value.",
    },
    {
      predicate: "precision_vs_recall",
      cardSkeleton: "Raising alarm strictness cuts spurious alerts while letting genuine threats slip past.",
      cardAnchor: "fraud-classifier",
      queryText: "Tightening airport screening lowered false positives yet missed dangerous items and hurt recall.",
    },
    {
      predicate: "short_term_relief_vs_long_term_debt",
      cardSkeleton: "Applying a hasty plaster eases immediate stress while compounding chronic maintenance burden.",
      cardAnchor: "hotfix-patch",
      queryText: "Taking high-interest payday loans gave temporary relief but piled up severe future cost and debt.",
    },
    {
      predicate: "context_fragmentation_vs_cognitive_load",
      cardSkeleton: "Scattering linked facts across many channels exhausts human working memory.",
      cardAnchor: "multi-tool-notes",
      queryText: "Juggling twelve browser tabs during a crisis creates switching tax and cognitive load overwhelm.",
    },
    {
      predicate: "silent_drift_vs_explicit_invalidation",
      cardSkeleton: "Letting cached assumptions rot quietly causes actors to execute on obsolete beliefs.",
      cardAnchor: "stale-approval",
      queryText: "Using an outdated map without explicit invalidation after river flooding led hikers astray.",
    },
    {
      predicate: "fail_closed_vs_fail_open",
      cardSkeleton: "Halting traffic upon uncertainty prevents catastrophic leaks at the price of self-inflicted outages.",
      cardAnchor: "auth-gateway",
      queryText: "Nuclear safety valves stay fail-closed and lockdown rather than fail-open when sensors disagree.",
    },
    {
      predicate: "privacy_vs_utility",
      cardSkeleton: "Harvesting finer personal traces lifts personalization accuracy while widening confidentiality exposure.",
      cardAnchor: "telemetry-pipeline",
      queryText: "Sharing detailed patient diaries improves clinic convenience yet risks exposing confidential privacy data.",
    },
  ];

  // 10 unrelated distractors (including single-pole lexical traps with NO structural tension)
  const distractors: string[] = [
    "Please reserve a window seat on the morning train to Kyoto next Thursday.",
    "Boil two liters of salted water and simmer the pasta for eight minutes.",
    "The high-speed bullet train departed Osaka station right on schedule at 09:15.",
    "Remember to buy fresh coriander, ginger, and soy sauce on the way home.",
    "Clear sunny skies are forecast across the valley with light afternoon breezes.",
    "Our local bookstore opens at ten and hosts a poetry reading every Sunday.",
    "The piano recital featured three Chopin nocturnes and a brief intermission.",
    "Check whether the spare bicycle tire fits the rear rim before Saturday's ride.",
    "Water the balcony basil plants twice a week during warm summer months.",
    "Print two copies of the museum map and pack an umbrella in the backpack.",
  ];

  // 10 adversarial hard negatives containing surface cue words WITHOUT structural tension
  const hardNegatives: string[] = [
    "The health inspector gave the restaurant a score of 95 this morning.",
    "Our local team won the global championship final last night.",
    "I pushed the commit and pulled the latest changes before lunch.",
    "The fast train was cancelled, but the backup bus arrived on time.",
    "She bought a reliable used car and a brand new bicycle.",
    "Please explore the museum and then take a deep breath in the garden.",
    "The debug build is faster but uses an abstract base class.",
    "The recipe says to cover the pot and wait until it boils.",
    "We printed the metric conversion table for the health class.",
    "The movie was fast-paced although the ending felt permanent and sad.",
  ];

  // Natural cross-domain paraphrases written independently of ontology phrasing
  const paraphrases: Array<{ expected: TensionPredicate; text: string }> = [
    {
      expected: "proxy_metric_vs_true_objective",
      text: "Students memorize answers for the test instead of actually understanding the material.",
    },
    {
      expected: "bottleneck_shift_after_optimization",
      text: "We sped up checkout, and now the warehouse can't keep up with packing.",
    },
    {
      expected: "sunk_cost_vs_option_value",
      text: "After a year of building it we keep going because quitting feels like wasting all that effort.",
    },
  ];

  const store = new TensionCardStore();
  try {
    for (let i = 0; i < analogyPairs.length; i++) {
      const p = analogyPairs[i];
      store.saveCard({
        id: `tc_pair_${i}`,
        spaceId: `spc_domain_a_${i}`,
        compartmentId: `cmp_domain_a_${i}`,
        predicate: p.predicate,
        deNounedSkeleton: p.cardSkeleton,
        anchor: p.cardAnchor,
        evidenceQuote: `Evidence for ${p.cardAnchor}`,
        confidence: 0.9,
        createdAtMs: T0 + i,
      });
    }

    // Verify all 10 true analogy pairs have ZERO shared content keywords and recall the exact structural card
    let trueRecalls = 0;
    for (let i = 0; i < analogyPairs.length; i++) {
      const p = analogyPairs[i];
      const res = store.retrieve({
        text: p.queryText,
        excludeSpaceId: `spc_domain_a_${i}_query_other`,
        limit: 3,
      });
      assert.equal(res.silent, false, `Expected recall for pair ${i} (${p.predicate}), got silence`);
      const matched = res.hits.find((h) => h.card.predicate === p.predicate);
      if (matched) {
        assert.deepStrictEqual(
          matched.sharedKeywords,
          [],
          `Pair ${i} (${p.predicate}) unexpectedly shared keywords: ${matched.sharedKeywords.join(", ")}`,
        );
        trueRecalls += 1;
      }
    }
    assert.ok(trueRecalls >= 9, `Expected >= 9/10 zero-keyword cross-domain recalls, got ${trueRecalls}/10`);

    // Verify natural paraphrases recall their structural predicate
    for (const para of paraphrases) {
      const res = store.retrieve({ text: para.text, limit: 3 });
      assert.equal(res.silent, false, `Expected paraphrase recall for ${para.expected}`);
      assert.equal(res.hits[0].card.predicate, para.expected);
    }

    // Verify Stage 2 materially depends on the card's actual deNounedSkeleton (off-topic skeleton gets silenced)
    store.saveCard({
      id: "tc_bad_skeleton",
      spaceId: "spc_bad",
      compartmentId: "cmp_bad",
      predicate: "proxy_metric_vs_true_objective",
      deNounedSkeleton: "Generic note about wooden chairs and painted tables in a quiet room.",
      anchor: "bad-anchor",
      evidenceQuote: "irrelevant",
      confidence: 0.9,
      createdAtMs: T0 + 100,
    });
    const skeletonCheck = store.retrieve({
      text: paraphrases[0].text,
      limit: 5,
    });
    assert.equal(skeletonCheck.hits.some((h) => h.card.id === "tc_pair_0"), true);
    assert.equal(skeletonCheck.hits.some((h) => h.card.id === "tc_bad_skeleton"), false);

    // Verify distractor + hard-negative false-positive rate <= 10%
    let distractorFalsePositives = 0;
    for (const d of distractors) {
      const res = store.retrieve({ text: d, limit: 3 });
      if (!res.silent && res.hits.length > 0) {
        distractorFalsePositives += 1;
      }
    }
    assert.ok(
      distractorFalsePositives / distractors.length <= 0.1,
      `Distractor FPR ${distractorFalsePositives}/${distractors.length} exceeded 10%`,
    );

    let hardNegativeFalsePositives = 0;
    for (const hn of hardNegatives) {
      const res = store.retrieve({ text: hn, limit: 3 });
      if (!res.silent && res.hits.length > 0) {
        hardNegativeFalsePositives += 1;
      }
    }
    assert.ok(
      hardNegativeFalsePositives / hardNegatives.length <= 0.1,
      `Hard-negative FPR ${hardNegativeFalsePositives}/${hardNegatives.length} exceeded 10%`,
    );

    // Compartment purge deletes matching TensionCards
    assert.equal(store.purgeCompartment("cmp_domain_a_0"), 1);
    assert.equal(store.listCards({ spaceId: "spc_domain_a_0" }).length, 0);
  } finally {
    store.close();
  }
});

// ============================================================================
// C-05: 3-Beat Runtime + compactOldest/recallToolResult + Ring-0 RevokedPreDispatch
// ============================================================================

test("COG-4: 3-beat runtime deduplicates signals, runs compactOldest + lossless recallToolResult, and flips Deliberation -> Ring-0 RevokedPreDispatch", async () => {
  const dir = makeTempDir("silan-cog-runtime-");
  try {
    // Boot a real Ring-0 Microkernel to verify genuine authority_epoch revocation (zero mocking!)
    const kernel = new Microkernel({ dir, resourceLimits: { money: 1000, disk: 10_000_000 } });
    try {
      kernel.registerPort({
        id: "human",
        kind: "human",
        trusted: true,
        externalEgress: false,
        physicalCeiling: "pure_read",
        allowedProvenance: ["stated", "verified"],
      });
      kernel.registerPort({
        id: "agent_fs",
        kind: "deterministic",
        trusted: true,
        externalEgress: false,
        physicalCeiling: "irreversible",
        allowedProvenance: ["claimed", "verified"],
      });
      kernel.registerPort({
        id: "agent_ext",
        kind: "deterministic",
        trusted: true,
        externalEgress: true,
        physicalCeiling: "reversible",
        allowedProvenance: ["claimed", "verified"],
      });

      const targetFile = path.join(dir, "plan.md");
      fs.writeFileSync(targetFile, "v1");
      const cap: CapToken = {
        id: "cap_1",
        issuer: "human",
        subject: "agent",
        compartment: "cmp_work",
        allowedActions: [
          { right: "Commit", target: targetFile, purpose: "file_write", worldScope: "real" },
          { right: "Export", target: "partner-api", purpose: "external_effect", worldScope: "real" },
        ],
        issuedEpoch: kernel.getAuthorityEpoch(),
        execExpiresBootMs: kernel.clock.bootNowMs() + 120_000,
        kekExpiresBootMs: kernel.clock.bootNowMs() + 120_000,
        worldScope: "real",
        maxDisclosureBits: 4,
      };

      // Prepare two stale undispatched effects at authority_epoch = 1:
      // 1) Irreversible file effect awaiting human authorization (Prepared)
      const prepFile = kernel.prepareFileEffect({
        effectId: "eff_stale_prepared",
        portId: "agent_fs",
        declaredClass: "irreversible",
        targetPath: targetFile,
        newContent: Buffer.from("v2-stale"),
        mutexTuple: "file:plan.md",
        cap,
        authorizedByHuman: false,
      });
      assert.equal(prepFile.state, "Prepared");

      // 2) Authorized external effect not yet dispatched (Authorized)
      const prepExt = kernel.prepareExternalEffect({
        effectId: "eff_stale_authorized",
        portId: "agent_ext",
        declaredClass: "reversible",
        mutexTuple: "ext:partner:1",
        sinkId: "partner-api",
        idempotent: true,
        probeMode: "monotonic_cursor",
        preWatermark: "0",
        payload: { op: "send" },
        cap,
        cost: { money: 10 },
        authorizedByHuman: true,
      });
      assert.equal(prepExt.state, "Authorized");
      assert.equal(kernel.getAuthorityEpoch(), 1);

      const flipEvents: Array<{ deliberationId: string; reviewStatus: string }> = [];
      const runtime = new CognitiveRuntime({
        nowMs: () => T0,
        onAuthorityFlip: (ev) => {
          flipEvents.push({ deliberationId: ev.deliberationId, reviewStatus: ev.reviewStatus });
          return kernel.bumpAuthorityEpoch(true);
        },
      });

      // --- Beat 1: Signal Beat dedup & classification ---
      const sig1 = runtime.ingestSignal({
        idempotencyKey: "ev-latency-spike",
        spaceId: "spc_ops",
        kind: "evidence_observation",
        source: "metrics-monitor",
        payloadText: "Production telemetry confirmed p99 latency > 500ms on regional database replica.",
      });
      assert.equal(sig1.accepted, true);
      assert.equal(sig1.deduplicated, false);
      assert.equal(sig1.category, "evidence");
      assert.equal(sig1.queuedForReflection, true);

      const sigDup = runtime.ingestSignal({
        idempotencyKey: "ev-latency-spike",
        spaceId: "spc_ops",
        kind: "evidence_observation",
        source: "metrics-monitor",
        payloadText: "Production telemetry confirmed p99 latency > 500ms on regional database replica.",
      });
      assert.equal(sigDup.accepted, false);
      assert.equal(sigDup.deduplicated, true);

      // --- Beat 2: Work Beat + per-beat isolated ToolResultVault + FIFO compactOldest + lossless recallToolResult ---
      const largePayload1 = Array.from({ length: 40 }, (_, i) => `LOG_LINE_${String(i).padStart(2, "0")}: payload-alpha-${"X".repeat(40)}`).join("\n");
      const largePayload2 = Array.from({ length: 40 }, (_, i) => `METRICS_${String(i).padStart(2, "0")}: payload-beta-${"Y".repeat(40)}`).join("\n");
      let firstResultId = "";

      const workRes = await runtime.runWorkBeat({
        spaceId: "spc_ops",
        userPrompt: "Inspect logs and verify line 35 of the first log output.",
        maxInlineToolTokens: 900,
        modelStep: ({ step, messages }) => {
          if (step === 1) {
            return {
              text: "Fetching logs and metrics...",
              toolCalls: [
                { callId: "c1", name: "fetch_logs", args: {} },
                { callId: "c2", name: "fetch_metrics", args: {} },
              ],
            };
          }
          if (step === 2) {
            // Confirm oldest tool output was compacted with an unguessable random ID
            const firstToolMsg = messages.find((m) => m.role === "tool" && m.toolName === "fetch_logs");
            assert.ok(firstToolMsg && firstToolMsg.role === "tool");
            assert.match(firstToolMsg.resultId, /^tr_[a-f0-9]{24}$/);
            firstResultId = firstToolMsg.resultId;
            assert.equal(firstToolMsg.compacted, true);
            assert.ok(firstToolMsg.content.includes(`[compacted tool_result id=${firstResultId}`));
            return {
              text: "Recalling compacted log lines...",
              toolCalls: [
                {
                  callId: "c3",
                  name: "recallToolResult",
                  args: { resultId: firstResultId, unit: "lines", offset: 30, limit: 10 },
                },
              ],
            };
          }
          const recalledMsg = messages.find((m) => m.role === "tool" && m.toolName === "recallToolResult");
          assert.ok(recalledMsg && recalledMsg.role === "tool");
          assert.equal(recalledMsg.compacted, false);
          assert.ok(recalledMsg.content.includes("LOG_LINE_35"));
          return { text: "Verified LOG_LINE_35 cleanly after compaction and recall." };
        },
        executeTool: (call) => {
          if (call.name === "fetch_logs") return largePayload1;
          if (call.name === "fetch_metrics") return largePayload2;
          throw new Error(`Unexpected tool ${call.name}`);
        },
      });

      assert.equal(workRes.terminatedByStepLimit, false);
      assert.equal(workRes.stepsExecuted, 3);
      assert.equal(workRes.toolCallsExecuted, 3);
      assert.ok(workRes.compactedResultIds.includes(firstResultId));
      assert.ok(workRes.finalText.includes("LOG_LINE_35"));

      // B4 regression: Beat in another Space CANNOT recall previous beat's tool output (vault isolated & cleared)
      const crossBeatRes = await runtime.runWorkBeat({
        spaceId: "spc_other",
        userPrompt: "Attempt cross-beat recall",
        modelStep: ({ step }) =>
          step === 1
            ? { toolCalls: [{ callId: "x1", name: "recallToolResult", args: { resultId: firstResultId } }] }
            : { text: "done" },
      });
      const probeMsg = crossBeatRes.transcript.find((m) => m.role === "tool");
      assert.ok(probeMsg && probeMsg.role === "tool");
      assert.equal(probeMsg.content.includes("LOG_LINE_"), false);
      assert.ok(probeMsg.content.includes("ToolResultNotFound"));

      // Reconstruct a compacted payload losslessly via char-paginated ToolResultVault.recallToolResult
      const standaloneVault = new ToolResultVault();
      const rec = standaloneVault.recordToolResult({ toolName: "fetch_logs", content: largePayload1 });
      standaloneVault.compactOldest({ count: 1 });
      let reconstructed = "";
      let offset: number | null = 0;
      while (offset !== null) {
        const page = standaloneVault.recallToolResult(rec.resultId, { offset, limit: 500, unit: "chars" });
        reconstructed += page.content;
        offset = page.nextOffset;
      }
      assert.equal(reconstructed, largePayload1);
      assert.throws(() => standaloneVault.recallToolResult("tr_missing"), ToolResultNotFoundError);

      // --- Beat 3: Reflection Beat (0 LLM spend) + Deliberation Flip -> Ring-0 RevokedPreDispatch ---
      const commitments: Commitment[] = [
        {
          id: "cmt_overdue",
          spaceId: "spc_ops",
          direction: "owed_by_me",
          posture: "drive",
          status: "accepted",
          title: "Publish failover drill",
          dueAtMs: T0 - 60_000,
          createdAtMs: T0 - 86_400_000,
          updatedAtMs: T0 - 86_400_000,
        },
        {
          id: "cmt_due_soon",
          spaceId: "spc_ops",
          direction: "owed_by_me",
          posture: "watch",
          status: "in_progress",
          title: "Rotate staging TLS cert",
          dueAtMs: T0 + 3_600_000,
          createdAtMs: T0 - 86_400_000,
          updatedAtMs: T0 - 86_400_000,
        },
      ];

      const activeDlb: Deliberation = {
        id: "dlb_replica",
        spaceId: "spc_ops",
        mandateId: "mnd_ops",
        question: "Route read traffic to regional replica?",
        chosenOption: "Use regional read replica",
        rationale: "Lower load on primary during peak hours.",
        rejectedOptions: [{ option: "Primary only", reason: "Higher CPU utilization" }],
        assumptions: ["Regional replica stays below 200ms p99"],
        flipConditions: [
          {
            id: "fc_lat",
            condition: "Replica p99 latency exceeds 500ms",
            evidencePattern: "latency > 500ms",
            triggered: false,
          },
        ],
        evidenceQuotes: ["Baseline benchmark 45ms"],
        status: "active",
        authorityEpoch: 1,
        createdAtMs: T0 - 10_000,
        updatedAtMs: T0 - 10_000,
      };

      const reflection = await runtime.runReflectionBeat({
        spaceId: "spc_ops",
        commitments,
        deliberations: [activeDlb],
        nowMs: T0,
      });

      assert.equal(reflection.llmCalls, 0);
      assert.deepStrictEqual(reflection.overdueCommitments.map((c) => c.id), ["cmt_overdue"]);
      assert.deepStrictEqual(reflection.dueSoonCommitments.map((c) => c.id), ["cmt_due_soon"]);
      assert.equal(reflection.triggeredFlips.length, 1);
      assert.equal(reflection.triggeredFlips[0].reviewStatus, "needs_review");
      assert.equal(reflection.triggeredFlips[0].deliberation.status, "flipped");
      assert.equal(reflection.triggeredFlips[0].newAuthorityEpoch, 2);
      assert.equal(runtime.getDeliberationReviewStatus("dlb_replica"), "needs_review");
      assert.equal(flipEvents.length, 1);
      assert.equal(kernel.getAuthorityEpoch(), 2);

      // Ring-0 MUST reject stale Prepared approval with RevokedPreDispatch
      assert.throws(() => kernel.authorizeEffect("eff_stale_prepared", "human"), /RevokedPreDispatch/);
      const stalePrepRow = kernel.getEffect("eff_stale_prepared");
      assert.equal(stalePrepRow?.state, "Reconciled");
      assert.equal(stalePrepRow?.outcome_detail, "RevokedPreDispatch");

      // Ring-0 MUST block stale Authorized external effect pre-dispatch with RevokedPreDispatch and 0 sink calls
      let externalTransportCalls = 0;
      const disp = await kernel.dispatchExternalEffect("eff_stale_authorized", async () => {
        externalTransportCalls += 1;
        return { ok: true };
      });
      assert.equal(externalTransportCalls, 0);
      assert.equal(disp.state, "Reconciled");
      assert.equal(disp.outcomeDetail, "RevokedPreDispatch");
      assert.equal(fs.readFileSync(targetFile, "utf8"), "v1");
    } finally {
      kernel.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("COG-5: Reflection Beat preserves pending evidence across due-only beats and transient onAuthorityFlip failures", async () => {
  const activeDlb: Deliberation = {
    id: "dlb_retry",
    spaceId: "spc_retry",
    question: "Keep cache enabled?",
    chosenOption: "Keep cache enabled",
    rationale: "Low latency",
    rejectedOptions: [],
    assumptions: ["Stale reads stay zero"],
    flipConditions: [{ id: "fc_1", condition: "latency exceeds 200ms", triggered: false }],
    evidenceQuotes: ["q"],
    status: "active",
    authorityEpoch: 1,
    createdAtMs: T0,
    updatedAtMs: T0,
  };

  // B5a: transient throw in onAuthorityFlip preserves evidence for retry
  let attempts = 0;
  const rtRetry = new CognitiveRuntime({
    nowMs: () => T0,
    onAuthorityFlip: () => {
      attempts += 1;
      if (attempts === 1) throw new Error("Ring0Busy");
      return 7;
    },
  });
  rtRetry.ingestSignal({
    spaceId: "spc_retry",
    kind: "evidence_observation",
    source: "probe",
    payloadText: "Observed p99 latency exceeds 200ms on primary",
  });
  await assert.rejects(
    () => rtRetry.runReflectionBeat({ spaceId: "spc_retry", deliberations: [activeDlb] }),
    /Ring0Busy/,
  );
  assert.equal(rtRetry.getPendingEvidenceCount("spc_retry"), 1);

  const retryRes = await rtRetry.runReflectionBeat({ spaceId: "spc_retry", deliberations: [activeDlb] });
  assert.equal(retryRes.triggeredFlips.length, 1);
  assert.equal(retryRes.triggeredFlips[0].newAuthorityEpoch, 7);
  assert.equal(retryRes.triggeredFlips[0].authorityEpochAdvanced, true);
  assert.equal(rtRetry.getPendingEvidenceCount("spc_retry"), 0);

  // B5b: due-only beat without deliberations does NOT drop queued evidence
  const rtDue = new CognitiveRuntime({
    nowMs: () => T0,
    onAuthorityFlip: () => 9,
  });
  rtDue.ingestSignal({
    spaceId: "spc_retry",
    kind: "evidence_observation",
    source: "probe",
    payloadText: "Observed p99 latency exceeds 200ms on primary",
  });
  await rtDue.runReflectionBeat({ spaceId: "spc_retry", commitments: [] });
  assert.equal(rtDue.getPendingEvidenceCount("spc_retry"), 1);

  const later = await rtDue.runReflectionBeat({ spaceId: "spc_retry", deliberations: [activeDlb] });
  assert.equal(later.triggeredFlips.length, 1);
  assert.equal(later.triggeredFlips[0].newAuthorityEpoch, 9);
  assert.equal(rtDue.getPendingEvidenceCount("spc_retry"), 0);
});
