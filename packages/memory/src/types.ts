import type { DatabaseSync } from "node:sqlite";
import type {
  LifecycleState,
  MemoryCallerMode,
  MemoryEntry,
  MemoryLayer,
  MemoryScope,
  ProvenanceTierContract,
  WorldScopeContract,
} from "../../contracts/src/index.ts";
import type {
  ConsolidationBatchStatus,
  ConsolidationBatchSummary,
  ConsolidationBudget,
  ConsolidationStoppedReason,
  MemoryConflictCandidate,
  MemoryConflictCandidateStatus,
} from "../../contracts/src/v03-cognition.ts";

export type {
  ConsolidationBatchStatus,
  ConsolidationBatchSummary,
  ConsolidationBudget,
  ConsolidationStoppedReason,
  MemoryConflictCandidate,
  MemoryConflictCandidateStatus,
  MemoryEntry,
  MemoryLayer,
  MemoryScope,
  LifecycleState,
  MemoryCallerMode,
};

export const L0_MIN_TOKENS = 300;
export const L0_MAX_TOKENS = 1200;
export const L0_WINDOW_RATIO = 0.01;

export const L1_MIN_TOKENS = 400;
export const L1_MAX_TOKENS = 2400;
export const L1_WINDOW_RATIO = 0.015;

export class MemoryValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MemoryValidationError";
  }
}

export class CrossSpaceMemoryAccessError extends Error {
  readonly callerSpaceId: string | null;
  readonly targetSpaceId: string | null;
  readonly memoryId: string;

  constructor(params: {
    memoryId: string;
    callerSpaceId: string | null;
    targetSpaceId: string | null;
  }) {
    super(
      `CrossSpaceMemoryAccessDenied: space '${params.callerSpaceId ?? "<none>"}' cannot access memory '${params.memoryId}' in space '${params.targetSpaceId ?? "<unknown>"}' without allowCrossSpace: true`,
    );
    this.name = "CrossSpaceMemoryAccessError";
    this.memoryId = params.memoryId;
    this.callerSpaceId = params.callerSpaceId;
    this.targetSpaceId = params.targetSpaceId;
  }
}

export class CrossSpaceCheckpointError extends Error {
  readonly conversationId: string;

  constructor(conversationId: string) {
    super(`CrossSpaceCheckpointDenied: conversation checkpoint '${conversationId}' belongs to a different space`);
    this.name = "CrossSpaceCheckpointError";
    this.conversationId = conversationId;
  }
}

export class MemorySuppressedError extends Error {
  readonly suppressionId: string;
  readonly topicPattern: string;

  constructor(suppressionId: string, topicPattern: string) {
    super(`MemorySuppressed: matched suppression '${suppressionId}' (pattern='${topicPattern}')`);
    this.name = "MemorySuppressedError";
    this.suppressionId = suppressionId;
    this.topicPattern = topicPattern;
  }
}

export class MemoryArchivedError extends Error {
  readonly lineageId: string;
  readonly memoryId: string;

  constructor(lineageId: string, memoryId: string) {
    super(`MemoryArchived: wake memory lineage '${lineageId}' (head '${memoryId}') before writing a new revision`);
    this.name = "MemoryArchivedError";
    this.lineageId = lineageId;
    this.memoryId = memoryId;
  }
}

export class CompartmentShreddedError extends Error {
  readonly compartmentId: string;
  readonly operation: string;

  constructor(compartmentId: string, operation = "write") {
    super(`CompartmentShredded: compartment '${compartmentId}' was crypto-shredded; ${operation} rejected`);
    this.name = "CompartmentShreddedError";
    this.compartmentId = compartmentId;
    this.operation = operation;
  }
}

export class IncompletePurgeError extends Error {
  readonly busy: number;
  readonly logPages: number;
  readonly checkpointedPages: number;

  constructor(label: string, busy: number, logPages: number, checkpointedPages: number) {
    super(
      `IncompletePurgeError(${label}): WAL truncate checkpoint incomplete (busy=${busy}, log=${logPages}, checkpointed=${checkpointedPages}); retry once concurrent readers finish`,
    );
    this.name = "IncompletePurgeError";
    this.busy = busy;
    this.logPages = logPages;
    this.checkpointedPages = checkpointedPages;
  }
}

