import type {
  AudioMemoCommitment,
  AudioMemoDecision,
} from "../../../contracts/src/v03-sovereignty.ts";
import { extractCommitmentCandidatesFromText } from "../ime/commitments.ts";

const EN_FILLER_PHRASES_RX = /\b(?:you\s+know|i\s+mean|sort\s+of|kind\s+of)\s*,?\s*/gi;
const EN_FILLER_WORDS_RX = /(?:^|[\s,.;!?])(?:um+|uh+|er+|ah+|hmm+)(?=[,\s.!?]|$)/gi;
const ZH_FILLER_START_RX = /(^|[，。！？；,;!?\s])(?:(?:嗯+|呃+|啊+|那个+|就是说|然后呢|怎么说呢)[，,\s]*)+/gu;
const ZH_STUTTER_RX = /(那个|就是|然后|我|我们)(?:\s*[，,]?\s*\1)+/gu;

const ZH_DECISION_RX =
  /(?:最终决定|我们决定|拍板|确定采用|结论是|最终选择|达成共识|共识是|决定采用|定下来|同意采用|确定使用)/;
const EN_DECISION_RX =
  /\b(?:we\s+decided\s+to|final\s+decision|decision:|agreed\s+to\s+adopt|we\s+will\s+go\s+with|going\s+with|consensus\s+is|concluded\s+that|approved\s+the)\b/i;

function splitTranscriptSentences(text: string): string[] {
  return text
    .split(/(?:[\n\r]+|(?<=[。！？!?；;])|(?<=\.)\s+)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);
}

/**
 * Deterministic spoken-filler cleaner (Chinese & English).
 * Smooths hesitation fillers and repeated stutters while preserving facts, numbers, dates, and negations.
 */
export function cleanSpokenTranscript(rawTranscript: string): string {
  if (!rawTranscript || !rawTranscript.trim()) return "";

  let text = rawTranscript.replace(/\r\n/g, "\n").trim();

  // Remove repeated stutters first (e.g. "那个那个" -> "那个", "我我" -> "我")
  text = text.replace(ZH_STUTTER_RX, "$1");

  // Clean Chinese spoken hesitation fillers at clause boundaries
  text = text.replace(ZH_FILLER_START_RX, (_m, sep: string) => sep);

  // Clean English spoken hesitation fillers
  text = text.replace(EN_FILLER_PHRASES_RX, "");
  text = text.replace(EN_FILLER_WORDS_RX, (match) => {
    const first = match[0];
    return first && /[\s,.;!?]/.test(first) ? first : "";
  });

  // Clean stray duplicate punctuation & whitespace left behind
  text = text
    .replace(/[ \t]{2,}/g, " ")
    .replace(/([，。！？；,.!?])\s*\1+/g, "$1")
    .replace(/^[\s,，]+/, "")
    .replace(/([。！？!?])\s*([，,])/g, "$1")
    .replace(/\s+([,.;!?])/g, "$1")
    .trim();

  return text;
}

/**
 * Deterministically distills key decisions, commitment candidates, and summary bullets
 * from a cleaned spoken transcript (0 LLM calls).
 */
export function extractMeetingHighlights(cleanedTranscript: string): {
  summaryBullets: string[];
  decisions: AudioMemoDecision[];
  commitments: AudioMemoCommitment[];
} {
  const sentences = splitTranscriptSentences(cleanedTranscript);
  const decisions: AudioMemoDecision[] = [];
  const seenDecisions = new Set<string>();

  for (const sentence of sentences) {
    if (ZH_DECISION_RX.test(sentence) || EN_DECISION_RX.test(sentence)) {
      const summary = sentence.replace(/\s+/g, " ").trim().slice(0, 300);
      const key = summary.toLowerCase();
      if (!seenDecisions.has(key)) {
        seenDecisions.add(key);
        decisions.push({
          summary,
          evidenceQuote: sentence.slice(0, 500),
        });
      }
    }
  }

  const rawCommitments = extractCommitmentCandidatesFromText(cleanedTranscript);
  const commitments: AudioMemoCommitment[] = rawCommitments.slice(0, 32).map((c) => ({
    summary: c.summary,
    direction: c.direction,
    ownerHint: c.ownerHint,
    dueHint: c.dueHint,
    evidenceQuote: c.evidenceQuote,
  }));

  // Summary bullets: prioritize decisions + commitments + opening substantive points (deduped)
  const bullets: string[] = [];
  const seenBullets = new Set<string>();
  const addBullet = (line: string) => {
    const clean = line.replace(/\s+/g, " ").trim().slice(0, 300);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seenBullets.has(key) || bullets.length >= 6) return;
    seenBullets.add(key);
    bullets.push(clean);
  };

  for (const d of decisions) addBullet(d.summary);
  for (const c of commitments) addBullet(c.summary);
  for (const s of sentences) {
    if (bullets.length >= 5) break;
    addBullet(s);
  }

  return {
    summaryBullets: bullets,
    decisions: decisions.slice(0, 32),
    commitments,
  };
}
