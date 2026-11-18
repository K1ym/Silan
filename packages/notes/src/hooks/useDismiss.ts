import { useEffectEvent, useLayoutEffect, type RefObject } from "react";

import { imeComposing } from "../core/keyboard.ts";
import { isTopLayer } from "../layer.ts";

export type DismissReason = "escape" | "outside" | "scroll" | "tab";

const popovers = new WeakMap<HTMLElement, HTMLElement[]>();
const parents = new WeakMap<HTMLElement, RefObject<HTMLElement | null>>();

function descendsFrom(child: HTMLElement, ancestor: HTMLElement): boolean {
  let at = parents.get(child)?.current;
  while (at) {
    if (at === ancestor) return true;
    at = parents.get(at)?.current;
  }
  return false;
}

export function hasPopoverDescendant(layer: HTMLElement, element: HTMLElement): boolean {
  return popovers.get(layer)?.some((child) => descendsFrom(child, element)) ?? false;
}

export function useDismiss(
  active: boolean,
  layer: HTMLElement | null,
  ref: RefObject<HTMLElement | null>,
  onDismiss: (reason: DismissReason) => void,
  {
    closeOnScroll,
    group,
    parent,
    opener,
  }: {
    closeOnScroll: boolean;
    group?: string | undefined;
    parent: RefObject<HTMLElement | null> | null;
    opener: Element | null;
  },
): void {
  const dismiss = useEffectEvent(onDismiss);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Register the visible popover and remove its global dismissal listeners on close.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!active || !element || !layer) return;
    const stack = popovers.get(layer) ?? [];
    stack.push(element);
    popovers.set(layer, stack);
    if (parent) parents.set(element, parent);

    const isInside = (target: EventTarget | null) =>
      target instanceof Node &&
      (element.contains(target) ||
        stack.some((child) => descendsFrom(child, element) && child.contains(target)) ||
        (group !== undefined &&
          target instanceof Element &&
          target.closest("[data-pop-group]")?.getAttribute("data-pop-group") === group));

    const onPointerDown = (event: PointerEvent) => {
      if (isTopLayer(layer) && !isInside(event.target)) dismiss("outside");
    };
    const onScroll = (event: Event) => {
      if (closeOnScroll && isTopLayer(layer) && !isInside(event.target)) dismiss("scroll");
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        imeComposing(event) ||
        event.defaultPrevented ||
        !isTopLayer(layer) ||
        hasPopoverDescendant(layer, element) ||
        (stack.at(-1) !== element && !parents.has(element)) ||
        !(
          isInside(event.target) ||
          (event.target instanceof Node && opener?.contains(event.target))
        )
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      dismiss("escape");
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      stack.splice(stack.lastIndexOf(element), 1);
      parents.delete(element);
      if (stack.length === 0) popovers.delete(layer);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [active, closeOnScroll, group, layer, ref, parent, opener]);
}
