/** The plain title is authoritative. Discard stale title runs from clients that updated the title without its links. */

import {
  inlineFromText,
  inlinePlainText,
  normalizeInlineContent,
  sharedEnds,
  splitInlineContent,
} from "./inline-content.ts";
import type { InlineContent, InlineRun, NotePage } from "./types.ts";

const LINE_BREAKS = /[\r\n\u2028\u2029]+/g;

/** Runs as a name may hold them: words and their links, on one line (1, 3,
 *  4, 5). Neighbours alike are one run. */
/** A word as a label: its first letter capital — a colour's, a layout's. */
export function capitalized(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

export function titleRuns(value: unknown): InlineContent {
  const runs: InlineRun[] = [];
  // normalizeInlineContent drops anything that is not a run of words and any
  // link that is not http(s) or `#` (1, 4).
  for (const run of normalizeInlineContent(value)) {
    if (run.mention) continue;
    const link = run.marks?.link;
    runs.push({ text: run.text.replace(LINE_BREAKS, " "), ...(link ? { marks: { link } } : {}) });
  }
  return normalizeInlineContent(runs);
}

export function titleHasLinks(content: InlineContent): boolean {
  return content.some((run) => Boolean(run.marks?.link));
}

/** A name's words with their links: the runs stored with it when they read
 *  as exactly its words, else its plain words. */
export function pageTitleContent(
  page: Pick<NotePage, "title" | "title_content"> | undefined,
): InlineContent {
  const title = typeof page?.title === "string" ? page.title : "";
  const runs = titleRuns(page?.title_content);
  return titleHasLinks(runs) && inlinePlainText(runs) === title ? runs : inlineFromText(title);
}

/** What a name typed as `content` writes: its words, and its runs only while
 *  a link is among them. */
export function titleFields(content: InlineContent): {
  title: string;
  title_content: InlineContent | undefined;
} {
  const runs = titleRuns(content);
  return { title: inlinePlainText(runs), title_content: titleHasLinks(runs) ? runs : undefined };
}

/** Where a text offset may fall: never between the two halves of a letter
 *  written as a surrogate pair (an emoji), which would split it into two
 *  runs that each draw a broken half. */
function onLetter(text: string, offset: number, direction: -1 | 1): number {
  const code = text.charCodeAt(offset);
  const inside = offset > 0 && offset < text.length && code >= 0xdc00 && code <= 0xdfff;
  return inside ? offset + (direction < 0 ? -1 : 1) : offset;
}

/** `start`–`end` of a name replaced by `text` (6, 8): words put in where
 *  others were take the link of the first they replace; words put in between
 *  two stretches linked to one address join that link, and anywhere else —
 *  at a link's edge — they are words of their own. */
export function replaceInTitle(
  content: InlineContent,
  start: number,
  end: number,
  text: string,
): InlineContent {
  const [head, rest] = splitInlineContent(content, start);
  const [removed, tail] = splitInlineContent(rest, Math.max(0, end - start));
  const before = head.at(-1)?.marks?.link;
  const link = removed.length
    ? removed[0]?.marks?.link
    : before && before === tail[0]?.marks?.link
      ? before
      : undefined;
  const line = text.replace(LINE_BREAKS, " ");
  return titleRuns([
    ...head,
    ...(line ? [{ text: line, ...(link ? { marks: { link } } : {}) }] : []),
    ...tail,
  ]);
}

/** A name renamed as plain words keeps its links on the words the rename did
 *  not touch: the one stretch that changed is found from both ends, as a
 *  caret is kept when another person's words arrive. */
export function carriedTitle(before: InlineContent, title: string): InlineContent {
  const old = inlinePlainText(before);
  if (old === title) return before;
  const ends = sharedEnds(old, title);
  const start = onLetter(old, ends.prefix, -1);
  const end = onLetter(old, old.length - ends.suffix, 1);
  return replaceInTitle(before, start, end, title.slice(start, title.length - (old.length - end)));
}

/** What a plain rename writes (6, 7): the words as given, and the runs
 *  carried over while a link is left among them. A page whose name carries
 *  no link is renamed exactly as before links existed. */
export function renamedTitle(
  page: Pick<NotePage, "title" | "title_content"> | undefined,
  title: string,
): { title: string; title_content: InlineContent | undefined } {
  const before = pageTitleContent(page);
  if (!titleHasLinks(before)) return { title, title_content: undefined };
  const carried = carriedTitle(before, title);
  return {
    title,
    title_content:
      titleHasLinks(carried) && inlinePlainText(carried) === title ? carried : undefined,
  };
}
