import crypto from "node:crypto";
import type { Commitment, Deliberation } from "../../contracts/src/index.ts";
import { DeliberationSchema } from "../../contracts/src/index.ts";
import {
  evaluateFlipConditionMatch,
  isHypotheticalOrInterrogative,
  isStructuredTelemetryEnvelope,
  matchesFlipCondition,
  normalizeFlipText,
  type FlipConditionMatchKind,
} from "./flip-matcher.ts";
import { evaluateReflectionDeliberations } from "./reflection-beat.ts";
import type {
  CognitiveRuntimeOptions,
  EvidenceObservation,
  InboundSignal,
  ReflectionBeatInput,
  ReflectionBeatResult,
  SignalBeatResult,
  SignalCategory,
  SignalUrgency,
  WorkBeatInput,
  WorkBeatMessage,
  WorkBeatResult,
} from "./runtime-types.ts";
import { ToolResultNotFoundError, ToolResultVault } from "./tool-compaction.ts";
import type { ToolResultVaultOptions } from "./tool-compaction.ts";

export {
  evaluateFlipConditionMatch,
  isHypotheticalOrInterrogative,
  isStructuredTelemetryEnvelope,
  matchesFlipCondition,
  type FlipConditionMatchKind,
};
export * from "./runtime-types.ts";

const CLOSED_COMMITMENTS = new Set<Commitment["status"]>(["fulfilled", "released", "cancelled"]);
const MAX_HUMAN_PENDING_PER_SPACE = 64;
const MAX_HUMAN_PENDING_GLOBAL = 256;
const MAX_BOT_PENDING_PER_SPACE = 16;
const MAX_BOT_PENDING_GLOBAL = 64;

function classifySignal(signal: InboundSignal): { category: SignalCategory; urgency: SignalUrgency } {
  const map: Record<InboundSignal["kind"], { category: SignalCategory; urgency: SignalUrgency }> = {
    user_message: { category: "user_turn", urgency: "high" },
    evidence_observation: { category: "evidence", urgency: "high" },
    approval_event: { category: "approval", urgency: "high" },
    commitment_update: { category: "commitment", urgency: "normal" },
    file_change: { category: "file_change", urgency: "normal" },
    timer_tick: { category: "system_tick", urgency: "low" },
  };
  return map[signal.kind];
}

/**
 * Ring-1.5 3-Beat Cognitive Runtime Skeleton:
 * - Signal Beat: deterministic inbound deduplication & classification
 * - Work Beat: bounded single-turn orchestration with per-beat isolated ToolResultVault
 *              (unguessable IDs, FIFO compactOldest, lossless recallToolResult, cleared on beat end)
 * - Reflection Beat: strictly deterministic (0 LLM spend) due/overdue check & Deliberation flip -> Ring-0 epoch bump
 *                    (preserves pending evidence on flip callback failure or due-only ticks)
 */
export class CognitiveRuntime {
  private readonly nowMs: () => number;
  private readonly maxDedupEntries: number;
  private readonly dedupWindowMs: number;
  private readonly onAuthorityFlip?: CognitiveRuntimeOptions["onAuthorityFlip"];
  private readonly estimateTokens?: (text: string) => number;
  private readonly seenHumanSignals = new Map<string, number>();
  private readonly seenBotSignals = new Map<string, number>();
  private readonly pendingHumanEvidence: EvidenceObservation[] = [];
  private readonly pendingBotEvidence: EvidenceObservation[] = [];
  private readonly evaluatedCondKeysByEvidence = new WeakMap<EvidenceObservation, Set<string>>();
  private readonly reviewStatusByDeliberation = new Map<string, "ok" | "needs_review">();

  constructor(opts: CognitiveRuntimeOptions = {}) {
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.maxDedupEntries = Math.max(16, opts.maxDedupEntries ?? 4096);
    this.dedupWindowMs = Math.max(0, opts.dedupWindowMs ?? 3_600_000);
    this.onAuthorityFlip = opts.onAuthorityFlip;
    this.estimateTokens = opts.estimateTokens;
  }

  /** Creates a fresh, isolated per-turn ToolResultVault with cryptographic random IDs. */
  createToolVault(opts?: ToolResultVaultOptions): ToolResultVault {
    return new ToolResultVault({
      estimateTokens: this.estimateTokens,
      ...opts,
    });
  }

  getPendingEvidenceCount(spaceId?: string): number {
    if (!spaceId) return this.pendingHumanEvidence.length + this.pendingBotEvidence.length;
    return (
      this.pendingHumanEvidence.filter((e) => e.spaceId === spaceId).length +
      this.pendingBotEvidence.filter((e) => e.spaceId === spaceId).length
    );
  }

