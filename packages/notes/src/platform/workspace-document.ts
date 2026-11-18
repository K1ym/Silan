import { blocksInOrder } from "../core/block-tree.ts";
import { descendantPageIds } from "../core/page-tree.ts";
import { inlinePlainText } from "../core/inline-content.ts";
import type { BlockKind } from "../core/types.ts";
import { readPage, readProjected, type LocalPlane, type Reading } from "./plane.ts";

export type { Reading } from "./plane.ts";

export type { WorkspaceMutation } from "../core/types.ts";

export interface Found {
  pageId: string;
  excerpt?: string;
}

export interface FoundLine {
  pageId: string;
  blockId: string;
  kind: BlockKind;
  text: string;
}

export class WorkspaceDocument {
  private readonly plane: LocalPlane;

  constructor(plane: LocalPlane) {
    this.plane = plane;
  }

  get state() {
    return this.plane.getState();
  }

  openPage(id: string): Reading {
    return readPage(this.plane, id);
  }

  openBody(id: string): Reading {
    return this.openPage(id);
  }

  openHistory(_id: string): Reading {
    return readProjected();
  }

  openLinksTo(_id: string): Reading {
    return readProjected();
  }

  openRows(_id: string): Reading {
    return readProjected();
  }

  async loadSubtree(id: string): Promise<() => void> {
    await Promise.all([id, ...descendantPageIds(this.state.pages, id)].map(this.plane.readPage));
    return () => undefined;
  }

  blockStamp(pageId: string, blockId: string) {
    return this.plane.blockStamp(pageId, blockId);
  }

  async searchLines(query: string, limit: number): Promise<FoundLine[]> {
    const lower = query.toLocaleLowerCase();
    const lines: FoundLine[] = [];
    for (const page of Object.values(this.state.pages)) {
      if (page.archived) continue;
      for (const block of blocksInOrder(page.block_tree)) {
        const text = inlinePlainText(block.content);
        if (!text.toLocaleLowerCase().includes(lower)) continue;
        lines.push({ pageId: page.id, blockId: block.id, kind: block.kind, text });
        if (lines.length >= limit) return lines;
      }
    }
    return lines;
  }
}
