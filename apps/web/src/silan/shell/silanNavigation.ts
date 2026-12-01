import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { useNavigate } from "@tanstack/react-router";

import { useRightPanelStore } from "../../rightPanelStore";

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
