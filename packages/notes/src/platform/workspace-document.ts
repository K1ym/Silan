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

  openRows(databaseId: string): Reading {
    let released = false;
    const queued = new Set<string>();
    const pending: string[] = [];
    let inFlight = 0;
    const maxConcurrency = 4;
    const maxHydrateRows = 32;
    let hydratedCount = 0;
    let resolveInitial: (() => void) | null = null;
    const ready = new Promise<void>((resolve) => {
      resolveInitial = resolve;
    });

    const settleIfIdle = () => {
      if (inFlight === 0 && pending.length === 0 && resolveInitial) {
        const done = resolveInitial;
        resolveInitial = null;
        done();
      }
    };

    const pump = () => {
      if (released) {
        settleIfIdle();
        return;
      }
      while (inFlight < maxConcurrency && pending.length > 0) {
        const rowId = pending.shift()!;
        inFlight += 1;
        void this.plane
          .readPage(rowId)
          .catch(() => undefined)
          .finally(() => {
            inFlight -= 1;
            if (!released) pump();
            settleIfIdle();
          });
      }
      settleIfIdle();
    };

    const enqueueUnread = () => {
      if (released || hydratedCount >= maxHydrateRows) return;
      const pages = this.state.pages;
      for (const page of Object.values(pages)) {
        if (hydratedCount >= maxHydrateRows) break;
        if (
          !page ||
          page.parent_id !== databaseId ||
          page.archived ||
          !page.body_unread ||
          queued.has(page.id)
        ) {
          continue;
        }
        queued.add(page.id);
        pending.push(page.id);
        hydratedCount += 1;
      }
      pump();
    };

    const unsubscribe = this.plane.subscribe(enqueueUnread);
    enqueueUnread();

    return {
      ready,
      release() {
        released = true;
        pending.length = 0;
        unsubscribe();
        settleIfIdle();
      },
    };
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
