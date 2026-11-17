import { useCallback, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { imeComposing } from "../core/keyboard";

/** A row of controls that is one stop for Tab — a tablist's tabs, a
 *  toolbar's buttons — with the arrows, Home and End moving the focus along
 *  it, as the WAI patterns ask. The stop is the control that has the focus,
 *  else the selected tab, else the one last used, else the first. Tabs are
 *  shown as the focus reaches them (`activate`), since each view is drawn at
 *  once.
 *
 *  It writes `tabIndex` itself, after every render, so the controls inside
 *  must not set their own. */
export function useRovingFocus<T extends HTMLElement>({
  items = "button:not(:disabled)",
  orientation = "horizontal",
  activate = false,
}: {
  /** Which descendants take part. */
  items?: string;
  orientation?: "horizontal" | "vertical";
  activate?: boolean;
} = {}) {
  const ref = useRef<T | null>(null);
  const last = useRef<HTMLElement | null>(null);

  const list = useCallback(
    () => [...(ref.current?.querySelectorAll<HTMLElement>(items) ?? [])],
    [items],
  );

  useLayoutEffect(() => {
    const all = list();
    const stop = all.find((item) => item === document.activeElement)
      ?? all.find((item) => item.getAttribute("aria-selected") === "true")
      ?? all.find((item) => item === last.current)
      ?? all[0];
    for (const item of all) item.tabIndex = item === stop ? 0 : -1;
  });

  const onKeyDown = useCallback((event: KeyboardEvent<T>) => {
    if (imeComposing(event) || event.altKey || event.ctrlKey || event.metaKey) return;
    const all = list();
    const at = all.indexOf(event.target as HTMLElement);
    if (at < 0) return;
    const [back, forward] = orientation === "horizontal" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    let next: number;
    if (event.key === forward) next = (at + 1) % all.length;
    else if (event.key === back) next = (at - 1 + all.length) % all.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = all.length - 1;
    else return;
    event.preventDefault();
    const target = all[next];
    for (const item of all) item.tabIndex = item === target ? 0 : -1;
    last.current = target;
    target.focus();
    if (activate && target.getAttribute("aria-selected") !== "true") target.click();
  }, [activate, list, orientation]);

  const onFocus = useCallback((event: { target: EventTarget }) => {
    const target = event.target as HTMLElement;
    if (list().includes(target)) last.current = target;
  }, [list]);

  return { ref, onKeyDown, onFocus };
}
