import assert from "node:assert/strict";
import test from "node:test";
import {
  CommitmentSchema,
  DaemonEventBatchSchema,
  DaemonEventSchema,
  DeliberationSchema,
  IME_SCOPES,
  ImeAssistRequestSchema,
  ImeAssistSseEventSchema,
  ImeDisconnectRequestSchema,
  ImeDisconnectResponseSchema,
  ImeDpopHeaderSchema,
  ImeEventCreateRequestSchema,
  ImeEventDeleteRequestSchema,
  ImeHealthResponseSchema,
  ImePairUrlSchema,
  ImeScopeSchema,
  ImeVoiceTranscribeRequestSchema,
  LIVING_SYNTHESIS_SECTIONS,
  LivingSynthesisSchema,
  MandateSchema,
  MEMORY_SCOPES,
  MemoryEntrySchema,
  measureUtf8Bytes,
  SecretMetadataSchema,
  SITUATION_FRAME_MAX_BYTES,
  SituationFrameSchema,
  SpaceSchema,
  SpendBudgetConfigSchema,
  SpendRecordSchema,
  TENSION_PREDICATES,
  TensionCardSchema,
  TensionPredicateSchema,
  toContractJsonSchema,
} from "../packages/contracts/src/index.ts";

const NOW = 1_765_984_800_000;

test("CONTRACTS-1: Space, Mandate, Deliberation (with flipConditions) & Commitment enforce invariants", () => {
  const space = SpaceSchema.parse({
    id: "spc_1",
    name: "Q4 Strategy",
    status: "active",
    compartmentId: "cmp_spc_1",
    mountedFolders: ["/Users/lev/Documents/strategy"],
    isCodeSpace: false,
    tags: ["planning"],
    createdAtMs: NOW,
    updatedAtMs: NOW,
  });
  assert.equal(space.name, "Q4 Strategy");

  assert.throws(
    () =>
      SpaceSchema.parse({
        ...space,
        mountedFolders: ["relative/folder"],
      }),
    /absolute path/,
  );

  assert.throws(
    () =>
      SpaceSchema.parse({
        ...space,
        mountedFolders: ["/Users/lev/../etc"],
      }),
    /traversal/,
  );

  const mandate = MandateSchema.parse({
    id: "mnd_1",
    spaceId: space.id,
    title: "Local-first architecture",
    statement: "Never send raw local vault secrets to third-party APIs.",
    constraints: ["zero plaintext in sqlite", "human gate on irreversible egress"],
    status: "active",
    authorityEpoch: 1,
    createdAtMs: NOW,
    updatedAtMs: NOW,
  });
  assert.equal(mandate.authorityEpoch, 1);

  assert.throws(
    () =>
      MandateSchema.parse({
        ...mandate,
        status: "flipped",
      }),
    /flippedReason/,
  );

  const deliberation = DeliberationSchema.parse({
    id: "dlb_1",
    spaceId: space.id,
    mandateId: mandate.id,
    question: "Use local SQLite FTS5 or external vector DB for v0.2?",
    chosenOption: "SQLite FTS5 + structural predicates",
    rationale: "Zero native build fragility and transactional crypto-shredding.",
    rejectedOptions: [{ option: "External hosted vector DB", reason: "Violates local-first erasure guarantee" }],
    assumptions: ["Corpus size stays under 500k entries"],
    flipConditions: [
      {
        id: "fc_1",
        condition: "Cross-domain retrieval fails blind eval due to lexical sparsity",
        triggered: false,
      },
    ],
    evidenceQuotes: ["v0.2-plan.md C-01: FTS5 unicode61 + atomic shred"],
    status: "active",
    authorityEpoch: 1,
    createdAtMs: NOW,
    updatedAtMs: NOW,
  });
  assert.equal(deliberation.flipConditions.length, 1);

  assert.throws(
    () =>
      DeliberationSchema.parse({
        ...deliberation,
        flipConditions: [],
      }),
    /Too small|>=1/i,
  );

  assert.throws(
    () =>
      DeliberationSchema.parse({
        ...deliberation,
        flipConditions: [{ id: "fc_1", condition: "Triggered without timestamp", triggered: true }],
      }),
    /triggeredAtMs/,
  );

  const commitment = CommitmentSchema.parse({
    id: "cmt_1",
    spaceId: space.id,
    direction: "owed_by_me",
    posture: "prep_to_last_inch",
    status: "accepted",
    title: "Deliver Wave 1 runtime",
    counterparty: "Lev",
    dueAtMs: NOW + 86_400_000,
    createdAtMs: NOW,
    updatedAtMs: NOW,
  });
  assert.equal(commitment.posture, "prep_to_last_inch");
});

