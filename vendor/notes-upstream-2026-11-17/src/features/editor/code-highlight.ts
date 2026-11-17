import { codeLanguage } from "../../core/code-languages";
import { escapeHtml } from "../../core/inline-content";

/* Code blocks, coloured by language, as Notion colours them.

   The grammars are a chunk of their own, fetched the first time a page draws
   a code block: most pages have none, and the app should not open slower for
   them. Until it arrives a block shows its code uncoloured; then every code
   block on screen is told once, and colours itself. */

type Highlight = (code: string, grammar: string) => string;

let highlight: Highlight | null = null;
let loading: Promise<void> | null = null;
const waiting = new Set<() => void>();

/** Fetches the grammars once; `ready` runs when they arrive. Returns a way to
 *  stop waiting, for a block that goes away first. */
export function whenHighlighterReady(ready: () => void): () => void {
  if (highlight) return () => undefined;
  waiting.add(ready);
  loading ??= import("./code-grammars")
    .then((module) => {
      highlight = module.highlight;
      const told = [...waiting];
      waiting.clear();
      for (const tell of told) tell();
    })
    .catch(() => {
      // Offline, or the chunk is gone after a deploy: code stays uncoloured,
      // and the next code block drawn tries again.
      loading = null;
    });
  return () => waiting.delete(ready);
}

export function highlighterReady(): boolean {
  return highlight !== null;
}

/** A code block's HTML. The text is exactly the block's — newlines are real
 *  newline characters, never `<br>` — so a caret offset counts the same in the
 *  model and in the DOM. A final newline gets a `<br>` after it, which no text
 *  offset sees, so the empty last line it starts is drawn and can take the
 *  caret. */
export function codeHtml(code: string, language: string | undefined): string {
  if (!code) return "";
  const grammar = codeLanguage(language).grammar;
  let html: string;
  try {
    html = grammar && highlight ? highlight(code, grammar) : escapeHtml(code);
  } catch {
    html = escapeHtml(code);
  }
  return code.endsWith("\n") ? `${html}<br>` : html;
}
