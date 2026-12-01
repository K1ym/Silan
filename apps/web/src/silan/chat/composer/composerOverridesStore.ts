import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { create } from "zustand";
import {
  INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
  type SilanComposerOverrideState,
} from "../../../components/silan/silanComposerPill.logic";

interface ComposerOverridesStoreState {
  readonly byScope: Readonly<Record<string, SilanComposerOverrideState>>;
  readonly write: (scopeKey: string, state: SilanComposerOverrideState) => void;
  readonly update: (
    scopeKey: string,
    updater: (prev: SilanComposerOverrideState) => SilanComposerOverrideState,
  ) => void;
  readonly remove: (scopeKey: string) => void;
}

function isInitialOverrideState(state: SilanComposerOverrideState): boolean {
  return (
    state.topicModel === null &&
    state.onceModel === null &&
    state.topicEffort === "default" &&
    state.onceEffort === null
  );
}

function applyScopeWrite(
  byScope: Readonly<Record<string, SilanComposerOverrideState>>,
  scopeKey: string,
  next: SilanComposerOverrideState,
): Readonly<Record<string, SilanComposerOverrideState>> {
  const prev = byScope[scopeKey] ?? INITIAL_SILAN_COMPOSER_OVERRIDE_STATE;
  if (next === prev) return byScope;
  if (isInitialOverrideState(next)) {
    if (!(scopeKey in byScope)) return byScope;
    const { [scopeKey]: _, ...rest } = byScope;
    return rest;
  }
  return { ...byScope, [scopeKey]: next };
}

const useComposerOverridesStore = create<ComposerOverridesStoreState>((set) => ({
  byScope: {},
  write: (scopeKey, next) =>
    set((store) => {
      const byScope = applyScopeWrite(store.byScope, scopeKey, next);
      return byScope === store.byScope ? store : { byScope };
    }),
  update: (scopeKey, updater) =>
    set((store) => {
      const prev = store.byScope[scopeKey] ?? INITIAL_SILAN_COMPOSER_OVERRIDE_STATE;
      const byScope = applyScopeWrite(store.byScope, scopeKey, updater(prev));
      return byScope === store.byScope ? store : { byScope };
    }),
  remove: (scopeKey) =>
    set((store) => {
      if (!(scopeKey in store.byScope)) return store;
      const { [scopeKey]: _, ...byScope } = store.byScope;
      return { byScope };
    }),
}));

export function composerOverrideScopeKey(
  environmentId: EnvironmentId,
  conversationId: SilanConversationId | null,
): string {
  return `${environmentId}:${conversationId ?? "__draft__"}`;
}

export function useComposerOverrideState(scopeKey: string): SilanComposerOverrideState {
  return useComposerOverridesStore(
    (store) => store.byScope[scopeKey] ?? INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
  );
}

export function readComposerOverrideState(scopeKey: string): SilanComposerOverrideState {
  return (
    useComposerOverridesStore.getState().byScope[scopeKey] ?? INITIAL_SILAN_COMPOSER_OVERRIDE_STATE
  );
}

export function writeComposerOverrideState(
  scopeKey: string,
  state: SilanComposerOverrideState,
): void {
  useComposerOverridesStore.getState().write(scopeKey, state);
}

export function updateComposerOverrideState(
  scopeKey: string,
  updater: (prev: SilanComposerOverrideState) => SilanComposerOverrideState,
): void {
  useComposerOverridesStore.getState().update(scopeKey, updater);
}

export function deleteComposerOverrideState(scopeKey: string): void {
  useComposerOverridesStore.getState().remove(scopeKey);
}
