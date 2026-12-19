/**
 * Browser-pure Ring-2 contract types matching `packages/contracts/src/`
 * and `apps/daemon` (`v0.4.0-web-live-backend`) HTTP / WS envelopes.
 */

import type {
  CustomGatewayProbeSummary,
  DaemonModelTurnResult,
  TurnMemoryCitation,
} from "./silanWebLiveTypes.ts";

export type * from "./silanWebLiveTypes.ts";

export type DaemonConnectionStatus = "preview" | "connected" | "degraded" | "offline";

export type LifecycleState = "active" | "archived";
export type BotHarness = "model" | "codex" | "claude" | "pi" | "antigravity" | "browser";
export type BotAllowedRight = "ReadPlain" | "ReadTelemetry" | "Propose" | "Commit" | "Export";
export type MemoryScope = "global" | "space" | "conversation" | "bot" | "botInSpace";
export type MemoryCallerMode = "silan_brain" | "bot";
export type DaemonNoteBlockKind =
  | "heading"
  | "paragraph"
  | "list"
  | "code"
  | "quote"
  | "table"
  | "divider";

export type DaemonHealth = {
  ok: boolean;
  status?: string;
  version: string;
  chainValid?: boolean;
  authorityEpoch?: number;
};

export type DaemonEventFrame = {
  cursor: number;
  type: string;
  spaceId: string | null;
  entityId?: string;
  authorityEpoch: number;
  timestampMs: number;
  payload: Record<string, unknown>;
};

export type DaemonWsEnvelope =
  | { type: "event"; event: DaemonEventFrame }
  | { type: "synced"; cursor: number };

export type EffectStateContract =
  | "Proposed"
  | "Prepared"
  | "Authorized"
  | "Dispatched"
  | "Confirmed"
  | "OutcomeUnknown"
  | "Reconciled";

export type BotCapPreset = {
  allowedRights: BotAllowedRight[];
  allowFileWrite: boolean;
  allowBrowser: boolean;
  allowExternalEgress: boolean;
  maxSpendUsdPerTurn: number;
};

export type BotDisclosurePolicy = {
  shareWithBrain: boolean;
  shareOwnPrivateInSpaces: boolean;
  allowCrossSpaceRecall: boolean;
  maxDisclosureBits: number;
};

export type DaemonSpace = {
  id: string;
  name: string;
  description?: string;
  status: "active" | "paused" | "completed" | "dropped";
  compartmentId: string;
  mountedFolders: string[];
  isCodeSpace: boolean;
  tags: string[];
  lifecycleState: LifecycleState;
  archivedAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
};

export type DaemonBot = {
  id: string;
  name: string;
  handle: string;
  description?: string;
  discipline?: string;
  personaPrompt: string;
  lifecycleState: LifecycleState;
  archivedAtMs: number | null;
  compartmentId: string;
  defaultProvider?: string;
  defaultModel?: string;
  defaultHarness: BotHarness;
  toolWhitelist: string[];
  capPreset: BotCapPreset;
  disclosurePolicy: BotDisclosurePolicy;
  tags: string[];
  createdAtMs: number;
  updatedAtMs: number;
};

export type DaemonSpaceBot = {
  spaceId: string;
  botId: string;
  roleLabel?: string;
  status: "active" | "muted";
  providerOverride?: string;
  modelOverride?: string;
  harnessOverride?: BotHarness;
  capCeiling: BotCapPreset;
  disclosureOverride?: Partial<BotDisclosurePolicy>;
  autoAttached: boolean;
  mountedAtMs: number;
  updatedAtMs: number;
  bot?: DaemonBot | null;
};

export type DaemonWorkstream = {
  id: string;
  spaceId: string;
  compartmentId: string;
  conversationId: string;
  botId: string | null;
  label: string;
  executorHint?: string;
  watchGlobs: string[];
  contractGlobs: string[];
  generation: number;
  ackCursor: number;
  lifecycleState: LifecycleState;
  createdAtMs: number;
  updatedAtMs: number;
};

