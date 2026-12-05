import type { NotePage } from "@t3tools/notes/core/types";
import type { SilanNoteBlockId } from "@t3tools/contracts/silan/domain";
import { useEffect, useRef, type RefObject } from "react";

import { subscribeSilanNoteTitleFocus, takePendingSilanNoteTitleFocus } from "./silanNotesStorage";

export function useSilanNoteFocus(input: {
  readonly viewportRef: RefObject<HTMLDivElement | null>;
  readonly page: NotePage;
  readonly readOnly: boolean;
  readonly focusBlockId?: SilanNoteBlockId | undefined;
}) {
  const { viewportRef, page, readOnly, focusBlockId } = input;
  const focusedBlockKeyRef = useRef<string | null>(null);
  const hasTargetBlock =
    focusBlockId !== undefined && Object.hasOwn(page.block_tree.by_id, focusBlockId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus the title DOM node once when a newly created note opens.
  useEffect(() => {
    if (readOnly) return;
    const focusIfPending = () => {
      if (!takePendingSilanNoteTitleFocus(page.id)) return;
      const titleEl = viewportRef.current?.querySelector<HTMLElement>(".doc__title");
      titleEl?.focus();
    };
    focusIfPending();
    return subscribeSilanNoteTitleFocus(focusIfPending);
  }, [page.id, readOnly, viewportRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll to and focus the linked note block once when opened from a memory source link.
  useEffect(() => {
    if (focusBlockId === undefined) {
      focusedBlockKeyRef.current = null;
      return;
    }
    if (!hasTargetBlock) return;
    const key = `${page.id}:${focusBlockId}`;
    if (focusedBlockKeyRef.current === key) return;
    const row = viewportRef.current?.querySelector<HTMLElement>(
      `.block[data-block-id="${CSS.escape(focusBlockId)}"]`,
    );
    if (!row) return;
    focusedBlockKeyRef.current = key;
    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollIntoView({ block: "center", behavior: reducedMotion ? "auto" : "smooth" });
    if (!reducedMotion && typeof row.animate === "function") {
      row.animate(
        [
          { backgroundColor: "color-mix(in oklab, var(--primary) 12%, transparent)" },
          { backgroundColor: "transparent" },
        ],
        { duration: 1600, easing: "ease-out" },
      );
    }
    if (!readOnly) {
      const editable = row.querySelector<HTMLElement>(".block__editable");
      editable?.focus({ preventScroll: true });
    }
  }, [focusBlockId, hasTargetBlock, page.id, readOnly, viewportRef]);
}
