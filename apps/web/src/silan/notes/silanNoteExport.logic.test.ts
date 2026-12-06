import { createBlock, newPage } from "@t3tools/notes/core/block-tree";
import { MENTION_CHAR } from "@t3tools/notes/core/inline-content";
import type { WorkspaceState } from "@t3tools/notes/core/types";
import { emptyWorkspace } from "@t3tools/notes/core/workspace-state";
import { describe, expect, it } from "vite-plus/test";

import { exportSilanNoteMarkdown } from "./silanNoteExport.logic";

describe("exportSilanNoteMarkdown", () => {
  it("preserves wikilink target page titles from the loaded workspace pages map", () => {
    const now = "2026-12-06T10:00:00.000Z";
    const targetPage = {
      ...newPage("page-target", "document", null, { author: "owner", now }, "root-target"),
      title: "Architecture Spec",
    };

    const sourceBase = newPage(
      "page-source",
      "document",
      null,
      { author: "owner", now },
      "root-source",
    );
    const linkBlock = createBlock("blk-link", "text", {
      parent_id: null,
      order: 1000,
      content: [
        { text: "See " },
        { text: MENTION_CHAR, mention: { kind: "page", page_id: targetPage.id } },
        { text: " for details." },
      ],
    });
    const sourcePage = {
      ...sourceBase,
      title: "Release Checklist",
      block_tree: {
        by_id: { [linkBlock.id]: linkBlock },
      },
    };

    const state: WorkspaceState = {
      ...emptyWorkspace(),
      pages: {
        [targetPage.id]: targetPage,
        [sourcePage.id]: sourcePage,
      },
    };

    const markdown = exportSilanNoteMarkdown({
      state,
      page: sourcePage,
      authorId: "env-1",
    });

    expect(markdown).toContain("Architecture Spec");
    expect(markdown).not.toContain("Untitled");

    const singlePageFallback = exportSilanNoteMarkdown({
      state: { ...emptyWorkspace(), pages: { [sourcePage.id]: sourcePage } },
      page: sourcePage,
      authorId: "env-1",
    });
    expect(singlePageFallback).toContain("Untitled");
  });
});