export type SpeakerAttribution = {
  kind: "silan" | "bot";
  botId?: string;
  botName?: string;
  botHandle?: string;
  provider?: string;
  model?: string;
  harness: BotHarness;
};

export type DaemonMemoryEntry = {
  id: string;
  lineageId?: string;
  revision?: number;
  compartmentId: string;
  scope: MemoryScope;
  spaceId?: string | null;
  conversationId?: string | null;
  botId?: string | null;
  layer: "L0" | "L1" | "L2";
  title: string;
  content: string;
  provenance: string;
  evidenceQuote: string;
  sourceRef?: string | null;
  confidence: number;
  pinned: boolean;
  decayScore: number;
  lifecycleState: LifecycleState;
  archivedAtMs: number | null;
  tags: string[];
  recordedAtMs: number;
};

export type DaemonMemoryConflict = {
  id: string;
  compartmentId: string;
  spaceId: string | null;
  entryAId: string;
  entryBId: string;
  topicKey: string;
  reason: string;
  status: "pending" | "resolved" | "dismissed";
  createdAtMs: number;
  resolvedAtMs?: number | null;
};

export type DaemonNoteBlock = {
  id: string;
  kind: DaemonNoteBlockKind;
  headingLevel?: number | null;
  content: string;
  author: "user" | "silan" | "persona";
  actorId?: string;
};

export type DaemonNote = {
  id: string;
  spaceId: string;
  compartmentId: string;
  title: string;
  revision: number;
  blocks: DaemonNoteBlock[];
  tags: string[];
  createdAtMs: number;
  updatedAtMs: number;
};

export type DaemonDeliberation = {
  id: string;
  spaceId: string;
  question: string;
  chosenOption: string;
  rationale: string;
  rejectedOptions: { option: string; reason: string }[];
  flipConditions: { id: string; condition: string; triggered?: boolean }[];
  status: "active" | "flipped" | "superseded" | "archived";
  authorityEpoch: number;
  createdAtMs: number;
  updatedAtMs: number;
};

export type DaemonCommitmentStatus =
  | "proposed"
  | "acknowledged"
  | "accepted"
  | "in_progress"
  | "fulfilled"
  | "released"
  | "disputed"
  | "cancelled";

export type DaemonCommitment = {
  id: string;
  spaceId: string;
  direction: "owed_by_me" | "owed_to_me";
  posture: "drive" | "watch" | "prep_to_last_inch" | "witness_only";
  status: DaemonCommitmentStatus;
  title: string;
  counterparty?: string;
  description?: string;
  dueAtMs?: number;
  updatedAtMs: number;
};

export type DaemonSecretMetadata = {
  id: string;
  name: string;
  kind: string;
  spaceId: string | null;
  version: number;
  revoked: boolean;
  updatedAtMs: number;
};

export type RuntimeTurnResponse = {
  turnId: string;
  spaceId: string;
  conversationId: string;
  turnWeight: string;
  mode: "model" | "local_context_only";
  speaker: SpeakerAttribution;
  autoAttachedBot: boolean;
  matchedMention: string | null;
  memoryCitations: TurnMemoryCitation[];
  l1Count: number;
  replyText: string;
  assemblyLatencyMs?: number;
  modelResult?: DaemonModelTurnResult | null;
};

export type BotDirectTurnResponse = {
  turnId: string;
  botId: string;
  conversationId: string;
  turnWeight: string;
  mode: "model" | "local_context_only";
  speaker: SpeakerAttribution;
  mountedToolNames: string[];
  memoryCitations: TurnMemoryCitation[];
  l1Count: number;
  replyText: string;
  modelResult?: DaemonModelTurnResult | null;
};

export type DaemonDirEntry = {
  name: string;
  path: string;
  kind: "file" | "directory" | "other";
  sizeBytes: number | null;
};

export type QuickSummonResponse = {
  mode: "rewrite" | "ask" | "clip_to_space";
  status: "model" | "local_context_only" | "saved_locally" | "degraded";
  replyText?: string;
  citations?: { id: string; title: string; excerpt: string }[];
  note?: DaemonNote;
};

