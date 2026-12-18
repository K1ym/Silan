import type { Commitment, Deliberation } from "../../contracts/src/index.ts";
import type { FlipConditionMatchKind } from "./flip-matcher.ts";
import type { ToolResultVault } from "./tool-compaction.ts";

export type SignalKind =
  | "user_message"
  | "evidence_observation"
  | "file_change"
  | "commitment_update"
  | "approval_event"
  | "timer_tick";

export type SignalCategory =
  | "user_turn"
  | "evidence"
  | "file_change"
  | "commitment"
  | "approval"
  | "system_tick";

export type SignalUrgency = "high" | "normal" | "low";

export interface InboundSignal {
  id?: string;
  idempotencyKey?: string;
  spaceId: string;
  kind: SignalKind;
  source: string;
  payloadText: string;
  metadata?: Record<string, unknown>;
  receivedAtMs?: number;
  /** Explicitly treat this signal's payloadText as counter-evidence/observation for Reflection Beat. */
  isEvidence?: boolean;
  /** Only authenticated human-originated signals may authorize advancing Ring-0 authority_epoch (default true for direct SDK calls). */
  allowAuthorityEpochBump?: boolean;
}

export interface SignalBeatResult {
  signalId: string;
  dedupKey: string;
  accepted: boolean;
  deduplicated: boolean;
  category: SignalCategory;
  urgency: SignalUrgency;
  queuedForReflection: boolean;
}

export interface EvidenceObservation {
  id: string;
  spaceId: string;
  source: string;
  text: string;
  observedAtMs: number;
  /** False when ingested by a non-human principal; restricts matches to needs_review only. */
  allowAuthorityEpochBump?: boolean;
  /** True for freeform chat prompts: only explicit `evidencePattern` hits may auto-flip; prose hits stay review-only. */
  strictPatternOnly?: boolean;
}

export interface WorkBeatToolCall {
  callId: string;
  name: string;
  args: Record<string, unknown>;
}

export type WorkBeatMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: WorkBeatToolCall[] }
  | { role: "tool"; callId: string; toolName: string; resultId: string; content: string; compacted: boolean };

export interface WorkBeatModelResponse {
  text?: string;
  toolCalls?: WorkBeatToolCall[];
}

export interface WorkBeatInput {
  spaceId: string;
  userPrompt: string;
  maxSteps?: number;
  /** Token budget for inline tool results before automatic FIFO compactOldest triggers. */
  maxInlineToolTokens?: number;
  /**
   * Optional caller-managed single-turn vault. If omitted, runWorkBeat creates a fresh
   * per-beat isolated vault with random IDs and clears it unconditionally in finally().
   */
  vault?: ToolResultVault;
  modelStep: (params: {
    step: number;
    messages: readonly WorkBeatMessage[];
  }) => Promise<WorkBeatModelResponse> | WorkBeatModelResponse;
  executeTool?: (call: WorkBeatToolCall) => Promise<string> | string;
}

export interface WorkBeatResult {
  beatId: string;
  finalText: string;
  stepsExecuted: number;
  toolCallsExecuted: number;
  compactedResultIds: string[];
  terminatedByStepLimit: boolean;
  transcript: WorkBeatMessage[];
}

export interface AuthorityFlipEvent {
  spaceId: string;
  deliberationId: string;
  mandateId?: string;
  flipConditionId: string;
  condition: string;
  triggerEvidence: string;
  reviewStatus: "needs_review";
  triggeredAtMs: number;
  matchKind?: FlipConditionMatchKind;
  allowAuthorityEpochBump?: boolean;
}

export interface ReviewFlaggedDeliberation {
  deliberationId: string;
  flipConditionId: string;
  condition: string;
  triggerEvidence: string;
  matchKind: FlipConditionMatchKind;
  reviewStatus: "needs_review";
  reason: "loose_text_match" | "non_human_evidence_or_caller" | "chat_prompt_requires_explicit_evidence";
}

export interface FlipDetectionOutcome {
  deliberation: Deliberation;
  flipConditionId: string;
  condition: string;
  triggerEvidence: string;
  reviewStatus: "needs_review";
  authorityEpochAdvanced: boolean;
  newAuthorityEpoch?: number;
}

export interface ReflectionBeatInput {
  spaceId?: string;
  commitments?: readonly Commitment[];
  deliberations?: readonly Deliberation[];
  evidence?: readonly EvidenceObservation[];
  nowMs?: number;
  /** Commitments due within this horizon (default 24h) are flagged as dueSoon. */
  dueSoonWindowMs?: number;
  /** Only authenticated human calls may advance Ring-0 authority_epoch (default true for direct SDK calls). */
  allowAuthorityEpochBump?: boolean;
}

export interface ReflectionBeatResult {
  llmCalls: 0;
  checkedAtMs: number;
  overdueCommitments: Commitment[];
  dueSoonCommitments: Commitment[];
  triggeredFlips: FlipDetectionOutcome[];
  reviewFlaggedDeliberations: ReviewFlaggedDeliberation[];
  updatedDeliberations: Deliberation[];
  /** True when the per-beat wall-clock safety budget truncated remaining non-human/overflow evaluation; unevaluated queued items remain pending. */
  budgetExhausted?: boolean;
}

export interface CognitiveRuntimeOptions {
  nowMs?: () => number;
  maxDedupEntries?: number;
  dedupWindowMs?: number;
  /**
   * Callback triggered when authoritative evidence hits an active Deliberation.flipConditions.
   * Typically calls Ring-0 kernel.bumpAuthorityEpoch(true) and returns the new authority_epoch
   * (or null when CAS detects the deliberation was already flipped concurrently).
   */
  onAuthorityFlip?: (event: AuthorityFlipEvent) => Promise<number | null | void> | number | null | void;
  estimateTokens?: (text: string) => number;
}
