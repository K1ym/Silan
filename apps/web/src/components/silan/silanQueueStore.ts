import { create } from "zustand";
import {
  INITIAL_SILAN_QUEUE_CLOUD_STATE,
  beginEditCloudItem,
  cancelEditCloudItem,
  dequeueCloudItem,
  enqueueCloudItem,
  markCloudItemStatus,
  mergeCloudItems,
  reorderCloudItem,
  saveEditCloudItem,
  selectCloudItem,
  toggleCloudExpanded,
  undoMergeCloudItems,
  updateEditCloudDraft,
  withdrawCloudItem,
  type SilanEnqueueInput,
  type SilanQueueCloudState,
  type SilanQueueTargetMention,
  type SilanQueuedMessage,
} from "./silanQueueCloud.logic";

const STORAGE_PREFIX = "silan.queueCloud.v1:";

function readPersistedQueue(scopeKey: string): ReadonlyArray<SilanQueuedMessage> {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.sessionStorage.getItem(`${STORAGE_PREFIX}${scopeKey}`);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is SilanQueuedMessage =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as SilanQueuedMessage).id === "string" &&
          typeof (item as SilanQueuedMessage).content === "string" &&
          typeof (item as SilanQueuedMessage).createdAt === "string",
      )
      .map((item, idx) => ({
        ...item,
        position: idx + 1,
        revision: typeof item.revision === "number" ? item.revision : 1,
        status: "queued" as const,
      }));
  } catch {
    return [];
  }
}

