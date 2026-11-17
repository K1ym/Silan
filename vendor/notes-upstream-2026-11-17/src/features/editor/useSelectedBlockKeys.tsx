import { useEffect } from "react";
import { createId } from "../../core/ids";
import { imeComposing } from "../../core/keyboard";
import { createBlock, orderedBlocks } from "../../core/block-tree";
import { inlineFromText, isWebAddress, MENTION_CHAR } from "../../core/inline-content";
import { linkifyContent } from "../../core/autolink";
import { embedFromUrl } from "../../core/embeds";
import type { InlineContent } from "../../core/types";
import { readBlocks, writeBlocks, type CopiedBlocks } from "./block-clipboard";
import {
  checkLines,
  extractFragment,
  indentBlocks,
  insertFragmentAfter,
  outdentBlocks,
  shiftBlocks,
  topLevelBlocks,
} from "./editor-commands";
import { editableWithin, focusAtEnd } from "./selection";
import type { Editor } from "./editor-state";
import type { useMedia } from "./useMedia";

/** A gallery's card in `root`, by its paragraph's id. */
function cardElement(root: HTMLElement | null, blockId: string): HTMLElement | null {
  return root?.querySelector<HTMLElement>(`.gallery__card[data-block-id="${CSS.escape(blockId)}"]`) ?? null;
}

/** Keys pressed while blocks are selected as blocks, as in Notion: the
 *  arrows move or grow the selection, Enter edits, Delete and Backspace
 *  delete, ⌘C/⌘X/⌘V copy, cut and paste them whole, ⌘D duplicates, Tab
 *  and Shift+Tab indent, ⌘⇧↑/↓ move them, Escape lets go. */
