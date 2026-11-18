import { createContext, useContext, useSyncExternalStore } from "react";

export const NotesThemeContext = createContext<"light" | "dark">("light");

export function usePortalAttributes() {
  return {
    "data-alice-notes-portal": "",
    "data-theme": useContext(NotesThemeContext),
  };
}

export const LayerContext = createContext<HTMLElement | null>(null);

export function useLayer(): HTMLElement | null {
  return useContext(LayerContext) ?? (typeof document === "undefined" ? null : document.body);
}

const dialogs: HTMLElement[] = [];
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
  return dialog ? dialog === container : true;
}

export function raiseLayer(dialog: HTMLElement): () => void {
  dialogs.push(dialog);
  notify();
  return () => {
    const index = dialogs.lastIndexOf(dialog);
    if (index < 0) return;
    dialogs.splice(index, 1);
    notify();
  };
}

const topDialog = () => dialogs.at(-1) ?? null;

export function useTopLayer(): HTMLElement | null {
  const layer = useLayer();
  return useSyncExternalStore(subscribe, topDialog, () => null) ?? layer;
}
