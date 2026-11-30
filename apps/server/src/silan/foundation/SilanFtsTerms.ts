import * as Schema from "effect/Schema";

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });

export const silanFtsTerms = (text: string): string[] =>
  Array.from(segmenter.segment(text.normalize("NFC").toLowerCase())).flatMap(
    ({ segment, isWordLike }) => (isWordLike && segment !== "" ? [segment] : []),
  );

const encodeTerms = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const quoteFtsLiteral = (term: string) => `"${term.replaceAll('"', '""')}"`;

export function silanFtsLiteralQuery(query: string) {
  const tokens = [...new Set(silanFtsTerms(query))].slice(0, 32);
  return tokens.length === 0
    ? undefined
    : { match: tokens.map(quoteFtsLiteral).join(" OR "), encoded: encodeTerms(tokens) };
}