export interface MemoryProjectionStoreOptions {
  /** Path to SQLite database file (or ':memory:'). Mutually exclusive with `db`. */
  dbPath?: string;
  /** Existing DatabaseSync instance to share Ring-1.5 projection tables in. */
  db?: DatabaseSync;
  /** Deterministic clock hook for tests and reproducible timestamps. */
  nowMs?: () => number;
  /** Optional token estimator override for L0/L1 budgeting. */
  estimateTokens?: (text: string) => number;
  /** Optional same-transaction hooks invoked inside purgeCompartmentProjection before COMMIT. */
  onPurgeCompartmentInTx?: (compartmentId: string, db: DatabaseSync) => void;
}

export interface ProjectedMemoryEntry extends MemoryEntry {
  lineageId: string;
  revision: number;
  isHead: boolean;
  expiresAtMs: number | null;
  truthRecordId?: string;
  truthVerified: boolean;
}

export interface UpsertMemoryEntryInput {
  id?: string;
  lineageId?: string;
  compartmentId: string;
  scope: MemoryScope;
  spaceId?: string | null;
  conversationId?: string | null;
  botId?: string | null;
  layer: MemoryLayer;
  title: string;
  content: string;
  validFromMs?: number;
  validToMs?: number | null;
  expiresAtMs?: number | null;
  recordedAtMs?: number;
  supersededAtMs?: number | null;
  provenance: ProvenanceTierContract;
  worldScope?: WorldScopeContract;
  evidenceQuote: string;
  sourceRef?: string;
  confidence: number;
  pinned?: boolean;
  decayScore?: number;
  tags?: string[];
  truthRecordId?: string;
  /** Only set true by Daemon after server-minting a Ring-0 record via appendRecord. */
  truthVerified?: boolean;
}

export interface MemoryAccessContext {
  /** Real-name actor identity (e.g. 'human:lev', 'agent:work-beat'). Required for audit log. */
  actorId: string;
  /** Caller's active Space ID. */
  spaceId?: string | null;
  /** Caller's active Conversation ID. */
  conversationId?: string | null;
  /** Caller's active Bot ID (enables bot & botInSpace scopes for this bot). */
  botId?: string | null;
  /** Explicit opt-in required to read memories belonging to another Space. Logged as cross_space=1. */
  allowCrossSpace?: boolean;
  /** Optional restriction on target spaces when allowCrossSpace is true. */
  targetSpaceIds?: readonly string[];
  /** Optional point-in-time evaluation timestamp (defaults to store clock). */
  asOfMs?: number;
  /** Bitemporal event-time query timestamp V (defaults to asOfMs). */
  validAtMs?: number;
  /** Bitemporal transaction-time query timestamp T (when set, selects historical revisions active at T). */
  asOfRecordedMs?: number;
  /** Caller governance role: All-Knowing Silan Brain or disclosure-governed Bot. */
  callerMode?: MemoryCallerMode;
  /** Formalized forgetting: archived entries are excluded by default unless explicitly woken/queried. */
  includeArchived?: boolean;
  /** Enables All-Knowing Brain inspection across all non-excluded Bot compartments. */
  includeAllBots?: boolean;
  /** For Bot callers inside a Space: whether the Bot's own global private compartment is included. */
  shareOwnPrivateInSpaces?: boolean;
  /** Compartments explicitly excluded from this read (e.g., locked/pending-shred compartments or shareWithBrain=false bots). */
  excludedCompartmentIds?: readonly string[];
  /** Bots explicitly excluded from this read (e.g., shredded or Hold-gated ShredPending bots whose botInSpace rows live in Space compartments). */
  excludedBotIds?: readonly string[];
  /** Explicit Brain-issued cross-compartment disclosure grants by memory ID. */
  grantedMemoryIds?: readonly string[];
  /** Explicit Brain-issued cross-compartment disclosure grants by compartment ID. */
  grantedCompartmentIds?: readonly string[];
}

export type MemoryAccessOperation =
  | "assemble_l0"
  | "assemble_l1"
  | "open_memory"
  | "search_memory"
  | "read_evidence"
  | "list_memory";

export interface MemoryAccessLogEntry {
  id: number;
  tsMs: number;
  actorId: string;
  operation: MemoryAccessOperation;
  layer: MemoryLayer;
  callerSpaceId: string | null;
  callerConversationId: string | null;
  targetMemoryId: string | null;
  targetSpaceId: string | null;
  targetCompartmentId: string | null;
  crossSpace: boolean;
  allowed: boolean;
  resultCount: number;
}

export interface MemorySuppressionInput {
  id?: string;
  compartmentId: string;
  scope: MemoryScope;
  spaceId?: string | null;
  conversationId?: string | null;
  botId?: string | null;
  topicPattern: string;
  reason: string;
  createdBy: string;
  blockAllProvenance?: boolean;
}

