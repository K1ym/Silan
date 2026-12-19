import type { DatabaseSync } from "node:sqlite";
import type {
  Commitment,
  DaemonEvent,
  DaemonEventType,
  Deliberation,
  FlipCondition,
  Mandate,
  RejectedOption,
  Space,
  SpeakerAttribution,
  SpendBudgetConfig,
  SpendRecord,
} from "../../../packages/contracts/src/index.ts";
import {
  CommitmentSchema,
  DaemonEventSchema,
  DeliberationSchema,
  MandateSchema,
  SpaceSchema,
  SpendBudgetConfigSchema,
  SpendRecordSchema,
} from "../../../packages/contracts/src/index.ts";

export interface SpaceRow {
  id: string;
  name: string;
  description: string | null;
  status: Space["status"];
  compartment_id: string;
  mounted_folders_json: string;
  is_code_space: number;
  tags_json: string;
  lifecycle_state?: Space["lifecycleState"];
  archived_at_ms?: number | null;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface MandateRow {
  id: string;
  space_id: string;
  title: string;
  statement: string;
  constraints_json: string;
  status: Mandate["status"];
  authority_epoch: number;
  deliberation_id: string | null;
  flipped_reason: string | null;
  flipped_at_ms: number | null;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface DeliberationRow {
  id: string;
  space_id: string;
  mandate_id: string | null;
  question: string;
  chosen_option: string;
  rationale: string;
  rejected_options_json: string;
  assumptions_json: string;
  flip_conditions_json: string;
  evidence_quotes_json: string;
  status: Deliberation["status"];
  authority_epoch: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface SpendRow {
  id: string;
  space_id: string | null;
  task_id: string | null;
  provider: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number;
  cached_ratio: number;
  turn_weight: SpendRecord["turnWeight"];
  recorded_at_ms: number;
}

export interface EventRow {
  cursor: number;
  type: DaemonEventType;
  space_id: string | null;
  entity_id: string | null;
  authority_epoch: number;
  timestamp_ms: number;
  payload_json: string;
}

export interface CommitmentRow {
  id: string;
  space_id: string;
  direction: Commitment["direction"];
  posture: Commitment["posture"];
  status: Commitment["status"];
  title: string;
  counterparty: string | null;
  description: string | null;
  due_at_ms: number | null;
  source_ref: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface ChatTurnCitation {
  id: string;
  title: string;
  scope: string;
  evidenceQuote: string;
  compartmentId?: string;
  botId?: string | null;
}

export interface ChatTurnRow {
  id: string;
  space_id: string;
  compartment_id: string;
  conversation_id: string;
  turn_weight: "lightweight" | "heavyweight";
  user_prompt: string;
  assistant_reply: string;
  provider: string | null;
  model_id: string | null;
  speaker_json?: string | null;
  mode?: string | null;
  citations_json?: string | null;
  created_at_ms: number;
}

export interface ChatTurnRecord {
  id: string;
  spaceId: string;
  compartmentId: string;
  conversationId: string;
  turnWeight: "lightweight" | "heavyweight";
  userPrompt: string;
  assistantReply: string;
  provider: string | null;
  modelId: string | null;
  speaker?: SpeakerAttribution | null;
  mode?: "model" | "local_context_only" | null;
  citations?: ChatTurnCitation[];
  createdAtMs: number;
}

export function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function toUtcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function mapSpaceRow(r: SpaceRow): Space {
  return SpaceSchema.parse({
    id: r.id,
    name: r.name,
    description: r.description ?? undefined,
    status: r.status,
    compartmentId: r.compartment_id,
    mountedFolders: JSON.parse(r.mounted_folders_json) as string[],
    isCodeSpace: r.is_code_space === 1,
    tags: JSON.parse(r.tags_json) as string[],
    lifecycleState: r.lifecycle_state ?? "active",
    archivedAtMs: r.archived_at_ms ?? null,
    createdAtMs: r.created_at_ms,
    updatedAtMs: r.updated_at_ms,
  });
}

export function mapMandateRow(r: MandateRow): Mandate {
  return MandateSchema.parse({
    id: r.id,
    spaceId: r.space_id,
    title: r.title,
    statement: r.statement,
    constraints: JSON.parse(r.constraints_json) as string[],
    status: r.status,
    authorityEpoch: r.authority_epoch,
    deliberationId: r.deliberation_id ?? undefined,
    flippedReason: r.flipped_reason ?? undefined,
    flippedAtMs: r.flipped_at_ms ?? undefined,
    createdAtMs: r.created_at_ms,
    updatedAtMs: r.updated_at_ms,
  });
}

export function mapDeliberationRow(r: DeliberationRow): Deliberation {
  return DeliberationSchema.parse({
    id: r.id,
    spaceId: r.space_id,
    mandateId: r.mandate_id ?? undefined,
    question: r.question,
    chosenOption: r.chosen_option,
    rationale: r.rationale,
    rejectedOptions: JSON.parse(r.rejected_options_json) as RejectedOption[],
    assumptions: JSON.parse(r.assumptions_json) as string[],
    flipConditions: JSON.parse(r.flip_conditions_json) as FlipCondition[],
    evidenceQuotes: JSON.parse(r.evidence_quotes_json) as string[],
    status: r.status,
    authorityEpoch: r.authority_epoch,
    createdAtMs: r.created_at_ms,
    updatedAtMs: r.updated_at_ms,
  });
}

export function mapSpendRow(r: SpendRow): SpendRecord {
  return SpendRecordSchema.parse({
    id: r.id,
    spaceId: r.space_id,
    taskId: r.task_id ?? undefined,
    provider: r.provider,
    model: r.model,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    cacheReadTokens: r.cache_read_tokens,
    cacheWriteTokens: r.cache_write_tokens,
    costUsd: r.cost_usd,
    cachedRatio: r.cached_ratio,
    turnWeight: r.turn_weight,
    recordedAtMs: r.recorded_at_ms,
  });
}

export function mapEventRow(r: EventRow): DaemonEvent {
  return DaemonEventSchema.parse({
    cursor: r.cursor,
    type: r.type,
    spaceId: r.space_id,
    entityId: r.entity_id ?? undefined,
    authorityEpoch: r.authority_epoch,
    timestampMs: r.timestamp_ms,
    payload: JSON.parse(r.payload_json) as Record<string, unknown>,
  });
}

export function mapCommitmentRow(r: CommitmentRow): Commitment {
  return CommitmentSchema.parse({
    id: r.id,
    spaceId: r.space_id,
    direction: r.direction,
    posture: r.posture,
    status: r.status,
    title: r.title,
    counterparty: r.counterparty ?? undefined,
    description: r.description ?? undefined,
    dueAtMs: r.due_at_ms ?? undefined,
    sourceRef: r.source_ref ?? undefined,
    createdAtMs: r.created_at_ms,
    updatedAtMs: r.updated_at_ms,
  });
}

export function mapChatTurnRow(r: ChatTurnRow): ChatTurnRecord {
  return {
    id: r.id,
    spaceId: r.space_id,
    compartmentId: r.compartment_id,
    conversationId: r.conversation_id,
    turnWeight: r.turn_weight,
    userPrompt: r.user_prompt,
    assistantReply: r.assistant_reply,
    provider: r.provider,
    modelId: r.model_id,
    speaker: safeParseJson<SpeakerAttribution | null>(r.speaker_json, null),
    mode: r.mode === "model" || r.mode === "local_context_only" ? r.mode : null,
    citations: safeParseJson<ChatTurnCitation[]>(r.citations_json, []),
    createdAtMs: r.created_at_ms,
  };
}

export function initDaemonSchema(db: DatabaseSync, initialBudget?: Partial<SpendBudgetConfig>): void {
  const budget = SpendBudgetConfigSchema.parse({
    dailyLimitUsd: initialBudget?.dailyLimitUsd ?? 25,
    perTaskLimitUsd: initialBudget?.perTaskLimitUsd ?? 5,
  });

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA secure_delete = ON;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS daemon_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS spaces (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      status TEXT NOT NULL,
      compartment_id TEXT NOT NULL UNIQUE,
      mounted_folders_json TEXT NOT NULL,
      is_code_space INTEGER NOT NULL DEFAULT 0,
      tags_json TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL DEFAULT 'active',
      archived_at_ms INTEGER,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mandates (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      statement TEXT NOT NULL,
      constraints_json TEXT NOT NULL,
      status TEXT NOT NULL,
      authority_epoch INTEGER NOT NULL,
      deliberation_id TEXT,
      flipped_reason TEXT,
      flipped_at_ms INTEGER,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deliberations (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      mandate_id TEXT,
      question TEXT NOT NULL,
      chosen_option TEXT NOT NULL,
      rationale TEXT NOT NULL,
      rejected_options_json TEXT NOT NULL,
      assumptions_json TEXT NOT NULL,
      flip_conditions_json TEXT NOT NULL,
      evidence_quotes_json TEXT NOT NULL,
      status TEXT NOT NULL,
      authority_epoch INTEGER NOT NULL,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS spend_records (
      id TEXT PRIMARY KEY,
      space_id TEXT,
      task_id TEXT,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      cache_read_tokens INTEGER NOT NULL,
      cache_write_tokens INTEGER NOT NULL,
      cost_usd REAL NOT NULL,
      cached_ratio REAL NOT NULL,
      turn_weight TEXT NOT NULL,
      utc_day TEXT NOT NULL,
      recorded_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daemon_events (
      cursor INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      space_id TEXT,
      entity_id TEXT,
      authority_epoch INTEGER NOT NULL,
      timestamp_ms INTEGER NOT NULL,
      payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS compartment_records (
      compartment_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      PRIMARY KEY (compartment_id, record_id)
    );

    CREATE TABLE IF NOT EXISTS commitments (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      direction TEXT NOT NULL,
      posture TEXT NOT NULL,
      status TEXT NOT NULL,
      title TEXT NOT NULL,
      counterparty TEXT,
      description TEXT,
      due_at_ms INTEGER,
      source_ref TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chat_turns (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      turn_weight TEXT NOT NULL,
      user_prompt TEXT NOT NULL,
      assistant_reply TEXT NOT NULL,
      provider TEXT,
      model_id TEXT,
      speaker_json TEXT,
      mode TEXT,
      citations_json TEXT,
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_chat_turns_compartment ON chat_turns(compartment_id);
    CREATE INDEX IF NOT EXISTS idx_chat_turns_conversation ON chat_turns(space_id, conversation_id, created_at_ms);

    CREATE TABLE IF NOT EXISTS pending_shred_compartments (
      compartment_id TEXT PRIMARY KEY,
      space_id TEXT,
      pending_record_ids_json TEXT NOT NULL,
      requested_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
  `);

  db.prepare(`INSERT OR IGNORE INTO daemon_meta(key, value) VALUES ('daily_limit_usd', ?)`).run(
    String(budget.dailyLimitUsd),
  );
  db.prepare(`INSERT OR IGNORE INTO daemon_meta(key, value) VALUES ('per_task_limit_usd', ?)`).run(
    String(budget.perTaskLimitUsd),
  );
}
