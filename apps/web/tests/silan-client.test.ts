import test from "node:test";
import assert from "node:assert/strict";
import { parseDaemonWsMessage, SilanDaemonClient } from "../src/api/silanClient.ts";

const VALID_EFFECT_STATES = new Set([
  "Proposed",
  "Prepared",
  "Authorized",
  "Dispatched",
  "Confirmed",
  "OutcomeUnknown",
  "Reconciled",
]);
const VALID_MEMORY_LAYERS = new Set(["L0", "L1", "L2"]);
const PAIR_URL_HASH_RE = /^#token=([A-Za-z0-9._-]{16,256})$/;

test("SilanDaemonClient WS URL, header auth, and ws-hub envelopes match checked-in daemon", () => {
  const token = "test-session-token-1234567890";
  const client = new SilanDaemonClient({
    baseUrl: "http://127.0.0.1:4731",
    token,
  });

  const wsUrl = client.buildWsUrl(12);
  assert.equal(wsUrl, "ws://127.0.0.1:4731/ws?afterCursor=12");
  assert.doesNotMatch(wsUrl, /token=/, "must never leak bearer token in WS query string");
  assert.equal(client.getAuthHeaders().Authorization, `Bearer ${token}`);

  const received: number[] = [];
  const synced: number[] = [];
  const ev1 = JSON.stringify({
    type: "event",
    event: {
      cursor: 13,
      type: "deliberation.created",
      spaceId: "product",
      authorityEpoch: 4,
      timestampMs: 1700000000000,
      payload: { id: "dl-1" },
    },
  });
  const ev2 = JSON.stringify({
    type: "event",
    event: {
      cursor: 14,
      type: "memory.upserted",
      spaceId: "product",
      authorityEpoch: 4,
      timestampMs: 1700000001000,
      payload: { id: "m-1" },
    },
  });
  const syncFrame = JSON.stringify({ type: "synced", cursor: 14 });

  assert.equal(parseDaemonWsMessage(ev1)?.type, "event");
  assert.equal(parseDaemonWsMessage(syncFrame)?.type, "synced");
  assert.equal(parseDaemonWsMessage("not-json"), null);

  client.handleWsRawFrame(ev1, { onEvent: (e) => received.push(e.cursor), onSynced: (c) => synced.push(c) });
  client.handleWsRawFrame(ev1, { onEvent: (e) => received.push(e.cursor), onSynced: (c) => synced.push(c) });
  client.handleWsRawFrame(ev2, { onEvent: (e) => received.push(e.cursor), onSynced: (c) => synced.push(c) });
  client.handleWsRawFrame(syncFrame, { onEvent: (e) => received.push(e.cursor), onSynced: (c) => synced.push(c) });

  assert.deepEqual(received, [13, 14]);
  assert.deepEqual(synced, [14]);
  assert.equal(client.getCursor(), 14);
});

