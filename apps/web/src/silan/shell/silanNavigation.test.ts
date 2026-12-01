import { EnvironmentId } from "@t3tools/contracts";
import { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { describe, expect, it } from "vite-plus/test";

import { resolveAppModalLeaveAction } from "../../components/sidebar/mainAppLocation";
import {
  resolveSilanCollapsedHomeAction,
  resolveSilanRailSettingsAction,
  resolveSilanReturnToChatTarget,
  shouldRedirectAfterCompanionArchive,
} from "./silanNavigation";
import { silanEnvironmentSearch, silanHomeSearch, silanSettingsSearch } from "./silanSearch";

const REMOTE_ENV = EnvironmentId.make("env-remote");
const CONV_A = SilanConversationId.make("conv-a");
const CONV_FALLBACK = SilanConversationId.make("conv-fallback");

describe("silanNavigation", () => {
  it("preserves explicit environment in Silan and Settings search helpers while keeping local implicit", () => {
    expect(silanEnvironmentSearch(undefined)).toEqual({});
    expect(silanEnvironmentSearch(REMOTE_ENV)).toEqual({ environmentId: REMOTE_ENV });

    expect(silanSettingsSearch(undefined)).toEqual({});
    expect(silanSettingsSearch(REMOTE_ENV)).toEqual({ machine: REMOTE_ENV });

    expect(silanHomeSearch({ explicitEnvironmentId: REMOTE_ENV, conversationId: CONV_A })).toEqual({
      environmentId: REMOTE_ENV,
      conversationId: CONV_A,
    });
  });

  it("resolves return-to-chat target: focuses composer on chat route, else navigates to / with remembered machine and conversation", () => {
    expect(
      resolveSilanReturnToChatTarget({
        onSilanRoute: true,
        explicitEnvironmentId: REMOTE_ENV,
        activeConversationId: CONV_A,
      }),
    ).toEqual({ kind: "focus" });

    expect(
      resolveSilanReturnToChatTarget({
        onSilanRoute: false,
        explicitEnvironmentId: REMOTE_ENV,
        activeConversationId: CONV_A,
        fallbackConversationId: CONV_FALLBACK,
      }),
    ).toEqual({
      kind: "navigate",
      to: "/",
      search: { environmentId: REMOTE_ENV, conversationId: CONV_A },
    });

    expect(
      resolveSilanReturnToChatTarget({
        onSilanRoute: false,
        explicitEnvironmentId: undefined,
        activeConversationId: undefined,
        fallbackConversationId: CONV_FALLBACK,
      }),
    ).toEqual({
      kind: "navigate",
      to: "/",
      search: { conversationId: CONV_FALLBACK },
    });

    expect(
      resolveSilanReturnToChatTarget({
        onSilanRoute: false,
        explicitEnvironmentId: undefined,
        activeConversationId: undefined,
      }),
    ).toEqual({
      kind: "navigate",
      to: "/",
      search: {},
    });
  });

  it("opens Now popover on collapsed rail only when already on a chat route, else returns to chat", () => {
    expect(resolveSilanCollapsedHomeAction(true)).toBe("popover");
    expect(resolveSilanCollapsedHomeAction(false)).toBe("returnToChat");
  });

  it("closes Settings instead of resetting when clicking the already-active Settings rail icon", () => {
    expect(resolveSilanRailSettingsAction(true)).toBe("close");
    expect(resolveSilanRailSettingsAction(false)).toBe("open");
  });

  it("leaves app modal pages without leaving Settings entries in Back history", () => {
    // Returning to the pre-modal page steps back before it and re-pushes to drop forward modal stops.
    expect(
      resolveAppModalLeaveAction({
        currentIndex: 2,
        returnIndex: 1,
        initialIndex: 0,
        sameAsReturnTarget: true,
      }),
    ).toEqual({ kind: "goBackThenNavigate", delta: -2 });

    // Never steps back past initialHistoryIndex.
    expect(
      resolveAppModalLeaveAction({
        currentIndex: 1,
        returnIndex: 0,
        initialIndex: 0,
        sameAsReturnTarget: true,
      }),
    ).toEqual({ kind: "navigate", replace: true });

    // Leaving for a different page after 1 modal entry replaces that modal entry in place.
    expect(
      resolveAppModalLeaveAction({
        currentIndex: 2,
        returnIndex: 1,
        initialIndex: 0,
        sameAsReturnTarget: false,
      }),
    ).toEqual({ kind: "navigate", replace: true });

    // Leaving for a different page after multiple modal entries rewinds to returnIndex then pushes.
    expect(
      resolveAppModalLeaveAction({
        currentIndex: 4,
        returnIndex: 1,
        initialIndex: 0,
        sameAsReturnTarget: false,
      }),
    ).toEqual({ kind: "goBackThenNavigate", delta: -3 });

    // Even when returnIndex === initialIndex, rewinding to returnIndex stays inside this document.
    expect(
      resolveAppModalLeaveAction({
        currentIndex: 2,
        returnIndex: 0,
        initialIndex: 0,
        sameAsReturnTarget: false,
      }),
    ).toEqual({ kind: "goBackThenNavigate", delta: -2 });

    // Direct entry into Settings with no recorded returnIndex replaces in place.
    expect(
      resolveAppModalLeaveAction({
        currentIndex: 0,
        returnIndex: null,
        initialIndex: 0,
        sameAsReturnTarget: false,
      }),
    ).toEqual({ kind: "navigate", replace: true });
  });

  it("redirects to /bots only when archiving the currently open bot or group", () => {
    expect(
      shouldRedirectAfterCompanionArchive({
        pathname: "/bots/bot-1",
        archived: { kind: "bot", botId: "bot-1" },
      }),
    ).toBe(true);
    expect(
      shouldRedirectAfterCompanionArchive({
        pathname: "/bots/bot-2",
        archived: { kind: "bot", botId: "bot-1" },
      }),
    ).toBe(false);
    expect(
      shouldRedirectAfterCompanionArchive({
        pathname: "/groups/grp-1",
        archived: { kind: "group", groupId: "grp-1" },
      }),
    ).toBe(true);
    expect(
      shouldRedirectAfterCompanionArchive({
        pathname: "/groups/grp-1",
        archived: { kind: "bot", botId: "grp-1" },
      }),
    ).toBe(false);
    expect(
      shouldRedirectAfterCompanionArchive({
        pathname: "/",
        archived: { kind: "bot", botId: "bot-1" },
      }),
    ).toBe(false);
  });
});
