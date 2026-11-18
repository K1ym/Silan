import { useLayoutEffect, useState, type RefObject } from "react";

const openers = new WeakMap<Element, Element | null>();
/** The surfaces open now. */
const live = new WeakSet<Element>();

function returnTarget(from: Element | null): HTMLElement | null {
  let at = from;
  const visited = new Set<Element>();
  while (at && !visited.has(at)) {
    visited.add(at);
    let surface: Element | null = at;
    while (surface && !openers.has(surface)) surface = surface.parentElement;
    if (!surface || live.has(surface)) {
      return at instanceof HTMLElement && at.isConnected && at !== document.body ? at : null;
    }
    at = openers.get(surface) ?? null;
  }
  return null;
}

export function surfaceOpened(surface: Element, opener: Element | null): void {
  openers.set(surface, opener);
  live.add(surface);
}

// React may restore focus to the closing element during the same commit.
export function surfaceClosed(surface: Element, stays = false): void {
  live.delete(surface);
  queueMicrotask(() => {
    if (live.has(surface)) return;
    const focused = document.activeElement;
    const target = returnTarget(openers.get(surface) ?? null);
    // One that stays on the page closed (the drawer is the docked list) is
    // no longer somewhere to hand the focus on from.
    if (stays) openers.delete(surface);
    if (focused && focused !== document.body && !surface.contains(focused)) return;
    target?.focus({ preventScroll: true });
  });
}

/** What had the focus the moment `open` became true — read as it renders,
 *  before anything inside the surface (an `autoFocus` field) can take it. */
export function useOpener(open: boolean): Element | null {
  const capture = () => ({
    open,
    opener: open && typeof document !== "undefined" ? document.activeElement : null,
  });
  const [seen, setSeen] = useState(capture);
  if (seen.open !== open) {
    const next = capture();
    setSeen(next);
    return next.opener;
  }
  return seen.opener;
}

export function useReturnFocus(
  active: boolean,
  surface: RefObject<HTMLElement | null>,
  opener: Element | null,
  stays = false,
): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track the mounted DOM surface so its opener can regain focus on close.
  useLayoutEffect(() => {
    const element = surface.current;
    if (!active || !element) return;
    surfaceOpened(element, opener);
    return () => surfaceClosed(element, stays);
  }, [active, opener, stays, surface]);
}
