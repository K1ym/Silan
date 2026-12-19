import type { DatabaseSync } from "node:sqlite";
import {
  RuntimeModelSettingsSchema,
  type ModelGatewayConfig,
  type RuntimeModelSettings,
  type SpeakerAttribution,
} from "../../../packages/contracts/src/index.ts";
import {
  DEFAULT_OPENAI_COMPATIBLE_PROVIDER,
  DEFAULT_PROVIDER_PROBE_DESCRIPTORS,
  GatewayUrlBlockedError,
  validateGatewayBaseUrl,
  type ModelPort,
} from "../../../packages/ports/src/model/index.ts";
import type { BotChatTurnRecord } from "./store-bots-schema.ts";
import { collectDaemonExcludedState, filterExcludedCitations } from "./store-ext.ts";
import type { ChatTurnCitation, ChatTurnRow } from "./store-mappers.ts";
import { mapChatTurnRow, safeParseJson } from "./store-mappers.ts";
import type { DaemonDefaultModelConfig } from "./types.ts";

export const RUNTIME_MODEL_SETTINGS_META_KEY = "runtime_model_settings_json";

export interface ConversationSummary {
  conversationId: string;
  turnCount: number;
  firstTurnAtMs: number;
  lastTurnAtMs: number;
  lastSpeaker: SpeakerAttribution | null;
  lastMode: string | null;
  preview: string;
}

export interface PersistedSpaceTurn {
  id: string;
  conversationId: string;
  turnWeight: "lightweight" | "heavyweight";
  userPrompt: string;
  assistantReply: string;
  provider: string | null;
  modelId: string | null;
  speaker: SpeakerAttribution | null;
  mode: "model" | "local_context_only" | null;
  citations: ChatTurnCitation[];
  createdAtMs: number;
}

export interface PersistedBotTurn extends PersistedSpaceTurn {
  harness: BotChatTurnRecord["harness"];
}

export function readRuntimeModelSettings(db: DatabaseSync): RuntimeModelSettings {
  const row = db
    .prepare(`SELECT value FROM daemon_meta WHERE key = ?`)
    .get(RUNTIME_MODEL_SETTINGS_META_KEY) as { value: string } | undefined;
  if (!row?.value) {
    return RuntimeModelSettingsSchema.parse({});
  }
  try {
    return RuntimeModelSettingsSchema.parse(JSON.parse(row.value));
  } catch {
    return RuntimeModelSettingsSchema.parse({});
  }
}

export function writeRuntimeModelSettings(
  db: DatabaseSync,
  raw: RuntimeModelSettings,
): RuntimeModelSettings {
  const parsed = RuntimeModelSettingsSchema.parse(raw);
  db.prepare(`INSERT OR REPLACE INTO daemon_meta(key, value) VALUES (?, ?)`).run(
    RUNTIME_MODEL_SETTINGS_META_KEY,
    JSON.stringify(parsed),
  );
  return parsed;
}

export interface SkippedPersistedGateway {
  id: string;
  providerId: string;
  code: string;
  reason: string;
}

export interface SpaceHistoryFilterOptions {
  excludedBotIds?: ReadonlySet<string>;
  excludedCompartmentIds?: ReadonlySet<string>;
}

/** Collects all built-in provider IDs (lowercased) that custom gateways must never collide with or hijack. */
export function collectBuiltinProviderIds(modelPort: ModelPort): Set<string> {
  return new Set<string>([
    DEFAULT_OPENAI_COMPATIBLE_PROVIDER.toLowerCase(),
    ...DEFAULT_PROVIDER_PROBE_DESCRIPTORS.map((d) => d.provider.toLowerCase()),
    ...modelPort.listBuiltinProviders().map((p) => p.toLowerCase()),
  ]);
}

