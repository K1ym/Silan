import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const srcRoot = path.resolve(import.meta.dirname, "../src");

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = path.join(srcRoot, specifier.slice(2));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { redactAllSecrets } = await import("../src/lib/promptHelpers.ts");
const {
  MAX_TOTAL_ATTACHMENT_UTF8_BYTES,
  dispatchLiveTurn,
  resolveNoteChipAttachments,
} = await import("../src/hooks/daemonTurnDispatch.ts");
const { applyPolicyToBot, mergeHydratedBots } = await import("../src/hooks/storeDefaults.ts");
const { hydrateFromDaemon } = await import("../src/hooks/daemonHydrate.ts");
const { buildLiveAgentTurn } = await import("../src/hooks/daemonMappers.ts");
const { SilanApiError, SilanDaemonClient } = await import("../src/api/silanClient.ts");
const { MAIN_BRAIN_BOT, MAIN_BRAIN_PERSONA } = await import("../src/types/domain.ts");

test("RT-1: multiline PEM private key (closed & unclosed) & direct dispatchLiveTurn fail closed", async () => {
  const closedPem = [
    "before line",
    "-----BEGIN RSA PRIVATE KEY-----",
    "MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7Mhg0",
    "9876543210ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnop",
    "-----END RSA PRIVATE KEY-----",
    "after line",
  ].join("\n");
  const rClosed = redactAllSecrets(closedPem);
  assert.equal(rClosed.redactedCount, 1);
  assert.doesNotMatch(rClosed.cleaned, /BEGIN|END|MIIEowIBAA|9876543210/);
  assert.match(rClosed.cleaned, /before line/);
  assert.match(rClosed.cleaned, /after line/);

  const unclosedPem = [
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAAB",
  ].join("\n");
  const rUnclosed = redactAllSecrets(unclosedPem);
  assert.equal(rUnclosed.redactedCount, 1);
  assert.doesNotMatch(rUnclosed.cleaned, /BEGIN|b3BlbnNza/);

  let fetchCalled = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error("should never reach transport");
  }) as typeof fetch;

  try {
    const res = await dispatchLiveTurn({
      prompt: "please use sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456",
      speaker: MAIN_BRAIN_PERSONA,
      spaceId: "product",
      bots: [MAIN_BRAIN_BOT],
    });
    assert.equal(res.ok, false);
    assert.equal(fetchCalled, false, "direct dispatchLiveTurn must block secrets before HTTP");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("RT-2: stale hydration snapshot cannot overwrite newer Bot disclosure opt-out", () => {
  const botStart = {
    id: "bot-red",
    name: "红队",
    handle: "@red",
    specialty: "独立审计",
    disclosureLabel: "主脑可知 · 仅当前空间",
    activeSpaceIds: ["product"],
    personaId: "bot-red",
    discloseToBrain: true,
    shareOwnPrivateInSpaces: true,
    crossSpaceFacts: false,
    maxDisclosureBits: 73,
    lifecycleState: "active" as const,
  };
  const optedOutPolicy = {
    shareWithBrain: false,
    shareOwnPrivateInSpaces: true,
    allowCrossSpaceRecall: true,
    maxDisclosureBits: 73,
  };
  const updated = applyPolicyToBot(botStart, optedOutPolicy);
  assert.equal(updated.discloseToBrain, false);
  assert.equal(updated.maxDisclosureBits, 73);

  const merged = mergeHydratedBots(
    [botStart],
    { "bot-red": { epoch: 1, policy: optedOutPolicy } },
    0,
    {},
  );
  assert.equal(merged[0].discloseToBrain, false, "stale snapshot must not flip shareWithBrain back to true");
  assert.equal(merged[0].maxDisclosureBits, 73, "maxDisclosureBits must stay 73");
  assert.equal(merged[0].crossSpaceFacts, true, "crossSpaceFacts must stay preserved");
});

test("RT-6 & Web-Live Hydration: unauthenticated short-circuit, conflict entryA/B, secret revoked boolean & explicit sectionErrors", async () => {
  // 1. Unauthenticated browser session returns clean `unauthenticated` without hitting protected endpoints
  const unauthOutcome = await hydrateFromDaemon(
    {
      health: async () => ({ ok: true, version: "0.4.0-web-live" }),
      getAuthSession: async () => ({ authenticated: false }),
      listSpaces: async () => {
        throw new Error("must not call listSpaces when unauthenticated");
      },
    } as never,
    MAIN_BRAIN_BOT,
  );
  assert.equal(unauthOutcome.state, "unauthenticated");

  // 2. Partial section failures surface explicit errors; revoked secrets excluded; entryAId/entryBId conflicts mapped
  const fakeClient = {
    health: async () => ({ ok: true, version: "0.4.0-web-live" }),
    getAuthSession: async () => ({ authenticated: true, principal: "human", isHuman: true, spaceId: null }),
    listSpaces: async () => ({ spaces: [] }),
    listBots: async () => ({ bots: [] }),
    listMemories: async () => {
      throw new SilanApiError(403, "Forbidden", "memory forbidden");
    },
    listMemoryConflicts: async () => ({
      conflicts: [
        {
          id: "cf-1",
          compartmentId: "cmp_global",
          spaceId: null,
          entryAId: "mem-a",
          entryBId: "mem-b",
          topicKey: "editor-theme",
          reason: "contradictory preference",
          status: "pending",
          createdAtMs: Date.now(),
        },
      ],
    }),
    listCommitments: async () => ({ commitments: [] }),
    listEffects: async () => {
      throw new SilanApiError(403, "Forbidden", "effects forbidden");
    },
    listSecrets: async () => ({
      secrets: [
        { id: "s-active", name: "OPENAI_API_KEY", kind: "api_key", spaceId: null, version: 1, revoked: false, updatedAtMs: Date.now() },
        { id: "s-revoked", name: "OLD_KEY", kind: "api_key", spaceId: null, version: 1, revoked: true, updatedAtMs: Date.now() },
      ],
    }),
    getPrivacyAudit: async () => {
      throw new SilanApiError(403, "Forbidden", "audit forbidden");
    },
    getSpendSummary: async () => null,
    probeProviders: async () => {
      throw new SilanApiError(500, "InternalError", "probe failed");
    },
    getModelSettings: async () => ({ settings: { defaultProvider: null, defaultModelId: null, customGateways: [] }, activeDefaultModel: null }),
  };

  const outcome = await hydrateFromDaemon(fakeClient as never, MAIN_BRAIN_BOT);
  assert.equal(outcome.state, "ready");
  if (outcome.state === "ready") {
    assert.match(outcome.snapshot.sectionErrors.memories ?? "", /403/);
    assert.match(outcome.snapshot.sectionErrors.privacy ?? "", /403/);
    assert.match(outcome.snapshot.sectionErrors.effects ?? "", /403/);
    assert.match(outcome.snapshot.sectionErrors.providers ?? "", /500/);
    assert.equal(outcome.snapshot.vaultKeys.length, 1, "revoked: true secret must be excluded");
    assert.equal(outcome.snapshot.vaultKeys[0].id, "s-active");
    assert.equal(outcome.snapshot.conflicts.length, 1);
    assert.equal(outcome.snapshot.conflicts[0].topic, "editor-theme");
    assert.equal(outcome.snapshot.conflicts[0].existingMemoryId, "mem-a");
    assert.equal(outcome.snapshot.conflicts[0].incomingMemoryId, "mem-b");
  }

  // 3. Turn usage reads strictly from `modelResult.usage`
  const agentTurn = buildLiveAgentTurn({
    turnId: "t-1",
    spaceId: "sp-1",
    conversationId: "conv-1",
    turnWeight: "lightweight",
    mode: "model",
    speaker: { kind: "silan", harness: "model" },
    autoAttachedBot: false,
    matchedMention: null,
    memoryCitations: [],
    l1Count: 2,
    replyText: "已处理",
    modelResult: {
      provider: "openai",
      modelId: "gpt-5",
      text: "已处理",
      usage: { inputTokens: 120, outputTokens: 45, cachedRatio: 0.62, costUsd: 0.0012 },
    },
  });
  assert.equal(agentTurn.cachedRatio, 0.62);
  assert.equal(agentTurn.inputTokens, 120);
  assert.equal(agentTurn.outputTokens, 45);
  assert.equal(agentTurn.costUsd, 0.0012);
});

test("RT-7 & MarkdownPreview safety: Vite dev proxy injects ZERO token files and MarkdownPreview has zero innerHTML", () => {
  const webRoot = path.resolve(import.meta.dirname, "..");
  const viteCfg = fs.readFileSync(path.join(webRoot, "vite.config.ts"), "utf8");
  assert.doesNotMatch(viteCfg, /daemon\.token|Authorization|SILAN_DAEMON_TOKEN|4739/, "dev proxy must never inject token files or hardcode 4739");
  assert.match(viteCfg, /xfwd:\s*true/, "dev proxy must forward canonical proxy headers cleanly");

  const mdSrc = fs.readFileSync(
    path.join(webRoot, "src/components/workbench/MarkdownPreview.tsx"),
    "utf8",
  );
  assert.doesNotMatch(mdSrc, /dangerouslySetInnerHTML|\.innerHTML\b/, "MarkdownPreview must be pure React nodes");
});

test("P1-1: SilanDaemonClient triggers onUnauthorized on Silan 401 (request & requestBlob), skipping /api/auth/session and degraded upstream 401", async () => {
  const origFetch = globalThis.fetch;
  let unauthorizedHits = 0;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/api/spaces")) {
      return new Response(JSON.stringify({ error: "Unauthorized", message: "Session expired" }), { status: 401 });
    }
    if (url.endsWith("/api/backup/download")) {
      return new Response(JSON.stringify({ error: "Unauthorized", message: "Cookie expired" }), { status: 401 });
    }
    if (url.endsWith("/api/auth/session")) {
      return new Response(JSON.stringify({ error: "InvalidToken", message: "Bad token" }), { status: 401 });
    }
    if (url.endsWith("/api/runtime/turn")) {
      return new Response(
        JSON.stringify({ error: "Upstream provider rejected API key", degraded: true }),
        { status: 401 },
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    const client = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4731" });
    client.setOnUnauthorized(() => {
      unauthorizedHits += 1;
    });

    await assert.rejects(() => client.listSpaces(), SilanApiError);
    assert.equal(unauthorizedHits, 1, "request() 401 on protected endpoint must trigger onUnauthorized");

    await assert.rejects(
      () => client.downloadEncryptedBackup({ passphrase: "long-secret-passphrase" }),
      SilanApiError,
    );
    assert.equal(unauthorizedHits, 2, "requestBlob() 401 on protected endpoint must trigger onUnauthorized");

    await assert.rejects(() => client.loginSession("wrong-token"), SilanApiError);
    assert.equal(unauthorizedHits, 2, "/api/auth/session 401 must NOT trigger onUnauthorized");

    await assert.rejects(
      () => client.runtimeTurn({ spaceId: "product", prompt: "hello" }),
      SilanApiError,
    );
    assert.equal(
      unauthorizedHits,
      2,
      "upstream LLM 401 with degraded: true must NOT falsely relock Silan session",
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("P1-2: resetCursor() resets monotonic WS cursor to 0 so lower-cursor frames after DB restore are accepted", () => {
  const client = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4731" });
  const received: number[] = [];

  const makeFrame = (cursor: number) =>
    JSON.stringify({
      type: "event",
      event: {
        cursor,
        type: "note.updated",
        spaceId: "product",
        authorityEpoch: 1,
        timestampMs: 1700000000000 + cursor,
        payload: { cursor },
      },
    });

  client.handleWsRawFrame(makeFrame(42), { onEvent: (e) => received.push(e.cursor) });
  assert.equal(client.getCursor(), 42);
  assert.deepEqual(received, [42]);

  // Without reset, lower-cursor frame is ignored monotonically
  client.handleWsRawFrame(makeFrame(5), { onEvent: (e) => received.push(e.cursor) });
  assert.deepEqual(received, [42]);

  // After logout/relock resetCursor(), lower-cursor frames (e.g. after DB restore) are accepted
  client.resetCursor();
  assert.equal(client.getCursor(), 0);
  client.handleWsRawFrame(makeFrame(5), { onEvent: (e) => received.push(e.cursor) });
  assert.equal(client.getCursor(), 5);
  assert.deepEqual(received, [42, 5]);
});

test("P1-3: chip-only @Note dispatch synthesizes prompt + redacted strict attachments; pure secret chip fails closed", async () => {
  const origFetch = globalThis.fetch;
  const calls: { url: string; body: Record<string, unknown> }[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ url, body });

    if (url.includes("/api/runtime/turn")) {
      return new Response(
        JSON.stringify({
          turnId: "turn_note_1",
          spaceId: "product",
          conversationId: "conv_note_1",
          turnWeight: "heavyweight",
          mode: "model",
          speaker: { kind: "silan", harness: "model" },
          autoAttachedBot: false,
          matchedMention: null,
          memoryCitations: [],
          l1Count: 1,
          replyText: "已结合动态笔记完成整理",
        }),
        { status: 200 },
      );
    }
    if (url.includes("/api/bots/bot-red/turn")) {
      return new Response(
        JSON.stringify({
          turnId: "bturn_note_1",
          botId: "bot-red",
          conversationId: "bconv_note_1",
          turnWeight: "lightweight",
          mode: "model",
          speaker: { kind: "bot", botId: "bot-red", botName: "红队", botHandle: "red", harness: "model" },
          mountedToolNames: [],
          memoryCitations: [],
          l1Count: 0,
          replyText: "已审阅笔记",
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({ mode: "ask", status: "model", replyText: "已整理", citations: [] }),
      { status: 200 },
    );
  }) as typeof fetch;

  const notesBySpace = {
    product: [
      {
        id: "note-arch",
        spaceId: "product",
        title: "Q3 架构规划",
        summary: "核心架构结论",
        revision: 3,
        updatedAt: "刚刚",
        wordCount: "48 字",
        blocks: [
          {
            id: "b1",
            heading: "安全边界",
            body: "绝不发送密钥 sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456 到上游。",
            author: "human" as const,
          },
        ],
      },
    ],
  };

  try {
    // 1. Pure secret-placeholder chip + empty prompt MUST fail closed with zero HTTP calls
    const blocked = await dispatchLiveTurn({
      prompt: "   ",
      chips: [{ id: "sec-placeholder", label: "凭据占位符 · 已拦截明文", secret: true }],
      notesBySpace,
      speaker: MAIN_BRAIN_PERSONA,
      spaceId: "product",
      bots: [MAIN_BRAIN_BOT],
    });
    assert.equal(blocked.ok, false);
    assert.equal(calls.length, 0, "pure secret-placeholder chip must never dispatch empty prompt");

    // 2. Space chip-only @Note dispatch -> synthesized non-empty prompt + strict redacted markdown attachment
    const spaceRes = await dispatchLiveTurn({
      prompt: "",
      chips: [
        { id: "sec-placeholder", label: "凭据占位符 · 已拦截明文", secret: true },
        { id: "note-note-arch", label: "Q3 架构规划", noteId: "note-arch" },
      ],
      notesBySpace,
      speaker: MAIN_BRAIN_PERSONA,
      spaceId: "product",
      bots: [MAIN_BRAIN_BOT],
    });
    assert.equal(spaceRes.ok, true);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith("/api/runtime/turn"));
    const runtimeBody = calls[0].body;
    assert.equal(typeof runtimeBody.prompt, "string");
    assert.ok((runtimeBody.prompt as string).trim().length > 0, "prompt must satisfy z.string().trim().min(1)");
    assert.match(runtimeBody.prompt as string, /Q3 架构规划/);

    const attachments = runtimeBody.attachments as Record<string, unknown>[];
    assert.equal(Array.isArray(attachments), true);
    assert.equal(attachments.length, 1);
    assert.deepEqual(
      Object.keys(attachments[0]).sort(),
      ["filename", "format", "kind", "text"],
      "attachment keys must strictly match RuntimeAttachmentInputSchema",
    );
    assert.equal(attachments[0].kind, "text");
    assert.equal(attachments[0].format, "markdown");
    assert.equal(attachments[0].filename, "Q3 架构规划.md");
    assert.match(String(attachments[0].text), /# Q3 架构规划/);
    assert.match(String(attachments[0].text), /## 安全边界/);
    assert.doesNotMatch(
      String(attachments[0].text),
      /sk-proj-/,
      "attached note markdown must be secret-redacted before dispatch",
    );

    // 3. Bot 1v1 chip-only @Note dispatch -> appends redacted excerpt to prompt (no attachments key)
    const botRes = await dispatchLiveTurn({
      prompt: "",
      chips: [{ id: "note-note-arch", label: "Q3 架构规划", noteId: "note-arch" }],
      notesBySpace,
      speaker: { id: "bot-red", botId: "bot-red", name: "红队", roleLabel: "盲审", isRole: true },
      spaceId: null,
      bots: [
        MAIN_BRAIN_BOT,
        {
          id: "bot-red",
          name: "红队",
          handle: "@red",
          specialty: "审计",
          disclosureLabel: "隔离",
          activeSpaceIds: ["product"],
          personaId: "bot-red",
          discloseToBrain: false,
          crossSpaceFacts: false,
          lifecycleState: "active",
        },
      ],
    });
    assert.equal(botRes.ok, true);
    assert.equal(calls.length, 2);
    assert.ok(calls[1].url.endsWith("/api/bots/bot-red/turn"));
    assert.equal("attachments" in calls[1].body, false, "botDirectTurn must not send unsupported attachments key");
    assert.match(String(calls[1].body.prompt), /Q3 架构规划/);
    assert.match(String(calls[1].body.prompt), /安全边界/);
    assert.doesNotMatch(String(calls[1].body.prompt), /sk-proj-/);

    // 4. Unscoped Silan quick-summon chip-only @Note dispatch -> appends redacted excerpt to text (no attachments key)
    const qsRes = await dispatchLiveTurn({
      prompt: "",
      chips: [{ id: "note-note-arch", label: "Q3 架构规划", noteId: "note-arch" }],
      notesBySpace,
      speaker: MAIN_BRAIN_PERSONA,
      spaceId: null,
      bots: [MAIN_BRAIN_BOT],
    });
    assert.equal(qsRes.ok, true);
    assert.equal(calls.length, 3);
    assert.ok(calls[2].url.endsWith("/api/quick-summon"));
    assert.equal("attachments" in calls[2].body, false, "quickSummon must not send unsupported attachments key");
    assert.match(String(calls[2].body.text), /Q3 架构规划/);
    assert.match(String(calls[2].body.text), /安全边界/);
    assert.doesNotMatch(String(calls[2].body.text), /sk-proj-/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("P1-R2-1a: Space-scoped turn strictly drops foreign-compartment and archived-Space @Note chips", async () => {
  const origFetch = globalThis.fetch;
  const calls: { url: string; body: Record<string, unknown> }[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ url, body });
    return new Response(
      JSON.stringify({
        turnId: "turn_iso_1",
        spaceId: "space-work",
        conversationId: "conv_iso_1",
        turnWeight: "lightweight",
        mode: "model",
        speaker: { kind: "silan", harness: "model" },
        autoAttachedBot: false,
        matchedMention: null,
        memoryCitations: [],
        l1Count: 0,
        replyText: "已处理工作空间请求",
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const spaces = [
    { id: "space-work", lifecycleState: "active" as const },
    { id: "space-medical", lifecycleState: "active" as const },
    { id: "space-archived", lifecycleState: "archived" as const },
  ];

  const notesBySpace = {
    "space-work": [
      {
        id: "note-work",
        spaceId: "space-work",
        title: "工作周报",
        summary: "工作进展",
        revision: 1,
        updatedAt: "刚刚",
        wordCount: "12 字",
        blocks: [{ id: "bw1", heading: "进展", body: "完成接口联调", author: "human" as const }],
      },
    ],
    "space-medical": [
      {
        id: "note-med",
        spaceId: "space-medical",
        title: "体检隐私记录",
        summary: "敏感病历",
        revision: 1,
        updatedAt: "刚刚",
        wordCount: "18 字",
        blocks: [{ id: "bm1", heading: "诊断", body: "MEDICAL_SECRET_MARKER_991", author: "human" as const }],
      },
    ],
    "space-archived": [
      {
        id: "note-old",
        spaceId: "space-archived",
        title: "已归档旧笔记",
        summary: "旧归档",
        revision: 1,
        updatedAt: "上周",
        wordCount: "10 字",
        blocks: [{ id: "ba1", heading: "归档", body: "ARCHIVED_SECRET_MARKER_772", author: "human" as const }],
      },
    ],
  };

  try {
    // 1. Prompt in space-work + foreign @Note chip from space-medical -> foreign note dropped, zero leak
    const res = await dispatchLiveTurn({
      prompt: "帮我总结本周重点",
      chips: [{ id: "chip-med", label: "体检隐私记录", noteId: "note-med" }],
      notesBySpace,
      spaces,
      speaker: MAIN_BRAIN_PERSONA,
      spaceId: "space-work",
      bots: [MAIN_BRAIN_BOT],
    });
    assert.equal(res.ok, true);
    assert.equal(calls.length, 1);
    const body = calls[0].body;
    assert.equal("attachments" in body, false, "foreign compartment note must never produce attachments");
    assert.doesNotMatch(JSON.stringify(body), /MEDICAL_SECRET_MARKER_991|体检隐私记录/);

    // 2. Chip-only dispatch with foreign @Note in space-work -> fails closed with zero HTTP calls
    const blockedForeign = await dispatchLiveTurn({
      prompt: "   ",
      chips: [{ id: "chip-med", label: "体检隐私记录", noteId: "note-med" }],
      notesBySpace,
      spaces,
      speaker: MAIN_BRAIN_PERSONA,
      spaceId: "space-work",
      bots: [MAIN_BRAIN_BOT],
    });
    assert.equal(blockedForeign.ok, false);
    assert.equal(calls.length, 1, "chip-only foreign note must fail closed before HTTP");

    // 3. Direct resolveNoteChipAttachments on archived spaceId -> returns empty
    const archivedResolved = resolveNoteChipAttachments(
      [{ id: "chip-old", label: "已归档旧笔记", noteId: "note-old" }],
      "space-archived",
      notesBySpace,
      { spaces },
    );
    assert.equal(archivedResolved.length, 0, "archived space must not resolve living notes");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("P1-R2-1b: Bot 1v1 resolves @Note strictly from non-archived mounted activeSpaceIds only", async () => {
  const origFetch = globalThis.fetch;
  const calls: { url: string; body: Record<string, unknown> }[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ url, body });
    return new Response(
      JSON.stringify({
        turnId: "bturn_iso_1",
        botId: "bot-red",
        conversationId: "bconv_iso_1",
        turnWeight: "lightweight",
        mode: "model",
        speaker: { kind: "bot", botId: "bot-red", botName: "红队", botHandle: "red", harness: "model" },
        mountedToolNames: [],
        memoryCitations: [],
        l1Count: 0,
        replyText: "已按隔离边界完成审阅",
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const spaces = [
    { id: "space-work", lifecycleState: "active" as const },
    { id: "space-medical", lifecycleState: "active" as const },
    { id: "space-archived", lifecycleState: "archived" as const },
  ];

  const notesBySpace = {
    "space-work": [
      {
        id: "note-work",
        spaceId: "space-work",
        title: "已挂载工作笔记",
        summary: "允许访问",
        revision: 1,
        updatedAt: "刚刚",
        wordCount: "14 字",
        blocks: [{ id: "bw1", heading: "要点", body: "ALLOWED_WORK_CONTENT_101", author: "human" as const }],
      },
    ],
    "space-medical": [
      {
        id: "note-med",
        spaceId: "space-medical",
        title: "未挂载医疗笔记",
        summary: "禁止越权",
        revision: 1,
        updatedAt: "刚刚",
        wordCount: "14 字",
        blocks: [{ id: "bm1", heading: "病历", body: "UNMOUNTED_MEDICAL_LEAK_202", author: "human" as const }],
      },
    ],
    "space-archived": [
      {
        id: "note-arch",
        spaceId: "space-archived",
        title: "已归档挂载笔记",
        summary: "归档应排除",
        revision: 1,
        updatedAt: "上月",
        wordCount: "14 字",
        blocks: [{ id: "ba1", heading: "归档", body: "ARCHIVED_MOUNT_LEAK_303", author: "human" as const }],
      },
    ],
  };

  const botSpeaker = { id: "bot-red", botId: "bot-red", name: "红队", roleLabel: "盲审", isRole: true };
  const bots = [
    MAIN_BRAIN_BOT,
    {
      id: "bot-red",
      name: "红队",
      handle: "@red",
      specialty: "安全审计",
      disclosureLabel: "隔离",
      activeSpaceIds: ["space-work", "space-archived"],
      personaId: "bot-red",
      discloseToBrain: false,
      crossSpaceFacts: false,
      lifecycleState: "active" as const,
    },
  ];

  try {
    const res = await dispatchLiveTurn({
      prompt: "请审阅以上材料",
      chips: [
        { id: "c-work", label: "已挂载工作笔记", noteId: "note-work" },
        { id: "c-med", label: "未挂载医疗笔记", noteId: "note-med" },
        { id: "c-arch", label: "已归档挂载笔记", noteId: "note-arch" },
      ],
      notesBySpace,
      spaces,
      speaker: botSpeaker,
      spaceId: null,
      bots,
    });
    assert.equal(res.ok, true);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith("/api/bots/bot-red/turn"));
    const sentPrompt = String(calls[0].body.prompt);
    assert.match(sentPrompt, /ALLOWED_WORK_CONTENT_101/);
    assert.doesNotMatch(sentPrompt, /UNMOUNTED_MEDICAL_LEAK_202|未挂载医疗笔记/);
    assert.doesNotMatch(sentPrompt, /ARCHIVED_MOUNT_LEAK_303|已归档挂载笔记/);

    // Unscoped Silan (spaceId === null, !speaker.isRole) excludes archived Spaces too
    const unscopedResolved = resolveNoteChipAttachments(
      [
        { id: "c-work", label: "已挂载工作笔记", noteId: "note-work" },
        { id: "c-arch", label: "已归档挂载笔记", noteId: "note-arch" },
      ],
      null,
      notesBySpace,
      { spaces, speaker: MAIN_BRAIN_PERSONA, bots },
    );
    assert.deepEqual(
      unscopedResolved.map((n) => n.noteId),
      ["note-work"],
      "unscoped Silan must exclude archived Spaces when spaces metadata is present",
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("P1-R2-1c: Aggregate UTF-8 attachment cap stays <= 1_400_000 bytes across huge CJK notes and fixpoint-scrubs nested split-token secrets", () => {
  const encoder = new TextEncoder();
  const cjkBlock = "思兰本地优先个人记忆隔离边界测试内容。".repeat(6_000); // ~114,000 CJK chars -> ~342,000 UTF-8 bytes each
  const hugeNotes = Array.from({ length: 8 }, (_, idx) => ({
    id: `note-cjk-${idx}`,
    spaceId: "space-work",
    title: `超长中文笔记-${idx}`,
    summary: "压测",
    revision: 1,
    updatedAt: "刚刚",
    wordCount: "114000 字",
    blocks: [{ id: `b-${idx}`, heading: "正文", body: cjkBlock, author: "human" as const }],
  }));

  const chips = hugeNotes.map((n) => ({ id: `chip-${n.id}`, label: n.title, noteId: n.id }));
  const resolvedHuge = resolveNoteChipAttachments(chips, "space-work", { "space-work": hugeNotes });
  assert.ok(resolvedHuge.length >= 4 && resolvedHuge.length < 8, "should cap attachments within UTF-8 byte budget");
  const totalBytes = resolvedHuge.reduce(
    (sum, item) => sum + encoder.encode(item.attachment.text).byteLength,
    0,
  );
  assert.ok(
    totalBytes <= MAX_TOTAL_ATTACHMENT_UTF8_BYTES,
    `aggregate UTF-8 attachment bytes (${totalBytes}) must stay <= ${MAX_TOTAL_ATTACHMENT_UTF8_BYTES}`,
  );
  assert.ok(totalBytes > 1_000_000, "should utilize available budget cleanly rather than dropping everything");

  // Nested split-token secrets: removing inner PEM must NOT reconstitute an outer live secret
  const innerPem = [
    "-----BEGIN RSA PRIVATE KEY-----",
    "MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7Mhg0",
    "-----END RSA PRIVATE KEY-----",
  ].join("\n");
  const splitOpenAiKey = `sk-proj-AB${innerPem}CDEFGHIJKLMNOPQRSTUVWXYZ123456`;
  const splitDbUrl = `https://alice:my${innerPem}secret@db.example.com`;
  const splitPemByAwsKey = [
    "-----BEGIN RSA PRIVATE KEY----AKIAIOSFODNN7EXAMPLE-",
    "MIIEowIBAAKCAQEA9876543210ZYXWVUTSRQPONMLKJIHGFEDCBA",
    "-----END RSA PRIVATE KEY-----",
  ].join("\n");
  assert.match(
    redactAllSecrets(splitPemByAwsKey).cleaned,
    /BEGIN RSA PRIVATE KEY/,
    "sanity check: single-pass redaction leaves reconstituted PEM header that fixpoint scrubbing must catch",
  );

  const secretNotes = {
    "space-work": [
      {
        id: "note-split-secret",
        spaceId: "space-work",
        title: `含嵌套密钥 ${splitOpenAiKey}`,
        summary: "红队嵌套脱敏",
        revision: 1,
        updatedAt: "刚刚",
        wordCount: "50 字",
        blocks: [
          {
            id: "bs1",
            heading: "安全红队",
            body: `前缀正文 ${splitOpenAiKey} 中间正文 ${splitDbUrl} 嵌套私钥 ${splitPemByAwsKey} 后缀正文`,
            author: "human" as const,
          },
        ],
      },
    ],
  };

  const resolvedSecret = resolveNoteChipAttachments(
    [{ id: "chip-sec", label: "含嵌套密钥", noteId: "note-split-secret" }],
    "space-work",
    secretNotes,
  );
  assert.equal(resolvedSecret.length, 1);
  const md = resolvedSecret[0].attachment.text;
  assert.match(md, /前缀正文/);
  assert.match(md, /后缀正文/);
  assert.doesNotMatch(
    md,
    /sk-proj-|AKIA|BEGIN|END|MIIEowIBAA|CDEFGHIJKLMNOPQRSTUVWXYZ123456|ZYXWVUTSRQ|alice:|mysecret/,
    "nested split-token secrets must be fully scrubbed by fixpoint redaction",
  );
  assert.equal(redactAllSecrets(md).redactedCount, 0);
});
