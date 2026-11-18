import { useLayoutEffect, useState } from "react";

import { imeComposing } from "../core/keyboard.ts";

export function useCaretListbox(
  listId: string,
  activeId: string | undefined,
  onCommit?: (activeId: string) => void,
): void {
  const [line] = useState(() => {
    const focused = typeof document === "undefined" ? null : document.activeElement;
    return focused && focused instanceof HTMLElement && focused.isContentEditable ? focused : null;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Associate the focused editor line with the portaled listbox and restore its ARIA attributes.
  useLayoutEffect(() => {
    if (!line) return;
    const previousControls = line.getAttribute("aria-controls");
    const previousActive = line.getAttribute("aria-activedescendant");
    line.setAttribute("aria-controls", listId);
    return () => {
      if (previousControls === null) line.removeAttribute("aria-controls");
      else line.setAttribute("aria-controls", previousControls);
      if (previousActive === null) line.removeAttribute("aria-activedescendant");
      else line.setAttribute("aria-activedescendant", previousActive);
    };
  }, [line, listId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tell assistive technology which portaled option the editor is driving.
  useLayoutEffect(() => {
    if (line?.getAttribute("aria-controls") !== listId) return;
    if (activeId) line.setAttribute("aria-activedescendant", activeId);
    else line.removeAttribute("aria-activedescendant");
  }, [activeId, line, listId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Listen for selection from the editor while the caret listbox is mounted.
  useLayoutEffect(() => {
    if (!line || !onCommit || !activeId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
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
  }, [activeId, line, onCommit]);
}
