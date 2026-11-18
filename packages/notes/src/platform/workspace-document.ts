import type { BlockKind } from "../core/types.ts";

export interface Found {
  pageId: string;
  excerpt?: string;
}

/** A paragraph found by its words: its page, its id, its kind and its words. */
export interface FoundLine {
  pageId: string;
  blockId: string;
  kind: BlockKind;
  text: string;
}
