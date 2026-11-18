import { useCallback, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { imeComposing } from "../core/keyboard.ts";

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Set the tabbable control after React commits the current list of items.
  useLayoutEffect(() => {
    const all = list();
    const stop =
      all.find((item) => item === document.activeElement) ??
      all.find((item) => item.getAttribute("aria-selected") === "true") ??
      all.find((item) => item === last.current) ??
      all[0];
    for (const item of all) item.tabIndex = item === stop ? 0 : -1;
  });

  const onKeyDown = useCallback(
    (event: KeyboardEvent<T>) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const all = list();
      const at = all.indexOf(event.target as HTMLElement);
      if (at < 0) return;
      if (imeComposing(event)) {
        if (event.key === "Enter" || event.key === " ") event.preventDefault();
        return;
      }
      const [back, forward] =
        orientation === "horizontal" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
      let next: number;
      if (event.key === forward) next = (at + 1) % all.length;
      else if (event.key === back) next = (at - 1 + all.length) % all.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = all.length - 1;
      else return;
      const target = all[next];
      if (!target) return;
      event.preventDefault();
      for (const item of all) item.tabIndex = item === target ? 0 : -1;
      last.current = target;
      target.focus();
      if (activate && target.getAttribute("aria-selected") !== "true") target.click();
    },
    [activate, list, orientation],
  );

  const onFocus = useCallback(
    (event: { target: EventTarget }) => {
      const target = event.target as HTMLElement;
      const all = list();
      if (all.includes(target)) {
        last.current = target;
        for (const item of all) item.tabIndex = item === target ? 0 : -1;
      }
    },
    [list],
  );

  return { ref, onKeyDown, onFocus };
}
