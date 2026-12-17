import type { Commitment, Deliberation } from "../../contracts/src/index.ts";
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
}

export interface ReflectionBeatResult {
  llmCalls: 0;
  checkedAtMs: number;
  overdueCommitments: Commitment[];
  dueSoonCommitments: Commitment[];
  triggeredFlips: FlipDetectionOutcome[];
  updatedDeliberations: Deliberation[];
}

export interface CognitiveRuntimeOptions {
  nowMs?: () => number;
  maxDedupEntries?: number;
  dedupWindowMs?: number;
  /**
   * Callback triggered when new evidence hits an active Deliberation.flipConditions.
   * Typically calls Ring-0 kernel.bumpAuthorityEpoch(true) and returns the new authority_epoch
   * so stale undispatched approvals automatically fail with RevokedPreDispatch.
   */
  onAuthorityFlip?: (event: AuthorityFlipEvent) => Promise<number | void> | number | void;
  estimateTokens?: (text: string) => number;
}