function writePersistedQueue(scopeKey: string, items: ReadonlyArray<SilanQueuedMessage>): void {
  if (typeof window === "undefined") return;
  try {
    const key = `${STORAGE_PREFIX}${scopeKey}`;
    if (items.length === 0) {
      window.sessionStorage.removeItem(key);
    } else {
      window.sessionStorage.setItem(key, JSON.stringify(items));
    }
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

export interface SilanQueueStoreState {
  readonly byScope: Readonly<Record<string, SilanQueueCloudState>>;
  readonly hydratedScopes: Readonly<Record<string, true>>;
  readonly lastLandedContentByScope: Readonly<Record<string, string | null>>;
  hydrateScope: (scopeKey: string) => void;
  enqueue: (
    scopeKey: string,
    item: Omit<SilanEnqueueInput, "createdAt"> & { readonly createdAt?: string },
  ) => void;
  toggleExpanded: (scopeKey: string, nextExpanded?: boolean) => void;
  selectItem: (scopeKey: string, id: string | null) => void;
  beginEdit: (scopeKey: string, id: string) => void;
  updateEditDraft: (scopeKey: string, nextDraft: string) => void;
  cancelEdit: (scopeKey: string) => void;
  saveEdit: (
    scopeKey: string,
    resolveTarget?: (content: string) => SilanQueueTargetMention | undefined,
  ) => void;
  withdraw: (scopeKey: string, id: string) => void;
  reorder: (scopeKey: string, id: string, direction: "up" | "down") => void;
  mergeAll: (scopeKey: string, mergedId: string, mergedCreatedAt: string) => void;
  undoMerge: (scopeKey: string) => void;
  markStatus: (scopeKey: string, id: string, status: SilanQueuedMessage["status"]) => void;
  dequeue: (scopeKey: string, id: string) => SilanQueuedMessage | null;
  markLandedContent: (scopeKey: string, content: string | null) => void;
  setMergedUndoSnapshot: (
    scopeKey: string,
    snapshot: ReadonlyArray<SilanQueuedMessage> | null,
  ) => void;
  replaceItemsFromServer: (scopeKey: string, items: ReadonlyArray<SilanQueuedMessage>) => void;
  mergeServerItemsPreservingLocal: (
    scopeKey: string,
    serverItems: ReadonlyArray<SilanQueuedMessage>,
  ) => void;
}

function updateScope(
  state: SilanQueueStoreState,
  scopeKey: string,
  updater: (prev: SilanQueueCloudState) => SilanQueueCloudState,
): Pick<SilanQueueStoreState, "byScope"> {
  const prev = state.byScope[scopeKey] ?? INITIAL_SILAN_QUEUE_CLOUD_STATE;
  const next = updater(prev);
  if (next === prev) return { byScope: state.byScope };
  if (next.items !== prev.items) {
    writePersistedQueue(scopeKey, next.items);
  }
  return {
    byScope: {
      ...state.byScope,
      [scopeKey]: next,
    },
  };
}

export const useSilanQueueStore = create<SilanQueueStoreState>((set, get) => ({
  byScope: {},
  hydratedScopes: {},
  lastLandedContentByScope: {},
  hydrateScope: (scopeKey) => {
    if (get().hydratedScopes[scopeKey]) return;
    const restored = readPersistedQueue(scopeKey);
    set((state) => ({
      hydratedScopes: { ...state.hydratedScopes, [scopeKey]: true },
      byScope:
        restored.length > 0 && !state.byScope[scopeKey]
          ? {
              ...state.byScope,
              [scopeKey]: { ...INITIAL_SILAN_QUEUE_CLOUD_STATE, items: restored },
            }
          : state.byScope,
    }));
  },
  enqueue: (scopeKey, item) =>
    set((state) =>
      updateScope(state, scopeKey, (prev) =>
        enqueueCloudItem(prev, {
          ...item,
          createdAt: item.createdAt ?? new Date().toISOString(),
        }),
      ),
    ),
  toggleExpanded: (scopeKey, nextExpanded) =>
    set((state) => updateScope(state, scopeKey, (prev) => toggleCloudExpanded(prev, nextExpanded))),
  selectItem: (scopeKey, id) =>
    set((state) => updateScope(state, scopeKey, (prev) => selectCloudItem(prev, id))),
  beginEdit: (scopeKey, id) =>
    set((state) => updateScope(state, scopeKey, (prev) => beginEditCloudItem(prev, id))),
  updateEditDraft: (scopeKey, nextDraft) =>
    set((state) => updateScope(state, scopeKey, (prev) => updateEditCloudDraft(prev, nextDraft))),
  cancelEdit: (scopeKey) =>
    set((state) => updateScope(state, scopeKey, (prev) => cancelEditCloudItem(prev))),
  saveEdit: (scopeKey, resolveTarget) =>
    set((state) => updateScope(state, scopeKey, (prev) => saveEditCloudItem(prev, resolveTarget))),
  withdraw: (scopeKey, id) =>
    set((state) => updateScope(state, scopeKey, (prev) => withdrawCloudItem(prev, id))),
  reorder: (scopeKey, id, direction) =>
    set((state) => updateScope(state, scopeKey, (prev) => reorderCloudItem(prev, id, direction))),
  mergeAll: (scopeKey, mergedId, mergedCreatedAt) =>
    set((state) =>
      updateScope(state, scopeKey, (prev) => mergeCloudItems(prev, mergedId, mergedCreatedAt)),
    ),
  undoMerge: (scopeKey) =>
    set((state) => updateScope(state, scopeKey, (prev) => undoMergeCloudItems(prev))),
  markStatus: (scopeKey, id, status) =>
    set((state) => updateScope(state, scopeKey, (prev) => markCloudItemStatus(prev, id, status))),
  dequeue: (scopeKey, id) => {
    const prev = get().byScope[scopeKey] ?? INITIAL_SILAN_QUEUE_CLOUD_STATE;
    const { nextState, removed } = dequeueCloudItem(prev, id);
    if (removed) {
      writePersistedQueue(scopeKey, nextState.items);
      set((state) => ({
        byScope: { ...state.byScope, [scopeKey]: nextState },
      }));
    }
    return removed;
  },
  markLandedContent: (scopeKey, content) =>
    set((state) => ({
      lastLandedContentByScope: { ...state.lastLandedContentByScope, [scopeKey]: content },
    })),
  setMergedUndoSnapshot: (scopeKey, snapshot) =>
    set((state) => {
      const prev = state.byScope[scopeKey] ?? INITIAL_SILAN_QUEUE_CLOUD_STATE;
      return {
        byScope: {
          ...state.byScope,
          [scopeKey]: { ...prev, mergedUndoSnapshot: snapshot },
        },
      };
    }),
  replaceItemsFromServer: (scopeKey, items) =>
    set((state) => {
      const prev = state.byScope[scopeKey] ?? INITIAL_SILAN_QUEUE_CLOUD_STATE;
      return {
        byScope: {
          ...state.byScope,
          [scopeKey]: {
            ...prev,
            items,
            expanded: items.length >= 2 ? prev.expanded : false,
            selectedId: items.some((item) => item.id === prev.selectedId) ? prev.selectedId : null,
            editingId: items.some((item) => item.id === prev.editingId) ? prev.editingId : null,
            mergedUndoSnapshot: items.length === 1 ? prev.mergedUndoSnapshot : null,
          },
        },
      };
    }),
  mergeServerItemsPreservingLocal: (scopeKey, serverItems) =>
    set((state) => {
      const prev = state.byScope[scopeKey] ?? INITIAL_SILAN_QUEUE_CLOUD_STATE;
      const serverIds = new Set(serverItems.map((item) => item.id));
      const localItems = prev.items.filter(
        (item) => item.source !== "server" && !serverIds.has(item.id),
      );
      const merged = [...serverItems, ...localItems].map((item, idx) =>
        item.position === idx + 1 ? item : { ...item, position: idx + 1 },
      );
      return {
        byScope: {
          ...state.byScope,
          [scopeKey]: {
            ...prev,
            items: merged,
            expanded: merged.length >= 2 ? prev.expanded : false,
            selectedId: merged.some((item) => item.id === prev.selectedId) ? prev.selectedId : null,
            editingId: merged.some((item) => item.id === prev.editingId) ? prev.editingId : null,
            mergedUndoSnapshot: merged.length === 1 ? prev.mergedUndoSnapshot : null,
          },
        },
      };
    }),
}));

export function selectSilanQueueState(
  byScope: Readonly<Record<string, SilanQueueCloudState>>,
  scopeKey: string,
): SilanQueueCloudState {
  return byScope[scopeKey] ?? INITIAL_SILAN_QUEUE_CLOUD_STATE;
}
