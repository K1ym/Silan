import { useLayoutEffect, useState } from "react";

import { imeComposing } from "../core/keyboard.ts";

type Association = { listId: string; activeId: string | undefined };
const editors = new WeakMap<
  HTMLElement,
  {
    controls: string | null;
    active: string | null;
    lists: Association[];
  }
>();

function updateAssociation(line: HTMLElement) {
  const state = editors.get(line);
  if (!state) return;
  const top = state.lists.at(-1);
  const controls = top?.listId ?? state.controls;
  const active = top ? top.activeId : state.active;
  if (controls == null) line.removeAttribute("aria-controls");
  else line.setAttribute("aria-controls", controls);
  if (active == null) line.removeAttribute("aria-activedescendant");
  else line.setAttribute("aria-activedescendant", active);
}

export function useCaretListbox(
  listId: string,
  activeId: string | undefined,
  onCommit?: (activeId: string) => void,
): void {
  const [line] = useState(() => {
    const focused = typeof document === "undefined" ? null : document.activeElement;
    return focused && focused instanceof HTMLElement && focused.isContentEditable ? focused : null;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stack editor ARIA associations so overlapping portaled lists restore the surviving owner.
  useLayoutEffect(() => {
    if (!line) return;
    const state = editors.get(line) ?? {
      controls: line.getAttribute("aria-controls"),
      active: line.getAttribute("aria-activedescendant"),
      lists: [],
    };
    const entry: Association = { listId, activeId: undefined };
    state.lists.push(entry);
    editors.set(line, state);
    updateAssociation(line);
    return () => {
      state.lists.splice(state.lists.indexOf(entry), 1);
      updateAssociation(line);
      if (state.lists.length === 0) editors.delete(line);
    };
  }, [line, listId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Publish the active descendant only for the topmost editor association.
  useLayoutEffect(() => {
    if (!line) return;
    const entry = editors.get(line)?.lists.find((item) => item.listId === listId);
    if (entry) entry.activeId = activeId;
    updateAssociation(line);
  }, [activeId, line, listId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Listen for selection from the editor while the caret listbox is mounted.
  useLayoutEffect(() => {
    if (!line || !onCommit || !activeId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        line.getAttribute("aria-controls") !== listId ||
        event.key !== "Enter" ||
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        imeComposing(event)
      )
        return;
      event.preventDefault();
      onCommit(activeId);
    };
    line.addEventListener("keydown", onKeyDown);
    return () => line.removeEventListener("keydown", onKeyDown);
  }, [activeId, line, listId, onCommit]);
}
