import type { AnyRouter } from "@tanstack/react-router";

import { dispatchCommandPalette } from "../commandPaletteStore";
import { isSilanEntryPath, validateSilanSearch } from "../components/silan/SilanConversation.logic";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { isSilanCompanionPath } from "../silan/shell/silanCompanionNavigation";
import { silanHomeSearch } from "../silan/shell/silanNavigation";
import {
  focusSilanComposer,
  readSilanRouteMemory,
  rememberSilanRouteSelection,
  setSilanActivePanel,
  silanEnvironmentSelectionAtom,
} from "../silan/shell/silanShellState";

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
  void router.navigate({
    to: "/",
    search: silanHomeSearch({ explicitEnvironmentId }),
  });
  if (typeof requestAnimationFrame === "function") {
    focusSilanComposer();
  }
}