export interface MemorySuppression {
  id: string;
  compartmentId: string;
  scope: MemoryScope;
  spaceId: string | null;
  conversationId: string | null;
  botId: string | null;
  topicPattern: string;
  reason: string;
  createdBy: string;
  blockAllProvenance: boolean;
  active: boolean;
  createdAtMs: number;
}

export interface SaveCheckpointInput {
  conversationId: string;
  spaceId?: string | null;
  summaryText: string;
  snapshot?: Record<string, unknown>;
  touchedCompartments?: readonly string[];
}

export interface ConversationCheckpoint {
  conversationId: string;
  spaceId: string | null;
  checkpointVersion: number;
  summaryText: string | null;
  snapshot: Record<string, unknown> | null;
  valid: boolean;
  invalidatedAtMs: number | null;
  invalidatedReason: string | null;
  touchedCompartments: string[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface PurgeCompartmentResult {
  compartmentId: string;
  deletedEntries: number;
  deletedFtsRows: number;
  deletedSuppressions: number;
  deletedProvenanceEdges?: number;
  invalidatedConversationIds: string[];
}

export interface MemoryWindowBudgets {
  contextWindowTokens: number;
  l0BudgetTokens: number;
  l1BudgetTokens: number;
}

export interface AssembledL0Result {
  budgetTokens: number;
  usedTokens: number;
  entries: ProjectedMemoryEntry[];
  truncatedCount: number;
  text: string;
}

export interface L1CatalogItem {
  id: string;
  lineageId: string;
  revision: number;
  scope: MemoryScope;
  spaceId: string | null;
  title: string;
  line: string;
  estimatedTokens: number;
}

export interface AssembledL1Result {
  budgetTokens: number;
  usedTokens: number;
  items: L1CatalogItem[];
  truncatedCount: number;
  overflowHint: string | null;
  text: string;
}

export interface SearchMemoryParams {
  query: string;
  limit?: number;
  layers?: readonly MemoryLayer[];
  scopes?: readonly MemoryScope[];
  includeHistory?: boolean;
  includeArchived?: boolean;
  validAtMs?: number;
  asOfRecordedMs?: number;
  expandLineage?: boolean;
}

export interface SearchMemoryHit {
  entry: ProjectedMemoryEntry;
  score: number;
  matchKind: "fts5" | "substring_fallback" | "lineage_expansion";
}

export interface MemoryEvidenceResult {
  memoryId: string;
  lineageId: string;
  revision: number;
  compartmentId: string;
  scope: MemoryScope;
  spaceId: string | null;
  provenance: ProvenanceTierContract;
  worldScope: WorldScopeContract;
  evidenceQuote: string;
  sourceRef?: string;
  validFromMs: number;
  validToMs: number | null;
  expiresAtMs: number | null;
  recordedAtMs: number;
}

export class ConsolidationBatchError extends Error {
  readonly batchId: string;

  constructor(batchId: string, reason: string) {
    super(`ConsolidationBatchError(${batchId}): ${reason}`);
    this.name = "ConsolidationBatchError";
    this.batchId = batchId;
  }
}

export interface RunIdleConsolidationInput {
  compartmentId?: string;
  spaceId?: string;
  excludedCompartmentIds?: readonly string[];
  excludedBotIds?: readonly string[];
  budget: ConsolidationBudget;
  nowMs?: number;
  /** Optional custom summarizer for long L2 entries; falls back to deterministic local extractive summary. */
  summarize?: (
    entry: ProjectedMemoryEntry,
    remainingBudget?: { remainingRunCostUsd: number; remainingDailyCostUsd: number },
  ) => { summary: string; costUsd?: number };
}

export interface UndoConsolidationOptions {
  nowMs?: number;
  excludedCompartmentIds?: readonly string[];
  excludedBotIds?: readonly string[];
}

export interface IdleConsolidationResult {
  batch: ConsolidationBatchSummary;
  summarizedEntryIds: string[];
  mergedSurvivorIds: string[];
  supersededDuplicateIds: string[];
  conflictCandidates: MemoryConflictCandidate[];
  dailySpendUsdAfterRun: number;
}

export interface UndoConsolidationResult {
  batchId: string;
  restoredEntryIds: string[];
  removedEntryIds: string[];
  removedConflictIds: string[];
  skippedSuppressedIds: string[];
  undoneAtMs: number;
}