test("CONTRACTS-2: MemoryEntry validates all 5 scopes, bitemporal ordering, and mandatory evidenceQuote", () => {
  assert.deepStrictEqual([...MEMORY_SCOPES], ["global", "space", "conversation", "bot", "botInSpace"]);

  const base = {
    id: "mem_1",
    compartmentId: "cmp_1",
    layer: "L0" as const,
    title: "Style preference",
    content: "Prefer concise bullet lists without marketing language.",
    validFromMs: NOW,
    validToMs: null,
    recordedAtMs: NOW + 10,
    supersededAtMs: null,
    provenance: "stated" as const,
    worldScope: "real" as const,
    evidenceQuote: "Plain factual language only—zero marketing hype.",
    confidence: 0.95,
  };

  assert.equal(MemoryEntrySchema.parse({ ...base, scope: "global" }).scope, "global");
  assert.equal(MemoryEntrySchema.parse({ ...base, scope: "space", spaceId: "spc_1" }).spaceId, "spc_1");
  assert.equal(
    MemoryEntrySchema.parse({ ...base, scope: "conversation", conversationId: "conv_1" }).conversationId,
    "conv_1",
  );
  assert.equal(MemoryEntrySchema.parse({ ...base, scope: "bot", botId: "bot_1" }).botId, "bot_1");
  assert.equal(
    MemoryEntrySchema.parse({ ...base, scope: "botInSpace", botId: "bot_1", spaceId: "spc_1" }).scope,
    "botInSpace",
  );

  // Missing required scope foreign keys must fail
  assert.throws(() => MemoryEntrySchema.parse({ ...base, scope: "space" }), /requires spaceId/);
  assert.throws(() => MemoryEntrySchema.parse({ ...base, scope: "conversation" }), /requires conversationId/);
  assert.throws(() => MemoryEntrySchema.parse({ ...base, scope: "bot" }), /requires botId/);
  assert.throws(() => MemoryEntrySchema.parse({ ...base, scope: "botInSpace", spaceId: "spc_1" }), /requires botId/);

  // Bitemporal order inversions must fail
  assert.throws(() => MemoryEntrySchema.parse({ ...base, scope: "global", validToMs: NOW - 1 }), /validToMs/);
  assert.throws(() => MemoryEntrySchema.parse({ ...base, scope: "global", supersededAtMs: NOW }), /supersededAtMs/);

  // Empty evidenceQuote must fail
  assert.throws(() => MemoryEntrySchema.parse({ ...base, scope: "global", evidenceQuote: "   " }));
});

