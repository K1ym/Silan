import { createContext, useContext, useSyncExternalStore, type RefObject } from "react";

export const NotesThemeContext = createContext<"light" | "dark">("light");

export function usePortalAttributes() {
  return {
    "data-silan-notes-portal": "",
    "data-theme": useContext(NotesThemeContext),
  };
}

export const LayerContext = createContext<HTMLElement | null>(null);
export const PopoverParentContext = createContext<RefObject<HTMLElement | null> | null>(null);
export const NotesSurfaceContext = createContext<object | null>(null);

export function useLayer(): HTMLElement | null {
  return useContext(LayerContext) ?? (typeof document === "undefined" ? null : document.body);
}

const dialogs: Array<{ element: HTMLElement; surface: object | null }> = [];
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function isTopLayer(container: HTMLElement): boolean {
  const dialog = dialogs.at(-1);
  return dialog ? dialog.element === container : true;
}

export function raiseLayer(dialog: HTMLElement, surface: object | null): () => void {
  const entry = { element: dialog, surface };
  dialogs.push(entry);
  notify();
  return () => {
    const index = dialogs.lastIndexOf(entry);
    if (index < 0) return;
    dialogs.splice(index, 1);
    notify();
  };
}

export function useTopLayer(): HTMLElement | null {
  const layer = useLayer();
  const surface = useContext(NotesSurfaceContext);
  return useSyncExternalStore(
    subscribe,
    () => dialogs.findLast((dialog) => dialog.surface === surface)?.element ?? layer,
    () => null,
  );
}
