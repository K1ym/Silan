import { isFrame, isGallery, orderedBlocks } from "../../core/block-tree";
import type { Block, BlockTree } from "../../core/types";

export interface Rendered {
  /** A paragraph. (A block folded away is not drawn here at all: it is a
   *  sub-page's row in its page, for everyone.) */
  block: Block;
  depth: number;
  /** Position within the current run of numbered siblings. */
  index: number;
  /** A list item holding lines: it folds (`folded`, for this reader), its
   *  lines then no rows. */
  foldable?: boolean;
  folded?: boolean;
}

/** The lines a reader can fold: a list item's. */
const FOLDING: ReadonlySet<Block["kind"]> = new Set(["bullet", "numbered", "todo"]);

/** What the editor draws: paragraphs as rows, and groups and pages shown in
 *  place as frames around the rows they hold. */
export type Item =
  | { kind: "row"; row: Rendered }
  | {
    kind: "frame";
    node: Block;
    depth: number;
    /** What it holds; a folded group's, only the line it opens on — none
     *  when that line is its name. */
    items: Item[];
    folded: boolean;
  };

/** Depth-first order of the lines (`rows`), with list numbering restarted
 *  whenever a run of numbered siblings is interrupted — and the same rows
 *  nested in the blocks that hold them (`items`), for drawing. A block is not
 *  a line of its own: its paragraphs sit at its depth and number on as if it
 *  were not there.
 *
 *  A sub-page folded is folded for everyone: it is no longer drawn in place
 *  but stands on its row (composite.ts draws only the pages whose rows are
 *  shown). A group folded, for everyone too, keeps the line it opens on — its
 *  name, or else its first line, as it stands — and the rest are no rows,
 *  unless `folds` is false, as for an export, which reads every line. */
export function layout(
  tree: BlockTree,
  { folds = true, folded = NONE, gallery = false }: {
    folds?: boolean;
    folded?: ReadonlySet<string>;
    /** The page is a gallery: its own paragraphs are cards. */
    gallery?: boolean;
  } = {},
): { rows: Rendered[]; items: Item[] } {
  const rows: Rendered[] = [];
  const row = (block: Block, depth: number, index: number): Item => {
    const foldable = FOLDING.has(block.kind) && orderedBlocks(tree, block.id).length > 0;
    const drawn: Rendered = { block, depth, index, ...(foldable ? { foldable, folded: folds && folded.has(block.id) } : {}) };
    rows.push(drawn);
    return { kind: "row", row: drawn };
  };
  const visit = (parentId: string | null, depth: number, run: { value: number }): Item[] => {
    const items: Item[] = [];
    for (const block of orderedBlocks(tree, parentId)) {
      if (isFrame(block.kind)) {
        items.push(frame(block, depth, run));
        continue;
      }
      run.value = block.kind === "numbered" ? run.value + 1 : 0;
      const item = row(block, depth, run.value);
      items.push(item);
      // A list item folded by this reader is its own line alone.
      if (item.kind === "row" && item.row.folded) continue;
      items.push(...visit(block.id, depth + 1, { value: 0 }));
    }
    return items;
  };
  // A folded group keeps the line it opens on where it stands — its name, or
  // else its first line, as a Notion toggle keeps its own — and the rest of
  // its lines are no rows here.
  /* A gallery's paragraphs are its cards, one each, and what a paragraph
     holds is no card of its own: a list item's lines are read as the list
     again. A block inside is a card too, by its name; what it holds is
     opened from it. */
  const cards = (parentId: string | null, depth: number): Item[] => orderedBlocks(tree, parentId).map((child) => (
    isFrame(child.kind) ? { kind: "frame", node: child, depth, folded: false, items: [] } : row(child, depth, 0)
  ));
  const frame = (block: Block, depth: number, run: { value: number }): Item => {
    const folded = folds && block.kind === "group" && block.folded === true;
    if (isGallery(block) && folds) return { kind: "frame", node: block, depth, folded, items: folded ? [] : cards(block.id, depth) };
    if (!folded) return { kind: "frame", node: block, depth, folded, items: visit(block.id, depth, run) };
    const first = block.name ? undefined : orderedBlocks(tree, block.id)[0];
    const opening: Item[] = !first ? []
      : isFrame(first.kind) ? [frame(first, depth, run)]
      : [row(first, depth, (run.value = first.kind === "numbered" ? run.value + 1 : 0))];
    return { kind: "frame", node: block, depth, folded, items: opening };
  };
  return { rows, items: gallery && folds ? cards(null, 0) : visit(null, 0, { value: 0 }) };
}

const NONE: ReadonlySet<string> = new Set();