test("SilanDaemonClient HTTP payloads match checked-in v0.3.1 daemon contract shapes", async () => {
  const calls: { url: string; method: string; body: unknown; auth: string | null }[] = [];
  const origFetch = globalThis.fetch;
  const validPairUrl = "http://127.0.0.1:4731/pair#token=abcdef1234567890abcdef";

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const hdrs = (init?.headers ?? {}) as Record<string, string>;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? "GET", body, auth: hdrs.Authorization ?? null });

    if (url.endsWith("/api/auth/pairing-token")) {
      return new Response(
        JSON.stringify({
          grantId: "g-1",
          pairUrl: validPairUrl,
          scopes: ["ime:assist"],
          allowedSpaceIds: ["product"],
          expiresAtMs: Date.now() + 60_000,
          createdAtMs: Date.now(),
        }),
        { status: 201 },
      );
    }
    if (url.endsWith("/authorize")) {
      return new Response(JSON.stringify({ effect: { id: "ef-1", state: "Authorized" } }), { status: 200 });
    }
    if (url.endsWith("/cancel")) {
      return new Response(JSON.stringify({ released: true, state: "Reconciled" }), { status: 200 });
    }
    return new Response(JSON.stringify({ deliberation: { id: "d-1" }, entry: { id: "m-1" } }), { status: 201 });
  }) as typeof fetch;

  try {
    const client = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4731", token: "tok1234567890123456" });

    await client.submitDeliberation({
      spaceId: "product",
      question: "采用哪种色板基准？",
      chosenOption: "纯中性瓷白 / 石墨",
      rationale: "暗光 OLED 下无泛黄偏色",
      flipConditions: [{ id: "fc-1", condition: "高亮度下反馈刺眼" }],
    });

    await client.upsertMemory({
      spaceId: "product",
      layer: "L1",
      title: "中性色板偏好",
      content: "避免暖米黄背景",
      evidenceQuote: "感觉有点泛黄",
    });

    const pairing = await client.createImePairingToken({
      allowedSpaceIds: ["product"],
      deviceLabel: "Lenovo TB324ZC",
    });
    const parsedUrl = new URL(pairing.pairUrl);
    assert.equal(parsedUrl.pathname, "/pair");
    assert.match(parsedUrl.hash, PAIR_URL_HASH_RE);

    const authRes = await client.authorizeEffect("ef-1");
    assert.ok(VALID_EFFECT_STATES.has(String(authRes.effect?.state)));

    const cancelRes = await client.cancelEffect("ef-1");
    assert.equal(cancelRes.released, true);
    assert.ok(VALID_EFFECT_STATES.has(cancelRes.state));
    assert.equal(cancelRes.state, "Reconciled");

    assert.equal(calls.length, 5);
    const delib = calls[0].body as { flipConditions: { id: string; condition: string }[] };
    assert.equal(delib.flipConditions[0].id, "fc-1");
    assert.equal(delib.flipConditions[0].condition, "高亮度下反馈刺眼");
    const mem = calls[1].body as { layer: string; content: string };
    assert.ok(VALID_MEMORY_LAYERS.has(mem.layer));
    assert.equal(mem.content, "避免暖米黄背景");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("SilanDaemonClient v0.4 Wave A routes: bots, archive/wake, bot 1v1 turn, runtime @Bot, 5-scope memory & shred", async () => {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const origFetch = globalThis.fetch;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? "GET", body });

    if (url.includes("/api/bots/bot-1/turn")) {
      return new Response(
        JSON.stringify({
          turnId: "bturn_1",
          botId: "bot-1",
          conversationId: "bconv_1",
          turnWeight: "lightweight",
          mode: "local_context_only",
          speaker: { kind: "bot", botId: "bot-1", botName: "深研助手", botHandle: "research", harness: "model" },
          mountedToolNames: [],
          memoryCitations: [],
          l1Count: 0,
          replyText: "ok",
        }),
        { status: 200 },
      );
    }
    if (url.includes("/api/runtime/turn")) {
      return new Response(
        JSON.stringify({
          turnId: "turn_1",
          spaceId: "product",
          conversationId: "conv_1",
          turnWeight: "lightweight",
          mode: "local_context_only",
          speaker: { kind: "bot", botId: "bot-1", botName: "深研助手", botHandle: "research", harness: "model" },
          autoAttachedBot: true,
          matchedMention: "@research",
          memoryCitations: [],
          l1Count: 0,
          replyText: "mounted",
        }),
        { status: 200 },
      );
    }
    if (url.includes("/archive")) {
      return new Response(
        JSON.stringify({
          bot: { id: "bot-1", lifecycleState: "archived" },
          archivedMemories: { compartmentId: "cmp_bot_1", affectedCount: 2, lifecycleState: "archived", updatedAtMs: Date.now() },
          archivedBotInSpaceCount: 1,
          space: { id: "s1", lifecycleState: "archived" },
          entry: { id: "m1", lifecycleState: "archived" },
        }),
        { status: 200 },
      );
    }
    if (url.includes("/wake")) {
      return new Response(
        JSON.stringify({
          bot: { id: "bot-1", lifecycleState: "active" },
          wokenMemories: { compartmentId: "cmp_bot_1", affectedCount: 2, lifecycleState: "active", updatedAtMs: Date.now() },
          wokenBotInSpaceCount: 1,
          space: { id: "s1", lifecycleState: "active" },
          entry: { id: "m1", lifecycleState: "active" },
        }),
        { status: 200 },
      );
    }
    if (url.includes("/shred")) {
      return new Response(
        JSON.stringify({
          compartmentId: "cmp_bot_1",
          kekDestroyed: false,
          pendingShredRecorded: true,
          pendingHoldRecordIds: ["rec-hold-1"],
          shreddedRecordCount: 0,
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ bots: [], spaces: [], entry: { id: "m1" }, secrets: [] }), { status: 200 });
  }) as typeof fetch;

  try {
    const client = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4739" });
    await client.listBots(true);
    await client.listSpaces(true);
    const bTurn = await client.botDirectTurn("bot-1", { prompt: "1v1 test" });
    assert.equal(bTurn.speaker.kind, "bot");
    const rTurn = await client.runtimeTurn({ spaceId: "product", prompt: "@research 核验" });
    assert.equal(rTurn.autoAttachedBot, true);
    const archBot = await client.archiveBot("bot-1", "test");
    assert.equal(archBot.archivedMemories.affectedCount, 2);
    const wakeBot = await client.wakeBot("bot-1");
    assert.equal(wakeBot.wokenMemories.affectedCount, 2);
    await client.archiveSpace("s1");
    await client.wakeSpace("s1");
    await client.archiveMemory("m1");
    await client.wakeMemory("m1");
    await client.upsertMemory({ scope: "bot", botId: "bot-1", title: "规则", content: "内容", evidenceQuote: "出处" });
    const shredRes = await client.shredCompartment("cmp_bot_1");
    assert.equal(shredRes.kekDestroyed, false);
    assert.equal(shredRes.pendingShredRecorded, true);
    assert.equal(shredRes.pendingHoldRecordIds.length, 1);

    await client.listSecrets("product");
    await client.revokeSecret("sec-1", "product");

    assert.ok(calls.some((c) => c.url.endsWith("/api/bots?includeArchived=true")));
    assert.ok(calls.some((c) => c.url.endsWith("/api/spaces?includeArchived=true")));
    assert.ok(calls.some((c) => c.url.endsWith("/api/bots/bot-1/turn") && c.method === "POST"));
    assert.ok(calls.some((c) => c.url.endsWith("/api/runtime/turn") && c.method === "POST"));
    assert.ok(calls.some((c) => c.url.endsWith("/api/bots/bot-1/archive") && c.method === "POST"));
    assert.ok(calls.some((c) => c.url.endsWith("/api/spaces/s1/wake") && c.method === "POST"));
    assert.ok(calls.some((c) => c.url.endsWith("/api/memory/m1/archive") && c.method === "POST"));
    assert.ok(calls.some((c) => c.url.endsWith("/api/compartments/cmp_bot_1/shred") && c.method === "POST"));
    assert.ok(calls.some((c) => c.url.endsWith("/api/secrets?spaceId=product") && c.method === "GET"));
    assert.ok(calls.some((c) => c.url.endsWith("/api/secrets/sec-1?callerSpaceId=product") && c.method === "DELETE"));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("SilanDaemonClient v0.4 Web-Live routes: Cookie session, WS ticket, model gateways, conversations, effects, memory/note CRUD, search & backup", async () => {
  const calls: { url: string; method: string; credentials?: RequestCredentials; body: unknown }[] = [];
  const origFetch = globalThis.fetch;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? "GET", credentials: init?.credentials, body });

    if (url.endsWith("/api/auth/session") && init?.method === "POST") {
      return new Response(JSON.stringify({ authenticated: true, principal: "human", isHuman: true, spaceId: null }), { status: 200 });
    }
    if (url.endsWith("/api/auth/session") && init?.method === "DELETE") {
      return new Response(JSON.stringify({ authenticated: false }), { status: 200 });
    }
    if (url.endsWith("/api/ws/ticket")) {
      return new Response(JSON.stringify({ ticket: "wst_once_abc123", expiresAtMs: Date.now() + 30_000 }), { status: 201 });
    }
    if (url.endsWith("/api/backup/download")) {
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: {
          "content-type": "application/octet-stream",
          "content-disposition": 'attachment; filename="silan-backup.slnbk"',
          "x-silan-backup-sha256": "deadbeef1234",
        },
      });
    }
    return new Response(
      JSON.stringify({
        settings: { defaultProvider: "ollama-local", defaultModelId: "qwen2.5:14b", customGateways: [] },
        activeDefaultModel: { provider: "ollama-local", modelId: "qwen2.5:14b" },
        conversations: [],
        turns: [],
        deleted: true,
        deletedTurns: 2,
        deletedBlocks: 3,
        deletedMarginNotes: 0,
        deletedRevisions: 1,
        lineageId: "lin-1",
        effects: [],
        entries: [],
        total: 0,
        limit: 50,
        offset: 0,
        hits: [],
        entry: { id: "m-2", revision: 2 },
        previousMemoryId: "m-1",
        commitment: { id: "c-1", status: "accepted" },
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const client = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4731" });
    await client.loginSession("tok-demo");
    const ticketRes = await client.issueWsTicket();
    assert.equal(ticketRes.ticket, "wst_once_abc123");
    assert.equal(
      client.buildWsUrl(5, ticketRes.ticket),
      "ws://127.0.0.1:4731/ws?afterCursor=5&ticket=wst_once_abc123",
    );

    await client.getModelSettings();
    await client.updateModelSettings({
      defaultProvider: "ollama-local",
      defaultModelId: "qwen2.5:14b",
      customGateways: [],
    });
    await client.listSpaceConversations("sp-1");
    await client.listSpaceTurns("sp-1", { conversationId: "conv-1", limit: 20 });
    await client.deleteSpaceConversation("sp-1", "conv-1");
    await client.listBotConversations("bot-1");
    await client.listBotTurns("bot-1", { conversationId: "bconv-1", limit: 20 });
    await client.deleteBotConversation("bot-1", "bconv-1");
    await client.listEffects({ spaceId: "sp-1", state: "Prepared", limit: 10 });
    await client.listMemories({ callerMode: "silan_brain", allowCrossSpace: true, includeArchived: true, limit: 100 });
    await client.updateMemory("m-1", { title: "修订标题", layer: "L0" });
    await client.deleteMemory("m-1");
    await client.deleteNote("sp-1", "note-1");
    await client.updateCommitment("c-1", { status: "in_progress" });
    await client.globalSearch("测试", { allowCrossSpace: true });
    const backup = await client.downloadEncryptedBackup({ passphrase: "long-secret-passphrase" });
    assert.equal(backup.filename, "silan-backup.slnbk");
    assert.equal(backup.sha256, "deadbeef1234");
    await client.logoutSession();

    assert.ok(calls.every((c) => c.credentials === "include"), "every request must carry credentials: include for HttpOnly cookie");
    assert.ok(calls.some((c) => c.url.includes("/api/effects?spaceId=sp-1&state=Prepared&limit=10")));
    assert.ok(calls.some((c) => c.url.includes("/api/search?q=") && c.url.includes("allowCrossSpace=true") && c.url.includes("discloseCrossSpace=true")));
    assert.ok(calls.some((c) => c.url.endsWith("/api/memory/m-1") && c.method === "PATCH"));
    assert.ok(calls.some((c) => c.url.endsWith("/api/memory/m-1") && c.method === "DELETE"));
    assert.ok(calls.some((c) => c.url.endsWith("/api/spaces/sp-1/notes/note-1") && c.method === "DELETE"));
    assert.ok(calls.some((c) => c.url.endsWith("/api/settings/model") && c.method === "PUT"));
  } finally {
    globalThis.fetch = origFetch;
  }
});
