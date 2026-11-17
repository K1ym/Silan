import { useLayoutEffect, useState, type RefObject } from "react";

/* Every surface that takes the keyboard — a dialog, a popover, the drawer —
   gives it back, when it closes, to whatever had it when it opened. A surface
   opened from one that has closed since (Share, from an item of the page
   menu) gives it back where that one would have: the button that opened the
   menu. */

/** Each surface ever opened, and what had the focus when it opened. */
const openers = new WeakMap<Element, Element | null>();
/** The surfaces open now. */
const live = new WeakSet<Element>();

function returnTarget(from: Element | null): HTMLElement | null {
  let at = from;
  for (let hops = 0; at && hops < 8; hops += 1) {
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

/** The focus goes back to the opener only from inside the surface, or from
 *  nowhere: a press that closed it elsewhere keeps what it pressed.
 *
 *  It goes once React's commit is over: a commit puts the focus back where
 *  it was before it began — inside a surface still drawn while it leaves. */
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
  const [seen, setSeen] = useState(() => ({ open, opener: open ? document.activeElement : null }));
  if (seen.open !== open) setSeen({ open, opener: open ? document.activeElement : seen.opener });
  return seen.opener;
}

/** Holds `surface` open while `active`; closed or unmounted, it hands the
 *  focus back. `stays`: the element is still on the page once closed. */
export function useReturnFocus(active: boolean, surface: RefObject<HTMLElement | null>, opener: Element | null, stays = false): void {
  useLayoutEffect(() => {
    const element = surface.current;
    if (!active || !element) return;
    surfaceOpened(element, opener);
    return () => surfaceClosed(element, stays);
  }, [active, opener, stays, surface]);
}
