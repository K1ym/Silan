import type { BlockKind } from "./types.ts";

/** What a line typed so far turns into when it is closed by a space, as
 *  Markdown writes it: a heading's `#`, a list's `-`, a quote's `>`, a
 *  fence's ```, a rule's `---`. The block registry shows each kind's first
 *  in the slash menu. */
export const BLOCK_SHORTCUTS: Readonly<Partial<Record<BlockKind, readonly string[]>>> = {
  heading1: ["#"],
  heading2: ["##"],
  heading3: ["###"],
  todo: ["[]", "[ ]", "- [ ]", "[x]", "[X]", "- [x]", "- [X]"],
  bullet: ["-", "*", "+"],
  numbered: ["1.", "1)"],
  quote: [">", '"', "|"],
  code: ["```"],
  divider: ["---", "___", "***"],
};

const SHORTCUTS = new Map(
  Object.entries(BLOCK_SHORTCUTS).flatMap(([kind, shortcuts]) =>
    (shortcuts ?? []).map((shortcut) => [shortcut, kind as BlockKind] as const),
  ),
);

export function blockShortcut(value: string): { kind: BlockKind; checked?: boolean } | null {
  const kind = SHORTCUTS.get(value);
  if (!kind) return null;
  if (kind !== "todo") return { kind };
  return { kind, checked: /x/i.test(value) };
}