test("CONTRACTS-3: LivingSynthesis (6 sections), TensionCard (exact 30 predicates) & SituationFrame (1536B hard cap)", () => {
  assert.equal(LIVING_SYNTHESIS_SECTIONS.length, 6);
  const line = {
    id: "ln_1",
    text: "Keep Ring-0 frozen",
    lineHash: "a1b2c3d4",
    evidenceQuote: "Ring-0 is now frozen.",
    humanStated: true,
    revision: 1,
  };
  const synthesis = LivingSynthesisSchema.parse({
    id: "syn_1",
    spaceId: "spc_1",
    compartmentId: "cmp_1",
    revision: 1,
    goalAndJudgment: [line],
    verifiedFacts: [line],
    openTensions: [],
    rejectedOptions: [],
    blockersAndNextStep: [line],
    knownGaps: [],
    updatedAtMs: NOW,
  });
  assert.equal(synthesis.revision, 1);

  // Exact 30 unique structural predicates
  assert.equal(TENSION_PREDICATES.length, 30);
  assert.equal(new Set(TENSION_PREDICATES).size, 30);
  for (const pred of TENSION_PREDICATES) {
    assert.equal(TensionPredicateSchema.parse(pred), pred);
  }

  const card = TensionCardSchema.parse({
    id: "tc_1",
    spaceId: "spc_1",
    compartmentId: "cmp_1",
    predicate: "speed_vs_reversibility",
    deNounedSkeleton: "Accelerating irreversible commitment before verification shrinks option value.",
    anchor: "deployment-freeze",
    evidenceQuote: "Wait until blind eval passes before tagging.",
    confidence: 0.88,
    createdAtMs: NOW,
  });
  assert.equal(card.silenceThreshold, 0.72);
  assert.throws(() => TensionCardSchema.parse({ ...card, predicate: "made_up_predicate" }));
  assert.throws(
    () => TensionCardSchema.parse({ ...card, deNounedSkeleton: "See https://example.com/secret for details" }),
    /URLs/,
  );
  assert.throws(
    () => TensionCardSchema.parse({ ...card, deNounedSkeleton: "Reading /etc/passwd exposes host accounts" }),
    /file paths/,
  );

  // SituationFrame hard byte cap <= 1536 UTF-8 bytes
  const smallFrame = SituationFrameSchema.parse({
    spaceId: "spc_1",
    generatedAtMs: NOW,
    activeMandateSummary: "Ship v0.2 Wave 1 with zero Ring-0 edits",
    recentFileChanges: [{ path: "apps/daemon/src/index.ts", kind: "modified", atMs: NOW }],
    openCommitments: [{ id: "cmt_1", title: "Pass Red-Team gate", posture: "drive" }],
    activeBlockers: ["Waiting for Red-Team APPROVE"],
  });
  assert.ok(measureUtf8Bytes(smallFrame) <= SITUATION_FRAME_MAX_BYTES);

  // Construct an oversized frame (> 1536 UTF-8 bytes using CJK + multiple items)
  assert.throws(
    () =>
      SituationFrameSchema.parse({
        spaceId: "spc_1",
        generatedAtMs: NOW,
        activeMandateSummary: "甲".repeat(100),
        recentFileChanges: Array.from({ length: 12 }, (_, i) => ({
          path: `/very/long/path/segment/number/${i}/${"x".repeat(100)}.ts`,
          kind: "modified" as const,
          atMs: NOW,
        })),
        openCommitments: Array.from({ length: 6 }, (_, i) => ({
          id: `cmt_${i}`,
          title: "长期承诺事项测试内容".repeat(5),
          posture: "watch" as const,
        })),
        activeBlockers: ["阻塞项".repeat(30), "阻塞项".repeat(30)],
      }),
    /1536 bytes/,
  );
});

