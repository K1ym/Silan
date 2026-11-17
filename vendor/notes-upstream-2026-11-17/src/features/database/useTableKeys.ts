import { useCallback, useLayoutEffect, useState, type KeyboardEvent, type RefObject } from "react";
import { imeComposing } from "../../core/keyboard";
import type { DatabaseProperty, NotePage, PropertyValue } from "../../core/types";
import { TITLE_COLUMN } from "./database-model";

interface Cell {
  row: string;
  column: string;
}

/** The types whose value Delete takes away, as Notion's do: words, picked
 *  options, a date, people. A status always has one; a picture is a file. */
const CLEARABLE = new Set<DatabaseProperty["type"]>(["text", "select", "multi_select", "date", "person"]);

/**
 * A table's cells driven by the keys, as Notion's are. Escape — or Enter,
 * putting down words — leaves a cell selected, ringed; the arrows and Tab
 * move the ring, Enter edits the cell under it (its words, its picker, the
 * row's name), typing starts in a cell of words, Delete empties it, ⌘C copies
 * what it shows, and Escape lets it go. The ring lives on the table's own
 * frame (`wrapRef`), which holds the focus while a cell is selected; each
 * cell is a `td[data-cell]` in a `tr[data-page-id]`.
 */
export function useTableKeys({
  wrapRef,
  rows,
  properties,
  readOnly,
  onStartRename,
  onSetProperty,
}: {
  wrapRef: RefObject<HTMLDivElement | null>;
  rows: readonly NotePage[];
  properties: readonly DatabaseProperty[];
  readOnly: boolean;
  onStartRename(pageId: string, caret?: "end" | "all" | number): void;
  onSetProperty(row: NotePage, propertyId: string, value: PropertyValue): void;
}) {
  const [active, setActive] = useState<Cell | null>(null);
  const columns = [TITLE_COLUMN, ...properties.map((property) => property.id)];

  const cellOf = useCallback((cell: Cell) => wrapRef.current?.querySelector<HTMLElement>(
    `tr[data-page-id="${CSS.escape(cell.row)}"] > td[data-cell="${CSS.escape(cell.column)}"]`,
  ) ?? null, [wrapRef]);

  // The ring is drawn on the cell itself, so the rows are not drawn again.
  useLayoutEffect(() => {
    const element = active ? cellOf(active) : null;
    if (!element) return undefined;
    element.classList.add("is-cell-active");
    element.scrollIntoView({ block: "nearest", inline: "nearest" });
    return () => element.classList.remove("is-cell-active");
  }, [active, cellOf, rows, properties]);

  /** Selects `cell`, the focus on the frame: its keys are the table's. */
  const select = useCallback((cell: Cell) => {
    setActive(cell);
    wrapRef.current?.focus({ preventScroll: true });
  }, [wrapRef]);

  const edit = (cell: Cell) => {
    const element = cellOf(cell);
    if (!element || readOnly) return;
    setActive(null);
    if (cell.column === TITLE_COLUMN) {
      onStartRename(cell.row, "end");
      return;
    }
    const field = element.querySelector<HTMLTextAreaElement | HTMLInputElement>("textarea, input:not([type=checkbox])");
    if (field) {
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
      return;
    }
    element.querySelector<HTMLElement>("button, [role=button]")?.click();
  };

  /** Leaving a cell's editor with Escape, or putting its words down with
   *  Enter, selects the cell — once the editor has let the focus go. */
  const onKeyDownCapture = (event: KeyboardEvent<HTMLElement>) => {
    if ((event.key !== "Escape" && event.key !== "Enter") || event.shiftKey || imeComposing(event)) return;
    const target = event.target as HTMLElement;
    if (target === wrapRef.current) return;
    const element = target.closest<HTMLElement>("td[data-cell]");
    const row = element?.closest<HTMLElement>("tr[data-page-id]")?.dataset.pageId;
    const column = element?.dataset.cell;
    if (!element || !row || !column) return;
    if (event.key === "Escape" && target.matches("textarea, input")) target.blur();
    // Once the key has done what the editor does with it.
    window.setTimeout(() => {
      const focused = document.activeElement;
      if (!focused || focused === document.body || !element.contains(focused)) select({ row, column });
    }, 0);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!active || event.target !== wrapRef.current || imeComposing(event)) return;
    const rowIndex = rows.findIndex((row) => row.id === active.row);
    const columnIndex = columns.indexOf(active.column);
    if (rowIndex < 0 || columnIndex < 0) {
      setActive(null);
      return;
    }
    const meta = event.metaKey || event.ctrlKey;
    const go = (rowAt: number, columnAt: number) => {
      event.preventDefault();
      const row = rows[Math.max(0, Math.min(rows.length - 1, rowAt))];
      const column = columns[Math.max(0, Math.min(columns.length - 1, columnAt))];
      if (row && column) setActive({ row: row.id, column });
    };
    const property = properties.find((item) => item.id === active.column);
    const row = rows[rowIndex];
    switch (event.key) {
      case "ArrowUp": return go(rowIndex - 1, columnIndex);
      case "ArrowDown": return go(rowIndex + 1, columnIndex);
      case "ArrowLeft": return go(rowIndex, columnIndex - 1);
      case "ArrowRight": return go(rowIndex, columnIndex + 1);
      case "Tab": {
        // Past a row's last cell, the next row's first — and back.
        const at = rowIndex * columns.length + columnIndex + (event.shiftKey ? -1 : 1);
        if (at < 0 || at >= rows.length * columns.length) return;
        return go(Math.floor(at / columns.length), at % columns.length);
      }
      case "Enter":
        event.preventDefault();
        edit(active);
        return;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        setActive(null);
        return;
      case "Backspace":
      case "Delete": {
        if (readOnly || !property || !CLEARABLE.has(property.type)) return;
        event.preventDefault();
        const value = row.properties?.[property.id];
        if (value !== undefined) onSetProperty(row, property.id, Array.isArray(value) ? [] : "");
        return;
      }
      default:
    }
    if (meta && event.key.toLowerCase() === "c") {
      event.preventDefault();
      void navigator.clipboard.writeText(cellOf(active)?.innerText.trim() ?? "");
      return;
    }
    // A character typed into a cell of words starts typing there, after
    // what it holds: the field takes the focus before the character lands.
    if (!meta && !event.altKey && event.key.length === 1 && property?.type === "text" && !readOnly) {
      const field = cellOf(active)?.querySelector<HTMLTextAreaElement>("textarea");
      if (!field) return;
      setActive(null);
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    }
  };

  /** The focus gone from the frame, a cell is no longer selected. */
  const onBlur = (event: { target: EventTarget; relatedTarget: EventTarget | null }) => {
    if (event.target === wrapRef.current && active) setActive(null);
  };

  return { onKeyDown, onKeyDownCapture, onBlur };
}
