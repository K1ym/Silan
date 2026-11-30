import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanBotGroupId, SilanBotId } from "@t3tools/contracts/silan/bots";
import type { AnyRouter } from "@tanstack/react-router";

export type SilanCompanionDestination =
  | {
      readonly kind: "botHub";
      readonly flow?: "create" | "draft" | "group";
      readonly tab?: "template" | "blank" | "silan";
      readonly templateId?: string;
      readonly spaceId?: string;
      readonly groupId?: string;
      readonly withBotId?: SilanBotId;
      readonly proposalBotId?: SilanBotId;
      readonly keepBotId?: SilanBotId;
    }
  | {
      readonly kind: "bot";
      readonly botId: SilanBotId;
      readonly tab?: "chat" | "tasks" | "skills" | "access";
      readonly dialog?: "keep" | "rename" | "assign";
    }
  | {
      readonly kind: "group";
      readonly groupId: SilanBotGroupId;
      readonly panel?: "manage";
      readonly dialog?: "dissolve" | "addMember" | "rename" | "transferLead";
    };

export function isSilanCompanionPath(pathname: string): boolean {
  return (
    pathname === "/bots" ||
    pathname.startsWith("/bots/") ||
    pathname === "/groups" ||
    pathname.startsWith("/groups/") ||
    pathname === "/spaces" ||
    pathname.startsWith("/spaces/")
  );
}

export function parseActiveSilanSpaceId(pathname: string): string | null {
  if (!pathname.startsWith("/spaces/")) return null;
  const segment = pathname.slice("/spaces/".length).split("/")[0];
  return segment ? decodeURIComponent(segment) : null;
}

export function parseActiveSilanCompanionRoute(
  pathname: string,
):
  | { readonly kind: "bot"; readonly botId: string }
  | { readonly kind: "group"; readonly groupId: string }
  | null {
  if (pathname.startsWith("/bots/")) {
    const segment = pathname.slice("/bots/".length).split("/")[0];
    if (segment) {
      return { kind: "bot", botId: decodeURIComponent(segment) };
    }
  }
  if (pathname.startsWith("/groups/")) {
    const segment = pathname.slice("/groups/".length).split("/")[0];
    if (segment) {
      return { kind: "group", groupId: decodeURIComponent(segment) };
    }
  }
  return null;
}

/**
 * Navigates to the sibling `/bots` and `/groups` routes owned by the parallel
 * Bot-pages workstream while preserving `explicitEnvironmentId` when set.
 */
export function navigateToSilanCompanion(
  router: AnyRouter,
  destination: SilanCompanionDestination,
  explicitEnvironmentId?: EnvironmentId,
): void {
  const envSearch =
    explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId };

  switch (destination.kind) {
    case "botHub": {
      const search = {
        ...envSearch,
        ...(destination.flow === undefined ? {} : { flow: destination.flow }),
        ...(destination.tab === undefined ? {} : { tab: destination.tab }),
        ...(destination.templateId === undefined ? {} : { templateId: destination.templateId }),
        ...(destination.spaceId === undefined ? {} : { spaceId: destination.spaceId }),
        ...(destination.groupId === undefined ? {} : { groupId: destination.groupId }),
        ...(destination.withBotId === undefined ? {} : { withBotId: destination.withBotId }),
        ...(destination.proposalBotId === undefined
          ? {}
          : { proposalBotId: destination.proposalBotId }),
        ...(destination.keepBotId === undefined ? {} : { keepBotId: destination.keepBotId }),
      };
      void router.navigate({
        to: "/bots",
        ...(Object.keys(search).length > 0 ? { search } : {}),
      } as never);
      return;
    }
    case "bot": {
      const search = {
        ...envSearch,
        ...(destination.tab === undefined ? {} : { tab: destination.tab }),
        ...(destination.dialog === undefined ? {} : { dialog: destination.dialog }),
      };
      void router.navigate({
        to: "/bots/$botId",
        params: { botId: destination.botId },
        ...(Object.keys(search).length > 0 ? { search } : {}),
      } as never);
      return;
    }
    case "group": {
      const search = {
        ...envSearch,
        ...(destination.panel === undefined ? {} : { panel: destination.panel }),
        ...(destination.dialog === undefined ? {} : { dialog: destination.dialog }),
      };
      void router.navigate({
        to: "/groups/$groupId",
        params: { groupId: destination.groupId },
        ...(Object.keys(search).length > 0 ? { search } : {}),
      } as never);
    }
  }
}