function validatePersistedGateways(
  gateways: readonly ModelGatewayConfig[],
  modelPort: ModelPort,
  opts?: { daemonHost?: string; daemonPort?: number },
): { effectiveGateways: ModelGatewayConfig[]; skippedGateways: SkippedPersistedGateway[] } {
  const builtinProviders = collectBuiltinProviderIds(modelPort);
  const effectiveGateways: ModelGatewayConfig[] = [];
  const skippedGateways: SkippedPersistedGateway[] = [];
  for (const gw of gateways) {
    const lower = gw.providerId.toLowerCase();
    if (builtinProviders.has(lower)) {
      skippedGateways.push({
        id: gw.id,
        providerId: gw.providerId,
        code: "BuiltinProviderCollision",
        reason: `Skipped persisted gateway '${gw.id}': providerId '${gw.providerId}' collides with a built-in provider`,
      });
      continue;
    }
    if (!gw.enabled) {
      effectiveGateways.push(gw);
      continue;
    }
    try {
      const normalizedUrl = validateGatewayBaseUrl(gw.baseUrl, {
        daemonHost: opts?.daemonHost,
        daemonPort: opts?.daemonPort,
      });
      effectiveGateways.push({ ...gw, baseUrl: normalizedUrl });
    } catch (err) {
      skippedGateways.push({
        id: gw.id,
        providerId: gw.providerId,
        code: err instanceof GatewayUrlBlockedError ? err.code : "invalid_gateway_url",
        reason: err instanceof Error ? err.message : "Blocked persisted gateway baseUrl",
      });
      effectiveGateways.push({ ...gw, enabled: false });
    }
  }
  return { effectiveGateways, skippedGateways };
}

export function readEffectiveRuntimeModelSettings(
  db: DatabaseSync,
  modelPort: ModelPort,
  opts?: { daemonHost?: string; daemonPort?: number },
): RuntimeModelSettings {
  const persisted = readRuntimeModelSettings(db);
  if (persisted.customGateways.length === 0) return persisted;
  const { effectiveGateways } = validatePersistedGateways(persisted.customGateways, modelPort, opts);
  return { ...persisted, customGateways: effectiveGateways };
}

export function hydrateRuntimeModelSettings(
  db: DatabaseSync,
  modelPort: ModelPort,
  cliDefaultModel?: DaemonDefaultModelConfig,
  opts?: { daemonHost?: string; daemonPort?: number },
): {
  settings: RuntimeModelSettings;
  activeDefaultModel?: DaemonDefaultModelConfig;
  skippedGateways: SkippedPersistedGateway[];
} {
  const persisted = readRuntimeModelSettings(db);
  const { effectiveGateways, skippedGateways } = validatePersistedGateways(persisted.customGateways, modelPort, opts);
  modelPort.syncOpenAiCompatibleGateways(effectiveGateways);
  const settings: RuntimeModelSettings = { ...persisted, customGateways: effectiveGateways };
  const activeDefaultModel: DaemonDefaultModelConfig | undefined =
    settings.defaultProvider && settings.defaultModelId
      ? { provider: settings.defaultProvider, modelId: settings.defaultModelId }
      : cliDefaultModel;
  return { settings, activeDefaultModel, skippedGateways };
}

