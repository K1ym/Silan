import crypto from "node:crypto";
import type { Commitment, Deliberation, FlipCondition } from "../../contracts/src/index.ts";
import { DeliberationSchema } from "../../contracts/src/index.ts";
import type {
  AuthorityFlipEvent,
  CognitiveRuntimeOptions,
  EvidenceObservation,
  FlipDetectionOutcome,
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

export * from "./runtime-types.ts";

const CLOSED_COMMITMENTS = new Set<Commitment["status"]>(["fulfilled", "released", "cancelled"]);

const CONDITION_STOPWORDS = new Set([
  "the", "and", "for", "that", "with", "this", "from", "into", "when", "than", "then",
  "are", "was", "were", "will", "would", "could", "should", "have", "has", "been",
  "exceeds", "exceed", "above", "below", "under", "over", "if", "is", "be", "to", "of", "in", "on", "at",
]);

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function classifySignal(signal: InboundSignal): { category: SignalCategory; urgency: SignalUrgency } {
  switch (signal.kind) {
    case "user_message":
      return { category: "user_turn", urgency: "high" };
    case "evidence_observation":
      return { category: "evidence", urgency: "high" };
    case "approval_event":
      return { category: "approval", urgency: "high" };
    case "commitment_update":
      return { category: "commitment", urgency: "normal" };
    case "file_change":
      return { category: "file_change", urgency: "normal" };
    case "timer_tick":
      return { category: "system_tick", urgency: "low" };
  }
}

function isSafeRegexPattern(pattern: string): boolean {
  if (pattern.length === 0 || pattern.length > 200) return false;
  if (/\([^)]*[+*][^)]*\)[+*{]/.test(pattern)) return false;
  if (/\(\?:[^)]*[+*][^)]*\)[+*{]/.test(pattern)) return false;
  return true;
}

function extractSignificantTokens(text: string): string[] {
  const raw = text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  return [...new Set(raw.filter((t) => t.length >= 2 && !CONDITION_STOPWORDS.has(t)))];
}

/**
 * Deterministic zero-LLM matcher evaluating whether an evidence observation triggers a FlipCondition.
 */
