import { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanInferenceCategory,
  SilanMatter,
  SilanMemory,
  SilanMemoryId,
  SilanMemoryKind,
  SilanMessageId,
  SilanRevision,
  SilanSpaceId,
  SilanUnderstandingId,
  SilanUnderstandingScope,
  SilanWorkingRuleKey,
  SilanWorkingRuleValue,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanListUnderstandingResult,
  SilanMemoryChange,
  SilanUnderstandingChange,
} from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const environmentIdFromSearch = Schema.decodeUnknownOption(EnvironmentId);

export type SilanHerTab = "about" | "matters" | "decided" | "done";

export interface SilanHerSearch {
  readonly environmentId?: EnvironmentId;
  readonly tab?: SilanHerTab;
  readonly space?: string;
  readonly focus?: string;
}

export function validateSilanHerSearch(search: Record<string, unknown>): SilanHerSearch {
  const environmentId = Option.getOrUndefined(environmentIdFromSearch(search.environmentId));
  const rawTab = typeof search.tab === "string" ? search.tab : undefined;
  const tab: SilanHerTab | undefined =
    rawTab === "about" || rawTab === "matters" || rawTab === "decided" || rawTab === "done"
      ? rawTab
      : undefined;
  const space =
    typeof search.space === "string" && search.space.trim().length > 0
      ? search.space.trim()
      : undefined;
  const focus =
    typeof search.focus === "string" && search.focus.trim().length > 0
      ? search.focus.trim()
      : undefined;

  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(tab === undefined ? {} : { tab }),
    ...(space === undefined ? {} : { space }),
    ...(focus === undefined ? {} : { focus }),
  };
}

type SilanHerSpaceFilter =
  | { readonly kind: "all" }
  | { readonly kind: "global" }
  | { readonly kind: "space"; readonly spaceId: SilanSpaceId };

export function parseSilanHerSpaceFilter(raw: string | undefined): SilanHerSpaceFilter {
  if (!raw || raw === "all") return { kind: "all" };
  if (raw === "global") return { kind: "global" };
  return { kind: "space", spaceId: raw as SilanSpaceId };
}

export function handleSilanHerSearchKey(key: string): "filter" | "clear" | "ignore" {
  if (key === "Enter") return "filter";
  if (key === "Escape") return "clear";
  return "ignore";
}

export function resolveSilanHerDefaultRecordScope(
  spaceFilter: SilanHerSpaceFilter,
): SilanSpaceId | null {
  return spaceFilter.kind === "space" ? spaceFilter.spaceId : null;
}

export function buildSilanHerRecordMemoryChange(input: {
  readonly text: string;
  readonly spaceId: SilanSpaceId | null;
}): SilanMemoryChange | null {
  const trimmed = input.text.trim();
  if (!trimmed) return null;
  return {
    action: "record",
    text: trimmed,
    kind: "practical",
    origin: "userStated",
    ...(input.spaceId ? { spaceId: input.spaceId } : {}),
  };
}

export function resolveSilanHerStarterPrefill(input: {
  readonly text: string;
  readonly scope: "global" | "space";
  readonly spaceFilter: SilanHerSpaceFilter;
  readonly spaces: ReadonlyArray<Pick<SilanSpaceEntry, "id">>;
}): {
  readonly text: string;
  readonly spaceId: SilanSpaceId | null;
} {
  if (input.scope === "global") {
    return { text: input.text, spaceId: null };
  }
  const spaceId =
    input.spaceFilter.kind === "space" ? input.spaceFilter.spaceId : (input.spaces[0]?.id ?? null);
  return { text: input.text, spaceId };
}

function resolveMemorySpaceId(memory: Pick<SilanMemory, "reference">): SilanSpaceId | null {
  return memory.reference?.kind === "space" ? memory.reference.id : null;
}

