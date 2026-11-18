import { createContext, useContext, useSyncExternalStore } from "react";

const empty: ReadonlySet<string> = new Set();

export function createReadingFolds(storage?: {
  read(pageId: string): readonly string[];
  write(pageId: string, ids: ReadonlySet<string>): void;
}) {
  const pages = new Map<string, ReadonlySet<string>>();
  const listeners = new Set<() => void>();
  const set = (pageId: string, ids: ReadonlySet<string>) => {
    pages.set(pageId, ids);
    storage?.write(pageId, ids);
    for (const listener of listeners) listener();
  };
  const get = (pageId: string) => {
    const held = pages.get(pageId);
    if (held) return held;
    const stored = storage?.read(pageId);
    const ids = stored?.length ? new Set(stored) : empty;
    pages.set(pageId, ids);
    return ids;
  };
  return {
    get,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    fold(pageId: string, blockId: string) {
      const folded = get(pageId);
      if (!folded.has(blockId)) set(pageId, new Set([...folded, blockId]));
    },
    unfold(pageId: string, blockIds: readonly string[]) {
      const folded = get(pageId);
      const next = new Set(folded);
      for (const id of blockIds) next.delete(id);
      if (next.size !== folded.size) set(pageId, next);
    },
  };
}

export const ReadingFoldsContext = createContext(createReadingFolds());

export function useReadingFolds(pageId: string) {
  const store = useContext(ReadingFoldsContext);
  const folded = useSyncExternalStore(
    store.subscribe,
    () => store.get(pageId),
    () => empty,
  );
  return { folded, fold: store.fold, unfold: store.unfold };
}