test("CONTRACTS-4: SpendRecord, SecretMetadata (strictly zero-plaintext), DaemonEvent & IME-M5 wire contracts + JSON Schema", () => {
  const spend = SpendRecordSchema.parse({
    id: "sp_1",
    spaceId: "spc_1",
    taskId: "task_1",
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    inputTokens: 1000,
    outputTokens: 250,
    cacheReadTokens: 800,
    cacheWriteTokens: 0,
    costUsd: 0.012,
    cachedRatio: 0.44,
    turnWeight: "lightweight",
    recordedAtMs: NOW,
  });
  assert.equal(spend.turnWeight, "lightweight");
  assert.throws(() => SpendBudgetConfigSchema.parse({ dailyLimitUsd: 0, perTaskLimitUsd: 5 }));

  const secMeta = SecretMetadataSchema.parse({
    id: "sec_1",
    name: "OPENAI_API_KEY",
    spaceId: "spc_1",
    kind: "api_key",
    externalRef: null,
    version: 1,
    revoked: false,
    createdAtMs: NOW,
    updatedAtMs: NOW,
    rotatedAtMs: null,
  });
  assert.equal(secMeta.version, 1);
  // Strict object rejects accidental plaintext fields
  assert.throws(() => SecretMetadataSchema.parse({ ...secMeta, value: "sk-secret" }));
  assert.throws(() => SecretMetadataSchema.parse({ ...secMeta, plaintext: "sk-secret" }));

  const ev = DaemonEventSchema.parse({
    cursor: 1,
    type: "mandate.flipped",
    spaceId: "spc_1",
    entityId: "mnd_1",
    authorityEpoch: 2,
    timestampMs: NOW,
    payload: { reason: "Counter-evidence received" },
  });
  assert.equal(ev.cursor, 1);
  assert.throws(() => DaemonEventSchema.parse({ ...ev, cursor: 0 }));
  assert.equal(DaemonEventBatchSchema.parse({ cursor: 1, events: [ev], hasMore: false }).events.length, 1);

  // IME-M5 narrow scopes & endpoints
  assert.deepStrictEqual([...IME_SCOPES], ["ime:assist", "ime:memory:write", "ime:voice:transcribe"]);
  assert.throws(() => ImeScopeSchema.parse("fs:write"));
  assert.equal(
    ImeAssistRequestSchema.parse({ task: "ask_silan", inputText: "我上次定的是周几开会？", appPackage: "com.tencent.mm" })
      .task,
    "ask_silan",
  );
  assert.equal(ImeAssistSseEventSchema.parse({ event: "delta", text: "周四" }).event, "delta");
  assert.equal(
    ImeAssistSseEventSchema.parse({
      event: "done",
      fullText: "周四下午三点",
      citations: [{ memoryId: "mem_1", scope: "space", excerpt: "周四 15:00 对齐" }],
    }).event,
    "done",
  );
  assert.equal(ImeAssistSseEventSchema.parse({ event: "error", code: "RATE_LIMIT", message: "retry later" }).event, "error");
  assert.equal(
    ImeHealthResponseSchema.parse({
      ok: true,
      protocolVersion: "ime-m5",
      scopes: ["ime:assist", "ime:memory:write"],
      authorityEpoch: 2,
      serverTimeMs: NOW,
    }).protocolVersion,
    "ime-m5",
  );
  assert.equal(
    ImeEventCreateRequestSchema.parse({
      clientEventId: "evt_1",
      type: "commitment_candidate",
      text: "明天上午十点前把合同发给你",
      appPackage: "com.tencent.mm",
      capturedAtMs: NOW,
      isSensitiveField: false,
    }).isSensitiveField,
    false,
  );
  // Password / banking fields MUST fail contract validation
  assert.throws(() =>
    ImeEventCreateRequestSchema.parse({
      clientEventId: "evt_2",
      type: "typing_capture",
      text: "hunter2",
      appPackage: "com.bank.app",
      capturedAtMs: NOW,
      isSensitiveField: true,
    }),
  );
  assert.equal(ImeEventDeleteRequestSchema.parse({ eventId: "evt_1" }).eventId, "evt_1");
  assert.equal(
    ImeVoiceTranscribeRequestSchema.parse({ audioBase64: "UklGRg==", mimeType: "audio/wav" }).polish,
    false,
  );
  assert.equal(ImeDisconnectRequestSchema.parse({ deviceId: "android_1" }).shredCompartment, false);
  assert.equal(
    ImeDisconnectResponseSchema.parse({ disconnected: true, revokedEpoch: 3, shredded: false }).revokedEpoch,
    3,
  );
  assert.equal(
    ImeDpopHeaderSchema.parse({ alg: "ES256", typ: "dpop+jwt", jwk: { kty: "EC", crv: "P-256", x: "abc", y: "def" } })
      .alg,
    "ES256",
  );
  assert.equal(
    ImePairUrlSchema.parse("http://192.168.1.10:4731/pair#token=AbCdEfGh1234567890"),
    "http://192.168.1.10:4731/pair#token=AbCdEfGh1234567890",
  );
  assert.throws(() => ImePairUrlSchema.parse("http://192.168.1.10:4731/wrong#token=AbCdEfGh1234567890"));
  assert.throws(() => ImePairUrlSchema.parse("http://192.168.1.10:4731/pair#token=short"));

  // Pure JSON Schema export via Zod v4
  const spaceJsonSchema = toContractJsonSchema(SpaceSchema);
  assert.equal(spaceJsonSchema.type, "object");
  assert.ok(spaceJsonSchema.properties && typeof spaceJsonSchema.properties === "object");
});