export type SilanHerAboutItem =
  | {
      readonly itemKind: "memory";
      readonly key: string;
      readonly memoryId: SilanMemoryId;
      readonly revision: SilanRevision;
      readonly memoryKind: SilanMemoryKind;
      readonly text: string;
      readonly quote: string | null;
      readonly status: "active" | "candidate" | "paused";
      readonly origin: "userStated" | "silanInferred";
      readonly spaceId: SilanSpaceId | null;
      readonly spaceTitle: string | null;
      readonly conversationId: SilanConversationId | null;
      readonly fromTopicTitle: string | null;
      readonly createdAt: string;
      readonly updatedAt: string;
      readonly canInlineEdit: boolean;
      readonly canBlockCategory: false;
      readonly isFocused: boolean;
      readonly isPendingForget: boolean;
    }
  | {
      readonly itemKind: "understanding";
      readonly key: string;
      readonly understandingId: SilanUnderstandingId;
      readonly revision: SilanRevision;
      readonly scope: SilanUnderstandingScope;
      readonly text: string;
      readonly quote: string | null;
      readonly sourceMessageId: SilanMessageId;
      readonly status: "active" | "candidate" | "paused";
      readonly origin: "userStated" | "silanInferred" | "thirdPartyClaim";
      readonly confirmed: boolean;
      readonly ruleKey?: SilanWorkingRuleKey | undefined;
      readonly ruleValue?: SilanWorkingRuleValue | undefined;
      readonly spaceId: SilanSpaceId | null;
      readonly spaceTitle: string | null;
      readonly conversationId: SilanConversationId;
      readonly fromTopicTitle: string | null;
      readonly createdAt: string;
      readonly updatedAt: string;
      readonly canInlineEdit: boolean;
      readonly canBlockCategory: boolean;
      readonly isFocused: boolean;
      readonly isPendingForget: boolean;
    };

export interface SilanHerBlockedItem {
  readonly key: string;
  readonly understandingId: SilanUnderstandingId;
  readonly revision: SilanRevision;
  readonly scope: SilanUnderstandingScope;
  readonly text: string;
  readonly ruleKey?: SilanWorkingRuleKey | undefined;
  readonly ruleValue?: SilanWorkingRuleValue | undefined;
  readonly inferenceCategory?: SilanInferenceCategory | undefined;
  readonly spaceId: SilanSpaceId | null;
  readonly spaceTitle: string | null;
  readonly conversationId: SilanConversationId;
  readonly fromTopicTitle: string | null;
  readonly updatedAt: string;
}

export function buildSilanHerUnblockChange(
  item: Pick<SilanHerBlockedItem, "understandingId" | "revision">,
): SilanUnderstandingChange {
  return {
    action: "unblock",
    understandingId: item.understandingId,
    expectedRevision: item.revision,
  };
}

export type SilanHerForgetPayload =
  | {
      readonly kind: "memory";
      readonly key: string;
      readonly change: SilanMemoryChange;
    }
  | {
      readonly kind: "understanding";
      readonly key: string;
      readonly change: SilanUnderstandingChange;
    };

export function buildSilanHerForgetPayload(item: SilanHerAboutItem): SilanHerForgetPayload {
  if (item.itemKind === "memory") {
    return {
      kind: "memory",
      key: item.key,
      change: {
        action: "forget",
        memoryId: item.memoryId,
        expectedRevision: item.revision,
      },
    };
  }
  return {
    kind: "understanding",
    key: item.key,
    change: {
      action: "retract",
      understandingId: item.understandingId,
      expectedRevision: item.revision,
    },
  };
}

interface SilanHerForgetUnloadTarget {
  readonly addEventListener: (type: "pagehide" | "beforeunload", listener: () => void) => void;
  readonly removeEventListener: (type: "pagehide" | "beforeunload", listener: () => void) => void;
}

