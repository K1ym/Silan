import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { IME_PAIRING_GRANT_TYPE } from "../packages/contracts/src/index.ts";
import type { ClockSource } from "../packages/kernel/src/index.ts";
import { restoreEncryptedBackup } from "../packages/ports/src/backup/index.ts";
import { createDpopProof } from "../packages/ports/src/ime/index.ts";
import { extractMappedIpv4, GatewayUrlBlockedError, validateGatewayBaseUrl } from "../packages/ports/src/model/index.ts";
import { CredentialVault } from "../packages/secrets/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMutableClock(startMs = 1_760_100_000_000): ClockSource & { advance(ms: number): void } {
  let now = startMs;
  let mono = 1_000;
  return {
    wallNowMs: () => now,
    bootNowMs: () => mono,
    monoNowMs: () => mono,
    advance(ms: number) {
      now += ms;
      mono += ms;
    },
  };
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  reqPath: string,
  opts: { method?: string; token: string; body?: unknown },
): Promise<{ status: number; json: T; raw: string; headers: Headers }> {
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method: opts.method ?? "GET",
    headers: {
      authorization: `Bearer ${opts.token}`,
      ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const raw = await res.text();
  let json: T;
  try {
    json = JSON.parse(raw) as T;
  } catch {
    json = {} as T;
  }
  return { status: res.status, json, raw, headers: res.headers };
}

/** Local OpenAI-compatible SSE mock server recording received auth headers & billing real usage. */
async function startMockOpenAiGateway(): Promise<{
  url: string;
  port: number;
  requests: Array<{ authHeader: string | undefined; model: string; body: Record<string, unknown> }>;
  close: () => Promise<void>;
}> {
  const requests: Array<{ authHeader: string | undefined; model: string; body: Record<string, unknown> }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
      const model = typeof parsed.model === "string" ? parsed.model : "unknown";
      requests.push({
        authHeader: typeof req.headers.authorization === "string" ? req.headers.authorization : undefined,
        model,
        body: parsed,
      });

      const chunk1 = {
        id: "chatcmpl-mock-1",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta: { role: "assistant", content: `Mock reply from ${model}` }, finish_reason: null }],
      };
      const chunk2 = {
        id: "chatcmpl-mock-1",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 },
      };

      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
      res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("V04W2-1: Runtime model & multi-gateway settings, SSRF guard, live key lookup fix, custom gateway isolation & dynamic MarginNote budget", async () => {
  const dir = makeTempDir("silan-w2-settings-");
  const clock = makeMutableClock();
  const mockGw = await startMockOpenAiGateway();
  const ADMIN = "admin-token-w2-000000";
  const SCOPED_HUMAN = "scoped-human-w2-000000";
  const AGENT = "agent-token-w2-000000";
  const SPACE_ID = "spc_w2_model";

  const makeAuth = () => (req: { authorization?: string }) => {
    if (req.authorization === `Bearer ${ADMIN}`) return { ok: true, principal: "owner", isHuman: true };
    if (req.authorization === `Bearer ${SCOPED_HUMAN}`) {
      return { ok: true, principal: "scoped-owner", isHuman: true, spaceId: SPACE_ID };
    }
    if (req.authorization === `Bearer ${AGENT}`) {
      return { ok: true, principal: "worker-bot", isHuman: false, spaceId: SPACE_ID };
    }
    return { ok: false };
  };

  let daemon = await createDaemon({
    dataDir: dir,
    port: 0,
    clock,
    authenticator: makeAuth(),
    defaultModel: { provider: "openai", modelId: "gpt-4o-mini" },
  });

  try {
    // 1. Auth gating: space-bound human and non-human agent strictly 403 on GET & PUT /api/settings/model
    for (const tok of [SCOPED_HUMAN, AGENT]) {
      const g = await apiJson(daemon.url, "/api/settings/model", { token: tok });
      assert.equal(g.status, 403);
      const p = await apiJson(daemon.url, "/api/settings/model", {
        method: "PUT",
        token: tok,
        body: { defaultProvider: null, defaultModelId: null, customGateways: [] },
      });
      assert.equal(p.status, 403);
    }

    // Initial GET reflects CLI defaultModel when daemon_meta has no override
    const initGet = await apiJson<{
      settings: { defaultProvider: string | null; customGateways: unknown[] };
      activeDefaultModel: { provider: string; modelId: string } | null;
    }>(daemon.url, "/api/settings/model", { token: ADMIN });
    assert.equal(initGet.status, 200);
    assert.deepStrictEqual(initGet.json.activeDefaultModel, { provider: "openai", modelId: "gpt-4o-mini" });
    assert.equal(initGet.json.settings.customGateways.length, 0);

    // 2. Gateway SSRF Guard blocks IMDS, link-local, metadata hostnames, file://, userinfo, multicast, unspecified, and daemon self-loop
    const blockedUrls = [
      "http://169.254.169.254/latest/meta-data",
      "http://[::ffff:169.254.169.254]/v1",
      "http://[fe80::1]/v1",
      "http://metadata.google.internal/v1",
      "http://metadata.goog/v1",
      "http://metadata/v1",
      "file:///etc/passwd",
      "http://user:pass@127.0.0.1:3001/v1",
      "http://0.0.0.0:3001/v1",
      "http://[::]:3001/v1",
      "http://224.0.0.1:3001/v1",
      `http://127.0.0.1:${daemon.port}/v1`,
      `http://localhost:${daemon.port}/v1`,
      `http://[::1]:${daemon.port}/v1`,
    ];
    for (const badUrl of blockedUrls) {
      const res = await apiJson(daemon.url, "/api/settings/model", {
        method: "PUT",
        token: ADMIN,
        body: {
          defaultProvider: null,
          defaultModelId: null,
          customGateways: [
            { id: "gw_bad", providerId: "bad-gw", label: "Bad", baseUrl: badUrl, models: [{ id: "m1" }] },
          ],
        },
      });
      assert.equal(res.status, 400, `Expected 400 blocking gateway URL '${badUrl}', got ${res.status}: ${res.raw}`);
    }

    // Duplicate providerId rejected with 400
    const dupRes = await apiJson(daemon.url, "/api/settings/model", {
      method: "PUT",
      token: ADMIN,
      body: {
        defaultProvider: null,
        defaultModelId: null,
        customGateways: [
          { id: "gw_1", providerId: "dup-gw", label: "A", baseUrl: "http://127.0.0.1:3001/v1", models: [{ id: "m1" }] },
          { id: "gw_2", providerId: "dup-gw", label: "B", baseUrl: "http://127.0.0.1:3002/v1", models: [{ id: "m2" }] },
        ],
      },
    });
    assert.equal(dupRes.status, 400);

    // 3. Allows loopback (127.0.0.1:3001 & mockGw), RFC1918 LAN, Tailscale CGNAT (100.64.0.0/10) + defaults for minimal model entry
    const putOk = await apiJson<{
      settings: {
        defaultProvider: string;
        defaultModelId: string;
        customGateways: Array<{ providerId: string; baseUrl: string; models: Array<{ contextWindow: number; maxTokens: number; cost: { input: number; output: number } }> }>;
      };
      activeDefaultModel: { provider: string; modelId: string };
    }>(daemon.url, "/api/settings/model", {
      method: "PUT",
      token: ADMIN,
      body: {
        defaultProvider: "new-api",
        defaultModelId: "custom-pro",
        customGateways: [
          {
            id: "gw_newapi",
            providerId: "new-api",
            label: "Local NewAPI",
            baseUrl: mockGw.url, // bare host -> normalized to /v1
            secretName: "NEWAPI_KEY",
            models: [
              {
                id: "custom-pro",
                name: "Custom Pro",
                contextWindow: 64_000,
                maxTokens: 4_096,
                reasoning: true,
                cost: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0 },
              },
            ],
          },
          {
            id: "gw_lan",
            providerId: "lan-ollama",
            label: "LAN Ollama",
            baseUrl: "http://192.168.1.50:11434/v1",
            secretName: null,
            models: [{ id: "qwen2.5:14b" }],
          },
          {
            id: "gw_tailscale",
            providerId: "ts-isolated",
            label: "Tailscale Isolated",
            baseUrl: mockGw.url,
            secretName: "UNSET_ISOLATED_KEY",
            models: [{ id: "iso-model" }],
          },
          {
            id: "gw_cgnat",
            providerId: "ts-cgnat",
            label: "Tailscale CGNAT",
            baseUrl: "http://100.64.12.34:8080/v1",
            secretName: null,
            models: [{ id: "llama3" }],
          },
        ],
      },
    });
    assert.equal(putOk.status, 200, putOk.raw);
    assert.equal(putOk.json.settings.customGateways[0].baseUrl, `${mockGw.url}/v1`);
    assert.equal(putOk.json.settings.customGateways[1].models[0].contextWindow, 128_000);
    assert.equal(putOk.json.settings.customGateways[1].models[0].maxTokens, 16_384);
    assert.deepStrictEqual(putOk.json.activeDefaultModel, { provider: "new-api", modelId: "custom-pro" });

    // 4. Store lowercase vault secrets: "openai" and "newapi_key"
    const OPENAI_SECRET = "sk-live-lower-openai-key-987654321";
    const NEWAPI_SECRET = "sk-live-newapi-secret-555555555";
    assert.equal(
      (
        await apiJson(daemon.url, "/api/secrets", {
          method: "POST",
          token: ADMIN,
          body: { name: "openai", kind: "api_key", value: OPENAI_SECRET },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, "/api/secrets", {
          method: "POST",
          token: ADMIN,
          body: { name: "newapi_key", kind: "api_key", value: NEWAPI_SECRET },
        })
      ).status,
      201,
    );

    // Verify /api/onboarding/probe reflects activeDefaultModel, customGateways (0 secret plaintext!), and lowercase "openai"
    const probeRes = await apiJson<{
      activeDefaultModel: { provider: string; modelId: string } | null;
      providers: Array<{ provider: string; configured: boolean; vaultSecretNames: string[] }>;
      customGateways: Array<{ providerId: string; configured: boolean; modelIds: string[] }>;
    }>(daemon.url, "/api/onboarding/probe", { token: ADMIN });
    assert.equal(probeRes.status, 200, probeRes.raw);
    assert.equal(probeRes.raw.includes(OPENAI_SECRET), false, "Probe must never leak OpenAI key");
    assert.equal(probeRes.raw.includes(NEWAPI_SECRET), false, "Probe must never leak NewAPI key");
    assert.deepStrictEqual(probeRes.json.activeDefaultModel, { provider: "new-api", modelId: "custom-pro" });
    assert.equal(probeRes.json.providers.find((p) => p.provider === "openai")?.configured, true);
    assert.equal(probeRes.json.providers.find((p) => p.provider === "new-api")?.configured, true);
    assert.equal(probeRes.json.customGateways.find((g) => g.providerId === "new-api")?.configured, true);
    assert.equal(probeRes.json.customGateways.find((g) => g.providerId === "ts-isolated")?.configured, false);

    // 5. Create Space and execute REAL turn via custom gateway -> hits mock server with NEWAPI_SECRET & bills $0.02 into SpendTracker!
    const spRes = await apiJson(daemon.url, "/api/spaces", {
      method: "POST",
      token: ADMIN,
      body: { id: SPACE_ID, name: "Bakery Costing" },
    });
    assert.equal(spRes.status, 201);

    const turnRes = await apiJson<{
      mode: string;
      replyText: string;
      modelResult: { usage: { costUsd: number; inputTokens: number; outputTokens: number } };
    }>(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: ADMIN,
      body: { spaceId: SPACE_ID, prompt: "Hello custom gateway" },
    });
    assert.equal(turnRes.status, 200, turnRes.raw);
    assert.equal(turnRes.json.mode, "model");
    assert.match(turnRes.json.replyText, /Mock reply from custom-pro/);
    assert.equal(mockGw.requests.length, 1);
    assert.equal(mockGw.requests[0].authHeader, `Bearer ${NEWAPI_SECRET}`);
    // 1000 * $10/1M + 500 * $20/1M = $0.01 + $0.01 = $0.02
    assert.ok(Math.abs(turnRes.json.modelResult.usage.costUsd - 0.02) < 1e-6, `Expected $0.02, got ${turnRes.json.modelResult.usage.costUsd}`);

    const spendRes = await apiJson<{ dailySpentUsd: number; records: Array<{ provider: string; costUsd: number }> }>(
      daemon.url,
      "/api/spend",
      { token: ADMIN },
    );
    assert.equal(spendRes.status, 200);
    assert.ok(spendRes.json.dailySpentUsd >= 0.0199);
    assert.equal(spendRes.json.records[0].provider, "new-api");

    // 6. Custom gateway isolation: ts-isolated has secretName="UNSET_ISOLATED_KEY" (missing) -> MUST NOT fall back to vault "openai"!
    const isoTurn = await apiJson<{ mode: string }>(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: ADMIN,
      body: { spaceId: SPACE_ID, provider: "ts-isolated", modelId: "iso-model", prompt: "Should not leak openai key" },
    });
    assert.equal(isoTurn.status, 200);
    assert.equal(isoTurn.json.mode, "local_context_only");
    assert.equal(mockGw.requests.length, 1, "Isolated gateway with missing secret must NOT dispatch HTTP request or use OPENAI key");

    // 7. Lowercase "openai" vault key resolves cleanly in runtime turn (enters model execution, NOT local_context_only!)
    const openaiTurn = await apiJson<{ mode?: string; error?: string }>(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: ADMIN,
      body: { spaceId: SPACE_ID, provider: "openai", modelId: "nonexistent-model-id-xyz", prompt: "Verify openai key resolved" },
    });
    // Because "openai" key resolved case-insensitively, canCallModel=true -> hits ModelPort -> ModelNotFound 404 (not local_context_only!)
    assert.equal(openaiTurn.status, 404, `Expected 404 ModelNotFound proving lowercase 'openai' key resolved; got ${openaiTurn.status}: ${openaiTurn.raw}`);

    // 8. Verify settings.model_updated event contains zero secrets
    const evRes = await apiJson<{ events: Array<{ type: string; payload: Record<string, unknown> }> }>(
      daemon.url,
      "/api/events?afterCursor=0&limit=200",
      { token: ADMIN },
    );
    assert.ok(evRes.json.events.some((e) => e.type === "settings.model_updated"));
    assert.equal(evRes.raw.includes(OPENAI_SECRET), false);
    assert.equal(evRes.raw.includes(NEWAPI_SECRET), false);

    // 9. Dynamic MarginNoteStore budget via PUT /api/spend/budget (no restart needed!)
    const noteRes = await apiJson<{ note: { id: string } }>(daemon.url, `/api/spaces/${SPACE_ID}/notes`, {
      method: "POST",
      token: ADMIN,
      body: {
        title: "Flour Costing",
        blocks: [{ kind: "paragraph", content: "Organic flour price is $45 per sack for weekly baking schedule." }],
      },
    });
    assert.equal(noteRes.status, 201);
    const noteId = noteRes.json.note.id;

    // Tighten daily budget to $0.05 -> 5% idle cap = $0.0025 -> estimatedCostUsd=0.005 MUST exceed idle quota!
    assert.equal(
      (
        await apiJson(daemon.url, "/api/spend/budget", {
          method: "PUT",
          token: ADMIN,
          body: { dailyLimitUsd: 0.05, perTaskLimitUsd: 0.05 },
        })
      ).status,
      200,
    );
    const blockedMargin = await apiJson<{ created: boolean; reason: string }>(
      daemon.url,
      `/api/spaces/${SPACE_ID}/margin-notes/trigger`,
      {
        method: "POST",
        token: ADMIN,
        body: {
          noteId,
          trigger: "folder_new_material",
          triggerSummary: "Supplier quote changed",
          triggerText: "Organic flour price updated to $60 per sack for weekly baking.",
          estimatedCostUsd: 0.005,
        },
      },
    );
    assert.equal(blockedMargin.status, 200);
    assert.equal(blockedMargin.json.created, false);
    assert.equal(blockedMargin.json.reason, "idle_quota_exceeded");

    // Raise daily budget to $10.00 -> 5% idle cap = $0.50 -> same trigger now succeeds immediately!
    assert.equal(
      (
        await apiJson(daemon.url, "/api/spend/budget", {
          method: "PUT",
          token: ADMIN,
          body: { dailyLimitUsd: 10.0, perTaskLimitUsd: 5.0 },
        })
      ).status,
      200,
    );
    const okMargin = await apiJson<{ created: boolean; reason: string }>(
      daemon.url,
      `/api/spaces/${SPACE_ID}/margin-notes/trigger`,
      {
        method: "POST",
        token: ADMIN,
        body: {
          noteId,
          trigger: "folder_new_material",
          triggerSummary: "Supplier quote changed",
          triggerText: "Organic flour price updated to $60 per sack for weekly baking.",
          estimatedCostUsd: 0.005,
        },
      },
    );
    assert.equal(okMargin.status, 201);
    assert.equal(okMargin.json.created, true);

    // 10. Restart daemon on same dataDir -> saved runtime model settings & custom gateways persist!
    await daemon.close();
    daemon = await createDaemon({
      dataDir: dir,
      port: 0,
      clock,
      authenticator: makeAuth(),
      defaultModel: { provider: "openai", modelId: "gpt-4o-mini" },
    });

    const afterRestart = await apiJson<{
      activeDefaultModel: { provider: string; modelId: string } | null;
      settings: { customGateways: Array<{ providerId: string }> };
    }>(daemon.url, "/api/settings/model", { token: ADMIN });
    assert.equal(afterRestart.status, 200);
    assert.deepStrictEqual(afterRestart.json.activeDefaultModel, { provider: "new-api", modelId: "custom-pro" });
    assert.equal(afterRestart.json.settings.customGateways.length, 4);

    // Turn after restart still hits persisted custom gateway cleanly
    const postRestartTurn = await apiJson<{ mode: string; replyText: string }>(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: ADMIN,
      body: { spaceId: SPACE_ID, prompt: "After restart turn" },
    });
    assert.equal(postRestartTurn.status, 200, postRestartTurn.raw);
    assert.equal(postRestartTurn.json.mode, "model");
    assert.equal(mockGw.requests.length, 2);
  } finally {
    await daemon.close();
    await mockGw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("V04W2-2: Persisted chat history & conversations across restart (Space + @Bot + Bot 1v1) and shred 410", async () => {
  const dir = makeTempDir("silan-w2-chat-");
  const clock = makeMutableClock();
  const ADMIN = "admin-chat-token-00000";
  const AGENT = "agent-chat-token-00000";
  const SPACE_ID = "spc_w2_chat";

  const makeAuth = () => (req: { authorization?: string }) => {
    if (req.authorization === `Bearer ${ADMIN}`) return { ok: true, principal: "owner", isHuman: true };
    if (req.authorization === `Bearer ${AGENT}`) {
      return { ok: true, principal: "agent", isHuman: false, spaceId: SPACE_ID };
    }
    return { ok: false };
  };

  let daemon = await createDaemon({ dataDir: dir, port: 0, clock, authenticator: makeAuth() });
  try {
    assert.equal(
      (
        await apiJson(daemon.url, "/api/spaces", {
          method: "POST",
          token: ADMIN,
          body: { id: SPACE_ID, name: "Writing Desk" },
        })
      ).status,
      201,
    );

    // Add an L0 memory so turns carry persisted citations
    const memRes = await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
      method: "POST",
      token: ADMIN,
      body: {
        spaceId: SPACE_ID,
        scope: "space",
        layer: "L0",
        title: "Chapter Style Rule",
        content: "Always open chapters with a sensory scene.",
        evidenceQuote: "Always open chapters with a sensory scene.",
        pinned: true,
      },
    });
    assert.equal(memRes.status, 201);

    // Create a Bot + private L0 memory for Bot 1v1 chat
    const botRes = await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, "/api/bots", {
      method: "POST",
      token: ADMIN,
      body: {
        name: "Editor Bot",
        handle: "editor",
        personaPrompt: "You help refine structure and clarity.",
      },
    });
    assert.equal(botRes.status, 201);
    const botId = botRes.json.bot.id;
    const botCompartmentId = botRes.json.bot.compartmentId;

    assert.equal(
      (
        await apiJson(daemon.url, "/api/memory", {
          method: "POST",
          token: ADMIN,
          body: {
            scope: "bot",
            botId,
            layer: "L0",
            title: "Editor Checklist",
            content: "Check pacing in opening paragraph.",
            evidenceQuote: "Check pacing in opening paragraph.",
            pinned: true,
          },
        })
      ).status,
      201,
    );

    // Turn 1 in conv_alpha (Silan Brain)
    const t1 = await apiJson<{ turnId: string }>(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: ADMIN,
      body: { spaceId: SPACE_ID, conversationId: "conv_alpha", prompt: "Draft chapter one outline" },
    });
    assert.equal(t1.status, 200);

    clock.advance(5_000);
    // Turn 2 in conv_alpha (@editor Bot speaker!)
    const t2 = await apiJson<{ turnId: string; speaker: { kind: string; botId?: string } }>(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: ADMIN,
      body: { spaceId: SPACE_ID, conversationId: "conv_alpha", prompt: "@editor review the outline" },
    });
    assert.equal(t2.status, 200);
    assert.equal(t2.json.speaker.kind, "bot");

    clock.advance(5_000);
    // Turn 3 in conv_beta (newer conversation)
    const t3 = await apiJson(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: ADMIN,
      body: { spaceId: SPACE_ID, conversationId: "conv_beta", prompt: "New chapter two notes" },
    });
    assert.equal(t3.status, 200);

    // Bot 1v1 direct turns across 2 conversations
    clock.advance(5_000);
    assert.equal(
      (
        await apiJson(daemon.url, `/api/bots/${botId}/turn`, {
          method: "POST",
          token: ADMIN,
          body: { conversationId: "bconv_1", prompt: "First 1v1 check" },
        })
      ).status,
      200,
    );
    clock.advance(5_000);
    assert.equal(
      (
        await apiJson(daemon.url, `/api/bots/${botId}/turn`, {
          method: "POST",
          token: ADMIN,
          body: { conversationId: "bconv_1", prompt: "Second 1v1 check" },
        })
      ).status,
      200,
    );

    // Restart daemon and verify ALL conversation summaries, speakers, modes & citations survived!
    await daemon.close();
    daemon = await createDaemon({ dataDir: dir, port: 0, clock, authenticator: makeAuth() });

    const spaceConvs = await apiJson<{
      spaceId: string;
      conversations: Array<{
        conversationId: string;
        turnCount: number;
        lastSpeaker: { kind: string; botId?: string } | null;
        lastMode: string | null;
        preview: string;
      }>;
    }>(daemon.url, `/api/spaces/${SPACE_ID}/conversations`, { token: ADMIN });
    assert.equal(spaceConvs.status, 200);
    assert.equal(spaceConvs.json.conversations.length, 2);
    assert.equal(spaceConvs.json.conversations[0].conversationId, "conv_beta");
    assert.equal(spaceConvs.json.conversations[1].conversationId, "conv_alpha");
    assert.equal(spaceConvs.json.conversations[1].turnCount, 2);
    assert.equal(spaceConvs.json.conversations[1].lastSpeaker?.kind, "bot");
    assert.equal(spaceConvs.json.conversations[1].lastSpeaker?.botId, botId);
    assert.equal(spaceConvs.json.conversations[1].lastMode, "local_context_only");
    assert.match(spaceConvs.json.conversations[1].preview, /@editor review/);

    // Paginate turns in conv_alpha: latest 1, then beforeMs cursor for the earlier turn
    const latest1 = await apiJson<{
      turns: Array<{
        id: string;
        speaker: { kind: string; botId?: string } | null;
        mode: string | null;
        citations: Array<{ title: string }>;
        createdAtMs: number;
      }>;
    }>(daemon.url, `/api/spaces/${SPACE_ID}/turns?conversationId=conv_alpha&limit=1`, { token: ADMIN });
    assert.equal(latest1.status, 200);
    assert.equal(latest1.json.turns.length, 1);
    assert.equal(latest1.json.turns[0].speaker?.kind, "bot");
    assert.equal(latest1.json.turns[0].mode, "local_context_only");
    assert.ok(latest1.json.turns[0].citations.some((c) => c.title === "Chapter Style Rule"));

    const olderPage = await apiJson<{
      turns: Array<{ id: string; speaker: { kind: string } | null; citations: Array<{ title: string }> }>;
    }>(
      daemon.url,
      `/api/spaces/${SPACE_ID}/turns?conversationId=conv_alpha&limit=5&beforeMs=${latest1.json.turns[0].createdAtMs}`,
      { token: ADMIN },
    );
    assert.equal(olderPage.status, 200);
    assert.equal(olderPage.json.turns.length, 1);
    assert.equal(olderPage.json.turns[0].speaker?.kind, "silan");
    assert.ok(olderPage.json.turns[0].citations.some((c) => c.title === "Chapter Style Rule"));

    // Bot 1v1 persisted conversations & turns
    assert.equal((await apiJson(daemon.url, `/api/bots/${botId}/conversations`, { token: AGENT })).status, 403);
    const botConvs = await apiJson<{
      conversations: Array<{ conversationId: string; turnCount: number; lastSpeaker: { kind: string } | null }>;
    }>(daemon.url, `/api/bots/${botId}/conversations`, { token: ADMIN });
    assert.equal(botConvs.status, 200);
    assert.equal(botConvs.json.conversations.length, 1);
    assert.equal(botConvs.json.conversations[0].turnCount, 2);
    assert.equal(botConvs.json.conversations[0].lastSpeaker?.kind, "bot");

    const botTurns = await apiJson<{
      turns: Array<{ userPrompt: string; mode: string | null; citations: Array<{ title: string }> }>;
    }>(daemon.url, `/api/bots/${botId}/turns?conversationId=bconv_1`, { token: ADMIN });
    assert.equal(botTurns.status, 200);
    assert.equal(botTurns.json.turns.length, 2);
    assert.equal(botTurns.json.turns[0].userPrompt, "First 1v1 check");
    assert.equal(botTurns.json.turns[1].userPrompt, "Second 1v1 check");
    assert.ok(botTurns.json.turns[0].citations.some((c) => c.title === "Editor Checklist"));

    // Delete conversations (human-gated!)
    assert.equal(
      (
        await apiJson(daemon.url, `/api/spaces/${SPACE_ID}/conversations/conv_alpha`, {
          method: "DELETE",
          token: AGENT,
        })
      ).status,
      403,
    );
    const delSpaceConv = await apiJson<{ deleted: boolean; deletedTurns: number }>(
      daemon.url,
      `/api/spaces/${SPACE_ID}/conversations/conv_alpha`,
      { method: "DELETE", token: ADMIN },
    );
    assert.equal(delSpaceConv.status, 200);
    assert.equal(delSpaceConv.json.deleted, true);
    assert.equal(delSpaceConv.json.deletedTurns, 2);

    const delBotConv = await apiJson<{ deleted: boolean; deletedTurns: number }>(
      daemon.url,
      `/api/bots/${botId}/conversations/bconv_1`,
      { method: "DELETE", token: ADMIN },
    );
    assert.equal(delBotConv.status, 200);
    assert.equal(delBotConv.json.deletedTurns, 2);

    // Shred Space & Bot -> 410 on conversation/turn endpoints!
    const spaceObj = daemon.store.getSpace(SPACE_ID)!;
    assert.equal(
      (await apiJson(daemon.url, `/api/compartments/${spaceObj.compartmentId}/shred`, { method: "POST", token: ADMIN }))
        .status,
      200,
    );
    assert.equal((await apiJson(daemon.url, `/api/spaces/${SPACE_ID}/conversations`, { token: ADMIN })).status, 410);
    assert.equal((await apiJson(daemon.url, `/api/spaces/${SPACE_ID}/turns`, { token: ADMIN })).status, 410);
    assert.equal(
      (await apiJson(daemon.url, `/api/spaces/${SPACE_ID}/conversations/conv_beta`, { method: "DELETE", token: ADMIN }))
        .status,
      410,
    );

    assert.equal(
      (await apiJson(daemon.url, `/api/compartments/${botCompartmentId}/shred`, { method: "POST", token: ADMIN }))
        .status,
      200,
    );
    assert.equal((await apiJson(daemon.url, `/api/bots/${botId}/conversations`, { token: ADMIN })).status, 410);
    assert.equal((await apiJson(daemon.url, `/api/bots/${botId}/turns`, { token: ADMIN })).status, 410);
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("V04W2-3: GET /api/effects isolation (no tmp_path, post-shred safe), multi-mount files/list & POST /api/backup/download", async () => {
  const root = makeTempDir("silan-w2-effects-");
  const dataDir = path.join(root, "data");
  const mountAlpha = path.join(root, "mount-alpha");
  const mountBeta = path.join(root, "mount-beta");
  const mountSpaceB = path.join(root, "mount-space-b");
  const restoreDir = path.join(root, "restored");
  fs.mkdirSync(mountAlpha, { recursive: true });
  fs.mkdirSync(mountBeta, { recursive: true });
  fs.mkdirSync(mountSpaceB, { recursive: true });
  fs.writeFileSync(path.join(mountAlpha, "notes.md"), "alpha doc", "utf8");
  fs.writeFileSync(path.join(mountBeta, "budget.csv"), "item,cost\nflour,45\n", "utf8");

  const ADMIN = "admin-eff-token-000000";
  const SCOPED_A = "scoped-a-token-000000";
  const AGENT_A = "agent-a-token-000000";
  const SPACE_A = "spc_w2_eff_a";
  const SPACE_B = "spc_w2_eff_b";

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: (req) => {
      if (req.authorization === `Bearer ${ADMIN}`) return { ok: true, principal: "owner", isHuman: true };
      if (req.authorization === `Bearer ${SCOPED_A}`) {
        return { ok: true, principal: "owner-a", isHuman: true, spaceId: SPACE_A };
      }
      if (req.authorization === `Bearer ${AGENT_A}`) {
        return { ok: true, principal: "agent-a", isHuman: false, spaceId: SPACE_A };
      }
      return { ok: false };
    },
  });

  try {
    assert.equal(
      (
        await apiJson(daemon.url, "/api/spaces", {
          method: "POST",
          token: ADMIN,
          body: { id: SPACE_A, name: "Multi-Mount Space", mountedFolders: [mountAlpha, mountBeta] },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, "/api/spaces", {
          method: "POST",
          token: ADMIN,
          body: { id: SPACE_B, name: "Private Space B", mountedFolders: [mountSpaceB] },
        })
      ).status,
      201,
    );

    // 1. Multi-mount GET /api/spaces/:id/files/list without ?path= returns 200 { multiMount: true, mounts: [...] }
    const multiList = await apiJson<{
      spaceId: string;
      dirPath: string | null;
      entries: unknown[];
      multiMount: boolean;
      mounts: Array<{ mountId: string; name: string; path: string; entries: Array<{ name: string }> }>;
    }>(daemon.url, `/api/spaces/${SPACE_A}/files/list`, { token: ADMIN });
    assert.equal(multiList.status, 200, multiList.raw);
    assert.equal(multiList.json.multiMount, true);
    assert.equal(multiList.json.dirPath, null);
    assert.deepStrictEqual(multiList.json.entries, []);
    assert.equal(multiList.json.mounts.length, 2);
    assert.ok(multiList.json.mounts.some((m) => m.name === "mount-alpha" && m.entries.some((e) => e.name === "notes.md")));
    assert.ok(multiList.json.mounts.some((m) => m.name === "mount-beta" && m.entries.some((e) => e.name === "budget.csv")));

    // 2. Prepare Ring-0 file effects in both Space A and Space B
    const wA = await apiJson<{ effectId: string; state: string }>(daemon.url, `/api/spaces/${SPACE_A}/files/write`, {
      method: "POST",
      token: ADMIN,
      body: { path: path.join(mountAlpha, "pending-a.md"), content: "draft A", requireApproval: true },
    });
    assert.equal(wA.status, 200);
    assert.equal(wA.json.state, "Prepared");

    const wB = await apiJson<{ effectId: string; state: string }>(daemon.url, `/api/spaces/${SPACE_B}/files/write`, {
      method: "POST",
      token: ADMIN,
      body: { path: path.join(mountSpaceB, "secret-b-plan.md"), content: "draft B", requireApproval: true },
    });
    assert.equal(wB.status, 200);
    assert.equal(wB.json.state, "Prepared");

    // Non-human agent strictly 403
    assert.equal((await apiJson(daemon.url, "/api/effects", { token: AGENT_A })).status, 403);

    // Space-scoped human sees ONLY Space A's effect, NEVER Space B's, and cross-space ?spaceId=SPACE_B is 403
    const scopedEffs = await apiJson<{ effects: Array<{ effectId: string; spaceId: string | null }> }>(
      daemon.url,
      "/api/effects?state=Prepared",
      { token: SCOPED_A },
    );
    assert.equal(scopedEffs.status, 200);
    assert.equal(scopedEffs.json.effects.length, 1);
    assert.equal(scopedEffs.json.effects[0].effectId, wA.json.effectId);
    assert.equal(scopedEffs.json.effects[0].spaceId, SPACE_A);
    assert.equal(scopedEffs.raw.includes("tmp_path"), false);
    assert.equal(scopedEffs.raw.includes("tmpPath"), false);
    assert.equal(scopedEffs.raw.includes("secret-b-plan.md"), false);
    assert.equal((await apiJson(daemon.url, `/api/effects?spaceId=${SPACE_B}`, { token: SCOPED_A })).status, 403);

    // Unrestricted human sees both, still ZERO tmp_path
    const allEffs = await apiJson<{ effects: Array<{ effectId: string; spaceId: string | null }> }>(
      daemon.url,
      "/api/effects?state=Prepared",
      { token: ADMIN },
    );
    assert.equal(allEffs.status, 200);
    assert.equal(allEffs.json.effects.length, 2);
    assert.equal(allEffs.raw.includes("tmp_path"), false);
    assert.equal(allEffs.raw.includes("tmpPath"), false);

    // Shred Space B -> Space B's effect path must NO LONGER appear in GET /api/effects!
    const spaceBObj = daemon.store.getSpace(SPACE_B)!;
    assert.equal(
      (await apiJson(daemon.url, `/api/compartments/${spaceBObj.compartmentId}/shred`, { method: "POST", token: ADMIN }))
        .status,
      200,
    );
    const afterShredEffs = await apiJson<{ effects: Array<{ effectId: string }> }>(
      daemon.url,
      "/api/effects",
      { token: ADMIN },
    );
    assert.equal(afterShredEffs.status, 200);
    assert.equal(afterShredEffs.raw.includes("secret-b-plan.md"), false, "Shredded space effect path must never leak");
    assert.equal(afterShredEffs.json.effects.some((e) => e.effectId === wB.json.effectId), false);
    assert.equal(afterShredEffs.json.effects.some((e) => e.effectId === wA.json.effectId), true);

    // 3. POST /api/backup/download
    assert.equal(
      (
        await apiJson(daemon.url, "/api/backup/download", {
          method: "POST",
          token: SCOPED_A,
          body: { passphrase: "long-backup-passphrase" },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await apiJson(daemon.url, "/api/backup/download", {
          method: "POST",
          token: AGENT_A,
          body: { passphrase: "long-backup-passphrase" },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await apiJson(daemon.url, "/api/backup/download", {
          method: "POST",
          token: ADMIN,
          body: { passphrase: "long-backup-passphrase", includeSecrets: true },
        })
      ).status,
      400,
    );

    const tmpBefore = new Set(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("silan-backup-")));
    const dlRes = await fetch(`${daemon.url}/api/backup/download`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ADMIN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        passphrase: "long-backup-passphrase",
        includeSecrets: false,
        scryptN: 16_384,
      }),
    });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get("content-type"), "application/octet-stream");
    assert.match(dlRes.headers.get("content-disposition") ?? "", /attachment; filename="silan-backup\.slnbk"/);
    assert.equal(dlRes.headers.get("cache-control"), "no-store");
    const archiveBytes = Buffer.from(await dlRes.arrayBuffer());
    assert.ok(archiveBytes.byteLength > 100);

    // Confirm temp file was securely cleaned up in finally
    const tmpAfter = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("silan-backup-") && !tmpBefore.has(f));
    assert.deepStrictEqual(tmpAfter, [], "Temp backup archive must be deleted after download");

    // Verify downloaded bytes restore cleanly into a fresh directory with valid Ring-0 hash chain!
    const downloadedPath = path.join(root, "downloaded.slnbk");
    fs.writeFileSync(downloadedPath, archiveBytes);
    const restored = restoreEncryptedBackup({
      archivePath: downloadedPath,
      targetDir: restoreDir,
      passphrase: "long-backup-passphrase",
    });
    assert.ok(restored.restoredEntries > 0);
    assert.equal(restored.kernelChainValid, true);
  } finally {
    await daemon.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("V04W2-4: GET/PATCH/DELETE /api/memory + DELETE /api/memory/suppressions/:id with audit log, revisioning, provenance & Ring-0 immutability", async () => {
  const dir = makeTempDir("silan-w2-memory-");
  const clock = makeMutableClock();
  const ADMIN = "admin-mem-token-000000";
  const AGENT = "agent-mem-token-000000";
  const SPACE_ID = "spc_w2_mem";

  const daemon = await createDaemon({
    dataDir: dir,
    port: 0,
    clock,
    authenticator: (req) => {
      if (req.authorization === `Bearer ${ADMIN}`) return { ok: true, principal: "owner", isHuman: true };
      if (req.authorization === `Bearer ${AGENT}`) {
        return { ok: true, principal: "agent", isHuman: false, spaceId: SPACE_ID };
      }
      return { ok: false };
    },
  });

  try {
    assert.equal(
      (
        await apiJson(daemon.url, "/api/spaces", {
          method: "POST",
          token: ADMIN,
          body: { id: SPACE_ID, name: "Memory Garden" },
        })
      ).status,
      201,
    );

    // Insert L0, L1, L2 memories (including a target for provenance + a truth-bound memory + conflict pair + suppressed + archived)
    const createMem = async (body: Record<string, unknown>) => {
      const r = await apiJson<{ entry: { id: string; lineageId: string; revision: number; truthVerified: boolean; truthRecordId?: string } }>(
        daemon.url,
        "/api/memory",
        { method: "POST", token: ADMIN, body: { spaceId: SPACE_ID, scope: "space", ...body } },
      );
      assert.equal(r.status, 201, r.raw);
      return r.json.entry;
    };

    const mL0 = await createMem({
      layer: "L0",
      title: "Core Rule",
      content: "Keep recipes simple and seasonal.",
      evidenceQuote: "Keep recipes simple and seasonal.",
      pinned: true,
    });
    const mL1 = await createMem({
      layer: "L1",
      title: "Flour Supplier",
      content: "Local mill delivers every Tuesday.",
      evidenceQuote: "Local mill delivers every Tuesday.",
      bindTruthRecord: true,
    });
    const mL2 = await createMem({
      layer: "L2",
      title: "Deep Packaging Spec",
      content: "Compostable kraft paper bags cost $0.12 each in bulk orders of 5000 units and require dry storage below 60% humidity to stay crisp.",
      evidenceQuote: "Compostable kraft paper bags cost $0.12 each.",
      bindTruthRecord: true,
      links: [{ targetMemoryId: mL1.id, relation: "supports" }],
    });
    assert.equal(mL2.truthVerified, true);
    assert.ok(mL2.truthRecordId);

    // Create a second conflicting entry so consolidation creates a pending conflict candidate against mL2/mL1
    const mConflict = await createMem({
      layer: "L2",
      title: "Deep Packaging Spec",
      content: "Compostable kraft paper bags cost $0.25 each in bulk orders of 5000 units.",
      evidenceQuote: "Compostable kraft paper bags cost $0.25 each.",
    });

    // Create an entry to archive
    const mArchived = await createMem({
      layer: "L1",
      title: "Old Seasonal Flavor",
      content: "Winter gingerbread menu.",
      evidenceQuote: "Winter gingerbread menu.",
    });
    assert.equal(
      (await apiJson(daemon.url, `/api/memory/${mArchived.id}/archive`, { method: "POST", token: ADMIN, body: {} }))
        .status,
      200,
    );

    // Create an entry to suppress (provenance inferred -> matched by suppression)
    const mSupTarget = await createMem({
      layer: "L1",
      title: "Noisy Rumor",
      content: "Unverified gossip about competitor.",
      evidenceQuote: "Unverified gossip.",
      provenance: "inferred",
    });
    const supRes = await apiJson<{ suppression: { id: string; active: boolean } }>(
      daemon.url,
      "/api/memory/suppress",
      {
        method: "POST",
        token: ADMIN,
        body: {
          spaceId: SPACE_ID,
          scope: "space",
          topicPattern: "Noisy Rumor",
          reason: "Ignore gossip",
        },
      },
    );
    assert.equal(supRes.status, 201);
    const suppressionId = supRes.json.suppression.id;

    // 1. GET /api/memory paginates across L0, L1, AND L2, respects suppression & archive, AND logs memory_access_log!
    const page1 = await apiJson<{
      entries: Array<{ id: string; layer: string }>;
      total: number;
      limit: number;
      offset: number;
    }>(daemon.url, `/api/memory?spaceId=${SPACE_ID}&limit=2&offset=0`, { token: ADMIN });
    assert.equal(page1.status, 200, page1.raw);
    assert.equal(page1.json.total, 4); // mL0, mL1, mL2, mConflict (excludes mArchived & mSupTarget!)
    assert.equal(page1.json.entries.length, 2);

    const page2 = await apiJson<{ entries: Array<{ id: string; layer: string }>; total: number }>(
      daemon.url,
      `/api/memory?spaceId=${SPACE_ID}&limit=2&offset=2`,
      { token: ADMIN },
    );
    assert.equal(page2.status, 200);
    const allListedIds = [...page1.json.entries, ...page2.json.entries].map((e) => e.id);
    assert.ok(allListedIds.includes(mL0.id));
    assert.ok(allListedIds.includes(mL1.id));
    assert.ok(allListedIds.includes(mL2.id), "GET /api/memory must surface L2 entries");
    assert.equal(allListedIds.includes(mArchived.id), false);
    assert.equal(allListedIds.includes(mSupTarget.id), false);

    // Filter by layer=L2
    const onlyL2 = await apiJson<{ entries: Array<{ layer: string }>; total: number }>(
      daemon.url,
      `/api/memory?spaceId=${SPACE_ID}&layer=L2`,
      { token: ADMIN },
    );
    assert.equal(onlyL2.status, 200);
    assert.equal(onlyL2.json.total, 2);
    assert.ok(onlyL2.json.entries.every((e) => e.layer === "L2"));

    // Verify memory_access_log recorded list_memory
    const logRes = await apiJson<{ entries: Array<{ operation: string }> }>(
      daemon.url,
      "/api/memory/access-log?limit=50",
      { token: ADMIN },
    );
    assert.ok(logRes.json.entries.some((e) => e.operation === "list_memory"), "GET /api/memory must log to memory_access_log");

    // 2. PATCH /api/memory/:id: human-only, blocks secrets, appends revision + 1, resets truthVerified, migrates outgoing edges, rejects non-head & archived!
    assert.equal(
      (
        await apiJson(daemon.url, `/api/memory/${mL2.id}`, {
          method: "PATCH",
          token: AGENT,
          body: { title: "Agent tamper" },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await apiJson(daemon.url, `/api/memory/${mL2.id}`, {
          method: "PATCH",
          token: ADMIN,
          body: { content: "My key is sk-proj-abcdefghijklmnopqrstuvwxyz123456" },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await apiJson(daemon.url, `/api/memory/${mArchived.id}`, {
          method: "PATCH",
          token: ADMIN,
          body: { title: "Edit archived" },
        })
      ).status,
      409,
    );

    const patchRes = await apiJson<{
      entry: { id: string; lineageId: string; revision: number; title: string; truthVerified: boolean; truthRecordId?: string };
      previousMemoryId: string;
    }>(daemon.url, `/api/memory/${mL2.id}`, {
      method: "PATCH",
      token: ADMIN,
      body: {
        title: "Deep Packaging Spec",
        content: "Compostable kraft paper bags now cost $0.14 each in bulk orders of 5000 units and require dry storage.",
      },
    });
    assert.equal(patchRes.status, 200, patchRes.raw);
    assert.equal(patchRes.json.previousMemoryId, mL2.id);
    assert.notEqual(patchRes.json.entry.id, mL2.id);
    assert.equal(patchRes.json.entry.lineageId, mL2.lineageId);
    assert.equal(patchRes.json.entry.revision, 2);
    assert.equal(patchRes.json.entry.truthVerified, false);
    assert.equal(patchRes.json.entry.truthRecordId, undefined);

    // Outgoing provenance edge migrated to new revision ID!
    const linRes = await apiJson<{ outgoing: Array<{ srcId: string; dstId: string }> }>(
      daemon.url,
      `/api/lineage/memory/${patchRes.json.entry.id}?spaceId=${SPACE_ID}`,
      { token: ADMIN },
    );
    assert.equal(linRes.status, 200);
    assert.equal(linRes.json.outgoing.length, 1);
    assert.equal(linRes.json.outgoing[0].srcId, patchRes.json.entry.id);
    assert.equal(linRes.json.outgoing[0].dstId, mL1.id);

    // Editing superseded rev 1 rejected 409 MemoryNotHead!
    const stalePatch = await apiJson(daemon.url, `/api/memory/${mL2.id}`, {
      method: "PATCH",
      token: ADMIN,
      body: { title: "Stale edit" },
    });
    assert.equal(stalePatch.status, 409);

    // Consolidation undo guard preserved when human edits a consolidated head!
    const consLong = await createMem({
      layer: "L2",
      title: "Long Equipment Manual",
      content: "A".repeat(420) + " Must check oven thermostat daily before opening store.",
      evidenceQuote: "Must check oven thermostat daily.",
    });
    const consRun = await apiJson<{
      batch: { batchId: string };
      summarizedEntryIds: string[];
      conflictCandidates: Array<{ id: string }>;
    }>(daemon.url, "/api/memory/consolidate", {
      method: "POST",
      token: ADMIN,
      body: { spaceId: SPACE_ID, budget: { summaryMinLength: 200 } },
    });
    assert.equal(consRun.status, 200, consRun.raw);
    assert.equal(consRun.json.summarizedEntryIds.length, 1);
    assert.ok(consRun.json.conflictCandidates.length >= 1, "Consolidation should detect numeric conflict on Deep Packaging Spec");
    const summarizedHeadId = consRun.json.summarizedEntryIds[0];

    // Edit the consolidated head -> creates rev 3 -> undo MUST fail 409!
    assert.equal(
      (
        await apiJson(daemon.url, `/api/memory/${summarizedHeadId}`, {
          method: "PATCH",
          token: ADMIN,
          body: { title: "Long Equipment Manual (Human Verified)" },
        })
      ).status,
      200,
    );
    const undoBlocked = await apiJson(
      daemon.url,
      `/api/memory/consolidate/${consRun.json.batch.batchId}/undo`,
      { method: "POST", token: ADMIN },
    );
    assert.equal(undoBlocked.status, 409, "Consolidation undo must fail closed after human PATCH appended rev+1");

    // 3. DELETE /api/memory/:id: hard-deletes Ring-1.5 lineage (FTS, edges, conflict dismiss) while Ring-0 stays immutable & valid!
    assert.equal((await apiJson(daemon.url, `/api/memory/${patchRes.json.entry.id}`, { method: "DELETE", token: AGENT })).status, 403);
    const delMem = await apiJson<{ deleted: boolean; lineageId: string; deletedRevisions: number }>(
      daemon.url,
      `/api/memory/${patchRes.json.entry.id}`,
      { method: "DELETE", token: ADMIN },
    );
    assert.equal(delMem.status, 200, delMem.raw);
    assert.equal(delMem.json.deleted, true);
    assert.equal(delMem.json.lineageId, mL2.lineageId);
    assert.equal(delMem.json.deletedRevisions, 2);

    assert.equal((await apiJson(daemon.url, `/api/memory/${patchRes.json.entry.id}?spaceId=${SPACE_ID}`, { token: ADMIN })).status, 404);
    const searchAfterDel = await apiJson<{ hits: Array<{ entry: { lineageId: string } }> }>(
      daemon.url,
      "/api/memory/search",
      { method: "POST", token: ADMIN, body: { spaceId: SPACE_ID, query: "Compostable kraft" } },
    );
    assert.equal(searchAfterDel.json.hits.some((h) => h.entry.lineageId === mL2.lineageId), false);
    // Outgoing provenance edge cleaned up & pending conflict dismissed!
    const mL1Lin = await apiJson<{ incomingCount: number }>(
      daemon.url,
      `/api/lineage/memory/${mL1.id}?spaceId=${SPACE_ID}`,
      { token: ADMIN },
    );
    assert.equal(mL1Lin.json.incomingCount, 0);
    const pendingConflicts = await apiJson<{ conflicts: Array<{ entryAId: string; entryBId: string }> }>(
      daemon.url,
      `/api/memory/conflicts?spaceId=${SPACE_ID}&status=pending`,
      { token: ADMIN },
    );
    assert.equal(
      pendingConflicts.json.conflicts.some(
        (cf) =>
          cf.entryAId === patchRes.json.entry.id ||
          cf.entryBId === patchRes.json.entry.id ||
          cf.entryAId === mL2.id ||
          cf.entryBId === mL2.id,
      ),
      false,
    );
    // Ring-0 kernel chain MUST still be 100% valid!
    assert.equal(daemon.kernel.validateChain().valid, true);
    void mConflict;
    void consLong;

    // 4. DELETE /api/memory/suppressions/:id deactivates suppression & un-hides memory
    assert.equal(
      (await apiJson(daemon.url, `/api/memory/suppressions/${suppressionId}`, { method: "DELETE", token: AGENT }))
        .status,
      403,
    );
    const delSup = await apiJson<{ deleted: boolean; suppression: { id: string; active: boolean } }>(
      daemon.url,
      `/api/memory/suppressions/${suppressionId}`,
      { method: "DELETE", token: ADMIN },
    );
    assert.equal(delSup.status, 200);
    assert.equal(delSup.json.deleted, true);
    assert.equal(delSup.json.suppression.active, false);

    const afterUnsuppress = await apiJson<{ entries: Array<{ id: string }> }>(
      daemon.url,
      `/api/memory?spaceId=${SPACE_ID}&limit=50`,
      { token: ADMIN },
    );
    assert.ok(afterUnsuppress.json.entries.some((e) => e.id === mSupTarget.id));
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("V04W2-5: DELETE Note + orphan margin note cleanup, PATCH Commitment reopen (fulfilled -> accepted) & Bot turn 404 parity", async () => {
  const dir = makeTempDir("silan-w2-crud-");
  const ADMIN = "admin-crud-token-00000";
  const AGENT = "agent-crud-token-00000";
  const SPACE_ID = "spc_w2_crud";

  const daemon = await createDaemon({
    dataDir: dir,
    port: 0,
    models: createModels(),
    authenticator: (req) => {
      if (req.authorization === `Bearer ${ADMIN}`) return { ok: true, principal: "owner", isHuman: true };
      if (req.authorization === `Bearer ${AGENT}`) {
        return { ok: true, principal: "agent", isHuman: false, spaceId: SPACE_ID };
      }
      return { ok: false };
    },
  });

  try {
    assert.equal(
      (
        await apiJson(daemon.url, "/api/spaces", {
          method: "POST",
          token: ADMIN,
          body: { id: SPACE_ID, name: "Daily Planner" },
        })
      ).status,
      201,
    );

    // 1. Create note + margin note -> DELETE note cleans both note FTS and orphan margin notes!
    const noteRes = await apiJson<{ note: { id: string } }>(daemon.url, `/api/spaces/${SPACE_ID}/notes`, {
      method: "POST",
      token: ADMIN,
      body: {
        title: "Q3 Budget Note",
        blocks: [{ kind: "paragraph", content: "Marketing campaign budget is $1200 for local flyers." }],
      },
    });
    assert.equal(noteRes.status, 201);
    const noteId = noteRes.json.note.id;

    const mgnRes = await apiJson<{ created: boolean }>(daemon.url, `/api/spaces/${SPACE_ID}/margin-notes/trigger`, {
      method: "POST",
      token: ADMIN,
      body: {
        noteId,
        trigger: "folder_new_material",
        triggerSummary: "Print quote revised",
        triggerText: "Marketing campaign budget quote is now $1500 for local flyers.",
      },
    });
    assert.equal(mgnRes.status, 201);
    assert.equal(mgnRes.json.created, true);

    assert.equal(
      (await apiJson(daemon.url, `/api/spaces/${SPACE_ID}/notes/${noteId}`, { method: "DELETE", token: AGENT })).status,
      403,
    );
    const delNote = await apiJson<{ deleted: boolean; deletedBlocks: number; deletedMarginNotes: number }>(
      daemon.url,
      `/api/spaces/${SPACE_ID}/notes/${noteId}`,
      { method: "DELETE", token: ADMIN },
    );
    assert.equal(delNote.status, 200, delNote.raw);
    assert.equal(delNote.json.deleted, true);
    assert.equal(delNote.json.deletedBlocks, 1);
    assert.equal(delNote.json.deletedMarginNotes, 1);

    assert.equal((await apiJson(daemon.url, `/api/spaces/${SPACE_ID}/notes/${noteId}`, { token: ADMIN })).status, 404);
    const marginAfter = await apiJson<{ marginNotes: unknown[] }>(
      daemon.url,
      `/api/spaces/${SPACE_ID}/margin-notes?includeClosed=true`,
      { token: ADMIN },
    );
    assert.equal(marginAfter.json.marginNotes.length, 0, "Orphan margin notes must be deleted with parent note");

    const searchAfter = await apiJson<{ hits: Array<{ kind: string; id: string }> }>(
      daemon.url,
      `/api/search?q=Marketing+campaign&spaceId=${SPACE_ID}`,
      { token: ADMIN },
    );
    assert.equal(searchAfter.json.hits.some((h) => h.kind === "note" && h.id === noteId), false);

    // 2. PATCH /api/commitments/:id Reopen (fulfilled -> accepted) with simultaneous title edit; cancelled stays terminal 409!
    const c1 = await apiJson<{ commitment: { id: string } }>(daemon.url, `/api/spaces/${SPACE_ID}/commitments`, {
      method: "POST",
      token: ADMIN,
      body: { title: "Send catering invoice", status: "accepted" },
    });
    assert.equal(c1.status, 201);
    const c1Id = c1.json.commitment.id;

    // Complete c1
    assert.equal(
      (await apiJson(daemon.url, `/api/commitments/${c1Id}`, { method: "PATCH", token: ADMIN, body: { status: "fulfilled" } })).status,
      200,
    );
    // Non-human cannot reopen fulfilled -> accepted (403)
    assert.equal(
      (await apiJson(daemon.url, `/api/commitments/${c1Id}`, { method: "PATCH", token: AGENT, body: { status: "accepted" } })).status,
      403,
    );
    // Human reopens fulfilled -> accepted AND edits title in one PATCH!
    const reopened = await apiJson<{ commitment: { status: string; title: string } }>(
      daemon.url,
      `/api/commitments/${c1Id}`,
      {
        method: "PATCH",
        token: ADMIN,
        body: { status: "accepted", title: "Send updated catering invoice" },
      },
    );
    assert.equal(reopened.status, 200, reopened.raw);
    assert.equal(reopened.json.commitment.status, "accepted");
    assert.equal(reopened.json.commitment.title, "Send updated catering invoice");

    // Cancelled remains strictly terminal (409)
    const c2 = await apiJson<{ commitment: { id: string } }>(daemon.url, `/api/spaces/${SPACE_ID}/commitments`, {
      method: "POST",
      token: ADMIN,
      body: { title: "Old event booth", status: "accepted" },
    });
    const c2Id = c2.json.commitment.id;
    assert.equal(
      (await apiJson(daemon.url, `/api/commitments/${c2Id}`, { method: "PATCH", token: ADMIN, body: { status: "cancelled" } })).status,
      200,
    );
    const reopenCancelled = await apiJson(daemon.url, `/api/commitments/${c2Id}`, {
      method: "PATCH",
      token: ADMIN,
      body: { status: "accepted" },
    });
    assert.equal(reopenCancelled.status, 409, "Cancelled commitments must remain strictly terminal");

    // 3. POST /api/bots/:id/turn error status parity: ModelNotFound -> 404 (matching /api/runtime/turn)
    const botRes = await apiJson<{ bot: { id: string } }>(daemon.url, "/api/bots", {
      method: "POST",
      token: ADMIN,
      body: { name: "Helper Bot", handle: "helper", personaPrompt: "Helpful assistant." },
    });
    assert.equal(botRes.status, 201);
    const botTurn404 = await apiJson<{ error: string }>(daemon.url, `/api/bots/${botRes.json.bot.id}/turn`, {
      method: "POST",
      token: ADMIN,
      body: { provider: "ghost-provider", modelId: "ghost-model", prompt: "Hello" },
    });
    assert.equal(botTurn404.status, 404, `Expected 404 ModelNotFound on bot turn, got ${botTurn404.status}: ${botTurn404.raw}`);
    assert.match(botTurn404.json.error, /ModelNotFound/);
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("V04W2-6: Deterministic CredentialVault case-insensitive priority, unregistered-provider anti-probe & legacy DB chat_turns migration", async () => {
  // 1. Deterministic CredentialVault case-insensitive lookup order
  const vaultDir = makeTempDir("silan-w2-vault-");
  const clock = makeMutableClock();
  const vault = new CredentialVault({ dataDir: vaultDir, nowMs: () => clock.wallNowMs() });
  try {
    vault.storeSecret({ name: "my_key", spaceId: null, kind: "api_key", value: "global-lower-older" });
    clock.advance(1000);
    vault.storeSecret({ name: "My_Key", spaceId: null, kind: "api_key", value: "global-mixed-newer" });
    clock.advance(1000);

    // Case-insensitive matches latest updated when no exact match exists
    const ciGlobal = await vault.resolveSecretValue({
      name: "MY_KEY",
      callerSpaceId: null,
      caseInsensitive: true,
    });
    assert.equal(ciGlobal.value, "global-mixed-newer");

    // Default caseInsensitive=false preserves strict exact-match behavior
    await assert.rejects(
      () => vault.resolveSecretValue({ name: "MY_KEY", callerSpaceId: null }),
      /CredentialNotFound/,
    );

    // Exact match in global beats newer case-insensitive match in global
    vault.storeSecret({ name: "MY_KEY", spaceId: null, kind: "api_key", value: "global-exact" });
    const exactGlobal = await vault.resolveSecretValue({
      name: "MY_KEY",
      callerSpaceId: null,
      caseInsensitive: true,
    });
    assert.equal(exactGlobal.value, "global-exact");

    // Caller space case-insensitive beats global exact!
    vault.storeSecret({ name: "my_key", spaceId: "spc_1", kind: "api_key", value: "space-lower" });
    const spaceCi = await vault.resolveSecretValue({
      name: "MY_KEY",
      callerSpaceId: "spc_1",
      allowGlobal: true,
      caseInsensitive: true,
    });
    assert.equal(spaceCi.value, "space-lower");

    // Caller space exact beats caller space case-insensitive!
    vault.storeSecret({ name: "MY_KEY", spaceId: "spc_1", kind: "api_key", value: "space-exact" });
    const spaceExact = await vault.resolveSecretValue({
      name: "MY_KEY",
      callerSpaceId: "spc_1",
      allowGlobal: true,
      caseInsensitive: true,
    });
    assert.equal(spaceExact.value, "space-exact");
  } finally {
    vault.close();
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }

  // 2. Unregistered provider anti-probe + pre-W2 legacy SQLite table migration (chat_turns + bot_chat_turns)
  const dir = makeTempDir("silan-w2-migrate-");
  const legacyDb = new DatabaseSync(path.join(dir, "daemon.sqlite"));
  legacyDb.exec(`
    CREATE TABLE daemon_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE spaces (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, status TEXT NOT NULL,
      compartment_id TEXT NOT NULL UNIQUE, mounted_folders_json TEXT NOT NULL,
      is_code_space INTEGER NOT NULL DEFAULT 0, tags_json TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL
    );
    CREATE TABLE chat_turns (
      id TEXT PRIMARY KEY, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL, turn_weight TEXT NOT NULL, user_prompt TEXT NOT NULL,
      assistant_reply TEXT NOT NULL, provider TEXT, model_id TEXT, created_at_ms INTEGER NOT NULL
    );
    INSERT INTO spaces VALUES ('spc_legacy', 'Legacy Space', NULL, 'active', 'cmp_spc_legacy', '[]', 0, '[]', 1000, 1000);
    INSERT INTO chat_turns VALUES ('turn_old', 'spc_legacy', 'cmp_spc_legacy', 'conv_old', 'lightweight', 'Old question', 'Old answer', NULL, NULL, 1500);
  `);
  legacyDb.close();

  const daemon = await createDaemon({ dataDir: dir, port: 0 });
  try {
    const token = daemon.authToken!;
    // Store a secret matching an UNREGISTERED provider name — runtime turn MUST NOT probe it!
    assert.equal(
      (
        await apiJson(daemon.url, "/api/secrets", {
          method: "POST",
          token,
          body: { name: "GHOST_UNREGISTERED_API_KEY", kind: "api_key", value: "sk-must-never-be-probed" },
        })
      ).status,
      201,
    );
    const probeTurn = await apiJson<{ mode: string }>(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token,
      body: { spaceId: "spc_legacy", provider: "ghost_unregistered", modelId: "m1", prompt: "Anti-probe check" },
    });
    assert.equal(probeTurn.status, 200);
    assert.equal(probeTurn.json.mode, "local_context_only", "Unregistered provider must never resolve vault secrets");

    // Verify legacy turn is readable with null speaker/mode & empty citations alongside newly migrated turns!
    const turns = await apiJson<{
      turns: Array<{ id: string; speaker: unknown; mode: string | null; citations: unknown[] }>;
    }>(daemon.url, "/api/spaces/spc_legacy/turns?conversationId=conv_old", { token });
    assert.equal(turns.status, 200);
    assert.equal(turns.json.turns.length, 1);
    assert.equal(turns.json.turns[0].id, "turn_old");
    assert.equal(turns.json.turns[0].speaker, null);
    assert.equal(turns.json.turns[0].mode, null);
    assert.deepStrictEqual(turns.json.turns[0].citations, []);
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function reserveUnusedLoopbackPort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const port = (srv.address() as AddressInfo).port;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  return port;
}

test("V04W2-7: B-2 BuiltinProviderCollision + disabled-gateway isolation, B-3 Cloud IMDS & mapped-IPv6 self-loop SSRF defense, and NB-3 startup port re-validation", async () => {
  // --- B-3 unit checks: extractMappedIpv4, AWS IPv6 IMDS, Alibaba Cloud IMDS, mapped-IPv6 LAN/wildcard self-loop ---
  assert.equal(extractMappedIpv4("::ffff:10.0.0.79"), "10.0.0.79");
  assert.equal(extractMappedIpv4("0:0:0:0:0:ffff:10.0.0.79"), "10.0.0.79");
  assert.equal(extractMappedIpv4("::ffff:a00:4f"), "10.0.0.79");
  assert.equal(extractMappedIpv4("::ffff:6464:64c8"), "100.100.100.200");
  assert.equal(extractMappedIpv4("::ffff:a9fe:a9fe"), "169.254.169.254");
  assert.equal(extractMappedIpv4("fd00:ec2::254"), null);

  for (const imdsUrl of [
    "http://[fd00:ec2::254]/v1",
    "http://[fd00:0ec2::0254]/v1",
    "http://[fd00:0ec2:0:0:0:0:0:254]/v1",
    "http://100.100.100.200/v1",
    "http://[::ffff:100.100.100.200]/v1",
    "http://[::ffff:6464:64c8]/v1",
    "http://[::ffff:169.254.169.254]/v1",
  ]) {
    assert.throws(
      () => validateGatewayBaseUrl(imdsUrl),
      (err: unknown) => err instanceof GatewayUrlBlockedError && err.code === "blocked_metadata_ip",
      `Expected blocked_metadata_ip for ${imdsUrl}`,
    );
  }

  // Mapped IPv6 self-loop blocked on loopback, explicit LAN bind, AND wildcard 0.0.0.0 / :: binds
  for (const [url, opts] of [
    ["http://[::ffff:127.0.0.1]:4731/v1", { daemonHost: "127.0.0.1", daemonPort: 4731 }],
    ["http://[::ffff:7f00:1]:4731/v1", { daemonHost: "127.0.0.1", daemonPort: 4731 }],
    ["http://[::ffff:10.0.0.79]:4731/v1", { daemonHost: "10.0.0.79", daemonPort: 4731 }],
    ["http://[::ffff:a00:4f]:4731/v1", { daemonHost: "10.0.0.79", daemonPort: 4731 }],
    ["http://[::ffff:127.0.0.1]:4731/v1", { daemonHost: "0.0.0.0", daemonPort: 4731 }],
    ["http://[::ffff:127.0.0.1]:4731/v1", { daemonHost: "::", daemonPort: 4731 }],
  ] as const) {
    assert.throws(
      () => validateGatewayBaseUrl(url, opts),
      (err: unknown) => err instanceof GatewayUrlBlockedError && err.code === "daemon_self_loop_blocked",
      `Expected daemon_self_loop_blocked for ${url} against ${opts.daemonHost}:${opts.daemonPort}`,
    );
  }

  // If this host has a non-loopback IPv4 interface, verify mapped-IPv6 self-loop against 0.0.0.0 and :: wildcard binds
  const localIpv4 = Object.values(os.networkInterfaces())
    .flat()
    .find((e) => e && e.family === "IPv4" && !e.internal)?.address;
  if (localIpv4) {
    for (const wildHost of ["0.0.0.0", "::"]) {
      assert.throws(
        () => validateGatewayBaseUrl(`http://[::ffff:${localIpv4}]:4731/v1`, { daemonHost: wildHost, daemonPort: 4731 }),
        (err: unknown) => err instanceof GatewayUrlBlockedError && err.code === "daemon_self_loop_blocked",
        `Expected wildcard ${wildHost} self-loop block for [::ffff:${localIpv4}]:4731`,
      );
    }
  }

  // Legitimate Tailscale CGNAT & ULA non-IMDS addresses remain allowed
  assert.equal(validateGatewayBaseUrl("http://100.64.12.34:8080/v1"), "http://100.64.12.34:8080/v1");
  assert.equal(validateGatewayBaseUrl("http://[fd12:3456::1]:8080/v1"), "http://[fd12:3456::1]:8080/v1");

  // --- B-2 + B-3 HTTP route checks & NB-3 startup port re-validation ---
  const dir = makeTempDir("silan-w2-r1-");
  const mockGw = await startMockOpenAiGateway();
  const TOKEN = "w2-r1-admin-token-000000";
  const reboundPort = await reserveUnusedLoopbackPort();
  let daemon = await createDaemon({ dataDir: dir, authToken: TOKEN, port: 0 });
  try {
    // B-2: Built-in provider collisions strictly rejected with 400 BuiltinProviderCollision
    for (const builtinId of ["openai", "anthropic", "openai-compatible", "google", "deepseek"]) {
      const colRes = await apiJson<{ error: string }>(daemon.url, "/api/settings/model", {
        method: "PUT",
        token: TOKEN,
        body: {
          defaultProvider: null,
          defaultModelId: null,
          customGateways: [
            { id: `gw_${builtinId}`, providerId: builtinId, label: "Collision", baseUrl: mockGw.url, models: [{ id: "m1" }] },
          ],
        },
      });
      assert.equal(colRes.status, 400, `Expected 400 BuiltinProviderCollision for '${builtinId}', got ${colRes.status}`);
      assert.equal(colRes.json.error, "BuiltinProviderCollision");
    }

    // B-3 via HTTP PUT /api/settings/model
    for (const badUrl of [
      "http://[fd00:ec2::254]/v1",
      "http://[fd00:0ec2:0:0:0:0:0:254]/v1",
      "http://100.100.100.200/v1",
      "http://[::ffff:100.100.100.200]/v1",
      `http://[::ffff:127.0.0.1]:${daemon.port}/v1`,
    ]) {
      const res = await apiJson(daemon.url, "/api/settings/model", {
        method: "PUT",
        token: TOKEN,
        body: {
          defaultProvider: null,
          defaultModelId: null,
          customGateways: [
            { id: "gw_ssrf", providerId: "ssrf-test", label: "SSRF", baseUrl: badUrl, models: [{ id: "m1" }] },
          ],
        },
      });
      assert.equal(res.status, 400, `Expected 400 blocking '${badUrl}', got ${res.status}: ${res.raw}`);
    }

    // Store OPENAI_API_KEY and MY_LOCAL_GW_API_KEY in vault -> keyless custom gateway MUST NOT steal either!
    const OPENAI_SECRET = "sk-live-openai-b2-isolation-999999";
    const LOCAL_GW_SECRET = "sk-live-mylocalgw-secret-888888";
    assert.equal(
      (await apiJson(daemon.url, "/api/secrets", { method: "POST", token: TOKEN, body: { name: "OPENAI_API_KEY", kind: "api_key", value: OPENAI_SECRET } })).status,
      201,
    );
    assert.equal(
      (await apiJson(daemon.url, "/api/secrets", { method: "POST", token: TOKEN, body: { name: "MY_LOCAL_GW_API_KEY", kind: "api_key", value: LOCAL_GW_SECRET } })).status,
      201,
    );

    const spRes = await apiJson<{ space: { id: string } }>(daemon.url, "/api/spaces", {
      method: "POST",
      token: TOKEN,
      body: { name: "Gateway Isolation Space" },
    });
    assert.equal(spRes.status, 201);
    const spaceId = spRes.json.space.id;

    // Save valid custom gateways: keyless my-local-gw (enabled), disabled-gw (disabled w/ missing secret), and rebound-gw (pointing at reboundPort)
    const putValid = await apiJson(daemon.url, "/api/settings/model", {
      method: "PUT",
      token: TOKEN,
      body: {
        defaultProvider: "my-local-gw",
        defaultModelId: "local-m1",
        customGateways: [
          {
            id: "gw_local",
            providerId: "my-local-gw",
            label: "My Local Keyless GW",
            baseUrl: mockGw.url,
            secretName: null,
            enabled: true,
            models: [{ id: "local-m1" }],
          },
          {
            id: "gw_disabled",
            providerId: "disabled-gw",
            label: "Disabled GW",
            baseUrl: mockGw.url,
            secretName: "MISSING_DISABLED_SECRET",
            enabled: false,
            models: [{ id: "dis-m1" }],
          },
          {
            id: "gw_rebound",
            providerId: "rebound-gw",
            label: "Rebound Port GW",
            baseUrl: `http://127.0.0.1:${reboundPort}/v1`,
            secretName: null,
            enabled: true,
            models: [{ id: "reb-m1" }],
          },
        ],
      },
    });
    assert.equal(putValid.status, 200, putValid.raw);

    // Keyless my-local-gw executes against mockGw WITHOUT stealing MY_LOCAL_GW_API_KEY or OPENAI_API_KEY!
    const gwTurn = await apiJson<{ mode: string; replyText: string }>(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: TOKEN,
      body: { spaceId, provider: "my-local-gw", modelId: "local-m1", prompt: "Test secret isolation" },
    });
    assert.equal(gwTurn.status, 200, gwTurn.raw);
    assert.equal(gwTurn.json.mode, "model");
    assert.equal(mockGw.requests.length, 1);
    assert.equal(mockGw.requests[0].authHeader, "Bearer silan-local-keyless");
    assert.notEqual(mockGw.requests[0].authHeader, `Bearer ${LOCAL_GW_SECRET}`);
    assert.notEqual(mockGw.requests[0].authHeader, `Bearer ${OPENAI_SECRET}`);

    // Toggle my-local-gw disabled -> must NOT break built-in openai, and probe must reflect disabled state accurately!
    const disableRes = await apiJson(daemon.url, "/api/settings/model", {
      method: "PUT",
      token: TOKEN,
      body: {
        defaultProvider: "rebound-gw",
        defaultModelId: "reb-m1",
        customGateways: [
          {
            id: "gw_local",
            providerId: "my-local-gw",
            label: "My Local Keyless GW",
            baseUrl: mockGw.url,
            secretName: null,
            enabled: false,
            models: [{ id: "local-m1" }],
          },
          {
            id: "gw_disabled",
            providerId: "disabled-gw",
            label: "Disabled GW",
            baseUrl: mockGw.url,
            secretName: "MISSING_DISABLED_SECRET",
            enabled: false,
            models: [{ id: "dis-m1" }],
          },
          {
            id: "gw_rebound",
            providerId: "rebound-gw",
            label: "Rebound Port GW",
            baseUrl: `http://127.0.0.1:${reboundPort}/v1`,
            secretName: null,
            enabled: true,
            models: [{ id: "reb-m1" }],
          },
        ],
      },
    });
    assert.equal(disableRes.status, 200, disableRes.raw);

    // Disabled custom gateway degrades cleanly (never dispatches) while built-in openai remains intact!
    const disTurn = await apiJson<{ mode: string }>(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: TOKEN,
      body: { spaceId, provider: "my-local-gw", modelId: "local-m1", prompt: "Disabled gw turn" },
    });
    assert.equal(disTurn.status, 200);
    assert.equal(disTurn.json.mode, "local_context_only");
    assert.equal(mockGw.requests.length, 1);

    const openaiStillWorks = await apiJson(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: TOKEN,
      body: { spaceId, provider: "openai", modelId: "nonexistent-b2-check", prompt: "OpenAI still active" },
    });
    assert.equal(openaiStillWorks.status, 404, "Built-in openai must still resolve key and reach ModelPort");

    const probeDisabled = await apiJson<{
      configuredProviders: string[];
      providers: Array<{ provider: string; configured: boolean }>;
      customGateways: Array<{ providerId: string; enabled: boolean; configured: boolean }>;
    }>(daemon.url, "/api/onboarding/probe", { token: TOKEN });
    assert.equal(probeDisabled.status, 200);
    assert.equal(probeDisabled.json.configuredProviders.includes("my-local-gw"), false);
    assert.equal(probeDisabled.json.configuredProviders.includes("disabled-gw"), false);
    assert.equal(probeDisabled.json.providers.some((p) => p.provider === "my-local-gw"), false);
    assert.equal(probeDisabled.json.customGateways.find((g) => g.providerId === "disabled-gw")?.configured, false);
    assert.equal(probeDisabled.json.customGateways.find((g) => g.providerId === "disabled-gw")?.enabled, false);

    // NB-3: Restart daemon bound directly to `reboundPort` -> startup re-validation skips self-looping `rebound-gw`!
    await daemon.close();
    daemon = await createDaemon({ dataDir: dir, authToken: TOKEN, port: reboundPort });
    assert.equal(daemon.port, reboundPort);
    const skipped = daemon.startupReport.skippedGateways ?? [];
    assert.ok(
      skipped.some((s) => s.id === "gw_rebound" && s.providerId === "rebound-gw" && s.code === "daemon_self_loop_blocked"),
      `Expected startupReport.skippedGateways to record rebound-gw self-loop, got: ${JSON.stringify(skipped)}`,
    );
    assert.equal(daemon.modelPort.hasRegisteredProvider("rebound-gw"), false);

    const probeAfterRebind = await apiJson<{
      configuredProviders: string[];
      customGateways: Array<{ providerId: string; enabled: boolean }>;
    }>(daemon.url, "/api/onboarding/probe", { token: TOKEN });
    assert.equal(probeAfterRebind.status, 200);
    assert.equal(probeAfterRebind.json.configuredProviders.includes("rebound-gw"), false);
    assert.equal(probeAfterRebind.json.customGateways.find((g) => g.providerId === "rebound-gw")?.enabled, false);

    const selfLoopTurn = await apiJson<{ mode: string }>(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: TOKEN,
      body: { spaceId, provider: "rebound-gw", modelId: "reb-m1", prompt: "Must never self-loop" },
    });
    assert.equal(selfLoopTurn.status, 200);
    assert.equal(selfLoopTurn.json.mode, "local_context_only");
  } finally {
    await daemon.close();
    await mockGw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("V04W2-8: B-4 Keyless custom gateway (secretName: null) works end-to-end on /api/onboarding/probe, /api/isolated-runs/:id/execute, and /api/ime/assist", async () => {
  const dir = makeTempDir("silan-w2-keyless-");
  const TOKEN = "w2-keyless-admin-token-00";
  const mockGw = await startMockOpenAiGateway();
  const daemon = await createDaemon({ dataDir: dir, authToken: TOKEN, port: 0 });
  try {
    const spRes = await apiJson<{ space: { id: string } }>(daemon.url, "/api/spaces", {
      method: "POST",
      token: TOKEN,
      body: { name: "Keyless Local Workspace" },
    });
    assert.equal(spRes.status, 201);
    const spaceId = spRes.json.space.id;

    // Configure ONLY a keyless custom gateway (zero vault keys, zero env keys, zero injected models!)
    const putRes = await apiJson(daemon.url, "/api/settings/model", {
      method: "PUT",
      token: TOKEN,
      body: {
        defaultProvider: "local-keyless",
        defaultModelId: "local-llm",
        customGateways: [
          {
            id: "gw_keyless",
            providerId: "local-keyless",
            label: "Local Keyless Ollama",
            baseUrl: mockGw.url,
            secretName: null,
            enabled: true,
            models: [{ id: "local-llm" }],
          },
        ],
      },
    });
    assert.equal(putRes.status, 200, putRes.raw);

    // 1. GET /api/onboarding/probe (without & with checkReachability=true)
    const probeRes = await apiJson<{
      anyConfigured: boolean;
      configuredProviders: string[];
      providers: Array<{ provider: string; configured: boolean; source: string; reachable?: boolean; latencyMs?: number }>;
      customGateways: Array<{ providerId: string; configured: boolean; enabled: boolean }>;
    }>(daemon.url, "/api/onboarding/probe", { token: TOKEN });
    assert.equal(probeRes.status, 200, probeRes.raw);
    assert.equal(probeRes.json.anyConfigured, true);
    assert.ok(probeRes.json.configuredProviders.includes("local-keyless"));
    const keylessProv = probeRes.json.providers.find((p) => p.provider === "local-keyless");
    assert.ok(keylessProv);
    assert.equal(keylessProv.configured, true);
    assert.equal(keylessProv.source, "keyless");
    assert.equal(probeRes.json.customGateways.find((g) => g.providerId === "local-keyless")?.configured, true);

    const reachRes = await apiJson<{
      providers: Array<{ provider: string; configured: boolean; reachable?: boolean; latencyMs?: number }>;
    }>(
      daemon.url,
      "/api/onboarding/probe?checkReachability=true&provider=local-keyless&modelId=local-llm",
      { token: TOKEN },
    );
    assert.equal(reachRes.status, 200, reachRes.raw);
    assert.equal(reachRes.json.providers.find((p) => p.provider === "local-keyless")?.reachable, true);
    assert.equal(mockGw.requests.length, 1);

    // 2. Clean-Room Isolated Run execute succeeds via live keyless custom gateway (NOT 503 ModelProviderUnavailable!)
    const isoCreate = await apiJson<{ run: { id: string } }>(daemon.url, "/api/isolated-runs", {
      method: "POST",
      token: TOKEN,
      body: {
        spaceId,
        instruction: "Summarize this draft.",
        artifacts: [{ label: "Draft", content: "Weekly bakery flour order is 20 sacks." }],
      },
    });
    assert.equal(isoCreate.status, 201, isoCreate.raw);

    const isoExec = await apiJson<{ output: { summary: string; content: string } }>(
      daemon.url,
      `/api/isolated-runs/${isoCreate.json.run.id}/execute`,
      { method: "POST", token: TOKEN, body: {} },
    );
    assert.equal(isoExec.status, 200, isoExec.raw);
    assert.match(isoExec.json.output.content, /Mock reply from local-llm/);
    assert.equal(mockGw.requests.length, 2);

    // 3. IME Assist succeeds via live keyless custom gateway (NOT local degraded fallback!)
    const pairRes = await apiJson<{ pairUrl: string }>(daemon.url, "/api/auth/pairing-token", {
      method: "POST",
      token: TOKEN,
      body: { allowedSpaceIds: [spaceId] },
    });
    assert.equal(pairRes.status, 201, pairRes.raw);
    const pairToken = /#token=([A-Za-z0-9._-]+)$/.exec(pairRes.json.pairUrl)?.[1];
    assert.ok(pairToken);

    const devKey = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const oauthUrl = `${daemon.url}/oauth/token`;
    const exchRes = await fetch(oauthUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        dpop: createDpopProof({ privateKey: devKey.privateKey, publicKey: devKey.publicKey, htm: "POST", htu: oauthUrl }),
      },
      body: JSON.stringify({ grant_type: IME_PAIRING_GRANT_TYPE, pairing_token: pairToken }),
    });
    assert.equal(exchRes.status, 200);
    const tokJson = (await exchRes.json()) as { accessToken: string };

    const assistUrl = `${daemon.url}/api/ime/assist`;
    const assistRes = await fetch(assistUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `DPoP ${tokJson.accessToken}`,
        dpop: createDpopProof({
          privateKey: devKey.privateKey,
          publicKey: devKey.publicKey,
          htm: "POST",
          htu: assistUrl,
          accessToken: tokJson.accessToken,
        }),
      },
      body: JSON.stringify({ task: "rewrite", inputText: "Please polish this note.", spaceId }),
    });
    assert.equal(assistRes.status, 200);
    const sseText = await assistRes.text();
    assert.ok(sseText.includes("event: delta"), `Expected live SSE delta from keyless gateway, got: ${sseText}`);
    assert.ok(sseText.includes("Mock reply from local-llm"), `Expected live model reply in IME SSE, got: ${sseText}`);
    assert.equal(mockGw.requests.length, 3);
  } finally {
    await daemon.close();
    await mockGw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("V04W2-9: R2-B3 colliding persisted gateways (enabled & disabled) omitted without hijacking built-in openai + R2-NB1 startup hydration + R2-NB2 case-insensitive probe provider", async () => {
  const dir = makeTempDir("silan-w2-r2b3-");
  const mockGw = await startMockOpenAiGateway();
  const TOKEN = "w2-r2b3-admin-token-000";

  // 1. Seed daemon + space + OPENAI_API_KEY, then inject BOTH enabled=true AND enabled=false colliding "openai" gateways into daemon_meta
  let daemon = await createDaemon({ dataDir: dir, authToken: TOKEN, port: 0 });
  const spRes = await apiJson<{ space: { id: string } }>(daemon.url, "/api/spaces", {
    method: "POST",
    token: TOKEN,
    body: { id: "spc_r2b3", name: "Built-In Resilience Space" },
  });
  assert.equal(spRes.status, 201);
  assert.equal(
    (
      await apiJson(daemon.url, "/api/secrets", {
        method: "POST",
        token: TOKEN,
        body: { name: "OPENAI_API_KEY", kind: "api_key", value: "sk-live-r2b3-openai-test-key-123456" },
      })
    ).status,
    201,
  );
  await daemon.close();

  const db = new DatabaseSync(path.join(dir, "daemon.sqlite"));
  db.prepare(`INSERT OR REPLACE INTO daemon_meta(key, value) VALUES (?, ?)`).run(
    "runtime_model_settings_json",
    JSON.stringify({
      defaultProvider: "openai",
      defaultModelId: "gpt-r2-faux",
      customGateways: [
        {
          id: "gw_collide_enabled",
          providerId: "openai",
          label: "Legacy Colliding Enabled",
          baseUrl: mockGw.url,
          secretName: "NONEXISTENT_COLLIDE_KEY",
          enabled: true,
          models: [{ id: "gpt-r2-faux" }],
        },
        {
          id: "gw_collide_disabled",
          providerId: "openai",
          label: "Legacy Colliding Disabled",
          baseUrl: mockGw.url,
          secretName: null,
          enabled: false,
          models: [{ id: "gpt-r2-disabled" }],
        },
        {
          id: "gw_legit_r2",
          providerId: "legit-local-r2",
          label: "Legit Local Gateway",
          baseUrl: mockGw.url,
          secretName: null,
          enabled: true,
          models: [{ id: "legit-m1" }],
        },
      ],
    }),
  );
  db.close();

  // Inject faux "openai" model so built-in openai turns and reachability probes succeed deterministically offline
  const fauxOpenAi = fauxProvider({
    provider: "openai",
    models: [{ id: "gpt-r2-faux", reasoning: false, contextWindow: 128_000, maxTokens: 4096 }],
  });
  fauxOpenAi.setResponses([
    () => fauxAssistantMessage([fauxText("R2-B3 built-in openai turn ok")]),
    () => fauxAssistantMessage([fauxText("R2-NB2 probe ok")]),
  ]);
  const models = createModels();
  models.setProvider(fauxOpenAi.provider);

  daemon = await createDaemon({
    dataDir: dir,
    authToken: TOKEN,
    port: 0,
    models,
    // Different CLI fallback than persisted settings to prove R2-NB1 hydrates routerDeps.defaultModel before start() resolves!
    defaultModel: { provider: "anthropic", modelId: "claude-fallback-unused" },
  });

  try {
    // R2-B3: startupReport.skippedGateways records BOTH enabled=true and enabled=false colliding gateways!
    const skipped = daemon.startupReport.skippedGateways ?? [];
    assert.ok(
      skipped.some((s) => s.id === "gw_collide_enabled" && s.code === "BuiltinProviderCollision"),
      `Expected enabled colliding gateway in skippedGateways, got: ${JSON.stringify(skipped)}`,
    );
    assert.ok(
      skipped.some((s) => s.id === "gw_collide_disabled" && s.code === "BuiltinProviderCollision"),
      `Expected disabled colliding gateway in skippedGateways, got: ${JSON.stringify(skipped)}`,
    );

    // R2-NB1: activeDefaultModel immediately reflects hydrated persisted default (NOT fallback anthropic!)
    const settingsRes = await apiJson<{ activeDefaultModel: { provider: string; modelId: string } | null }>(
      daemon.url,
      "/api/settings/model",
      { token: TOKEN },
    );
    assert.equal(settingsRes.status, 200);
    assert.deepStrictEqual(settingsRes.json.activeDefaultModel, { provider: "openai", modelId: "gpt-r2-faux" });

    // R2-B3: Colliding entries are OMITTED from effective customGateways (only legit-local-r2 remains!)
    const probeBase = await apiJson<{
      activeDefaultModel: { provider: string; modelId: string } | null;
      customGateways: Array<{ id: string; providerId: string }>;
    }>(daemon.url, "/api/onboarding/probe", { token: TOKEN });
    assert.equal(probeBase.status, 200, probeBase.raw);
    assert.deepStrictEqual(probeBase.json.activeDefaultModel, { provider: "openai", modelId: "gpt-r2-faux" });
    assert.deepStrictEqual(
      probeBase.json.customGateways.map((g) => g.providerId),
      ["legit-local-r2"],
      "Colliding openai gateways MUST be completely omitted from effective settings",
    );

    // R2-B3: Built-in "openai" runtime turn works cleanly and does NOT get hijacked/disabled!
    const openaiTurn = await apiJson<{ mode: string; replyText: string }>(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: TOKEN,
      body: { spaceId: "spc_r2b3", provider: "openai", modelId: "gpt-r2-faux", prompt: "Verify built-in openai" },
    });
    assert.equal(openaiTurn.status, 200, openaiTurn.raw);
    assert.equal(openaiTurn.json.mode, "model");
    assert.match(openaiTurn.json.replyText, /R2-B3 built-in openai turn ok/);
    assert.equal(mockGw.requests.length, 0, "Built-in openai must never route through colliding custom gateway");

    // R2-NB2: Uppercase ?provider=OPENAI matches built-in "openai" cleanly during checkReachability=true!
    const upperProbe = await apiJson<{
      providers: Array<{ provider: string; configured: boolean; reachable?: boolean }>;
    }>(
      daemon.url,
      "/api/onboarding/probe?checkReachability=true&provider=OPENAI&modelId=gpt-r2-faux",
      { token: TOKEN },
    );
    assert.equal(upperProbe.status, 200, upperProbe.raw);
    const openAiStatus = upperProbe.json.providers.find((p) => p.provider === "openai");
    assert.ok(openAiStatus);
    assert.equal(openAiStatus.configured, true);
    assert.equal(openAiStatus.reachable, true, `Expected uppercase provider=OPENAI to match openai: ${upperProbe.raw}`);
  } finally {
    await daemon.close();
    await mockGw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