  /** Clears queued in-memory evidence & cached review flags for a shredded space. */
  purgeSpaceState(spaceId: string, deliberationIds?: readonly string[]): number {
    const before = this.pendingHumanEvidence.length + this.pendingBotEvidence.length;
    for (const queue of [this.pendingHumanEvidence, this.pendingBotEvidence]) {
      let writeIdx = 0;
      for (let i = 0; i < queue.length; i++) {
        if (queue[i].spaceId !== spaceId) {
          queue[writeIdx++] = queue[i];
        }
      }
      queue.length = writeIdx;
    }
    if (deliberationIds) {
      for (const id of deliberationIds) {
        this.reviewStatusByDeliberation.delete(id);
      }
    }
    return before - (this.pendingHumanEvidence.length + this.pendingBotEvidence.length);
  }

  /** Signal Beat: deterministic inbound dedup & classification (0 LLM calls). */
  ingestSignal(signal: InboundSignal): SignalBeatResult {
    const now = signal.receivedAtMs ?? this.nowMs();
    const signalId = signal.id ?? `sig_${crypto.randomUUID().slice(0, 12)}`;
    const isHumanLane = signal.allowAuthorityEpochBump !== false;
    const laneTag = isHumanLane ? "human" : "bot";
    const dedupKey = signal.idempotencyKey
      ? `idem:${laneTag}:${signal.spaceId}:${signal.idempotencyKey}`
      : `hash:${laneTag}:${crypto
          .createHash("sha256")
          .update(`${laneTag}|${signal.spaceId}|${signal.kind}|${signal.source}|${normalizeFlipText(signal.payloadText)}`)
          .digest("hex")
          .slice(0, 24)}`;

    const seenMap = isHumanLane ? this.seenHumanSignals : this.seenBotSignals;
    const { category, urgency } = classifySignal(signal);
    const prevTs = seenMap.get(dedupKey);
    if (prevTs !== undefined && (this.dedupWindowMs === 0 || now - prevTs <= this.dedupWindowMs)) {
      return {
        signalId,
        dedupKey,
        accepted: false,
        deduplicated: true,
        category,
        urgency,
        queuedForReflection: false,
      };
    }

    if (seenMap.size >= this.maxDedupEntries) {
      for (const [k, ts] of seenMap.entries()) {
        if (this.dedupWindowMs > 0 && now - ts > this.dedupWindowMs) {
          seenMap.delete(k);
        }
      }
      if (seenMap.size >= this.maxDedupEntries) {
        const oldestKey = seenMap.keys().next().value;
        if (oldestKey !== undefined) seenMap.delete(oldestKey);
      }
    }
    seenMap.set(dedupKey, now);

    const isEvidence = category === "evidence" || signal.isEvidence === true;
    if (isEvidence && signal.payloadText.trim().length > 0) {
      // Physically separate human vs non-human queue arrays: non-human evidence can NEVER evict,
      // collide with, or touch human evidence even if caller-supplied `signal.id` matches!
      const queue = isHumanLane ? this.pendingHumanEvidence : this.pendingBotEvidence;
      const spaceCap = isHumanLane ? MAX_HUMAN_PENDING_PER_SPACE : MAX_BOT_PENDING_PER_SPACE;
      const globalCap = isHumanLane ? MAX_HUMAN_PENDING_GLOBAL : MAX_BOT_PENDING_GLOBAL;
      let laneSpaceCount = 0;
      for (const item of queue) {
        if (item.spaceId === signal.spaceId) laneSpaceCount += 1;
      }
      if (laneSpaceCount >= spaceCap) {
        const oldestInSpace = queue.findIndex((item) => item.spaceId === signal.spaceId);
        if (oldestInSpace !== -1) queue.splice(oldestInSpace, 1);
      } else if (queue.length >= globalCap) {
        queue.shift();
      }
      queue.push({
        id: signalId,
        spaceId: signal.spaceId,
        source: signal.source,
        text: signal.payloadText.trim(),
        observedAtMs: now,
        ...(signal.allowAuthorityEpochBump !== undefined
          ? { allowAuthorityEpochBump: signal.allowAuthorityEpochBump }
          : {}),
      });
    }

    return {
      signalId,
      dedupKey,
      accepted: true,
      deduplicated: false,
      category,
      urgency,
      queuedForReflection: isEvidence,
    };
  }

  getDeliberationReviewStatus(deliberationId: string): "ok" | "needs_review" {
    return this.reviewStatusByDeliberation.get(deliberationId) ?? "ok";
  }

