import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { useNavigate, useRouter } from "@tanstack/react-router";

import { useLeaveAppModal } from "../../components/sidebar/mainAppLocation";
import { useRightPanelStore } from "../../rightPanelStore";
import { parseActiveSilanCompanionRoute } from "./silanCompanionNavigation";
import * as silanShellState from "./silanShellState";

type Navigate = ReturnType<typeof useNavigate>;

/**
 * Every in-app Silan navigation carries the machine the user chose. Pass the explicit
 * (URL) environment, not the resolved one, so the local default stays implicit.
 */
export function silanEnvironmentSearch(explicitEnvironmentId: EnvironmentId | undefined): {
  readonly environmentId?: EnvironmentId;
} {
  return explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId };
}

/** Settings routes use `machine` to scope to a specific environment. */
export function silanSettingsSearch(explicitEnvironmentId: EnvironmentId | undefined): {
  readonly machine?: string;
} {
  return explicitEnvironmentId === undefined ? {} : { machine: explicitEnvironmentId };
}

/** `/` is the canonical chat entry; `/silan` only stays as an alias for old links. */
export function silanHomeSearch(input: {
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly conversationId?: SilanConversationId | undefined;
}): { readonly environmentId?: EnvironmentId; readonly conversationId?: SilanConversationId } {
  return {
    ...silanEnvironmentSearch(input.explicitEnvironmentId),
    ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
  };
}

export type SilanReturnToChatTarget =
  | { readonly kind: "focus" }
  | {
      readonly kind: "navigate";
      readonly to: "/";
      readonly search: {
        readonly environmentId?: EnvironmentId;
        readonly conversationId?: SilanConversationId;
      };
    };

export function resolveSilanReturnToChatTarget(input: {
  readonly onSilanRoute: boolean;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly activeConversationId: SilanConversationId | undefined;
  readonly fallbackConversationId?: SilanConversationId | undefined;
}): SilanReturnToChatTarget {
  if (input.onSilanRoute) {
    return { kind: "focus" };
  }
  return {
    kind: "navigate",
    to: "/",
    search: silanHomeSearch({
      explicitEnvironmentId: input.explicitEnvironmentId,
      conversationId: input.activeConversationId ?? input.fallbackConversationId,
    }),
  };
}

export function resolveSilanCollapsedHomeAction(onSilanRoute: boolean): "popover" | "returnToChat" {
  return onSilanRoute ? "popover" : "returnToChat";
}

export function resolveSilanRailSettingsAction(settingsActive: boolean): "close" | "open" {
  return settingsActive ? "close" : "open";
}

export function shouldRedirectAfterCompanionArchive(input: {
  readonly pathname: string;
  readonly archived:
    | { readonly kind: "bot"; readonly botId: string }
    | { readonly kind: "group"; readonly groupId: string };
}): boolean {
  const active = parseActiveSilanCompanionRoute(input.pathname);
  if (active === null) return false;
  if (active.kind === "bot" && input.archived.kind === "bot") {
    return active.botId === input.archived.botId;
  }
  if (active.kind === "group" && input.archived.kind === "group") {
    return active.groupId === input.archived.groupId;
  }
  return false;
}

/**
 * Shared "return to chat" primitive: navigates to `/` carrying the remembered explicit
 * environment and conversation (leaving Settings cleanly if active), then focuses the composer.
 */
export function useSilanReturnToChat() {
  const navigate = useNavigate();
  const router = useRouter();
  const leaveAppModal = useLeaveAppModal();
  const { onSilanRoute, explicitEnvironmentId, activeConversationId } =
    silanShellState.useSilanShellEnvironmentState();

  return (options?: {
    readonly fallbackConversationId?: SilanConversationId | undefined;
    readonly onBeforeNavigate?: (() => void) | undefined;
  }): Promise<void> => {
    options?.onBeforeNavigate?.();
    silanShellState.setSilanActivePanel(null);
    const target = resolveSilanReturnToChatTarget({
      onSilanRoute,
      explicitEnvironmentId,
      activeConversationId,
      fallbackConversationId: options?.fallbackConversationId,
    });
    if (target.kind === "focus") {
      silanShellState.focusSilanComposer();
      return Promise.resolve();
    }
    const targetHref = router.buildLocation({
      to: target.to,
      search: target.search,
    }).href;
    return leaveAppModal(
      ({ replace }) =>
        navigate({
          to: target.to,
          search: target.search,
          ...(replace ? { replace: true } : {}),
        }),
      { targetHref },
    ).then(() => {
      silanShellState.focusSilanComposer();
    });
  };
}

/**
 * Opens a specific note on `/notes`. The notes panel store is keyed by the resolved
 * environment, so selecting the page there is what makes the click land on that note.
 */
export function openSilanNote(
  navigate: Navigate,
  input: {
    readonly environmentId: EnvironmentId;
    readonly explicitEnvironmentId: EnvironmentId | undefined;
    readonly pageId: SilanWorkObjectId | null;
    readonly replace?: boolean;
  },
): Promise<void> {
  if (input.pageId !== null) {
    useRightPanelStore
      .getState()
      .updateSilanNotesPanel(input.environmentId, { pageId: input.pageId });
  }
  return navigate({
    to: "/notes",
    search: {
      ...silanEnvironmentSearch(input.explicitEnvironmentId),
      ...(input.pageId === null ? {} : { pageId: input.pageId }),
    },
    ...(input.replace ? { replace: true } : {}),
  });
}
