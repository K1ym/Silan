import type { AnyRouter } from "@tanstack/react-router";

import { dispatchCommandPalette } from "../commandPaletteStore";
import { isSilanEntryPath, validateSilanSearch } from "../components/silan/SilanConversation.logic";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { isSilanCompanionPath } from "../silan/shell/silanCompanionNavigation";
import { silanEnvironmentSearch, silanHomeSearch } from "../silan/shell/silanSearch";
import {
  focusSilanComposer,
  readSilanRouteMemory,
  rememberSilanRouteSelection,
  setSilanActivePanel,
  silanEnvironmentSelectionAtom,
} from "../silan/shell/silanShellState";
import { silan } from "../state/silan";

function resolveSilanShortcutContext(router: AnyRouter) {
  const { pathname, search } = router.state.location;
  const routeMemory = readSilanRouteMemory();
  const onSilanSurface =
    isSilanEntryPath(pathname) ||
    pathname === "/notes" ||
    pathname === "/her" ||
    pathname === "/inbox" ||
    isSilanCompanionPath(pathname);
  const urlSearch = onSilanSurface
    ? validateSilanSearch((search ?? {}) as Record<string, unknown>)
    : {};
  const explicitEnvironmentId = onSilanSurface
    ? urlSearch.environmentId
    : routeMemory.explicitEnvironmentId;
  const selection = appAtomRegistry.get(silanEnvironmentSelectionAtom(explicitEnvironmentId));
  const resolvedEnvironmentId =
    selection.status === "select-environment" ? null : selection.environmentId;
  const activeConversationId =
    isSilanEntryPath(pathname) && urlSearch.conversationId !== undefined
      ? urlSearch.conversationId
      : resolvedEnvironmentId !== null
        ? routeMemory.conversationByEnvironment.get(resolvedEnvironmentId)
        : undefined;

  return {
    pathname,
    onSilanSurface,
    explicitEnvironmentId,
    resolvedEnvironmentId,
    activeConversationId,
    selection,
  };
}

export function openSilanHome(router: AnyRouter): void {
  const { explicitEnvironmentId, activeConversationId } = resolveSilanShortcutContext(router);
  setSilanActivePanel(null);
  dispatchCommandPalette({ _tag: "SetOpen", open: false });
  void router.navigate({
    to: "/",
    search: silanHomeSearch({
      explicitEnvironmentId,
      conversationId: activeConversationId,
    }),
  });
}

export function startNewSilanTopic(router: AnyRouter): void {
  const { explicitEnvironmentId, resolvedEnvironmentId } = resolveSilanShortcutContext(router);
  setSilanActivePanel(null);
  rememberSilanRouteSelection({
    explicitEnvironmentId,
    resolvedEnvironmentId,
    conversationId: undefined,
  });
  dispatchCommandPalette({ _tag: "SetOpen", open: false });
  void router
    .navigate({
      to: "/",
      search: silanHomeSearch({ explicitEnvironmentId }),
    })
    .then(() => {
      if (typeof requestAnimationFrame === "function") focusSilanComposer();
    });
}

export function canToggleSilanInbox(router: AnyRouter): boolean {
  const { resolvedEnvironmentId, selection } = resolveSilanShortcutContext(router);
  if (resolvedEnvironmentId === null || selection.status !== "ready") return false;
  const canViewMatters = appAtomRegistry.get(silan.mattersCapability(resolvedEnvironmentId));
  const canViewWork = appAtomRegistry.get(silan.workCapability(resolvedEnvironmentId));
  return canViewWork || canViewMatters;
}

export function toggleSilanInbox(router: AnyRouter): void {
  const { pathname, explicitEnvironmentId, resolvedEnvironmentId, activeConversationId } =
    resolveSilanShortcutContext(router);
  setSilanActivePanel(null);
  dispatchCommandPalette({ _tag: "SetOpen", open: false });
  if (pathname === "/inbox") {
    void router.navigate({
      to: "/",
      search: silanHomeSearch({
        explicitEnvironmentId,
        conversationId: activeConversationId,
      }),
    });
    return;
  }
  if (isSilanEntryPath(pathname) || pathname === "/notes") {
    rememberSilanRouteSelection({
      explicitEnvironmentId,
      resolvedEnvironmentId,
      conversationId: activeConversationId,
    });
  }
  void router.navigate({
    to: "/inbox",
    search: silanEnvironmentSearch(explicitEnvironmentId),
  });
}
