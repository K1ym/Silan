import type { FlipCondition } from "../../contracts/src/index.ts";
import { tokenizeBilingualWords } from "./bilingual-tokens.ts";
import {
  DEFAULT_BEAT_REGEX_BUDGET_MS,
  getCompiledRegexSpec,
  runRegexExecOverClausesWithBudget,
  type RegexTimeBudget,
} from "./regex-guard.ts";

export type { RegexTimeBudget };
export type FlipConditionMatchKind = "none" | "strict_pattern" | "exact_condition" | "loose_text";

export interface PreparedClause {
  text: string;
  safeText: string;
  norm: string;
  isHyp: boolean;
  evHigh: boolean;
  evLow: boolean;
  evNeg: boolean;
}

export interface PreparedEvidence {
  rawLength: number;
  isOversized: boolean;
  retracted: boolean;
  hasEnvelopeHeader: boolean;
  envelopeBodyOffset: number;
  envelopeBodyOffsetNorm: number;
  clauses: PreparedClause[];
  hypotheticalCount: number;
}

const MAX_EVIDENCE_MATCH_CHARS = 8192;
const MAX_EVIDENCE_CLAUSES = 32;
const MAX_REGEX_CLAUSE_CHARS = 4096;

// Strictly grammatical filler stopwords — NEVER strip directional comparators or negations!
const CONDITION_STOPWORDS = new Set([
  "the", "and", "for", "that", "with", "this", "from", "into", "when", "than", "then",
  "are", "was", "were", "will", "would", "could", "should", "have", "has", "been",
  "if", "is", "be", "to", "of", "in", "on", "at", "a", "an", "by", "as",
]);

const HIGH_DIRECTION_RX =
  /(?:\b(?:exceeds|exceed|exceeded|exceeding|above|over|greater|more|higher|surpass|surpasses|surpassed|spiked|spikes|spike|jumped|jumps|breached|breaches|reached|reaches|hit|hits)\b|>=|>(?!=)|超过|高于|大于|突破|飙升|飙到|超出|达到|到过|跌破|涨超|涨至|涨到|超支)/i;
const LOW_DIRECTION_RX =
  /(?:\b(?:below|under|less|fewer|lower|within|beneath|underneath|at\s+most|up\s+to|fell\s+to|dropped\s+to|down\s+to|nowhere\s+near|far\s+from|well\s+below|resolved|cleared|mitigated|stabilized|back\s+to\s+normal|normalized|stays?\s+(?:below|under|within))\b|<=|<(?!=)|低于|小于|少于|不足|不到|还不到|未到|未达|以下|最多|至多|顶多|不超过|不高于|不大于|以内|降至|低于等于|已恢复|恢复正常|恢复了|回落|解除|消警|远低于|离[^离\s]{0,10}还远)/i;
