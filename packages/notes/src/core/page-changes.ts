import type { NotePage } from "./types.ts";

/* What a view derives from every page — the page list's tree, the links
   between pages, a database's rows — is made again from the last one where
   a change allows: a keystroke changes one page, and reading every page for
   it made each keystroke cost the whole workspace. */

const diffs = new WeakMap<
  Record<string, NotePage>,
  { before: Record<string, NotePage>; changed: readonly string[] | null }
>();

/** The pages whose object is not the same in `after` as in `before`, or null
 *  when a page came or went. Kept for the pair, since every view asks it. */
export function pageChanges(
  before: Record<string, NotePage>,
  after: Record<string, NotePage>,
): readonly string[] | null {
  const held = diffs.get(after);
  if (held?.before === before) return held.changed;
  let changed: string[] | null = [];
  const ids = Object.keys(after);
  if (ids.length !== Object.keys(before).length) {
    changed = null;
  } else {
    for (const id of ids) {
      const was = before[id];
      if (was === undefined) {
        changed = null;
        break;
      }
      if (was !== after[id]) changed.push(id);
    }
  }
  diffs.set(after, { before, changed });
  return changed;
}

/** A value made from every page, once per state of the workspace: from the
 *  last state's value where `patch` can say it from the pages that changed,
 *  else made whole (`build`). `patch` answers null where it cannot. */
export function derivedFromPages<T>(
  build: (pages: Record<string, NotePage>) => T,
  patch: (
    value: T,
    before: Record<string, NotePage>,
    after: Record<string, NotePage>,
    changed: readonly string[],
  ) => T | null,
): (pages: Record<string, NotePage>) => T {
  const made = new WeakMap<Record<string, NotePage>, T>();
  let last: { pages: Record<string, NotePage>; value: T } | null = null;
  return (pages) => {
    if (made.has(pages)) return made.get(pages)!;
    const changed = last ? pageChanges(last.pages, pages) : null;
    const value =
      (last && changed ? patch(last.value, last.pages, pages, changed) : null) ?? build(pages);
    made.set(pages, value);
    last = { pages, value };
    return value;
  };
}
