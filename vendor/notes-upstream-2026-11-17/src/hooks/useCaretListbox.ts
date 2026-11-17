import { useLayoutEffect, useState } from "react";

/** A list that hangs off the caret — the slash menu, `@` and `[[`. The
 *  keyboard stays in the line, so the line (a multi-line textbox, which a
 *  combobox role would erase) names the list it drives and the option the
 *  arrows are on, as a combobox's field does. */
export function useCaretListbox(listId: string, activeId: string | undefined): void {
  const [line] = useState(() => {
    const focused = document.activeElement;
    return focused instanceof HTMLElement && focused.isContentEditable ? focused : null;
  });

  useLayoutEffect(() => {
    if (!line) return;
    line.setAttribute("aria-controls", listId);
    return () => {
      line.removeAttribute("aria-controls");
      line.removeAttribute("aria-activedescendant");
    };
  }, [line, listId]);

  useLayoutEffect(() => {
    if (!line) return;
    if (activeId) line.setAttribute("aria-activedescendant", activeId);
    else line.removeAttribute("aria-activedescendant");
  }, [activeId, line]);
}