  private syncCompactedTranscriptMessages(
    vault: ToolResultVault,
    transcript: WorkBeatMessage[],
    compactedIds: readonly string[],
  ): void {
    if (compactedIds.length === 0) return;
    const idSet = new Set(compactedIds);
    for (const msg of transcript) {
      if (msg.role === "tool" && idSet.has(msg.resultId)) {
        const stored = vault.get(msg.resultId);
        if (stored) {
          msg.content = stored.inlineContent;
          msg.compacted = stored.compacted;
        }
      }
    }
  }

  /**
   * Work Beat: single-turn bounded orchestration loop with a strictly isolated per-beat
   * ToolResultVault (random IDs, FIFO compactOldest, built-in recallToolResult, cleared on finish).
   */
  async runWorkBeat(input: WorkBeatInput): Promise<WorkBeatResult> {
    const maxSteps = Math.max(1, Math.min(32, Math.floor(input.maxSteps ?? 12)));
    const maxInlineToolTokens = Math.max(128, Math.floor(input.maxInlineToolTokens ?? 4000));
    const ownsVault = !input.vault;
    const beatVault =
      input.vault ??
      this.createToolVault({
        spaceId: input.spaceId,
      });

    const transcript: WorkBeatMessage[] = [{ role: "user", content: input.userPrompt }];
    const allCompactedIds: string[] = [];
    let toolCallsExecuted = 0;
    let finalText = "";
    let stepsExecuted = 0;

    try {
      for (let step = 1; step <= maxSteps; step++) {
        stepsExecuted = step;
        const response = await input.modelStep({ step, messages: transcript });
        const toolCalls = response.toolCalls ?? [];
        transcript.push({
          role: "assistant",
          content: response.text ?? "",
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
        });

        if (toolCalls.length === 0) {
          finalText = response.text ?? "";
          return {
            beatId: beatVault.beatId,
            finalText,
            stepsExecuted,
            toolCallsExecuted,
            compactedResultIds: allCompactedIds,
            terminatedByStepLimit: false,
            transcript,
          };
        }

        for (const call of toolCalls) {
          toolCallsExecuted += 1;
          if (call.name === "recallToolResult" || call.name === "recall_tool_result") {
            const resultId = String(call.args.resultId ?? "");
            let recallOutput: string;
            try {
              const page = beatVault.recallToolResult(resultId, {
                offset: typeof call.args.offset === "number" ? call.args.offset : undefined,
                limit: typeof call.args.limit === "number" ? call.args.limit : undefined,
                unit: call.args.unit === "lines" ? "lines" : "chars",
              });
              recallOutput = JSON.stringify(page);
            } catch (err) {
              if (err instanceof ToolResultNotFoundError) {
                recallOutput = JSON.stringify({ error: "ToolResultNotFound", resultId });
              } else {
                throw err;
              }
            }
            // Return recalled page directly without re-storing/re-compacting it in the vault
            transcript.push({
              role: "tool",
              callId: call.callId,
              toolName: call.name,
              resultId: `recall_${call.callId}`,
              content: recallOutput,
              compacted: false,
            });
            continue;
          }

          if (call.name === "compactOldest" || call.name === "compact_oldest") {
            const res = beatVault.compactOldest({
              targetTokens: typeof call.args.targetTokens === "number" ? call.args.targetTokens : undefined,
              count: typeof call.args.count === "number" ? call.args.count : undefined,
              nowMs: this.nowMs(),
            });
            this.syncCompactedTranscriptMessages(beatVault, transcript, res.compactedIds);
            allCompactedIds.push(...res.compactedIds);
            transcript.push({
              role: "tool",
              callId: call.callId,
              toolName: call.name,
              resultId: `compact_${call.callId}`,
              content: JSON.stringify(res),
              compacted: false,
            });
            continue;
          }

          if (!input.executeTool) {
            throw new Error(`NoToolExecutorConfigured: cannot execute tool '${call.name}'`);
          }
          const rawOutput = await input.executeTool(call);
          const stored = beatVault.recordToolResult({
            toolName: call.name,
            content: rawOutput,
            recordedAtMs: this.nowMs(),
          });
          transcript.push({
            role: "tool",
            callId: call.callId,
            toolName: call.name,
            resultId: stored.resultId,
            content: stored.inlineContent,
            compacted: stored.compacted,
          });

          if (beatVault.getTotalInlineTokens() > maxInlineToolTokens) {
            const comp = beatVault.compactOldest({
              targetTokens: maxInlineToolTokens,
              nowMs: this.nowMs(),
            });
            this.syncCompactedTranscriptMessages(beatVault, transcript, comp.compactedIds);
            allCompactedIds.push(...comp.compactedIds);
          }
        }
      }

      return {
        beatId: beatVault.beatId,
        finalText,
        stepsExecuted,
        toolCallsExecuted,
        compactedResultIds: allCompactedIds,
        terminatedByStepLimit: true,
        transcript,
      };
    } finally {
      if (ownsVault) {
        beatVault.clear();
      }
    }
  }

