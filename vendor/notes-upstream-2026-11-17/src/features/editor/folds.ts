import { useSyncExternalStore } from "react";
import app from "../../../schema";

/* List items folded to their own line, as Obsidian folds them: for this
   member alone — folding is a way of reading, never an edit, so it is no
   step of the page's history and anyone who may only read the page folds it
   too. They are the member's own records (schema.ts `folds`), one a line by
   its paragraph's id, so they follow the member to every device and a fold
   on one never writes over a fold on another. Every editor open (the page,
   the side peek) reads the one set. Where the records cannot be read — a
   published page's visitor — lines fold for as long as the window is open. */

let live: Awaited<ReturnType<typeof app.folds.live>> | null = null;
let opening: Promise<void> | null = null;
let folded: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function changed(next: ReadonlySet<string>): void {
  folded = next;
  listeners.forEach((listener) => listener());
}

/** Opens the member's folds the first time an editor asks for them. */
function open(): void {
  opening ??= app.folds.live().then((opened) => {
    live = opened;
    opened.subscribe((records) => changed(new Set(records.map((record) => record.id))));
  }, () => undefined);
}

/** Folds a line of `pageId`. */
export function fold(blockId: string, pageId: string): void {
  if (folded.has(blockId)) return;
  if (live) void live.put(blockId, { page: pageId }).catch(() => undefined);
  else changed(new Set([...folded, blockId]));
}

/** Unfolds lines; those not folded are let be. */
export function unfold(blockIds: readonly string[]): void {
  const shown = blockIds.filter((id) => folded.has(id));
  if (!shown.length) return;
  if (live) for (const id of shown) void live.delete(id).catch(() => undefined);
  else changed(new Set([...folded].filter((id) => !shown.includes(id))));
}

function subscribe(listener: () => void): () => void {
  open();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The lines this member has folded. */
export function useFoldedLines(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => folded, () => EMPTY);
}

const EMPTY: ReadonlySet<string> = new Set();