interface SilanHerForgetQueueDeps {
  readonly commitForget: (
    environmentId: EnvironmentId,
    payload: SilanHerForgetPayload,
  ) => Promise<void>;
  readonly openUndoToast: (args: {
    readonly key: string;
    readonly itemKind: SilanHerAboutItem["itemKind"];
    readonly onUndo: () => void;
    readonly onCommit: () => Promise<void>;
  }) => { readonly dismiss: () => void };
  readonly unloadTarget?: SilanHerForgetUnloadTarget | null | undefined;
}

interface PendingForgetEntry {
  readonly payload: SilanHerForgetPayload;
  toast: { readonly dismiss: () => void };
}

interface EnvironmentForgetState {
  readonly pending: Map<string, PendingForgetEntry>;
  readonly inFlight: Set<string>;
  readonly committed: Set<string>;
  readonly listeners: Set<() => void>;
  hiddenKeys: ReadonlySet<string>;
}

const EMPTY_HIDDEN_KEYS: ReadonlySet<string> = new Set();

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) {
    if (!b.has(value)) return false;
  }
  return true;
}

export function createSilanHerForgetQueue(deps: SilanHerForgetQueueDeps) {
  const environments = new Map<EnvironmentId, EnvironmentForgetState>();
  let unloadListenersAttached = false;

  const getOrCreateState = (environmentId: EnvironmentId): EnvironmentForgetState => {
    let state = environments.get(environmentId);
    if (!state) {
      state = {
        pending: new Map(),
        inFlight: new Set(),
        committed: new Set(),
        listeners: new Set(),
        hiddenKeys: EMPTY_HIDDEN_KEYS,
      };
      environments.set(environmentId, state);
    }
    return state;
  };

  const hasAnyPending = (): boolean => {
    for (const state of environments.values()) {
      if (state.pending.size > 0) return true;
    }
    return false;
  };

  const maybeCleanup = (environmentId: EnvironmentId, state: EnvironmentForgetState): void => {
    if (
      state.pending.size === 0 &&
      state.inFlight.size === 0 &&
      state.committed.size === 0 &&
      state.listeners.size === 0
    ) {
      environments.delete(environmentId);
    }
  };

  const rebuildAndNotify = (state: EnvironmentForgetState): void => {
    const nextSize = state.pending.size + state.inFlight.size + state.committed.size;
    const next: ReadonlySet<string> =
      nextSize === 0
        ? EMPTY_HIDDEN_KEYS
        : new Set([...state.pending.keys(), ...state.inFlight, ...state.committed]);
    if (setsEqual(state.hiddenKeys, next)) return;
    state.hiddenKeys = next;
    for (const listener of state.listeners) {
      listener();
    }
  };

  const syncUnloadListeners = (): void => {
    const target = deps.unloadTarget;
    if (!target) return;
    const needed = hasAnyPending();
    if (needed && !unloadListenersAttached) {
      target.addEventListener("pagehide", handleUnload);
      target.addEventListener("beforeunload", handleUnload);
      unloadListenersAttached = true;
    } else if (!needed && unloadListenersAttached) {
      target.removeEventListener("pagehide", handleUnload);
      target.removeEventListener("beforeunload", handleUnload);
      unloadListenersAttached = false;
    }
  };

  const commitPending = async (
    environmentId: EnvironmentId,
    key: string,
    entry: PendingForgetEntry,
    options: { readonly dismissToast: boolean },
  ): Promise<void> => {
    const state = environments.get(environmentId);
    if (!state || state.pending.get(key) !== entry) return;

    state.pending.delete(key);
    state.inFlight.add(key);
    syncUnloadListeners();
    rebuildAndNotify(state);

    if (options.dismissToast) {
      entry.toast.dismiss();
    }

    try {
      await deps.commitForget(environmentId, entry.payload);
    } catch (error) {
      if (environments.get(environmentId) === state) {
        state.inFlight.delete(key);
        rebuildAndNotify(state);
        maybeCleanup(environmentId, state);
      }
      throw error;
    }

    if (environments.get(environmentId) !== state) return;
    state.inFlight.delete(key);
    state.committed.add(key);
    rebuildAndNotify(state);
    maybeCleanup(environmentId, state);
  };

  const flushPending = (): void => {
    const queued: Array<{
      readonly environmentId: EnvironmentId;
      readonly key: string;
      readonly entry: PendingForgetEntry;
    }> = [];
    for (const [environmentId, state] of environments) {
      for (const [key, entry] of state.pending) {
        queued.push({ environmentId, key, entry });
      }
    }
    for (const { environmentId, key, entry } of queued) {
      void commitPending(environmentId, key, entry, { dismissToast: true }).catch(() => {
        // Best-effort unload flush; row state is already restored on failure.
      });
    }
  };

  function handleUnload(): void {
    flushPending();
  }

  return {
    getHiddenKeys: (environmentId: EnvironmentId): ReadonlySet<string> =>
      environments.get(environmentId)?.hiddenKeys ?? EMPTY_HIDDEN_KEYS,

    isHidden: (environmentId: EnvironmentId, key: string): boolean => {
      const state = environments.get(environmentId);
      if (!state) return false;
      return state.pending.has(key) || state.inFlight.has(key) || state.committed.has(key);
    },

    subscribe: (environmentId: EnvironmentId, listener: () => void): (() => void) => {
      const state = getOrCreateState(environmentId);
      state.listeners.add(listener);
      return () => {
        state.listeners.delete(listener);
        maybeCleanup(environmentId, state);
      };
    },

    schedule: (environmentId: EnvironmentId, item: SilanHerAboutItem): boolean => {
      const state = getOrCreateState(environmentId);
      if (
        state.pending.has(item.key) ||
        state.inFlight.has(item.key) ||
        state.committed.has(item.key)
      ) {
        return false;
      }

      const payload = buildSilanHerForgetPayload(item);
      const entry: PendingForgetEntry = {
        payload,
        toast: { dismiss: () => {} },
      };
      state.pending.set(item.key, entry);
      syncUnloadListeners();
      rebuildAndNotify(state);

      entry.toast = deps.openUndoToast({
        key: item.key,
        itemKind: item.itemKind,
        onUndo: () => {
          const current = environments.get(environmentId);
          if (!current || current.pending.get(item.key) !== entry) return;
          current.pending.delete(item.key);
          syncUnloadListeners();
          rebuildAndNotify(current);
          maybeCleanup(environmentId, current);
        },
        onCommit: () => commitPending(environmentId, item.key, entry, { dismissToast: false }),
      });
      return true;
    },

    pruneRemoved: (
      environmentId: EnvironmentId,
      presentKeys: ReadonlySet<string>,
      kind?: SilanHerAboutItem["itemKind"],
    ): void => {
      const state = environments.get(environmentId);
      if (!state || state.committed.size === 0) return;
      const prefix = kind === undefined ? null : `${kind}:`;
      let changed = false;
      for (const key of state.committed) {
        if (prefix !== null && !key.startsWith(prefix)) continue;
        if (!presentKeys.has(key)) {
          state.committed.delete(key);
          changed = true;
        }
      }
      if (!changed) return;
      rebuildAndNotify(state);
      maybeCleanup(environmentId, state);
    },

    flushPending,

    reset: (): void => {
      const openToasts: Array<{ readonly dismiss: () => void }> = [];
      for (const state of environments.values()) {
        for (const entry of state.pending.values()) {
          openToasts.push(entry.toast);
        }
        state.pending.clear();
        state.inFlight.clear();
        state.committed.clear();
        rebuildAndNotify(state);
      }
      environments.clear();
      syncUnloadListeners();
      for (const toast of openToasts) {
        toast.dismiss();
      }
    },
  };
}

