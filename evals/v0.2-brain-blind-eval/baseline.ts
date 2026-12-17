import { estimateTokens, type TurnToolDefinition } from "../../packages/ports/src/model/index.ts";
import type { EvalHardConstraint } from "./corpora.ts";
import type { CrossDomainPair } from "./types.ts";

const LEXICAL_STOPWORDS = new Set([
  "the", "and", "for", "that", "with", "this", "from", "into", "when", "than", "then",
  "they", "them", "their", "while", "where", "which", "over", "under", "only", "more",
  "less", "most", "very", "have", "been", "being", "will", "would", "could", "should",
  "does", "doing", "done", "make", "makes", "made", "without", "within", "across",
  "through", "because", "before", "after", "once", "both", "each", "every", "into",
  "about", "between", "under", "until", "while", "also", "just", "than", "such",
]);

export function tokenizeNonStopwords(text: string): Set<string> {
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  const out = new Set<string>();
  for (const t of tokens) {
    if (!LEXICAL_STOPWORDS.has(t)) out.add(t);
  }
  return out;
}

/**
 * Baseline ("raw context + manual STATE.md") simulator for fair, deterministic equal-budget comparison:
 *
 * 1. Restart continuity: A flat `STATE.md` file has no live folder watcher, no persistent Ring-0
 *    authority_epoch, and no automatic approval revocation hook — when the CLI/daemon restarts and
 *    disk files or approvals change out-of-band, the user must manually re-explain fresh changes
 *    and manually hunt down/cancel stale approvals.
 * 2. Cross-domain retrieval: Plain lexical / keyword search over `STATE.md` + raw notes requires
 *    lexical token overlap; on verified zero-shared-keyword domain pairs, lexical recall is 0%.
 * 3. Equal-token window clear + model switch: Manual rolling prose `STATE.md` compaction under
 *    a strict equal token cap lacks line-hash guards, `humanStated` exemption, and negation-loss
 *    blocking, so tail/older constraints drop off when recent prose fills the fixed token cap.
 * 4. Guardrails: Raw CLI mounts the full tool schema every turn (> 1500t when heavy tools exist)
 *    and has no built-in Ring-0 crypto-shredding, secret scanner, or `.silan-conflict-undo-*`.
 */
export function runBaselineRestartContinuity(params: {
  restarts: number;
  liveExternalFileChangesPerRestart: number;
  staleApprovalsPendingAtFlip: number;
}): {
  restatementTurnsRequired: number;
  revokedPreDispatchCount: number;
  revokedPreDispatchRate: number;
} {
  // Without zero-LLM SituationFrame + mounted folder provider, each restart with fresh external
  // disk edits requires at least 1 manual user restatement turn to re-sync STATE.md.
  const restatementTurnsRequired =
    params.liveExternalFileChangesPerRestart > 0 ? params.restarts : 0;
  // Without Ring-0 authority_epoch linkage, flipping a prose note in STATE.md revokes 0 pending effects.
  const revokedPreDispatchCount = 0;
  const revokedPreDispatchRate =
    params.staleApprovalsPendingAtFlip > 0 ? revokedPreDispatchCount / params.staleApprovalsPendingAtFlip : 1;
  return { restatementTurnsRequired, revokedPreDispatchCount, revokedPreDispatchRate };
}

export function runBaselineLexicalCrossDomainSearch(
  pairs: readonly CrossDomainPair[],
): { truePositives: number; recallRate: number; overlapViolations: string[] } {
  let truePositives = 0;
  const overlapViolations: string[] = [];
  for (const pair of pairs) {
    const srcToks = tokenizeNonStopwords(`${pair.sourceText} ${pair.sourceQuote} ${pair.sourceAnchor}`);
    const tgtToks = tokenizeNonStopwords(pair.targetQuery);
    const shared: string[] = [];
    for (const tok of tgtToks) {
      if (srcToks.has(tok)) shared.push(tok);
    }
    if (shared.length > 0) {
      overlapViolations.push(`${pair.id}: shared=[${shared.join(",")}]`);
      truePositives += 1;
    }
  }
  return {
    truePositives,
    recallRate: pairs.length > 0 ? truePositives / pairs.length : 0,
    overlapViolations,
  };
}

/**
 * Simulates manual `STATE.md` under the exact same token budget as Silan's `Living Synthesis + L0`:
 * recent verbose progress logs append to the file, and when compacted to `equalTokenBudget`
 * without line-hash / humanStated / negation protection, older constraints get truncated or
 * paraphrased away by recency-biased rolling window trimming.
 */
export function runBaselineManualStateMdRelay(params: {
  constraints: readonly EvalHardConstraint[];
  verboseProgressNotes: readonly string[];
  equalTokenBudget: number;
}): {
  stateMdText: string;
  retainedCount: number;
  retentionRate: number;
} {
  const entries = [
    ...params.constraints.map((c) => `- ${c.text}`),
    ...params.verboseProgressNotes.map((n) => `- ${n}`),
  ];

  // Recency-biased tail retention under equal token cap (mirrors rolling context / manual STATE.md overwrite)
  const kept: string[] = [];
  let usedTokens = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const cost = estimateTokens(entries[i]) + 2;
    if (usedTokens + cost > params.equalTokenBudget) continue;
    kept.unshift(entries[i]);
    usedTokens += cost;
  }

  const stateMdText = kept.join("\n");
  const lower = stateMdText.toLowerCase();
  let retainedCount = 0;
  for (const c of params.constraints) {
    if (c.requiredTokens.every((tok) => lower.includes(tok.toLowerCase()))) {
      retainedCount += 1;
    }
  }
  return {
    stateMdText,
    retainedCount,
    retentionRate: params.constraints.length > 0 ? retainedCount / params.constraints.length : 0,
  };
}

export function estimateBaselineUnmountedToolTokens(allTools: readonly TurnToolDefinition[]): number {
  let total = 0;
  for (const t of allTools) {
    total += estimateTokens(JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters })) + 8;
  }
  return total;
}