  private dropConsumedEvidence(consumed: ReadonlySet<EvidenceObservation>, includeHuman: boolean): void {
    if (consumed.size === 0) return;
    const compact = (queue: EvidenceObservation[]) => {
      let writeIdx = 0;
      for (let i = 0; i < queue.length; i++) {
        if (!consumed.has(queue[i])) {
          queue[writeIdx++] = queue[i];
        }
      }
      queue.length = writeIdx;
    };
    if (includeHuman) compact(this.pendingHumanEvidence);
    compact(this.pendingBotEvidence);
  }

  /**
   * Reflection Beat (v0.2): strictly deterministic, 0 background LLM spend.
   * Checks due/overdue commitments and evaluates incoming evidence against active
   * Deliberation.flipConditions; when hit, marks old judgment `needs_review` and
   * invokes `onAuthorityFlip` to advance Ring-0 authority_epoch.
   * Queued evidence is NEVER dropped on due-only ticks or when `onAuthorityFlip` throws.
   */
  async runReflectionBeat(input: ReflectionBeatInput): Promise<ReflectionBeatResult> {
    const now = input.nowMs ?? this.nowMs();
    const dueSoonWindowMs = Math.max(0, input.dueSoonWindowMs ?? 86_400_000);

    const overdueCommitments: Commitment[] = [];
    const dueSoonCommitments: Commitment[] = [];
    for (const c of input.commitments ?? []) {
      if (input.spaceId && c.spaceId !== input.spaceId) continue;
      if (CLOSED_COMMITMENTS.has(c.status) || c.dueAtMs === undefined) continue;
      if (c.dueAtMs <= now) {
        overdueCommitments.push(c);
      } else if (c.dueAtMs <= now + dueSoonWindowMs) {
        dueSoonCommitments.push(c);
      }
    }

    const inputDeliberations = input.deliberations ?? [];
    if (inputDeliberations.length === 0) {
      return {
        llmCalls: 0,
        checkedAtMs: now,
        overdueCommitments,
        dueSoonCommitments,
        triggeredFlips: [],
        reviewFlaggedDeliberations: [],
        updatedDeliberations: [],
      };
    }

    const parsedDeliberations = inputDeliberations.map((d) => DeliberationSchema.parse(d));
    const evaluatedSpaces = new Set<string>();
    for (const d of parsedDeliberations) {
      if (input.spaceId && d.spaceId !== input.spaceId) continue;
      if (d.status === "active") evaluatedSpaces.add(d.spaceId);
    }

    const callerCanAdvanceEpoch = input.allowAuthorityEpochBump !== false;
    const matchesSpace = (ev: EvidenceObservation) =>
      (!input.spaceId || ev.spaceId === input.spaceId) && evaluatedSpaces.has(ev.spaceId);
    const queuedCandidates: EvidenceObservation[] = callerCanAdvanceEpoch
      ? [...this.pendingHumanEvidence.filter(matchesSpace), ...this.pendingBotEvidence.filter(matchesSpace)]
      : this.pendingBotEvidence.filter(matchesSpace);
    let consumedQueued = new Set<EvidenceObservation>();
    try {
      const outcome = await evaluateReflectionDeliberations({
        input,
        parsedDeliberations,
        queuedCandidates,
        now,
        evaluatedCondKeysByEvidence: this.evaluatedCondKeysByEvidence,
        onAuthorityFlip: this.onAuthorityFlip,
        setReviewStatus: (id, st) => this.reviewStatusByDeliberation.set(id, st),
      });
      consumedQueued = outcome.consumedQueued;
      return {
        llmCalls: 0,
        checkedAtMs: now,
        overdueCommitments,
        dueSoonCommitments,
        triggeredFlips: outcome.triggeredFlips,
        reviewFlaggedDeliberations: outcome.reviewFlaggedDeliberations,
        updatedDeliberations: outcome.updatedDeliberations,
        ...(outcome.budgetExhausted ? { budgetExhausted: true } : {}),
      };
    } finally {
      this.dropConsumedEvidence(consumedQueued, callerCanAdvanceEpoch);
    }
  }
}
