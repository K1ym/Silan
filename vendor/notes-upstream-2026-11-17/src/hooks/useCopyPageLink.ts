import { useCallback } from "react";
import { useUi } from "../app/ui-context";

/** A page's own address: this app's, landing on the page — a block, which is
 *  a page, lands on it in the page it is shown in. A paragraph's is its
 *  page's with the paragraph after a colon (`#page:paragraph`): opened, the
 *  page scrolls to it. */
export function pageUrl(pageId: string, paragraphId?: string): string {
  return `${window.location.origin}${window.location.pathname}#${pageId}${paragraphId ? `:${paragraphId}` : ""}`;
}

/** The paragraph a link's fragment lands on (`#page:paragraph`), if any. */
export function linkedParagraphId(hash: string): string | null {
  return hash.replace(/^#/, "").split(":")[1] || null;
}

/** Copies a page's link — or a paragraph's in it — and says whether it could:
 *  one way wherever a link is copied: its bar, its menus, the page list,
 *  Share, a paragraph's menu. */
export function useCopyPageLink(): (pageId: string, paragraphId?: string) => void {
  const { toast } = useUi();
  return useCallback((pageId: string, paragraphId?: string) => {
    void navigator.clipboard.writeText(pageUrl(pageId, paragraphId))
      .then(() => toast("Link copied to clipboard", "success"))
      .catch(() => toast("Could not copy that link", "error"));
  }, [toast]);
}
