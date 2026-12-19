/**
 * Shared bilingual (CJK + Latin) word tokenizer and locale helper built strictly
 * on Node.js built-in `Intl.Segmenter("zh", { granularity: "word" })` (module-level singleton).
 */

export const ZH_WORD_SEGMENTER = new Intl.Segmenter("zh", { granularity: "word" });

export const CJK_TEXT_RX = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;

/**
 * Strictly grammatical filler stopwords — NEVER includes directional comparators
 * (exceed/below/超过/低于) or negations (not/never/未/没/不).
 */
export const BILINGUAL_STOPWORDS: ReadonlySet<string> = new Set([
  // English grammatical fillers
  "the", "and", "for", "that", "with", "this", "from", "into", "when", "than", "then",
  "are", "was", "were", "will", "would", "could", "should", "have", "has", "been",
  "if", "is", "be", "to", "of", "in", "on", "at", "by", "as", "an", "or",
  // Chinese grammatical fillers
  "我们", "你们", "他们", "她们", "它们", "这个", "那个", "这些", "那些",
  "一个", "一些", "什么", "因为", "所以", "但是", "然后", "以及", "或者",
  "关于", "进行", "已经", "可以", "需要", "应该",
]);

const EDGE_PUNCT_RX = /^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu;
const HAS_WORD_CHAR_RX = /[\p{L}\p{N}]/u;

export function hasCjkText(text: string): boolean {
  return text.length > 0 && CJK_TEXT_RX.test(text);
}

export function detectPreferredLocale(text: string, explicit?: "zh" | "en"): "zh" | "en" {
  if (explicit === "zh" || explicit === "en") return explicit;
  return hasCjkText(text) ? "zh" : "en";
}

export interface TokenizeBilingualWordsOptions {
  minLength?: number;
  stopwords?: ReadonlySet<string>;
  extraStopwords?: ReadonlySet<string>;
  unique?: boolean;
}

/**
 * Tokenizes mixed CJK + Latin/alphanumeric text into normalized lowercase word tokens
 * using the module-level `Intl.Segmenter("zh", { granularity: "word" })` singleton.
 */
export function tokenizeBilingualWords(
  text: string,
  opts?: TokenizeBilingualWordsOptions,
): string[] {
  if (!text) return [];
  const minLength = Math.max(1, opts?.minLength ?? 2);
  const baseStopwords = opts?.stopwords ?? BILINGUAL_STOPWORDS;
  const extraStopwords = opts?.extraStopwords;
  const unique = opts?.unique === true;

  const normalized = text.normalize("NFKC").toLowerCase();
  const out: string[] = [];
  const seen = unique ? new Set<string>() : null;

  for (const part of ZH_WORD_SEGMENTER.segment(normalized)) {
    if (!part.isWordLike) continue;
    const token = part.segment.replace(EDGE_PUNCT_RX, "");
    if (token.length < minLength || !HAS_WORD_CHAR_RX.test(token)) continue;
    if (baseStopwords.has(token) || extraStopwords?.has(token)) continue;
    if (seen) {
      if (seen.has(token)) continue;
      seen.add(token);
    }
    out.push(token);
  }
  return out;
}