export type ProviderProbeEntry = {
  provider: string;
  configured: boolean;
  source?: string;
  envVarsPresent?: string[];
  vaultSecretNames?: string[];
};

export type ProviderProbeOverview = {
  probedAtMs?: number;
  anyConfigured?: boolean;
  configuredProviders?: string[];
  providers?: ProviderProbeEntry[];
  activeDefaultModel?: { provider: string; modelId: string } | null;
  customGateways?: CustomGatewayProbeSummary[];
};

export type DaemonSearchHit = {
  entityKind: "note" | "memory" | "commitment" | "deliberation";
  entityId: string;
  spaceId: string | null;
  isGlobalScope?: boolean;
  compartmentId?: string;
  title: string;
  snippet: string;
  score: number;
  updatedAtMs?: number;
  crossSpace?: boolean;
  redacted?: boolean;
  metadata?: Record<string, unknown>;
};

export type BulkLifecycleResult = {
  compartmentId: string;
  affectedCount: number;
  lifecycleState: LifecycleState;
  updatedAtMs: number;
};

export type ShredCompartmentResponse = {
  compartmentId: string;
  kekDestroyed: boolean;
  pendingShredRecorded: boolean;
  pendingHoldRecordIds: string[];
  shreddedRecordCount?: number;
  purgedMemoryEntries?: number;
};

export type SpendSummaryResponse = {
  utcDay?: string;
  dailySpentUsd: number;
  remainingDailyUsd?: number;
  totalSpentUsd: number;
  budget: { dailyLimitUsd: number; perTaskLimitUsd: number };
};

export type PrivacyAuditResponse = {
  auditedAtMs: number;
  ring0ChainValid: boolean;
  authorityEpoch: number;
  imeAuthorityEpoch: number;
  imeDevices: {
    deviceId: string;
    deviceLabel?: string;
    allowedSpaceIds: string[];
    revoked: boolean;
    createdAtMs: number;
  }[];
  memoryAccessLog: {
    id: string;
    actorId: string;
    operation: string;
    layer: string;
    callerSpaceId: string | null;
    targetSpaceId: string | null;
    crossSpace: boolean;
    allowed: boolean;
    resultCount: number;
    timestampMs: number;
  }[];
  spend: SpendSummaryResponse;
  compartments: {
    spaceId: string;
    spaceName: string;
    spaceStatus: string;
    lifecycleState: LifecycleState;
    compartmentId: string;
    activeLegalHolds: number;
    pendingShred: boolean;
  }[];
  botCompartments: {
    botId: string;
    botName: string;
    handle: string;
    lifecycleState: LifecycleState;
    compartmentId: string;
    activeLegalHolds: number;
    pendingShred: boolean;
  }[];
};

export type FlipConditionInput = {
  id: string;
  condition: string;
  evidencePattern?: string;
  triggered?: false;
};

export type CreateDeliberationPayload = {
  id?: string;
  spaceId: string;
  mandateId?: string;
  question: string;
  chosenOption: string;
  rationale: string;
  rejectedOptions?: { option: string; reason: string }[];
  assumptions?: string[];
  flipConditions: FlipConditionInput[];
  evidenceQuotes?: string[];
};

export type UpsertMemoryPayload = {
  spaceId?: string | null;
  botId?: string | null;
  scope?: MemoryScope;
  layer?: "L0" | "L1" | "L2";
  title: string;
  content: string;
  evidenceQuote: string;
  provenance?: "stated" | "verified" | "inferred";
  pinned?: boolean;
  tags?: string[];
};

export type ImePairingGrantResponse = {
  grantId: string;
  pairUrl: string;
  scopes: ("ime:assist" | "ime:memory:write" | "ime:voice:transcribe")[];
  allowedSpaceIds: string[];
  deviceLabel?: string;
  expiresAtMs: number;
  createdAtMs: number;
};
