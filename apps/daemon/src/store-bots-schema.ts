import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  BotCapPresetSchema,
  BotDisclosurePolicySchema,
  BotHandleSchema,
  BotSchema,
  CreateWorkstreamBindingInputSchema,
  PartialBotDisclosurePolicySchema,
  SpaceBotSchema,
  WorkstreamBindingSchema,
  type Bot,
  type CreateWorkstreamBindingInput,
  type SpaceBot,
  type SpeakerAttribution,
  type WorkstreamBinding,
} from "../../../packages/contracts/src/index.ts";
import { CompartmentShreddedError } from "../../../packages/memory/src/index.ts";
import {
  collectDaemonExcludedState,
  filterExcludedCitations,
  isDaemonCompartmentShreddedInDb,
  type StoreTxHelpers,
} from "./store-ext.ts";
import { safeParseJson, type ChatTurnCitation } from "./store-mappers.ts";

export interface BotRow {
  id: string;
  name: string;
  handle: string;
  handle_lower: string;
  description: string | null;
  discipline: string | null;
  persona_prompt: string;
  lifecycle_state: Bot["lifecycleState"];
  archived_at_ms: number | null;
  compartment_id: string;
  default_provider: string | null;
  default_model: string | null;
  default_harness: Bot["defaultHarness"];
  tool_whitelist_json: string;
  cap_preset_json: string;
  disclosure_policy_json: string;
  tags_json: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface SpaceBotRow {
  space_id: string;
  bot_id: string;
  role_label: string | null;
  status: SpaceBot["status"];
  provider_override: string | null;
  model_override: string | null;
  harness_override: SpaceBot["harnessOverride"] | null;
  cap_ceiling_json: string;
  disclosure_override_json: string | null;
  auto_attached: number;
  mounted_at_ms: number;
  updated_at_ms: number;
}

export interface WorkstreamBindingRow {
  id: string;
  space_id: string;
  compartment_id: string;
  conversation_id: string;
  bot_id: string | null;
  label: string;
  executor_hint: string | null;
  watch_globs_json: string;
  contract_globs_json: string;
  generation: number;
  ack_cursor: number;
  lifecycle_state: WorkstreamBinding["lifecycleState"];
  created_at_ms: number;
  updated_at_ms: number;
}

export interface BotChatTurnRecord {
  id: string;
  botId: string;
  compartmentId: string;
  conversationId: string;
  turnWeight: "lightweight" | "heavyweight";
  userPrompt: string;
  assistantReply: string;
  provider: string | null;
  modelId: string | null;
  harness: Bot["defaultHarness"];
  speaker?: SpeakerAttribution | null;
  mode?: "model" | "local_context_only" | null;
  citations?: ChatTurnCitation[];
  createdAtMs: number;
}

export function deriveBotHandle(name: string, explicit?: string): string {
  if (explicit) return BotHandleSchema.parse(explicit);
  const compact = name
    .trim()
    .replace(/[\u0000-\u001f\u007f]+/g, "")
    .replace(/[\s@]+/g, "-")
    .slice(0, 64);
  return BotHandleSchema.parse(compact || `bot-${crypto.randomUUID().slice(0, 8)}`);
}

export function mapBotRow(r: BotRow): Bot {
  return BotSchema.parse({
    id: r.id,
    name: r.name,
    handle: r.handle,
    description: r.description ?? undefined,
    discipline: r.discipline ?? undefined,
    personaPrompt: r.persona_prompt,
    lifecycleState: r.lifecycle_state ?? "active",
    archivedAtMs: r.archived_at_ms ?? null,
    compartmentId: r.compartment_id,
    defaultProvider: r.default_provider ?? undefined,
    defaultModel: r.default_model ?? undefined,
    defaultHarness: r.default_harness ?? "model",
    toolWhitelist: JSON.parse(r.tool_whitelist_json) as string[],
    capPreset: BotCapPresetSchema.parse(JSON.parse(r.cap_preset_json)),
    disclosurePolicy: BotDisclosurePolicySchema.parse(JSON.parse(r.disclosure_policy_json)),
    tags: JSON.parse(r.tags_json) as string[],
    createdAtMs: r.created_at_ms,
    updatedAtMs: r.updated_at_ms,
  });
}

export function mapSpaceBotRow(r: SpaceBotRow): SpaceBot {
  return SpaceBotSchema.parse({
    spaceId: r.space_id,
    botId: r.bot_id,
    roleLabel: r.role_label ?? undefined,
    status: r.status,
    providerOverride: r.provider_override ?? undefined,
    modelOverride: r.model_override ?? undefined,
    harnessOverride: r.harness_override ?? undefined,
    capCeiling: BotCapPresetSchema.parse(JSON.parse(r.cap_ceiling_json)),
    disclosureOverride: r.disclosure_override_json
      ? PartialBotDisclosurePolicySchema.parse(JSON.parse(r.disclosure_override_json))
      : undefined,
    autoAttached: r.auto_attached === 1,
    mountedAtMs: r.mounted_at_ms,
    updatedAtMs: r.updated_at_ms,
  });
}

export function mapWorkstreamRow(r: WorkstreamBindingRow): WorkstreamBinding {
  return WorkstreamBindingSchema.parse({
    id: r.id,
    spaceId: r.space_id,
    compartmentId: r.compartment_id,
    conversationId: r.conversation_id,
    botId: r.bot_id ?? null,
    label: r.label,
    executorHint: r.executor_hint ?? undefined,
    watchGlobs: JSON.parse(r.watch_globs_json) as string[],
    contractGlobs: JSON.parse(r.contract_globs_json) as string[],
    generation: r.generation,
    ackCursor: r.ack_cursor,
    lifecycleState: r.lifecycle_state ?? "active",
    createdAtMs: r.created_at_ms,
    updatedAtMs: r.updated_at_ms,
  });
}

export function initBotStoreSchema(db: DatabaseSync): void {
  const spaceCols = new Set(
    (db.prepare(`PRAGMA table_info(spaces)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!spaceCols.has("lifecycle_state")) {
    db.exec(`ALTER TABLE spaces ADD COLUMN lifecycle_state TEXT NOT NULL DEFAULT 'active'`);
  }
  if (!spaceCols.has("archived_at_ms")) {
    db.exec(`ALTER TABLE spaces ADD COLUMN archived_at_ms INTEGER`);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS bots (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      handle TEXT NOT NULL,
      handle_lower TEXT NOT NULL UNIQUE,
      description TEXT,
      discipline TEXT,
      persona_prompt TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL DEFAULT 'active',
      archived_at_ms INTEGER,
      compartment_id TEXT NOT NULL UNIQUE,
      default_provider TEXT,
      default_model TEXT,
      default_harness TEXT NOT NULL DEFAULT 'model',
      tool_whitelist_json TEXT NOT NULL DEFAULT '[]',
      cap_preset_json TEXT NOT NULL,
      disclosure_policy_json TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_bots_lifecycle ON bots(lifecycle_state, updated_at_ms DESC);

    CREATE TABLE IF NOT EXISTS space_bots (
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      role_label TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      provider_override TEXT,
      model_override TEXT,
      harness_override TEXT,
      cap_ceiling_json TEXT NOT NULL,
      disclosure_override_json TEXT,
      auto_attached INTEGER NOT NULL DEFAULT 0,
      mounted_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (space_id, bot_id)
    );

    CREATE INDEX IF NOT EXISTS idx_space_bots_bot ON space_bots(bot_id);

    CREATE TABLE IF NOT EXISTS workstream_bindings (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      compartment_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      bot_id TEXT REFERENCES bots(id) ON DELETE SET NULL,
      label TEXT NOT NULL,
      executor_hint TEXT,
      watch_globs_json TEXT NOT NULL DEFAULT '[]',
      contract_globs_json TEXT NOT NULL DEFAULT '[]',
      generation INTEGER NOT NULL DEFAULT 1,
      ack_cursor INTEGER NOT NULL DEFAULT 0,
      lifecycle_state TEXT NOT NULL DEFAULT 'active',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_workstreams_space ON workstream_bindings(space_id, lifecycle_state);
    CREATE INDEX IF NOT EXISTS idx_workstreams_compartment ON workstream_bindings(compartment_id);

    CREATE TABLE IF NOT EXISTS bot_chat_turns (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      compartment_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      turn_weight TEXT NOT NULL,
      user_prompt TEXT NOT NULL,
      assistant_reply TEXT NOT NULL,
      provider TEXT,
      model_id TEXT,
      harness TEXT NOT NULL DEFAULT 'model',
      speaker_json TEXT,
      mode TEXT,
      citations_json TEXT,
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_bot_chat_turns_conv ON bot_chat_turns(bot_id, conversation_id, created_at_ms);
    CREATE INDEX IF NOT EXISTS idx_bot_chat_turns_compartment ON bot_chat_turns(compartment_id);
  `);
}

export function createWorkstreamBindingInDb(
  h: StoreTxHelpers,
  spaceId: string,
  compartmentId: string,
  raw: CreateWorkstreamBindingInput,
  authorityEpoch: number,
): WorkstreamBinding {
  const input = CreateWorkstreamBindingInputSchema.parse(raw);
  const id = input.id ?? `ws_${crypto.randomUUID()}`;
  const conversationId = input.conversationId ?? `conv_${crypto.randomUUID()}`;
  const now = h.nowMs();
  return h.runInTx(() => {
    h.db
      .prepare(
        `INSERT INTO workstream_bindings(
           id, space_id, compartment_id, conversation_id, bot_id, label, executor_hint,
           watch_globs_json, contract_globs_json, generation, ack_cursor, lifecycle_state,
           created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 'active', ?, ?)`,
      )
      .run(
        id,
        spaceId,
        compartmentId,
        conversationId,
        input.botId ?? null,
        input.label,
        input.executorHint ?? null,
        JSON.stringify(input.watchGlobs),
        JSON.stringify(input.contractGlobs),
        now,
        now,
      );
    const binding = mapWorkstreamRow(
      h.db.prepare(`SELECT * FROM workstream_bindings WHERE id = ?`).get(id) as unknown as WorkstreamBindingRow,
    );
    const ev = h.insertEventInTx({
      type: "workstream.bound",
      spaceId,
      entityId: binding.id,
      authorityEpoch,
      payload: { conversationId: binding.conversationId, botId: binding.botId, label: binding.label },
    });
    return { result: binding, events: [ev] };
  });
}

export function listWorkstreamBindingsInDb(
  db: DatabaseSync,
  spaceId: string,
  opts?: { includeArchived?: boolean },
): WorkstreamBinding[] {
  const rows = (
    opts?.includeArchived
      ? db.prepare(`SELECT * FROM workstream_bindings WHERE space_id = ? ORDER BY created_at_ms ASC`).all(spaceId)
      : db
          .prepare(
            `SELECT * FROM workstream_bindings WHERE space_id = ? AND lifecycle_state = 'active' ORDER BY created_at_ms ASC`,
          )
          .all(spaceId)
  ) as unknown as WorkstreamBindingRow[];
  return rows.map(mapWorkstreamRow);
}

export function archiveWorkstreamBindingInDb(
  h: StoreTxHelpers,
  spaceId: string,
  bindingId: string,
  authorityEpoch: number,
): WorkstreamBinding | undefined {
  return h.runInTx(() => {
    const existing = h.db
      .prepare(`SELECT * FROM workstream_bindings WHERE id = ? AND space_id = ?`)
      .get(bindingId, spaceId) as WorkstreamBindingRow | undefined;
    if (!existing) return { result: undefined, events: [] };
    const now = h.nowMs();
    h.db
      .prepare(`UPDATE workstream_bindings SET lifecycle_state = 'archived', updated_at_ms = ? WHERE id = ?`)
      .run(now, bindingId);
    const updated = mapWorkstreamRow(
      h.db.prepare(`SELECT * FROM workstream_bindings WHERE id = ?`).get(bindingId) as unknown as WorkstreamBindingRow,
    );
    const ev = h.insertEventInTx({
      type: "workstream.archived",
      spaceId,
      entityId: updated.id,
      authorityEpoch,
      payload: { conversationId: updated.conversationId },
    });
    return { result: updated, events: [ev] };
  });
}

export function recordBotChatTurnInDb(
  db: DatabaseSync,
  input: Omit<BotChatTurnRecord, "createdAtMs"> & { createdAtMs: number },
): BotChatTurnRecord {
  if (isDaemonCompartmentShreddedInDb(db, input.compartmentId)) {
    throw new CompartmentShreddedError(input.compartmentId, "bot_chat_turn_write");
  }
  db.prepare(
    `INSERT INTO bot_chat_turns(
       id, bot_id, compartment_id, conversation_id, turn_weight,
       user_prompt, assistant_reply, provider, model_id, harness, speaker_json, mode, citations_json, created_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.botId,
    input.compartmentId,
    input.conversationId,
    input.turnWeight,
    input.userPrompt,
    input.assistantReply,
    input.provider,
    input.modelId,
    input.harness,
    input.speaker !== undefined && input.speaker !== null ? JSON.stringify(input.speaker) : null,
    input.mode ?? null,
    input.citations !== undefined ? JSON.stringify(input.citations) : null,
    input.createdAtMs,
  );
  return input;
}

export function listBotChatTurnsInDb(
  db: DatabaseSync,
  botId: string,
  conversationId: string,
  limit = 12,
): BotChatTurnRecord[] {
  const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
  const excluded = collectDaemonExcludedState(db);
  const rows = db
    .prepare(
      `SELECT * FROM bot_chat_turns
       WHERE bot_id = ? AND conversation_id = ?
       ORDER BY created_at_ms DESC, rowid DESC
       LIMIT ?`,
    )
    .all(botId, conversationId, safeLimit) as unknown as Array<{
    id: string;
    bot_id: string;
    compartment_id: string;
    conversation_id: string;
    turn_weight: "lightweight" | "heavyweight";
    user_prompt: string;
    assistant_reply: string;
    provider: string | null;
    model_id: string | null;
    harness: Bot["defaultHarness"];
    speaker_json?: string | null;
    mode?: string | null;
    citations_json?: string | null;
    created_at_ms: number;
  }>;
  return rows.reverse().map((r) => ({
    id: r.id,
    botId: r.bot_id,
    compartmentId: r.compartment_id,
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
