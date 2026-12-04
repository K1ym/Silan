import {
  resolveSilanHeaderState,
  type SilanHeaderFacts,
} from "@t3tools/client-runtime/state/silan";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { Atom } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { SidebarProvider } from "../../components/ui/sidebar";
import { clickPopupItem } from "../../../test/popup";
import { render } from "../../../test/render";

const mockState = {
  environments: [] as Array<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly connection: { readonly phase: string };
  }>,
  environmentId: EnvironmentId.make("env-local") as EnvironmentId | null,
  explicitEnvironmentId: undefined as EnvironmentId | undefined,
  activeConversationId: undefined as SilanConversationId | undefined,
  onSilanRoute: true,
  pathname: "/silan",
  status: "ready" as "ready" | "offline" | "loading",
  activePanel: null as "history" | "understanding" | "matters" | "memory" | null,
  facts: {
    period: "afternoon",
    offline: false,
    failedCount: 0,
    waitingCount: 0,
    workingCount: 0,
    selfApprovedTodayCount: 0,
    completedTodayCount: 0,
  } as SilanHeaderFacts,
  threads: [] as Array<Record<string, unknown>>,
};

function setup(overrides: Partial<typeof mockState> = {}) {
  const localId = EnvironmentId.make("env-local");
  Object.assign(mockState, {
    environments: [{ environmentId: localId, label: "Local", connection: { phase: "connected" } }],
    environmentId: localId,
    explicitEnvironmentId: undefined,
    activeConversationId: undefined,
    onSilanRoute: true,
    pathname: "/silan",
    status: "ready",
    activePanel: null,
    facts: {
      period: "afternoon",
      offline: false,
      failedCount: 0,
      waitingCount: 0,
      workingCount: 0,
      selfApprovedTodayCount: 0,
      completedTodayCount: 0,
    },
    threads: [],
    ...overrides,
  });
}

vi.mock(import("../../state/environments"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useEnvironments: (): ReturnType<typeof actual.useEnvironments> => ({
      isReady: true,
      networkStatus: "online" as never,
      environments: mockState.environments as never,
      presentationById: new Map(),
    }),
  };
});

vi.mock(import("../../state/silan"), () => {
  const trueAtom = Atom.make(true);
  return {
    silan: {
      workCapability: () => trueAtom,
      memoryCapability: () => trueAtom,
    } as never,
    silanDrafts: {} as never,
  };
});

vi.mock(import("./silanShellState"), () => {
  const panelAtom = Atom.make<"history" | "understanding" | "matters" | "memory" | null>(null);
  return {
    silanEnvironmentSelectionAtom: () => Atom.make({ status: "select-environment" as const }),
    silanActivePanelAtom: panelAtom,
    setSilanActivePanel: (panel: typeof mockState.activePanel) => {
      mockState.activePanel = panel;
    },
    toggleSilanActivePanel: (panel: NonNullable<typeof mockState.activePanel>) => {
      mockState.activePanel = mockState.activePanel === panel ? null : panel;
    },
    readSilanRouteMemory: () => ({
      explicitEnvironmentId: undefined,
      conversationByEnvironment: new Map(),
    }),
    rememberSilanRouteSelection: () => {},
    dismissSilanNowDoneItem: () => {},
    focusSilanComposer: () => {},
    useSilanShellEnvironmentState: () => ({
      now: new Date(2026, 10, 20, 15, 30, 0),
      pathname: mockState.pathname,
      onSilanRoute: mockState.onSilanRoute,
      explicitEnvironmentId: mockState.explicitEnvironmentId,
      environmentId: mockState.environmentId,
      activeConversationId: mockState.activeConversationId,
      selection:
        mockState.status === "ready"
          ? {
              status: "ready" as const,
              modelConfigured: true,
              environmentId: mockState.environmentId,
            }
          : mockState.status === "offline"
            ? { status: "offline" as const, environmentId: mockState.environmentId }
            : { status: "loading" as const, environmentId: mockState.environmentId },
      threads: mockState.threads as never,
      offline: mockState.status === "offline",
      projects: [],
      envThreads: mockState.threads as never,
      works: [],
      botRoster: null,
      botRosterLoading: false,
      delegatedUnderParentKeys: new Set<string>(),
      waitingCount: mockState.facts.waitingCount,
      headerState: resolveSilanHeaderState(mockState.facts),
      nowState: { kind: "idle" as const },
    }),
  };
});

import { SilanSidebarHeader } from "./SilanSidebarHeader";