interface SilanHerSpaceFilterChip {
  readonly id: string;
  readonly filterValue: string;
  readonly spaceId: SilanSpaceId | null;
  readonly title: string | null;
  readonly count: number;
}

interface SilanHerHeroStats {
  readonly rememberedCount: number;
  readonly noticedCount: number;
  readonly waitingCount: number;
}

function matchesFocusTarget(
  focus: string | undefined,
  kind: "memory" | "understanding",
  id: string,
): boolean {
  if (!focus) return false;
  return focus === `${kind}:${id}` || focus === id;
}

function matchesSpaceFilter(spaceId: SilanSpaceId | null, filter: SilanHerSpaceFilter): boolean {
  if (filter.kind === "all") return true;
  if (filter.kind === "global") return spaceId === null;
  return spaceId === filter.spaceId;
}

function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

export function resolveSilanWorkTimestamp(
  work: Pick<SilanWork, "approval" | "delegation" | "revokedAt" | "expiresAt">,
): string {
  return (
    work.delegation?.result?.verification?.at ??
    work.approval?.startedAt ??
    work.approval?.at ??
    work.revokedAt ??
    work.expiresAt
  );
}

function isWorkSelfApproved(work: Pick<SilanWork, "approval">): boolean {
  return work.approval?.by === "silan" && work.approval.decision === "selfApproved";
}