function ensureTurnMetadataColumns(db: DatabaseSync, tableName: "chat_turns" | "bot_chat_turns"): void {
  const cols = new Set(
    (db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!cols.has("speaker_json")) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN speaker_json TEXT`);
  }
  if (!cols.has("mode")) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN mode TEXT`);
  }
  if (!cols.has("citations_json")) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN citations_json TEXT`);
  }
}

export function ensureChatHistorySchema(db: DatabaseSync): void {
  ensureTurnMetadataColumns(db, "chat_turns");
  ensureTurnMetadataColumns(db, "bot_chat_turns");
}

function buildPreview(prompt: string): string {
  const compact = prompt.replace(/\s+/g, " ").trim();
  if (compact.length <= 140) return compact;
  return `${compact.slice(0, 137)}...`;
}

export function listSpaceConversationsInDb(
  db: DatabaseSync,
  spaceId: string,
  filter?: SpaceHistoryFilterOptions,
): ConversationSummary[] {
  const excluded = collectDaemonExcludedState(db, filter);
  const excludedBotArr = [...excluded.botIds];
  const botClause =
    excludedBotArr.length > 0
      ? ` AND (speaker_json IS NULL OR COALESCE(json_extract(speaker_json, '$.botId'), '') NOT IN (${excludedBotArr.map(() => "?").join(", ")}))`
      : "";

  const groups = db
    .prepare(
      `SELECT conversation_id,
              COUNT(*) AS turn_count,
              MIN(created_at_ms) AS first_turn_at_ms,
              MAX(created_at_ms) AS last_turn_at_ms
       FROM chat_turns
       WHERE space_id = ?${botClause}
       GROUP BY conversation_id
       ORDER BY last_turn_at_ms DESC, conversation_id ASC`,
    )
    .all(spaceId, ...excludedBotArr) as Array<{
    conversation_id: string;
    turn_count: number;
    first_turn_at_ms: number;
    last_turn_at_ms: number;
  }>;

  const latestStmt = db.prepare(
    `SELECT user_prompt, speaker_json, mode
     FROM chat_turns
     WHERE space_id = ? AND conversation_id = ?${botClause}
     ORDER BY created_at_ms DESC, rowid DESC
     LIMIT 1`,
  );

  return groups.map((g) => {
    const latest = latestStmt.get(spaceId, g.conversation_id, ...excludedBotArr) as
      | { user_prompt: string; speaker_json?: string | null; mode?: string | null }
      | undefined;
    return {
      conversationId: g.conversation_id,
      turnCount: Number(g.turn_count),
      firstTurnAtMs: Number(g.first_turn_at_ms),
      lastTurnAtMs: Number(g.last_turn_at_ms),
      lastSpeaker: safeParseJson<SpeakerAttribution | null>(latest?.speaker_json, null),
      lastMode: latest?.mode ?? null,
      preview: buildPreview(latest?.user_prompt ?? ""),
    };
  });
}

export function listSpaceTurnsPaginatedInDb(
  db: DatabaseSync,
  spaceId: string,
  opts: {
    conversationId?: string;
    limit?: number;
    beforeMs?: number;
    excludedBotIds?: ReadonlySet<string>;
    excludedCompartmentIds?: ReadonlySet<string>;
  } = {},
): PersistedSpaceTurn[] {
  const limit = Math.min(200, Math.max(1, Math.floor(opts.limit ?? 50)));
  const excluded = collectDaemonExcludedState(db, opts);
  const where: string[] = [`space_id = ?`];
  const params: Array<string | number> = [spaceId];
  if (opts.conversationId) {
    where.push(`conversation_id = ?`);
    params.push(opts.conversationId);
  }
  if (opts.beforeMs !== undefined) {
    where.push(`created_at_ms < ?`);
    params.push(opts.beforeMs);
  }
  if (excluded.botIds.size > 0) {
    const excludedBotArr = [...excluded.botIds];
    where.push(
      `(speaker_json IS NULL OR COALESCE(json_extract(speaker_json, '$.botId'), '') NOT IN (${excludedBotArr.map(() => "?").join(", ")}))`,
    );
    params.push(...excludedBotArr);
  }
  const rows = db
    .prepare(
      `SELECT * FROM chat_turns
       WHERE ${where.join(" AND ")}
       ORDER BY created_at_ms DESC, rowid DESC
       LIMIT ?`,
    )
    .all(...params, limit) as unknown as ChatTurnRow[];
  rows.reverse();
  return rows.map((r) => {
    const mapped = mapChatTurnRow(r);
    return {
      id: mapped.id,
      conversationId: mapped.conversationId,
      turnWeight: mapped.turnWeight,
      userPrompt: mapped.userPrompt,
      assistantReply: mapped.assistantReply,
      provider: mapped.provider,
      modelId: mapped.modelId,
      speaker: mapped.speaker ?? null,
      mode: mapped.mode ?? null,
      citations: filterExcludedCitations(mapped.citations ?? [], excluded),
      createdAtMs: mapped.createdAtMs,
    };
  });
}

export function deleteSpaceConversationInDb(
  db: DatabaseSync,
  spaceId: string,
  conversationId: string,
): number {
  const res = db
    .prepare(`DELETE FROM chat_turns WHERE space_id = ? AND conversation_id = ?`)
    .run(spaceId, conversationId);
  return Number(res.changes);
}

export function listBotConversationsInDb(db: DatabaseSync, botId: string): ConversationSummary[] {
  const groups = db
    .prepare(
      `SELECT conversation_id,
              COUNT(*) AS turn_count,
              MIN(created_at_ms) AS first_turn_at_ms,
              MAX(created_at_ms) AS last_turn_at_ms
       FROM bot_chat_turns
       WHERE bot_id = ?
       GROUP BY conversation_id
       ORDER BY last_turn_at_ms DESC, conversation_id ASC`,
    )
    .all(botId) as Array<{
    conversation_id: string;
    turn_count: number;
    first_turn_at_ms: number;
    last_turn_at_ms: number;
  }>;

  const latestStmt = db.prepare(
    `SELECT user_prompt, speaker_json, mode
     FROM bot_chat_turns
     WHERE bot_id = ? AND conversation_id = ?
     ORDER BY created_at_ms DESC, rowid DESC
     LIMIT 1`,
  );

  return groups.map((g) => {
    const latest = latestStmt.get(botId, g.conversation_id) as
      | { user_prompt: string; speaker_json?: string | null; mode?: string | null }
      | undefined;
    return {
      conversationId: g.conversation_id,
      turnCount: Number(g.turn_count),
      firstTurnAtMs: Number(g.first_turn_at_ms),
      lastTurnAtMs: Number(g.last_turn_at_ms),
      lastSpeaker: safeParseJson<SpeakerAttribution | null>(latest?.speaker_json, null),
      lastMode: latest?.mode ?? null,
      preview: buildPreview(latest?.user_prompt ?? ""),
    };
  });
}

export function listBotTurnsPaginatedInDb(
  db: DatabaseSync,
  botId: string,
  opts: {
    conversationId?: string;
    limit?: number;
    beforeMs?: number;
    excludedBotIds?: Iterable<string>;
    excludedCompartmentIds?: Iterable<string>;
  } = {},
): PersistedBotTurn[] {
  const limit = Math.min(200, Math.max(1, Math.floor(opts.limit ?? 50)));
  const excluded = collectDaemonExcludedState(db, opts);
  const where: string[] = [`bot_id = ?`];
  const params: Array<string | number> = [botId];
  if (opts.conversationId) {
    where.push(`conversation_id = ?`);
    params.push(opts.conversationId);
  }
  if (opts.beforeMs !== undefined) {
    where.push(`created_at_ms < ?`);
    params.push(opts.beforeMs);
  }
  const rows = db
    .prepare(
      `SELECT * FROM bot_chat_turns
       WHERE ${where.join(" AND ")}
       ORDER BY created_at_ms DESC, rowid DESC
       LIMIT ?`,
    )
    .all(...params, limit) as unknown as Array<{
    id: string;
    conversation_id: string;
    turn_weight: "lightweight" | "heavyweight";
    user_prompt: string;
    assistant_reply: string;
    provider: string | null;
    model_id: string | null;
    harness: BotChatTurnRecord["harness"];
    speaker_json?: string | null;
    mode?: string | null;
    citations_json?: string | null;
    created_at_ms: number;
  }>;
  rows.reverse();
  return rows.map((r) => ({
    id: r.id,
    conversationId: r.conversation_id,
    turnWeight: r.turn_weight,
    userPrompt: r.user_prompt,
    assistantReply: r.assistant_reply,
    provider: r.provider,
    modelId: r.model_id,
    harness: r.harness,
    speaker: safeParseJson<SpeakerAttribution | null>(r.speaker_json, null),
    mode: r.mode === "model" || r.mode === "local_context_only" ? r.mode : null,
    citations: filterExcludedCitations(safeParseJson<ChatTurnCitation[]>(r.citations_json, []), excluded),
    createdAtMs: r.created_at_ms,
  }));
}

export function deleteBotConversationInDb(
  db: DatabaseSync,
  botId: string,
  conversationId: string,
): number {
  const res = db
    .prepare(`DELETE FROM bot_chat_turns WHERE bot_id = ? AND conversation_id = ?`)
    .run(botId, conversationId);
  return Number(res.changes);
}
