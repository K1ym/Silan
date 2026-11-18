import { useEffect, useSyncExternalStore } from "react";
import type { LucideIcon } from "lucide-react";

interface Registry {
  propertyIcon(key: unknown): LucideIcon | undefined;
}

let registry: Registry | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

export function provideIcons(loaded: Registry): void {
  if (registry) return;
  registry = loaded;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The mark a column was given, once the marks are here; undefined until
 *  then, and for a key this build does not know. */
export function useColumnIcon(key: string | undefined): LucideIcon | undefined {
  const loaded = useSyncExternalStore(subscribe, () => registry);
  const wanted = Boolean(key) && !loaded;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Update the view when its asynchronous resource settles.
  useEffect(() => {
    if (wanted) loading ??= import("./property-icons.tsx").then(provideIcons);
  }, [wanted]);
  return loaded?.propertyIcon(key);
}