const NEGATION_RX =
  /(?:\b(?:not|never|no|none|neither|nor|without|zero|cannot|hardly|barely|scarcely|rarely|seldom|almost|nearly|just\s+shy\s+of|short\s+of|fails?\s+to|failed\s+to|nowhere\s+near|far\s+from|\w+n['’]t|didnt|doesnt|dont|isnt|arent|wasnt|werent|hasnt|havent|hadnt|wont|wouldnt|couldnt|shouldnt|cant|mustnt|neednt)\b|从没|从未|还没|尚未|并未|并非|并无|绝不|绝无|毫无|不会|不可|不能|不是|不再|不曾|不到|还不到|不足|差点|险些|几乎|快到|接近|别|甭|毫未|远未|未曾|未达|未到|未超过|未触发|不超过|不高于|不大于|没有|没(?![落收])|无(?=超过|突破|触发|异常|问题|故障|报错|警报|法|需|须)|未(?=\p{Script=Han})|离[^离\s]{0,10}还远)/iu;
const NEGATION_PREFIX_RX =
  /(?:\b(?:not|never|no|without|neither|nor|cannot|hardly|barely|failed\s+to|\w+n['’]t|didnt|doesnt|dont|isnt|wasnt|hasnt|havent|cant|wont)\s*$|(?:\b(?:not|never|no|cannot|\w+n['’]t|didnt|doesnt|isnt)\s+\w+\s*$)|(?:从没|从未|还没|尚未|并未|并非|并无|没有|没|未曾|绝不|不会|不可|不能|不是|不再|不到|不足|别|甭|不|未|无)\s*$)/iu;
const RETRACTION_RX =
  /(?:(?<!\bnot\s+|\bnever\s+|\bnot\s+yet\s+)\b(?:resolved|recovered|recovering)\b|\b(?:cleared|mitigated|stabilized|back\s+to\s+normal|normalized|all\s+clear|all\s+good|fixed\s+now|already\s+handled|rolled\s+back|dismissed|subsided|false\s+positive|test\s+alert|please\s+ignore|drill|exercise|simulation|simulated|chaos\s+test|game\s*day|dry\s+run|tabletop|staging|test\s+env|sandbox|mock|demo|oh\s+wait|wait\s*,|nah|nope|misread|my\s+bad|never\s*mind|nevermind|correction\s*:|wrong\s+\w+|false\s+alarm|that\s+is\s+false|that['’]?s\s+false|is\s+false|not\s+true|untrue|fake|hoax|rumou?r|just\s+kidding|kidding|joking|j\/k|disregard|ignore\s+that|retract(?:ed)?|mistakenly|yesterday|last\s+(?:week|month|year|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|back\s+in\s+\d{4})\b|(?<!尚未|还未|未|没有|没)(?:已恢复|恢复正常|恢复了|恢复稳定|恢复中|恢复)|已修复|已处理|已回滚|已回落|回落|现在正常|已经好了|解除|消警|测试告警|请忽略|演练|模拟|压测|测试环境|预发环境|沙盒|误报|假警报|假消息|谣言|辟谣|开玩笑|玩笑|瞎说|胡说|撤回|作废|哦不对|看错了|搞错了|说错了|读错了|不是真的|上周|昨天|去年)/iu;
const HYPOTHETICAL_OR_QUESTION_RX =
  /(?:[?？]|(?:如果|假如|假设|假定|要是|万一|倘若|如若|若是|若|假使|设想|一旦|比如|比方|举例|例如|等到|的话|只要|除非|可能|也许|或许|大概|估计|预计|预期|预测|猜测|担心|恐怕|以防|防止|避免|预防|将来|明天|下周|以后|未来|先观察|看情况|阈值|配置|设置|设为|策略|是否|是不是|会不会|能不能|可不可以|难道|怎么办|如何处理|怎样应对|只是假设|假设一下)|(?:^|[，,：:\s])如(?=\p{Script=Han})|(?:记住|注意|切记|提醒|规则|约定|前提|条件)[：:，,\s]|(?:就|则|便)(?=回滚|切换|换|停|停止|暂停|触发|翻案|告警|报警|处理|升级|降级|考虑|采取|执行|启动|重做|重评估|撤销|放弃|改用|走)|(?:时|的时候)(?=[，,\s]|就|则|再|要|请|需要|必须|应该)|(?:吗|呢)(?=[，。！!？?\s]|$)|^\s*(?:should|were|had)\s+|\b(?:what\s+if|if\s+|when\s+|once\s+|unless\s+|until\s+|whenever\s+|before\s+|suppose|supposing|assuming|assume\s+that|hypothetically|in\s+case|in\s+the\s+event|in\s+theory|theoretically|let['’]?s\s+say|say\s+that|for\s+example|for\s+instance|whether|imagine\s+(?:if|that)?|might|may\s+(?:hit|reach|exceed|spike|jump|breach|surpass|rise|go|be)|probably|possibly|potentially|likely|unlikely|expected\s+to|forecast(?:ed)?\s+to|projected\s+to|predicted\s+to|worried\s+(?:about|that)|fear(?:ing)?\s+that|prevent(?:ing)?|avoid(?:ing)?|tomorrow|next\s+(?:week|month|quarter|year)|in\s+the\s+future|keep\s+watching|threshold|policy|config(?:ure|uration)?|set\s+up|add\s+a\s+monitor|remember\s*:|rule\s*:|how\s+(?:would|should|could)|what\s+(?:would|should|could|happens\s+if)|(?:would|could|should)\s+(?:we|you|it|this|that|they))\b|\b(?:e\.g\.|i\.e\.)(?!\w))/iu;

// Leading structured compound business/domain prefixes (e.g., `库存提醒：`, `预算预警：`) are
// the ONLY prefixes exempted from `HYPOTHETICAL_OR_QUESTION_RX` (standalone `提醒：` stays guarded).
const LEADING_COMPOUND_ALERT_PREFIX_RX =
  /^(?:库存|价格|预算|进度|门店|日程|成本|指标|销售|费用|客户)(?:提醒|预警|通知|变更|数据|告警|报警)\s*[:：]\s*/iu;

const STRUCTURED_ALERT_ENVELOPE_PREFIX_RX =
  /^(?:(?:库存|价格|预算|进度|门店|日程|成本|指标|销售|费用|客户)(?:提醒|预警|通知|变更|数据|告警|报警)|(?:(?:urgent|fresh|live|prod(?:uction)?)\s+)?(?:alert|telemetry(?:\s+(?:alert|update))?|notice|update|metric|probe\s+failed|incident\s+alert|monitor(?:ing)?\s+alert|最新监控|监控告警|实时告警|探针告警|遥测告警|提醒|预警|通知|变更|数据|告警|报警))\s*[:：]\s*/iu;
const ENVELOPE_QUALIFIER_PUNCT_RX = /[,，、—–…]|\.\.+/;

// Strictly CLOSED finite grammar enumerations (ZERO open wildcards) for `/api/runtime/turn`
// envelope head (before regex match) and tail (after regex match). Anything outside stays `needs_review`.
const CLOSED_ENVELOPE_HEAD_TOKENS = new Set([
  "eu", "us", "us-east", "us-west", "ap", "ap-south", "ap-east", "regional",
  "prod", "production", "canary", "primary", "replica", "relay", "edge", "api", "db", "cache", "cluster", "service",
  "主库", "从库", "灰度", "生产", "集群", "节点", "网关", "缓存", "服务",
]);
const STRICT_ENVELOPE_TAIL_WHITELIST_RX =
  /^(?:(?:(?:after|during)\s+(?:rollout|deploy(?:ment)?|release|migration)|(?:on|in)\s+(?:canary|prod|production|eu|us-east|us-west|ap-south|ap-east|primary|replica|cluster)|across\s+(?:two|three|four|five|all|[1-9]\d?)\s+regions?)\s*)?[!.。！]?$|^(?:了)?[!.。！]?$/iu;

export function isHypotheticalOrInterrogative(text: string): boolean {
  const candidate = LEADING_COMPOUND_ALERT_PREFIX_RX.test(text)
    ? text.replace(LEADING_COMPOUND_ALERT_PREFIX_RX, "")
    : text;
  return HYPOTHETICAL_OR_QUESTION_RX.test(candidate);
}

/**
 * Checks whether a `/api/runtime/turn` prompt satisfies the outer structural telemetry envelope
 * (bounded single clause, formal start-anchored header, no comma/dash/ellipsis qualifier, no retraction).
 */
export function isStructuredTelemetryEnvelope(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_REGEX_CLAUSE_CHARS) return false;
  if (ENVELOPE_QUALIFIER_PUNCT_RX.test(trimmed)) return false;
  if (RETRACTION_RX.test(trimmed)) return false;
  const clauses = splitEvidenceClauses(trimmed);
  if (clauses.length !== 1) return false;
  return STRUCTURED_ALERT_ENVELOPE_PREFIX_RX.test(clauses[0]);
}

function isStrictEnvelopeMatchBounds(clause: string, bodyOffset: number, matchStart: number, matchEnd: number): boolean {
  if (matchStart < bodyOffset) return false;
  const head = clause.slice(bodyOffset, matchStart).trim();
  if (head.length > 0) {
    const tokens = head.split(/\s+/).filter(Boolean);
    if (tokens.length > 2 || !tokens.every((t) => CLOSED_ENVELOPE_HEAD_TOKENS.has(t.toLowerCase()))) {
      return false;
    }
  }
  const tail = clause.slice(matchEnd).trim();
  if (tail.length === 0) return true;
  return STRICT_ENVELOPE_TAIL_WHITELIST_RX.test(tail);
}

function splitEvidenceClauses(text: string): string[] {
  const bounded = text.length > MAX_EVIDENCE_MATCH_CHARS ? text.slice(0, MAX_EVIDENCE_MATCH_CHARS) : text;
  const protectedText = bounded.replace(
    /\b(e\.g|i\.e|vs|etc)\./gi,
    (_, abbr: string) => `${abbr.replace(/\./g, "\u0001")}\u0001`,
  );
  const parts = protectedText
    .split(/(?<=[。！？!；;\n])|(?<=(?<!\d)\.(?!\d))|[()（）[\]]+/)
    .map((p) => p.replace(/\u0001/g, ".").trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) return [bounded.trim()];
  return parts.length > MAX_EVIDENCE_CLAUSES ? parts.slice(0, MAX_EVIDENCE_CLAUSES) : parts;
}

export function normalizeFlipText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Preprocesses an evidence string ONCE per reflection beat so built-in retraction, clause-split,
 * hypothetical, direction, and negation checks are never repeated across deliberations × conditions.
 */
export function prepareEvidenceForMatching(evidenceText: string): PreparedEvidence {
  const isOversized = evidenceText.length > MAX_EVIDENCE_MATCH_CHARS;
  const bounded = isOversized ? evidenceText.slice(0, MAX_EVIDENCE_MATCH_CHARS) : evidenceText;
  const tailSlice = isOversized ? evidenceText.slice(-1024) : "";
  const trimmed = bounded.trim();
  if (!trimmed) {
    return {
      rawLength: evidenceText.length,
      isOversized,
      retracted: false,
      hasEnvelopeHeader: false,
      envelopeBodyOffset: 0,
      envelopeBodyOffsetNorm: 0,
      clauses: [],
      hypotheticalCount: 0,
    };
  }

  const retracted = RETRACTION_RX.test(bounded) || (tailSlice.length > 0 && RETRACTION_RX.test(tailSlice));
  if (retracted) {
    return {
      rawLength: evidenceText.length,
      isOversized,
      retracted: true,
      hasEnvelopeHeader: false,
      envelopeBodyOffset: 0,
      envelopeBodyOffsetNorm: 0,
      clauses: [],
      hypotheticalCount: 0,
    };
  }

  const rawClauses = splitEvidenceClauses(bounded);
  let hypotheticalCount = tailSlice.length > 0 && isHypotheticalOrInterrogative(tailSlice) ? 1 : 0;
  const clauses: PreparedClause[] = new Array(rawClauses.length);
  for (let i = 0; i < rawClauses.length; i++) {
    const text = rawClauses[i];
    const safeText = text.length > MAX_REGEX_CLAUSE_CHARS ? text.slice(0, MAX_REGEX_CLAUSE_CHARS) : text;
    const isHyp = isHypotheticalOrInterrogative(safeText);
    if (isHyp) hypotheticalCount += 1;
    clauses[i] = {
      text,
      safeText,
      norm: normalizeFlipText(safeText),
      isHyp,
      evHigh: HIGH_DIRECTION_RX.test(safeText),
      evLow: LOW_DIRECTION_RX.test(safeText),
      evNeg: NEGATION_RX.test(safeText),
    };
  }

  let hasEnvelopeHeader = false;
  let envelopeBodyOffset = 0;
  let envelopeBodyOffsetNorm = 0;
  if (
    !isOversized &&
    evidenceText.trim().length <= MAX_REGEX_CLAUSE_CHARS &&
    clauses.length === 1 &&
    !ENVELOPE_QUALIFIER_PUNCT_RX.test(trimmed)
  ) {
    const m = STRUCTURED_ALERT_ENVELOPE_PREFIX_RX.exec(clauses[0].safeText);
    if (m) {
      hasEnvelopeHeader = true;
      envelopeBodyOffset = m[0].length;
      const mNorm = STRUCTURED_ALERT_ENVELOPE_PREFIX_RX.exec(clauses[0].norm);
      envelopeBodyOffsetNorm = mNorm ? mNorm[0].length : m[0].length;
    }
  }

  return {
    rawLength: evidenceText.length,
    isOversized,
    retracted: false,
    hasEnvelopeHeader,
    envelopeBodyOffset,
    envelopeBodyOffsetNorm,
    clauses,
    hypotheticalCount,
  };
}

function extractSignificantTokens(text: string): string[] {
  return tokenizeBilingualWords(text, {
    extraStopwords: CONDITION_STOPWORDS,
    unique: true,
  });
}

function hasPreparedContradiction(
  condFlags: { condHigh: boolean; condLow: boolean; condNeg: boolean },
  clause: PreparedClause,
): boolean {
  if (condFlags.condHigh && !condFlags.condLow && clause.evLow && !clause.evHigh) return true;
  if (condFlags.condLow && !condFlags.condHigh && clause.evHigh && !clause.evLow) return true;
  return condFlags.condNeg !== clause.evNeg;
}

function findUnnegatedSubstringSpan(normalizedEvidence: string, normalizedNeedle: string): [number, number] | null {
  if (!normalizedNeedle) return null;
  let idx = normalizedEvidence.indexOf(normalizedNeedle);
  while (idx !== -1) {
    const prefix = normalizedEvidence.slice(Math.max(0, idx - 28), idx);
    if (!NEGATION_PREFIX_RX.test(prefix)) {
      return [idx, idx + normalizedNeedle.length];
    }
    idx = normalizedEvidence.indexOf(normalizedNeedle, idx + normalizedNeedle.length);
  }
  return null;
}

export interface EvaluateFlipMatchOptions {
  regexBudget?: RegexTimeBudget;
  strictEnvelope?: boolean;
  prepared?: PreparedEvidence;
}

/**
 * Evaluates a Deliberation FlipCondition against preprocessed evidence in bounded O(C) time.
 * When `strictEnvelope` is true (freeform `/api/runtime/turn` chat), `"strict_pattern"` is emitted
 * ONLY if the entire prompt satisfies the closed head + match + tail structured telemetry grammar;
 * any freeform suffix/commentary downgrades strictly to `"loose_text"` (`needs_review` only).
 */
export function evaluateFlipConditionMatch(
  condition: FlipCondition,
  evidenceText: string,
  opts?: RegexTimeBudget | EvaluateFlipMatchOptions,
): FlipConditionMatchKind {
  const options: EvaluateFlipMatchOptions =
    opts && "remainingMs" in opts ? { regexBudget: opts } : (opts ?? {});
  const prepared = options.prepared ?? prepareEvidenceForMatching(evidenceText);
  if (prepared.retracted || prepared.clauses.length === 0) return "none";

  const condFlags = {
    condHigh: HIGH_DIRECTION_RX.test(condition.condition),
    condLow: LOW_DIRECTION_RX.test(condition.condition),
    condNeg: NEGATION_RX.test(condition.condition),
  };
  const otherClauseHasHypothetical = (matchedIdx: number): boolean =>
    prepared.isOversized || prepared.hypotheticalCount > (prepared.clauses[matchedIdx].isHyp ? 1 : 0);

  if (condition.evidencePattern && condition.evidencePattern.trim().length > 0) {
    const rawPattern = condition.evidencePattern.trim();
    const regexLiteral = /^\/(.+)\/([gimsuvy]*)$/.exec(rawPattern);
    const safeRegexSpec = regexLiteral
      ? getCompiledRegexSpec(regexLiteral[1], regexLiteral[2].replace(/[gy]/g, "") || "i")
      : null;
    if (regexLiteral && !safeRegexSpec) return "none";

    const eligibleIndices: number[] = [];
    for (let i = 0; i < prepared.clauses.length; i++) {
      if (!prepared.clauses[i].isHyp) eligibleIndices.push(i);
    }
    if (eligibleIndices.length === 0) return "none";

    const budget = options.regexBudget ?? { remainingMs: DEFAULT_BEAT_REGEX_BUDGET_MS };
    const regexSpans = safeRegexSpec
      ? runRegexExecOverClausesWithBudget(
          safeRegexSpec,
          eligibleIndices.map((idx) => prepared.clauses[idx].safeText),
          budget,
        )
      : null;
    if (safeRegexSpec && budget.exhausted) return "none";

    const normalizedPattern = safeRegexSpec ? "" : normalizeFlipText(rawPattern);
    const patFlags = safeRegexSpec
      ? null
      : {
          condHigh: HIGH_DIRECTION_RX.test(rawPattern),
          condLow: LOW_DIRECTION_RX.test(rawPattern),
          condNeg: NEGATION_RX.test(rawPattern),
        };
    let hasAmbiguousReviewHit = false;
    for (let k = 0; k < eligibleIndices.length; k++) {
      const i = eligibleIndices[k];
      const clause = prepared.clauses[i];
      const span = safeRegexSpec
        ? (regexSpans ? regexSpans[k] : null)
        : findUnnegatedSubstringSpan(clause.norm, normalizedPattern);
      if (!span) continue;
      if (hasPreparedContradiction(condFlags, clause) || (patFlags && hasPreparedContradiction(patFlags, clause))) {
        continue;
      }
      if (otherClauseHasHypothetical(i)) {
        hasAmbiguousReviewHit = true;
        continue;
      }
      if (options.strictEnvelope) {
        const matchSource = safeRegexSpec ? clause.safeText : clause.norm;
        const bodyOffset = safeRegexSpec ? prepared.envelopeBodyOffset : prepared.envelopeBodyOffsetNorm;
        if (!prepared.hasEnvelopeHeader || !isStrictEnvelopeMatchBounds(matchSource, bodyOffset, span[0], span[1])) {
          hasAmbiguousReviewHit = true;
          continue;
        }
      }
      return "strict_pattern";
    }
    return hasAmbiguousReviewHit ? "loose_text" : "none";
  }

  const normalizedCond = normalizeFlipText(condition.condition);
  let hasAmbiguousExactHit = false;
  for (let i = 0; i < prepared.clauses.length; i++) {
    const clause = prepared.clauses[i];
    if (clause.isHyp) continue;
    if (hasPreparedContradiction(condFlags, clause)) continue;
    const span = findUnnegatedSubstringSpan(clause.norm, normalizedCond);
    if (span !== null) {
      if (otherClauseHasHypothetical(i)) {
        hasAmbiguousExactHit = true;
        continue;
      }
      if (
        prepared.hasEnvelopeHeader &&
        isStrictEnvelopeMatchBounds(clause.norm, prepared.envelopeBodyOffsetNorm, span[0], span[1])
      ) {
        return "strict_pattern";
      }
      if (options.strictEnvelope) {
        hasAmbiguousExactHit = true;
        continue;
      }
      return "exact_condition";
    }
  }
  if (hasAmbiguousExactHit) return "loose_text";

  const condTokens = extractSignificantTokens(condition.condition);
  if (condTokens.length < 2) return "none";
  const required = Math.max(2, Math.ceil(condTokens.length * 0.75));
  for (let i = 0; i < prepared.clauses.length; i++) {
    const clause = prepared.clauses[i];
    if (clause.isHyp) continue;
    if (hasPreparedContradiction(condFlags, clause)) continue;
    let hits = 0;
    for (const tok of condTokens) {
      if (clause.norm.includes(tok)) hits += 1;
    }
    if (hits >= required) return "loose_text";
  }
  return "none";
}

export function matchesFlipCondition(condition: FlipCondition, evidenceText: string): boolean {
  const kind = evaluateFlipConditionMatch(condition, evidenceText);
  return kind === "strict_pattern" || kind === "exact_condition";
}

export function boundTriggerEvidence(text: string, maxChars = 1000): string {
  const trimmed = text.trim();
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, Math.max(0, maxChars - 3))}...`;
}
