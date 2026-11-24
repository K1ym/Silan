import { useAtomValue } from "@effect/atom-react";
import {
  resolveSilanEnvironment,
  resolveSilanHeaderState,
  summarizeSilanEnvironmentFacts,
  type SilanHeaderState,
  type SilanHeaderWorkInput,
} from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { useLocation } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useState } from "react";

import {
  isSilanEntryPath,
  validateSilanSearch,
} from "../../components/silan/SilanConversation.logic";
import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useDelegatedUnderParent, useVisibleThreadShells } from "../../state/entities";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { silan } from "../../state/silan";

export const silanEnvironmentSelectionAtom = Atom.family(
  (environmentId: EnvironmentId | undefined) =>
    Atom.make((get) => {
      const catalog = get(environmentCatalog.catalogValueAtom);
      return resolveSilanEnvironment({
        explicit: environmentId,
        primary: get(primaryEnvironmentIdAtom),
        catalogReady: catalog.isReady,
        environments: new Map(
          [...catalog.entries.keys()].map((id) => [id, get(silan.readinessAtom(id))]),
        ),
      });
    }),
);

export type SilanPanel = "history" | "understanding" | "matters" | "memory";

export const silanActivePanelAtom = Atom.make<SilanPanel | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("silan-active-panel"),
);

export function setSilanActivePanel(panel: SilanPanel | null): void {
  if (appAtomRegistry.get(silanActivePanelAtom) !== panel) {
    appAtomRegistry.set(silanActivePanelAtom, panel);
  }
}

export function toggleSilanActivePanel(panel: SilanPanel): void {
  const current = appAtomRegistry.get(silanActivePanelAtom);
  appAtomRegistry.set(silanActivePanelAtom, current === panel ? null : panel);
}

interface SilanRouteMemory {
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly conversationByEnvironment: ReadonlyMap<EnvironmentId, SilanConversationId>;
}

const silanRouteMemoryAtom = Atom.make<SilanRouteMemory>({
  explicitEnvironmentId: undefined,
  conversationByEnvironment: new Map(),
}).pipe(Atom.keepAlive, Atom.withLabel("silan-route-memory"));

export function rememberSilanRouteSelection(input: {
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly resolvedEnvironmentId: EnvironmentId | null;
  readonly conversationId: SilanConversationId | undefined;
}): void {
  const current = appAtomRegistry.get(silanRouteMemoryAtom);
  const existingConv =
    input.resolvedEnvironmentId === null
      ? undefined
      : current.conversationByEnvironment.get(input.resolvedEnvironmentId);
  const nextConvMap =
    input.resolvedEnvironmentId !== null && input.conversationId !== existingConv
      ? (() => {
          const map = new Map(current.conversationByEnvironment);
          if (input.conversationId === undefined) map.delete(input.resolvedEnvironmentId);
          else map.set(input.resolvedEnvironmentId, input.conversationId);
          return map;
        })()
      : current.conversationByEnvironment;
  if (
    current.explicitEnvironmentId === input.explicitEnvironmentId &&
    nextConvMap === current.conversationByEnvironment
  ) {
    return;
  }
  appAtomRegistry.set(silanRouteMemoryAtom, {
    explicitEnvironmentId: input.explicitEnvironmentId,
    conversationByEnvironment: nextConvMap,
  });
}

const lastSyncedAtAtom = Atom.family((environmentId: EnvironmentId) => {
  let lastReadyAt: string | null = null;
  return Atom.make((get) => {
    if (get(silan.readinessAtom(environmentId)).status === "ready") {
      lastReadyAt = new Date().toISOString();
    }
    return lastReadyAt;
  }).pipe(Atom.keepAlive, Atom.withLabel(`silan-last-synced-at:${environmentId}`));
});

const noLastSyncedAtAtom = Atom.make<string | null>(null);
const emptyWorksAtom = Atom.make(AsyncResult.initial<{ readonly works: ReadonlyArray<never> }>());

/** Minute-aligned local Date so day-period transitions update without per-second ticks. */
function useMinuteNow(): Date {
  const [now, setNow] = useState(() => new Date());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to local wall-clock minute boundaries while mounted
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const current = new Date();
      setNow(current);
      const msToNextMinute = 60_000 - (current.getSeconds() * 1_000 + current.getMilliseconds());
      timer = setTimeout(schedule, Math.max(1_000, msToNextMinute));
    };
    const start = new Date();
    const initialDelay = 60_000 - (start.getSeconds() * 1_000 + start.getMilliseconds());
    timer = setTimeout(schedule, Math.max(1_000, initialDelay));
    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  }, []);
  return now;
}

export function useSilanShellEnvironmentState() {
  const location = useLocation();
  const routeMemory = useAtomValue(silanRouteMemoryAtom);
  const onSilanSurface = isSilanEntryPath(location.pathname) || location.pathname === "/notes";
  const urlSearch = onSilanSurface
    ? validateSilanSearch(location.search as Record<string, unknown>)
    : {};
  const explicitEnvironmentId = onSilanSurface
    ? urlSearch.environmentId
    : routeMemory.explicitEnvironmentId;
  const selection = useAtomValue(silanEnvironmentSelectionAtom(explicitEnvironmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const activeConversationId =
    isSilanEntryPath(location.pathname) && urlSearch.conversationId !== undefined
      ? urlSearch.conversationId
      : environmentId !== null
        ? routeMemory.conversationByEnvironment.get(environmentId)
        : undefined;

  const lastSyncedAt = useAtomValue(
    environmentId === null ? noLastSyncedAtAtom : lastSyncedAtAtom(environmentId),
  );
  const now = useMinuteNow();
  const threads = useVisibleThreadShells();
  const delegatedUnderParentKeys = useDelegatedUnderParent();
  const workResult = useAtomValue(
    environmentId !== null && activeConversationId !== undefined && selection.status === "ready"
      ? silan.workAtom(environmentId, activeConversationId)
      : emptyWorksAtom,
  );
  const works: ReadonlyArray<SilanHeaderWorkInput> = AsyncResult.isSuccess(workResult)
    ? workResult.value.works
    : [];

  const envThreads =
    environmentId === null
      ? []
      : threads.filter((thread) => thread.environmentId === environmentId);

  const offline = environmentId !== null && selection.status === "offline";
  const facts = summarizeSilanEnvironmentFacts({
    now,
    offline,
    lastSyncedAt,
    threads: envThreads,
    works,
    delegatedUnderParentKeys,
  });
  const headerState: SilanHeaderState = resolveSilanHeaderState(facts);

  return {
    now,
    pathname: location.pathname,
    onSilanRoute: isSilanEntryPath(location.pathname),
    explicitEnvironmentId,
    environmentId,
    activeConversationId,
    selection,
    threads,
    delegatedUnderParentKeys,
    headerState,
  };
}
