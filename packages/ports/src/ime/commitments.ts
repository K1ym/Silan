import type { CommitmentDirection } from "../../../contracts/src/index.ts";

export interface ExtractedCommitmentCandidate {
  readonly summary: string;
  readonly direction: CommitmentDirection;
  readonly ownerHint: string | null;
  readonly dueHint: string | null;
  readonly confidence: number;
  readonly evidenceQuote: string;
}

const ZH_DUE_RX =
  /(?:今天(?:之内|下班前|晚上|晚些时候)?|今晚|明天(?:上午|下午|晚上|前)?|后天(?:前)?|本周[一二三四五六日天]前?|下周[一二三四五六日天]?前?|周[一二三四五六日天]前?|礼拜[一二三四五六日天]前?|月底前|下班前|\d{1,2}月\d{1,2}[日号]前?)/;

const EN_DUE_RX =
  /\b(?:by\s+(?:today|tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|end\s+of\s+(?:day|week|month)|eod|eow|next\s+week|\d{1,2}[/-]\d{1,2})|tomorrow|tonight|next\s+week|this\s+(?:friday|monday|tuesday|wednesday|thursday|week)|before\s+(?:friday|monday|tuesday|wednesday|thursday|tomorrow|eod))\b/i;

const ZH_SELF_ACTION_RX =
  /(?:发给你|发你|给你发|发过去|确认一下|确认|同步给你|同步你|回复你|回你|发邮件|改好|整理好|提交|处理好|跟进|安排好|搞定|发一份|给到你|补发|寄给你|核对好)/;

const ZH_OTHER_ACTION_RX =
  /(?:发给我|发我|给我发|回复我|同步给我|提供给我|交给我|确认给我|发过来)/;

const ZH_SELF_COMMIT_RX =
  /(?:我|待会|回头|稍后|晚点|今晚|明天|后天|下周|周[一二三四五六日天]前?|礼拜[一二三四五六日天]前?|月底前|下班前|答应|承诺|保证|说好).{0,24}(?:发给你|发你|给你发|发过去|确认|同步给你|回复你|发邮件|改好|整理好|提交|处理好|跟进|安排|搞定|发一份|给到你|核对)/;

const ZH_OTHER_COMMIT_RX =
  /(?:^|[，,；;。！？\s])(?:你|他|她|对方|客户|老板|供应商|甲方|法务|财务|[\u4e00-\u9fa5]{1,4}(?:总|哥|姐|老师)).{0,14}(?:明天|后天|今晚|下周|周[一二三四五六日天]前?|月底前|答应|承诺|说好|会).{0,16}(?:发给我|发我|给我发|回复我|确认|提供|提交|同步给我|发过来)/;

const EN_SELF_COMMIT_RX =
  /\b(?:I'll|I\s+will|I'm\s+going\s+to|I\s+shall|I\s+promise\s+to|will\s+make\s+sure\s+to|let\s+me)\s+(?:send|share|confirm|email|reply|follow\s+up|deliver|submit|update|prepare|finish|finalize|review|check|schedule|arrange|provide)\b[^.!?\n]{0,160}/i;

const EN_OTHER_COMMIT_RX =
  /\b(?<owner>he|she|they|client|vendor|customer|legal|finance|[A-Z][a-z]{1,20})\s+(?:will|promised\s+to|agreed\s+to|needs\s+to)\s+(?:send|share|confirm|deliver|reply|provide|review|submit|approve)\b[^.!?\n]{0,160}/i;

function splitSentences(text: string): string[] {
  return text
    .split(/(?:[\n\r]+|(?<=[。！？!?；;])|(?<=\.)\s+)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);
}

function cleanSummary(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, 240);
}

function extractDueHint(sentence: string): string | null {
  const zh = ZH_DUE_RX.exec(sentence);
  if (zh) return zh[0].trim();
  const en = EN_DUE_RX.exec(sentence);
  if (en) return en[0].trim();
  return null;
}

/**
 * Deterministic bilingual commitment candidate extractor (0 LLM calls, ReDoS-safe).
 * Produces strictly read-only candidates; never mutates external state or executes actions.
 */
export function extractCommitmentCandidatesFromText(text: string): ExtractedCommitmentCandidate[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  const sentences = splitSentences(trimmed);
  const candidates: ExtractedCommitmentCandidate[] = [];
  const seenSummaries = new Set<string>();

  const pushCandidate = (cand: ExtractedCommitmentCandidate) => {
    const key = cand.summary.toLowerCase();
    if (seenSummaries.has(key)) return;
    seenSummaries.add(key);
    candidates.push(cand);
  };

  for (const sentence of sentences) {
    const dueHint = extractDueHint(sentence);

    const enSelf = EN_SELF_COMMIT_RX.exec(sentence);
    if (enSelf) {
      pushCandidate({
        summary: cleanSummary(enSelf[0]),
        direction: "owed_by_me",
        ownerHint: "self",
        dueHint,
        confidence: dueHint ? 0.88 : 0.78,
        evidenceQuote: sentence.slice(0, 500),
      });
      continue;
    }

    const enOther = EN_OTHER_COMMIT_RX.exec(sentence);
    if (enOther) {
      const owner = enOther.groups?.owner ?? null;
      pushCandidate({
        summary: cleanSummary(enOther[0]),
        direction: "owed_to_me",
        ownerHint: owner,
        dueHint,
        confidence: dueHint ? 0.85 : 0.75,
        evidenceQuote: sentence.slice(0, 500),
      });
      continue;
    }

    const hasSelfFirstPerson = /(?:^|[，,；;。！？\s])我/.test(sentence) || /发给你|发你|给你发|同步给你|回复你/.test(sentence);
    if (!hasSelfFirstPerson && (ZH_OTHER_COMMIT_RX.test(sentence) || (dueHint && ZH_OTHER_ACTION_RX.test(sentence)))) {
      pushCandidate({
        summary: cleanSummary(sentence),
        direction: "owed_to_me",
        ownerHint: null,
        dueHint,
        confidence: dueHint ? 0.85 : 0.74,
        evidenceQuote: sentence.slice(0, 500),
      });
      continue;
    }

    if (ZH_SELF_COMMIT_RX.test(sentence) || (dueHint && ZH_SELF_ACTION_RX.test(sentence))) {
      pushCandidate({
        summary: cleanSummary(sentence),
        direction: "owed_by_me",
        ownerHint: "self",
        dueHint,
        confidence: dueHint ? 0.88 : 0.76,
        evidenceQuote: sentence.slice(0, 500),
      });
    }
  }

  return candidates;
}

export function extractPrimaryImeCommitmentCandidate(text: string): ExtractedCommitmentCandidate | null {
  const all = extractCommitmentCandidatesFromText(text);
  return all[0] ?? null;
}