export function useSelectedBlockKeys(editor: Editor & Pick<ReturnType<typeof useMedia>, "placeFiles">): void {
  const {
    page, readOnly, tree, rows, blocksRef, blockSelection, setBlockSelection, selectedIds, setBlockMenu,
    executeOnBlocks, titleOf, deleteSelected, duplicateSelected, openMoveTo, anchorFor, pastedBlocks, adoptCutPages,
    placeFiles,
  } = editor;
  useEffect(() => {
    if (!blockSelection || readOnly || !selectedIds.length) return;
    const typing = (target: EventTarget | null) => {
      const element = target as HTMLElement | null;
      return Boolean(element?.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(element?.tagName ?? ""));
    };
    const reveal = (blockId: string) => {
      blocksRef.current?.querySelector(`[data-block-id="${CSS.escape(blockId)}"]`)?.scrollIntoView({ block: "nearest" });
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      // Selected blocks own the keyboard only while nothing else is taking
      // typing or menu keys — Backspace in the title must not delete blocks.
      if (imeComposing(event) || typing(event.target) || (event.target as Element | null)?.closest?.(".pop")) return;
      const meta = event.metaKey || event.ctrlKey;
      const key = event.key;
      const first = rows.findIndex((row) => row.block.id === selectedIds[0]);
      const last = rows.findIndex((row) => row.block.id === selectedIds.at(-1));
      if (key === "Escape") {
        // Not claimed: in the side peek, the same Escape also closes the
        // page, as SidePeek promises — the selection goes with it.
        setBlockSelection(null);
        return;
      }
      /* A gallery's card, alone selected: the arrows go across its grid, as
         they would across a picture grid — left and right a card at a time,
         up and down a row of them — and out of it, up or down, to the line
         before or after it; Enter opens it. */
      const card = selectedIds.length === 1 && !meta && !event.shiftKey ? cardElement(blocksRef.current, selectedIds[0]) : null;
      if (card && (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown" || key === "Enter")) {
        event.preventDefault();
        if (key === "Enter") {
          card.querySelector<HTMLElement>(".gallery__open")?.click();
          return;
        }
        const cards = [...(card.parentElement?.querySelectorAll<HTMLElement>(":scope > .gallery__card[data-block-id]") ?? [])];
        const index = cards.indexOf(card);
        const columns = Math.max(1, cards.filter((item) => item.offsetTop === cards[0].offsetTop).length);
        const step = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : key === "ArrowUp" ? -columns : columns;
        let nextId = cards[index + step]?.dataset.blockId;
        if (!nextId && (key === "ArrowUp" || key === "ArrowDown")) {
          // Past its first row or its last: the line before it, or after it.
          const edge = rows.findIndex((row) => row.block.id === cards[key === "ArrowUp" ? 0 : cards.length - 1]?.dataset.blockId);
          if (edge >= 0) nextId = rows[edge + (key === "ArrowUp" ? -1 : 1)]?.block.id;
        }
        if (nextId) {
          setBlockSelection({ anchor: nextId, focus: nextId });
          reveal(nextId);
        }
        return;
      }
      if (key === "ArrowUp" || key === "ArrowDown") {
        event.preventDefault();
        const down = key === "ArrowDown";
        if (meta && event.shiftKey) {
          executeOnBlocks(shiftBlocks(tree, selectedIds, down ? 1 : -1));
          return;
        }
        if (event.shiftKey) {
          const at = rows.findIndex((row) => row.block.id === blockSelection.focus);
          const next = rows[at + (down ? 1 : -1)];
          if (next) {
            setBlockSelection({ anchor: blockSelection.anchor, focus: next.block.id });
            reveal(next.block.id);
          }
          return;
        }
        const next = down ? rows[last + 1] ?? rows[last] : rows[first - 1] ?? rows[first];
        if (next) {
          setBlockSelection({ anchor: next.block.id, focus: next.block.id });
          reveal(next.block.id);
        }
        return;
      }
      // ⌘Enter: bulleted lines become to-dos, to-dos are ticked (checkLines).
      if (key === "Enter" && meta && !event.shiftKey) {
        const checked = checkLines(tree, selectedIds);
        if (checked) {
          event.preventDefault();
          executeOnBlocks(checked);
        }
        return;
      }
      if (key === "Enter" && !meta) {
        event.preventDefault();
        const element = editableWithin(blocksRef.current, blockSelection.focus);
        setBlockSelection(null);
        if (element) focusAtEnd(element);
        return;
      }
      if (key === "Backspace" || key === "Delete") {
        event.preventDefault();
        deleteSelected(selectedIds);
        return;
      }
      if (key === "Tab") {
        event.preventDefault();
        executeOnBlocks(event.shiftKey ? outdentBlocks(tree, selectedIds) : indentBlocks(tree, selectedIds));
        return;
      }
      if (!meta) return;
      const shortcut = key.toLowerCase();
      if (shortcut === "d") {
        event.preventDefault();
        duplicateSelected(selectedIds);
      } else if (shortcut === "a") {
        event.preventDefault();
        const lastRow = rows.at(-1);
        if (lastRow) setBlockSelection({ anchor: rows[0].block.id, focus: lastRow.block.id });
      } else if (shortcut === "p" && event.shiftKey) {
        event.preventDefault();
        openMoveTo(selectedIds);
      } else if (key === "/") {
        // ⌘/ opens the block menu for the selection, as in Notion.
        event.preventDefault();
        const anchor = anchorFor(selectedIds[0]);
        if (anchor) setBlockMenu({ ids: [...selectedIds], anchor });
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      // A menu acting on the selection and a Shift+click growing it keep it;
      // anything else lets it go.
      const target = event.target as Element | null;
      if (event.shiftKey || target?.closest(".pop")) return;
      /* A press on a selected block keeps the selection until it is known
         what it is: one that moves carries the blocks away (the editor's
         block move), one let go where it began is a click into the block,
         and lets them go. */
      const row = target?.closest<HTMLElement>("[data-block-id]");
      if (row && blocksRef.current?.contains(row) && selectedIds.includes(row.dataset.blockId ?? "")) {
        const { clientX: x, clientY: y } = event;
        const settle = (up: PointerEvent) => {
          window.removeEventListener("pointerup", settle, true);
          if (Math.hypot(up.clientX - x, up.clientY - y) < 4) setBlockSelection(null);
        };
        window.addEventListener("pointerup", settle, true);
        return;
      }
      setBlockSelection(null);
    };
    const copied = (cut: boolean): CopiedBlocks => ({ tree: extractFragment(tree, selectedIds), cut, source: page.id });
    const onCopy = (event: globalThis.ClipboardEvent) => {
      if (typing(event.target) || !event.clipboardData) return;
      event.preventDefault();
      writeBlocks(event.clipboardData, copied(false), titleOf);
    };
    const onCut = (event: globalThis.ClipboardEvent) => {
      if (typing(event.target) || !event.clipboardData) return;
      event.preventDefault();
      writeBlocks(event.clipboardData, copied(true), titleOf);
      deleteSelected(selectedIds, { cut: true });
    };
    /* Pasted with blocks selected, blocks land after them and are selected
       — a gallery's card selected, in the gallery. Files are uploaded there,
       one line each; an address alone is its link, a video's or a post's its
       card. */
    const onPaste = (event: globalThis.ClipboardEvent) => {
      if (typing(event.target) || !event.clipboardData) return;
      const text = event.clipboardData.getData("text/plain").trim();
      const html = event.clipboardData.getData("text/html");
      const files = [...event.clipboardData.files];
      const lastSelected = topLevelBlocks(tree, selectedIds).at(-1);
      if (files.length && lastSelected && !readBlocks(event.clipboardData)
        && (!text || (/<img\b/i.test(html) && !html.replace(/<[^>]*>/g, "").trim()))) {
        event.preventDefault();
        void placeFiles(files, { kind: "line", blockId: lastSelected.id, edge: "after" });
        return;
      }
      const lineId = createId("block");
      const embed = isWebAddress(text) ? embedFromUrl(text) : null;
      const words: InlineContent = embed ? [{ text: MENTION_CHAR, mention: { kind: "card", embed } }]
        : isWebAddress(text) ? linkifyContent(inlineFromText(text)) : inlineFromText(text);
      const pasted = pastedBlocks(event.clipboardData)
        ?? (text ? { incoming: null, fragment: { by_id: { [lineId]: createBlock(lineId, "text", { content: words }) } } } : null);
      const after = lastSelected;
      if (!pasted || !after) return;
      event.preventDefault();
      adoptCutPages(pasted.incoming, pasted.fragment, after.id);
      executeOnBlocks(insertFragmentAfter(tree, after.id, pasted.fragment));
      const roots = orderedBlocks(pasted.fragment);
      const lastRoot = roots.at(-1);
      if (roots[0] && lastRoot) setBlockSelection({ anchor: roots[0].id, focus: lastRoot.id });
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCut);
    document.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCut);
      document.removeEventListener("paste", onPaste);
    };
  }, [
    adoptCutPages, anchorFor, blockSelection, blocksRef, deleteSelected, duplicateSelected, executeOnBlocks,
    openMoveTo, page.id, pastedBlocks, placeFiles, readOnly, rows, selectedIds, setBlockMenu, setBlockSelection,
    titleOf, tree,
  ]);
}