describe("SilanSidebarHeader", () => {
  it("renders rotating multi-plate flower while working and dashed faint state when offline", async () => {
    setup({
      facts: {
        period: "afternoon",
        offline: false,
        failedCount: 0,
        waitingCount: 0,
        workingCount: 2,
        selfApprovedTodayCount: 2,
        completedTodayCount: 0,
      },
    });

    await using screen = await render(
      <SidebarProvider>
        <SilanSidebarHeader />
      </SidebarProvider>,
      { router: "/silan" },
    );

    const flower = screen.getByRole("img", { name: "Working" });
    await expect.element(flower).toHaveAttribute("data-flower-state", "work");
    const rotatingPaths = flower.element().querySelectorAll("path[data-rotating]");
    expect(rotatingPaths).toHaveLength(3);
    await expect
      .element(screen.getByText("Handled 2 routine items today. Following the rest."))
      .toBeVisible();

    setup({
      status: "offline",
      facts: {
        period: "afternoon",
        offline: true,
        lastSyncedAt: new Date(2026, 10, 20, 10, 42, 0).toISOString(),
        failedCount: 0,
        waitingCount: 0,
        workingCount: 0,
        selfApprovedTodayCount: 0,
        completedTodayCount: 0,
      },
    });
    await screen.rerender(
      <SidebarProvider>
        <SilanSidebarHeader />
      </SidebarProvider>,
    );

    const offlineFlower = screen.getByRole("img", { name: "Offline" });
    await expect.element(offlineFlower).toHaveAttribute("data-flower-state", "off");
    expect(offlineFlower.element().querySelector("path")?.getAttribute("stroke-dasharray")).toBe(
      "3 4",
    );
    await expect.element(screen.getByText("Can't reach Local. As of 10:42.")).toBeVisible();

    setup({
      status: "ready",
      facts: {
        period: "afternoon",
        offline: false,
        failedCount: 0,
        waitingCount: 0,
        workingCount: 0,
        selfApprovedTodayCount: 0,
        completedTodayCount: 0,
      },
    });
    await screen.rerender(
      <SidebarProvider>
        <SilanSidebarHeader />
      </SidebarProvider>,
    );
    expect(screen.container.querySelector("[data-silan-header-sentence]")).toBeNull();
  });

  it("opens matters/memory from another route, clears conversation on New topic, and switches machines", async () => {
    const localId = EnvironmentId.make("env-local");
    const vpsId = EnvironmentId.make("env-vps");
    const convId = SilanConversationId.make("conv-active");
    setup({
      environments: [
        { environmentId: localId, label: "Local", connection: { phase: "connected" } },
        { environmentId: vpsId, label: "VPS", connection: { phase: "connected" } },
      ],
      environmentId: localId,
      activeConversationId: convId,
      onSilanRoute: false,
      pathname: "/notes",
      threads: [
        {
          id: ThreadId.make("vps-thread"),
          environmentId: vpsId,
          deletedAt: null,
          archivedAt: null,
          settledAt: null,
          settledOverride: null,
          snoozedAt: null,
          snoozedUntil: null,
          lastVisitedAt: null,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: ThreadId.make("vps-thread"),
            depth: 0,
          },
          interactionMode: "default",
          hasActionableProposedPlan: false,
          hasPendingApprovals: true,
          hasPendingUserInput: false,
          pendingUserInputAt: null,
          pendingSubagentRequest: null,
          pendingGuestMessageCount: 0,
          latestUserMessageAt: null,
          latestRun: null,
          runtime: null,
        },
      ],
    });

    await using screen = await render(
      <SidebarProvider>
        <SilanSidebarHeader />
      </SidebarProvider>,
      { router: "/notes" },
    );

    const machineTrigger = screen.getByRole("button", { name: "Switch machine" });
    expect(machineTrigger.element().querySelector("[data-silan-machine-attention]")).not.toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Pending" }));
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/inbox");
      expect(mockState.activePanel).toBeNull();
    });

    await userEvent.click(screen.getByRole("button", { name: "New topic" }));
    await vi.waitFor(() => {
      expect(mockState.activePanel).toBeNull();
      expect(screen.router?.state.location.searchStr).toBe("");
    });

    await userEvent.click(machineTrigger);
    await expect.element(page.getByRole("menuitem", { name: /VPS/ })).toBeVisible();
    await clickPopupItem(page.getByRole("menuitem", { name: "Connect other devices…" }));
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/settings/connections");
    });
  });

  it("renders the clean unconnected header with no dashed flower and opens the computer-gate popover on dimmed Inbox", async () => {
    setup({
      environments: [],
      environmentId: null,
      status: "offline",
    });

    await using screen = await render(
      <SidebarProvider>
        <SilanSidebarHeader />
      </SidebarProvider>,
      { router: "/silan" },
    );

    expect(screen.container.querySelector("[data-silan-header-flower]")).toBeNull();
    expect(screen.container.querySelector("[data-silan-header-sentence]")).toBeNull();
    expect(screen.container.querySelector('[data-silan-machine-pill="unconnected"]')).toBeNull();

    const inboxButton = screen.getByRole("button", { name: "Pending" });
    await expect.element(inboxButton).toHaveAttribute("data-silan-gated", "no-computer");
    await userEvent.click(inboxButton);
    await expect.element(page.getByText("Pending needs a computer")).toBeVisible();
  });
});