function isSilanWorkDone(work: Pick<SilanWork, "status" | "delegation">): boolean {
  if (work.status === "completed") return true;
  const res = work.delegation?.result?.status;
  return res === "executed" || res === "verified" || res === "userAccepted";
}

export function projectSilanHerAboutView(input: {
  readonly memories: ReadonlyArray<SilanMemory>;
  readonly understandings: ReadonlyArray<SilanListUnderstandingResult["entries"][number]>;
  readonly matters: ReadonlyArray<SilanMatter>;
  readonly works: ReadonlyArray<SilanWork>;
  readonly spaces: ReadonlyArray<Pick<SilanSpaceEntry, "id" | "title">>;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly spaceFilter: SilanHerSpaceFilter;
  readonly searchQuery: string;
  readonly focus?: string | undefined;
  readonly hiddenKeys?: ReadonlySet<string> | undefined;
}): {
  readonly stats: SilanHerHeroStats;
  readonly isEmptyAll: boolean;
  readonly heroLeadTexts: ReadonlyArray<string>;
  readonly spaceChips: ReadonlyArray<SilanHerSpaceFilterChip>;
  readonly waitingItems: ReadonlyArray<SilanHerAboutItem>;
  readonly listItems: ReadonlyArray<SilanHerAboutItem>;
  readonly blockedItems: ReadonlyArray<SilanHerBlockedItem>;
} {
  const spaceTitleById = new Map<SilanSpaceId, string>();
  for (const space of input.spaces) {
    spaceTitleById.set(space.id, space.title);
  }

  const allItems: SilanHerAboutItem[] = [];
  const blockedItems: SilanHerBlockedItem[] = [];

  for (const memory of input.memories) {
    if (memory.status === "superseded") continue;
    const key = `memory:${memory.id}`;
    const spaceId = resolveMemorySpaceId(memory);
    const spaceTitle = spaceId ? (spaceTitleById.get(spaceId) ?? null) : null;
    const fromTopicTitle = memory.conversationId
      ? (input.conversationTitles.get(memory.conversationId) ?? null)
      : null;
    allItems.push({
      itemKind: "memory",
      key,
      memoryId: memory.id,
      revision: memory.revision,
      memoryKind: memory.kind,
      text: memory.text,
      quote: memory.source ? memory.text : null,
      status: memory.status,
      origin: memory.origin,
      spaceId,
      spaceTitle,
      conversationId: memory.conversationId,
      fromTopicTitle,
      createdAt: memory.createdAt,
      updatedAt: memory.updatedAt,
      canInlineEdit: memory.status !== "candidate",
      canBlockCategory: false,
      isFocused: matchesFocusTarget(input.focus, "memory", memory.id),
      isPendingForget: input.hiddenKeys?.has(key) ?? false,
    });
  }

  for (const entry of input.understandings) {
    const { understanding, experience, blocked, expired } = entry;
    const spaceId = understanding.spaceId ?? null;
    const spaceTitle = spaceId ? (spaceTitleById.get(spaceId) ?? null) : null;
    const fromTopicTitle = input.conversationTitles.get(understanding.conversationId) ?? null;
    if (blocked) {
      blockedItems.push({
        key: `blocked:${understanding.id}`,
        understandingId: understanding.id,
        revision: understanding.revision,
        scope: understanding.scope,
        text: understanding.text,
        ...(understanding.ruleKey ? { ruleKey: understanding.ruleKey } : {}),
        ...(understanding.ruleValue ? { ruleValue: understanding.ruleValue } : {}),
        ...(understanding.inferenceCategory
          ? { inferenceCategory: understanding.inferenceCategory }
          : {}),
        spaceId,
        spaceTitle,
        conversationId: understanding.conversationId,
        fromTopicTitle,
        updatedAt: understanding.updatedAt,
      });
      continue;
    }
    if (understanding.status === "superseded" || understanding.status === "retracted") continue;
    if (expired && understanding.status === "candidate") continue;
    const key = `understanding:${understanding.id}`;
    const isRule = Boolean(understanding.ruleKey && understanding.ruleValue);
    allItems.push({
      itemKind: "understanding",
      key,
      understandingId: understanding.id,
      revision: understanding.revision,
      scope: understanding.scope,
      text: understanding.text,
      quote: experience.excerpt?.trim() ? experience.excerpt.trim() : null,
      sourceMessageId: experience.messageId,
      status: understanding.status,
      origin: understanding.origin,
      confirmed: understanding.confirmed,
      ...(understanding.ruleKey ? { ruleKey: understanding.ruleKey } : {}),
      ...(understanding.ruleValue ? { ruleValue: understanding.ruleValue } : {}),
      spaceId,
      spaceTitle,
      conversationId: understanding.conversationId,
      fromTopicTitle,
      createdAt: understanding.createdAt,
      updatedAt: understanding.updatedAt,
      canInlineEdit: !isRule && understanding.status !== "candidate",
      canBlockCategory: Boolean(
        isRule || understanding.inferenceCategory || understanding.status === "candidate",
      ),
      isFocused: matchesFocusTarget(input.focus, "understanding", understanding.id),
      isPendingForget: input.hiddenKeys?.has(key) ?? false,
    });
  }

  let rememberedCount = 0;
  let noticedCount = 0;
  let waitingCount = 0;
  let globalActivePausedCount = 0;
  const activePausedBySpace = new Map<SilanSpaceId, number>();
  const candidateBySpace = new Map<SilanSpaceId, number>();

  for (const item of allItems) {
    if (item.isPendingForget) continue;
    if (item.status === "candidate") {
      waitingCount += 1;
      if (item.spaceId) {
        candidateBySpace.set(item.spaceId, (candidateBySpace.get(item.spaceId) ?? 0) + 1);
      }
      continue;
    }
    const isUserRemembered =
      item.itemKind === "memory"
        ? item.origin === "userStated"
        : item.origin === "userStated" || item.confirmed;
    if (isUserRemembered) {
      rememberedCount += 1;
    } else {
      noticedCount += 1;
    }
    if (item.spaceId === null) {
      globalActivePausedCount += 1;
    } else {
      activePausedBySpace.set(item.spaceId, (activePausedBySpace.get(item.spaceId) ?? 0) + 1);
    }
  }

  const allActivePausedCount = rememberedCount + noticedCount;
  const spaceChips: SilanHerSpaceFilterChip[] = [
    {
      id: "all",
      filterValue: "all",
      spaceId: null,
      title: null,
      count: allActivePausedCount,
    },
    {
      id: "global",
      filterValue: "global",
      spaceId: null,
      title: null,
      count: globalActivePausedCount,
    },
  ];

  const seenSpaces = new Set<SilanSpaceId>();
  for (const space of input.spaces) {
    seenSpaces.add(space.id);
    const count = activePausedBySpace.get(space.id) ?? 0;
    const hasCandidates = (candidateBySpace.get(space.id) ?? 0) > 0;
    if (count > 0 || hasCandidates || input.spaces.length <= 6) {
      spaceChips.push({
        id: space.id,
        filterValue: space.id,
        spaceId: space.id,
        title: space.title,
        count,
      });
    }
  }
  for (const [spaceId, count] of activePausedBySpace) {
    if (seenSpaces.has(spaceId)) continue;
    spaceChips.push({
      id: spaceId,
      filterValue: spaceId,
      spaceId,
      title: spaceTitleById.get(spaceId) ?? spaceId.slice(0, 6),
      count,
    });
  }

  const q = normalizeQuery(input.searchQuery);
  const matchesQuery = (item: SilanHerAboutItem): boolean => {
    if (!q) return true;
    if (item.text.toLowerCase().includes(q)) return true;
    if (item.quote?.toLowerCase().includes(q)) return true;
    if (item.fromTopicTitle?.toLowerCase().includes(q)) return true;
    if (item.spaceTitle?.toLowerCase().includes(q)) return true;
    return false;
  };

  const waitingItems: SilanHerAboutItem[] = [];
  const listItems: SilanHerAboutItem[] = [];

  for (const item of allItems) {
    if (!matchesSpaceFilter(item.spaceId, input.spaceFilter)) continue;
    if (!matchesQuery(item)) continue;
    if (item.status === "candidate") {
      waitingItems.push(item);
    } else {
      listItems.push(item);
    }
  }

  blockedItems.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  waitingItems.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  listItems.sort((a, b) => {
    if (a.isFocused !== b.isFocused) return a.isFocused ? -1 : 1;
    if ((a.status === "paused") !== (b.status === "paused")) {
      return a.status === "paused" ? 1 : -1;
    }
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  const activeMattersCount = input.matters.filter((matter) => matter.status !== "abandoned").length;
  const decidedOrDoneWorksCount = input.works.filter(
    (work) => isWorkSelfApproved(work) || isSilanWorkDone(work),
  ).length;
  const isEmptyAll =
    allItems.length === 0 && activeMattersCount === 0 && decidedOrDoneWorksCount === 0;

  const heroLeadTexts = allItems
    .filter(
      (item) =>
        !item.isPendingForget &&
        item.status === "active" &&
        !(item.itemKind === "understanding" && item.ruleKey),
    )
    .slice(0, 2)
    .map((item) => item.text);

  return {
    stats: {
      rememberedCount,
      noticedCount,
      waitingCount,
    },
    isEmptyAll,
    heroLeadTexts,
    spaceChips,
    waitingItems,
    listItems,
    blockedItems,
  };
}

export function filterSilanHerWorks(input: {
  readonly works: ReadonlyArray<SilanWork>;
  readonly tab: "decided" | "done";
  readonly spaceFilter: SilanHerSpaceFilter;
  readonly searchQuery: string;
}): ReadonlyArray<SilanWork> {
  const q = normalizeQuery(input.searchQuery);
  return input.works
    .filter((work) => {
      const inTab = input.tab === "decided" ? isWorkSelfApproved(work) : isSilanWorkDone(work);
      if (!inTab) return false;
      const spaceId = work.spaceId ?? null;
      if (!matchesSpaceFilter(spaceId, input.spaceFilter)) return false;
      if (!q) return true;
      return (
        work.title.toLowerCase().includes(q) ||
        work.goal.toLowerCase().includes(q) ||
        (work.approval?.reason?.toLowerCase().includes(q) ?? false)
      );
    })
    .toSorted((a, b) => resolveSilanWorkTimestamp(b).localeCompare(resolveSilanWorkTimestamp(a)));
}
