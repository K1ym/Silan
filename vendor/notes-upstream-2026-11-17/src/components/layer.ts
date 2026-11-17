import { createContext, useContext, useSyncExternalStore } from "react";

/* A modal dialog draws over everything outside it and leaves all of it
   inert. So whatever floats — a menu, a tooltip, a toast — is drawn inside
   the dialog while one is open, or it would sit under the scrim, out of
   reach. */

/** The dialog a popover or tooltip was opened in. */
export const LayerContext = createContext<HTMLElement | null>(null);

export function useLayer(): HTMLElement {
  return useContext(LayerContext) ?? document.body;
}

const dialogs: HTMLElement[] = [];
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const topmost = () => dialogs.at(-1) ?? document.body;

/** `dialog` is the top layer until the returned function is called. */
export function raiseLayer(dialog: HTMLElement): () => void {
  dialogs.push(dialog);
  changed();
  return () => {
    const at = dialogs.lastIndexOf(dialog);
    if (at >= 0) dialogs.splice(at, 1);
    changed();
  };
}

/** The topmost open dialog, else the body: where a toast is drawn, whoever
 *  raised it. */
export function useTopLayer(): HTMLElement {
  return useSyncExternalStore(subscribe, topmost);
}
