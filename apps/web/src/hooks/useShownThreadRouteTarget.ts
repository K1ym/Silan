import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useMatches } from "@tanstack/react-router";
import { useState } from "react";

import {
  getAppModalReturnThreadTarget,
  isAppModalPage,
} from "../components/sidebar/mainAppLocation";
import {
  validateBotDetailSearch,
  validateBotGroupSearch,
  type BotDetailSearch,
  type BotGroupSearch,
} from "../silan/bots/botState.logic";
import { validateSpaceRouteSearch, type SpaceRouteSearch } from "../silan/spaces/silanSpaces.logic";
import type { ThreadRouteTarget } from "../threadRoutes";
import { useThreadRouteTarget } from "./useThreadRouteTarget";

export type SilanKeepAliveRouteTarget =
  | {
      readonly kind: "bot";
      readonly botId: string;
      readonly search: BotDetailSearch;
    }
  | {
      readonly kind: "group";
      readonly groupId: string;
      readonly search: BotGroupSearch;
    }
  | {
      readonly kind: "space";
      readonly spaceId: string;
      readonly search: SpaceRouteSearch;
    };

function threadRouteTargetKey(target: ThreadRouteTarget | null) {
  if (!target) return null;
  return target.kind === "server" ? scopedThreadKey(target.threadRef) : target.draftId;
}

function resolveSilanKeepAliveRouteTarget(
  match:
    | {
        readonly params?: Record<string, unknown>;
        readonly search?: unknown;
      }
    | undefined,
): SilanKeepAliveRouteTarget | null {
  if (!match) return null;
  const params = match.params ?? {};
  const rawSearch = (match.search ?? {}) as Record<string, unknown>;
  if (typeof params.botId === "string" && params.botId.length > 0) {
    return {
      kind: "bot",
      botId: params.botId,
      search: validateBotDetailSearch(rawSearch),
    };
  }
  if (typeof params.groupId === "string" && params.groupId.length > 0) {
    return {
      kind: "group",
      groupId: params.groupId,
      search: validateBotGroupSearch(rawSearch),
    };
  }
  if (typeof params.spaceId === "string" && params.spaceId.length > 0) {
    return {
      kind: "space",
      spaceId: params.spaceId,
      search: validateSpaceRouteSearch(rawSearch),
    };
  }
  return null;
}

function silanKeepAliveTargetKey(target: SilanKeepAliveRouteTarget | null): string | null {
  if (!target) return null;
  const id =
    target.kind === "bot"
      ? target.botId
      : target.kind === "group"
        ? target.groupId
        : target.spaceId;
  return `${target.kind}:${id}:${JSON.stringify(target.search)}`;
}

/** Settings and Usage render over the thread or Silan detail page that opened them. */
export function useShownThreadRouteTarget() {
  const routeTarget = useThreadRouteTarget();
  // Read matches, not location, so this agrees with the params useThreadRouteTarget reads.
  const modalOpen = useMatches({
    select: (matches) => matches.some((match) => isAppModalPage(match.pathname)),
  });
  const leafMatch = useMatches({ select: (matches) => matches.at(-1) });
  const routeSilanTarget = resolveSilanKeepAliveRouteTarget(leafMatch);
  const [backgroundTarget, setBackgroundTarget] = useState(() =>
    modalOpen ? getAppModalReturnThreadTarget() : routeTarget,
  );
  if (!modalOpen && threadRouteTargetKey(backgroundTarget) !== threadRouteTargetKey(routeTarget)) {
    setBackgroundTarget(routeTarget);
  }
  const [backgroundSilanTarget, setBackgroundSilanTarget] =
    useState<SilanKeepAliveRouteTarget | null>(() => (modalOpen ? null : routeSilanTarget));
  if (
    !modalOpen &&
    silanKeepAliveTargetKey(backgroundSilanTarget) !== silanKeepAliveTargetKey(routeSilanTarget)
  ) {
    setBackgroundSilanTarget(routeSilanTarget);
  }
  return {
    shownTarget: modalOpen ? backgroundTarget : routeTarget,
    shownSilanTarget: modalOpen ? backgroundSilanTarget : routeSilanTarget,
    modalOpen,
  };
}