export function matchesFlipCondition(condition: FlipCondition, evidenceText: string): boolean {
  const normalizedEvidence = normalizeText(evidenceText);
  if (!normalizedEvidence) return false;

  if (condition.evidencePattern && condition.evidencePattern.trim().length > 0) {
    const rawPattern = condition.evidencePattern.trim();
    const regexLiteral = /^\/(.+)\/([gimsuy]*)$/.exec(rawPattern);
    if (regexLiteral) {
      const body = regexLiteral[1];
      const flags = regexLiteral[2].replace(/[gy]/g, "");
      if (isSafeRegexPattern(body)) {
        try {
          return new RegExp(body, flags || "i").test(evidenceText);
        } catch {
          // Fall through to literal match on invalid regex syntax
        }
      }
    }

    const normalizedPattern = normalizeText(rawPattern);
    if (normalizedEvidence.includes(normalizedPattern)) return true;

    const patTokens = extractSignificantTokens(rawPattern);
    if (patTokens.length >= 2 && patTokens.every((t) => normalizedEvidence.includes(t))) {
      return true;
    }
    return false;
  }

  const normalizedCond = normalizeText(condition.condition);
  if (normalizedEvidence.includes(normalizedCond)) return true;

  const condTokens = extractSignificantTokens(condition.condition);
  if (condTokens.length === 0) return false;
  let hits = 0;
  for (const tok of condTokens) {
    if (normalizedEvidence.includes(tok)) hits += 1;
  }
  const required = condTokens.length === 1 ? 1 : Math.max(2, Math.ceil(condTokens.length * 0.6));
  return hits >= required;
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
  private readonly seenSignals = new Map<string, number>();
  private readonly pendingEvidence: EvidenceObservation[] = [];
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
    if (!spaceId) return this.pendingEvidence.length;
    return this.pendingEvidence.filter((e) => e.spaceId === spaceId).length;
  }

  /** Clears queued in-memory evidence & cached review flags for a shredded space. */
  purgeSpaceState(spaceId: string, deliberationIds?: readonly string[]): number {
    const before = this.pendingEvidence.length;
    let writeIdx = 0;
    for (let i = 0; i < this.pendingEvidence.length; i++) {
      if (this.pendingEvidence[i].spaceId !== spaceId) {
        this.pendingEvidence[writeIdx++] = this.pendingEvidence[i];
      }
    }
    this.pendingEvidence.length = writeIdx;
    if (deliberationIds) {
      for (const id of deliberationIds) {
        this.reviewStatusByDeliberation.delete(id);
      }
    }
    return before - this.pendingEvidence.length;
  }

  /** Signal Beat: deterministic inbound dedup & classification (0 LLM calls). */
  ingestSignal(signal: InboundSignal): SignalBeatResult {
    const now = signal.receivedAtMs ?? this.nowMs();
    const signalId = signal.id ?? `sig_${crypto.randomUUID().slice(0, 12)}`;
    const dedupKey = signal.idempotencyKey
      ? `idem:${signal.spaceId}:${signal.idempotencyKey}`
      : `hash:${crypto
          .createHash("sha256")
          .update(`${signal.spaceId}|${signal.kind}|${signal.source}|${normalizeText(signal.payloadText)}`)
          .digest("hex")
          .slice(0, 24)}`;

    const { category, urgency } = classifySignal(signal);
    const prevTs = this.seenSignals.get(dedupKey);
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

    if (this.seenSignals.size >= this.maxDedupEntries) {
      for (const [k, ts] of this.seenSignals.entries()) {
        if (this.dedupWindowMs > 0 && now - ts > this.dedupWindowMs) {
          this.seenSignals.delete(k);
        }
      }
      if (this.seenSignals.size >= this.maxDedupEntries) {
        const oldestKey = this.seenSignals.keys().next().value;
        if (oldestKey !== undefined) this.seenSignals.delete(oldestKey);
      }
    }
    this.seenSignals.set(dedupKey, now);

    const isEvidence = category === "evidence" || signal.isEvidence === true;
    if (isEvidence && signal.payloadText.trim().length > 0) {
      this.pendingEvidence.push({
        id: signalId,
        spaceId: signal.spaceId,
        source: signal.source,
        text: signal.payloadText.trim(),
        observedAtMs: now,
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

  private dropConsumedEvidenceIds(ids: ReadonlySet<string>): void {
    if (ids.size === 0) return;
    let writeIdx = 0;
    for (let i = 0; i < this.pendingEvidence.length; i++) {
      if (!ids.has(this.pendingEvidence[i].id)) {
        this.pendingEvidence[writeIdx++] = this.pendingEvidence[i];
      }
    }
    this.pendingEvidence.length = writeIdx;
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
        updatedDeliberations: [],
      };
    }

    const parsedDeliberations = inputDeliberations.map((d) => DeliberationSchema.parse(d));
    const evaluatedSpaces = new Set<string>();
    for (const d of parsedDeliberations) {
      if (input.spaceId && d.spaceId !== input.spaceId) continue;
      if (d.status === "active") evaluatedSpaces.add(d.spaceId);
    }

    const queuedCandidates = this.pendingEvidence.filter(
      (ev) => (!input.spaceId || ev.spaceId === input.spaceId) && evaluatedSpaces.has(ev.spaceId),
    );
    const queuedIdSet = new Set(queuedCandidates.map((e) => e.id));
    const allEvidence = [...queuedCandidates, ...(input.evidence ?? [])];

    const triggeredFlips: FlipDetectionOutcome[] = [];
    const updatedDeliberations: Deliberation[] = [];
    const consumedQueuedIds = new Set<string>();

    try {
      for (const dlb of parsedDeliberations) {
        if ((input.spaceId && dlb.spaceId !== input.spaceId) || dlb.status !== "active") {
          updatedDeliberations.push(dlb);
          continue;
        }

        const spaceEvidence = allEvidence.filter((e) => e.spaceId === dlb.spaceId);
        let matchedCond: FlipCondition | null = null;
        let matchedEvidence: EvidenceObservation | null = null;

        outer: for (const cond of dlb.flipConditions) {
          if (cond.triggered) continue;
          for (const ev of spaceEvidence) {
            if (matchesFlipCondition(cond, ev.text)) {
              matchedCond = cond;
              matchedEvidence = ev;
              break outer;
            }
          }
        }

        if (!matchedCond || !matchedEvidence) {
          updatedDeliberations.push(dlb);
          continue;
        }

        const flipEvent: AuthorityFlipEvent = {
          spaceId: dlb.spaceId,
          deliberationId: dlb.id,
          mandateId: dlb.mandateId,
          flipConditionId: matchedCond.id,
          condition: matchedCond.condition,
          triggerEvidence: matchedEvidence.text,
          reviewStatus: "needs_review",
          triggeredAtMs: now,
        };

        // Invoke callback BEFORE marking queued evidence consumed so retries never lose evidence on failure.
        const maybeEpoch = this.onAuthorityFlip ? await this.onAuthorityFlip(flipEvent) : undefined;
        const newAuthorityEpoch =
          typeof maybeEpoch === "number" && Number.isInteger(maybeEpoch) && maybeEpoch >= 1
            ? maybeEpoch
            : undefined;

        this.reviewStatusByDeliberation.set(dlb.id, "needs_review");
        if (queuedIdSet.has(matchedEvidence.id)) {
          consumedQueuedIds.add(matchedEvidence.id);
        }

        const updatedConditions: FlipCondition[] = dlb.flipConditions.map((c) =>
          c.id === matchedCond!.id
            ? {
                ...c,
                triggered: true,
                triggeredAtMs: now,
                triggerEvidence: matchedEvidence!.text,
              }
            : c,
        );

        const flippedDlb = DeliberationSchema.parse({
          ...dlb,
          status: "flipped",
          authorityEpoch: newAuthorityEpoch ?? dlb.authorityEpoch,
          flipConditions: updatedConditions,
          updatedAtMs: Math.max(dlb.updatedAtMs, now),
        });

        updatedDeliberations.push(flippedDlb);
        triggeredFlips.push({
          deliberation: flippedDlb,
          flipConditionId: matchedCond.id,
          condition: matchedCond.condition,
          triggerEvidence: matchedEvidence.text,
          reviewStatus: "needs_review",
          authorityEpochAdvanced: newAuthorityEpoch !== undefined,
          newAuthorityEpoch,
        });
      }

      // All active deliberations completed cleanly -> mark all evaluated queued items consumed.
      for (const ev of queuedCandidates) {
        consumedQueuedIds.add(ev.id);
      }
    } finally {
      this.dropConsumedEvidenceIds(consumedQueuedIds);
    }

    return {
      llmCalls: 0,
      checkedAtMs: now,
      overdueCommitments,
      dueSoonCommitments,
      triggeredFlips,
      updatedDeliberations,
    };
  }
}
