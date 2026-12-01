import type { AnyRouter } from "@tanstack/react-router";

import { dispatchCommandPalette } from "../commandPaletteStore";
import { isSilanEntryPath, validateSilanSearch } from "../components/silan/SilanConversation.logic";
import {
  getAppModalReturnThreadTarget,
  isAppModalPage,
} from "../components/sidebar/mainAppLocation";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { isSilanCompanionPath } from "../silan/shell/silanCompanionNavigation";
import { silanEnvironmentSearch, silanHomeSearch } from "../silan/shell/silanSearch";
// Namespace import: tests partially mock silanShellState, and named imports would fail to link.
import * as silanShellState from "../silan/shell/silanShellState";
import { silan } from "../state/silan";

function isSilanSurfacePath(pathname: string): boolean {
  return (
    isSilanEntryPath(pathname) ||
    pathname === "/notes" ||
    pathname === "/notes/" ||
    pathname === "/her" ||
    pathname === "/her/" ||
    pathname === "/inbox" ||
    pathname === "/inbox/" ||
    isSilanCompanionPath(pathname)
  );
}

export function isSilanSurfaceRoute(router: AnyRouter): boolean {
  const pathname = router.state.location?.pathname ?? router.state.matches.at(-1)?.pathname ?? "";
  if (isSilanSurfacePath(pathname)) return true;
  if (isAppModalPage(pathname)) return getAppModalReturnThreadTarget() === null;
  return false;
}

function resolveSilanShortcutContext(router: AnyRouter) {
  const { pathname, search } = router.state.location;
  const routeMemory = silanShellState.readSilanRouteMemory();
  const onSilanSurface = isSilanSurfacePath(pathname);
  const urlSearch = onSilanSurface
    ? validateSilanSearch((search ?? {}) as Record<string, unknown>)
    : {};
  const explicitEnvironmentId = onSilanSurface
    ? urlSearch.environmentId
    : routeMemory.explicitEnvironmentId;
  const selection = appAtomRegistry.get(
    silanShellState.silanEnvironmentSelectionAtom(explicitEnvironmentId),
  );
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
  silanShellState.setSilanActivePanel(null);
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
  silanShellState.setSilanActivePanel(null);
  silanShellState.rememberSilanRouteSelection({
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
      if (typeof requestAnimationFrame === "function") silanShellState.focusSilanComposer();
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
  silanShellState.setSilanActivePanel(null);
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
    silanShellState.rememberSilanRouteSelection({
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
