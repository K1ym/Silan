import { codeLanguage } from "../../core/code-languages.ts";
import { escapeHtml } from "../../core/inline-content.ts";

type Highlight = (code: string, grammar: string) => string;

let highlight: Highlight | null = null;
let loading: Promise<void> | null = null;
const waiting = new Set<() => void>();

/** Fetches the grammars once; `ready` runs when they arrive. Returns a way to
 *  stop waiting, for a block that goes away first. */
export function whenHighlighterReady(ready: () => void): () => void {
  if (highlight) return () => undefined;
  waiting.add(ready);
  loading ??= import("./code-grammars.ts")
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
