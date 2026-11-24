import {
  resolveSilanHeaderState,
  type SilanHeaderFacts,
  type SilanNowState,
  type SilanSidebarProjectInput,
  type SilanSidebarThreadInput,
} from "@t3tools/client-runtime/state/silan";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import {
  SilanBotCategoryId,
  SilanBotGroupId,
  SilanBotId,
  type SilanGetBotRosterResult,
} from "@t3tools/contracts/silan/bots";
import { SilanConversationId, SilanRevision, SilanScopeId } from "@t3tools/contracts/silan/domain";
import { Atom } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { SidebarProvider } from "../../components/ui/sidebar";
import { render } from "../../../test/render";

const commandCalls: Array<{ readonly label: string; readonly payload: unknown }> = [];

const ENV_ID = EnvironmentId.make("env-local");
const SCOPE_ID = SilanScopeId.make("owner:local");
const REV_1 = SilanRevision.make(1);

const mockState = {
  environmentId: ENV_ID as EnvironmentId | null,
  explicitEnvironmentId: undefined as EnvironmentId | undefined,
  activeConversationId: undefined as SilanConversationId | undefined,
  onSilanRoute: true,
  pathname: "/silan",
  status: "ready" as "ready" | "offline" | "loading",
  offline: false,
  projects: [] as SilanSidebarProjectInput[],
  envThreads: [] as SilanSidebarThreadInput[],
  botRoster: null as SilanGetBotRosterResult | null,
  botRosterLoading: false,
  waitingCount: 0,
  facts: {
    period: "afternoon",
    offline: false,
    failedCount: 0,
    waitingCount: 0,
    workingCount: 0,
    selfApprovedTodayCount: 0,
    completedTodayCount: 0,
  } as SilanHeaderFacts,
  nowState: { kind: "idle" } as SilanNowState,
};

function setup(overrides: Partial<typeof mockState> = {}) {
  commandCalls.length = 0;
  Object.assign(mockState, {
    environmentId: ENV_ID,
    explicitEnvironmentId: undefined,
    activeConversationId: undefined,
    onSilanRoute: true,
    pathname: "/silan",
    status: "ready",
    offline: false,
    projects: [],
    envThreads: [],
    botRoster: {
      bots: [],
      categories: [],
      groups: [],
      projectGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    },
    botRosterLoading: false,
    waitingCount: 0,
    facts: {
      period: "afternoon",
      offline: false,
      failedCount: 0,
      waitingCount: 0,
      workingCount: 0,
      selfApprovedTodayCount: 0,
      completedTodayCount: 0,
    },
    nowState: { kind: "idle" },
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
      environments: [
        { environmentId: ENV_ID, label: "Local", connection: { phase: "connected" } },
      ] as never,
      presentationById: new Map(),
    }),
  };
});

vi.mock(import("../../state/silan"), () => {
  const trueAtom = Atom.make(true);
  const makeCmd = (label: string) => ({
    label,
    permissionAtom: () => trueAtom,
  });
  return {
    silan: {
      mattersCapability: () => trueAtom,
      memoryCapability: () => trueAtom,
      approveWork: makeCmd("silan.approveWork"),
      revokeWork: makeCmd("silan.revokeWork"),
      acceptWork: makeCmd("silan.acceptWork"),
      rejectWork: makeCmd("silan.rejectWork"),
      startWork: makeCmd("silan.startWork"),
      decideBotRequest: makeCmd("silan.decideBotRequest"),
      mutateBot: makeCmd("silan.mutateBot"),
      mutateBotCategory: makeCmd("silan.mutateBotCategory"),
      mutateBotGroup: makeCmd("silan.mutateBotGroup"),
      setProjectGovernance: makeCmd("silan.setProjectGovernance"),
      stopBot: makeCmd("silan.stopBot"),
    } as never,
    silanDrafts: {} as never,
  };
});

vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: ((command: { readonly label: string }) => async (payload: unknown) => {
    commandCalls.push({ label: command.label, payload });
    return { _tag: "Success" as const, value: undefined };
  }) as unknown as typeof import("../../state/use-atom-command").useAtomCommand,
}));

vi.mock(import("./silanShellState"), () => {
  const panelAtom = Atom.make<"history" | "understanding" | "matters" | "memory" | null>(null);
  return {
    silanEnvironmentSelectionAtom: () => Atom.make({ status: "select-environment" as const }),
    silanActivePanelAtom: panelAtom,
    setSilanActivePanel: () => {},
    toggleSilanActivePanel: () => {},
    rememberSilanRouteSelection: () => {},
    dismissSilanNowDoneItem: () => {},
    focusSilanComposer: () => {},
    useSilanShellEnvironmentState: () => ({
      now: new Date(2026, 10, 24, 15, 30, 0),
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
          : mockState.status === "offline" && mockState.environmentId !== null
            ? { status: "offline" as const, environmentId: mockState.environmentId }
            : { status: "loading" as const, environmentId: mockState.environmentId },
      offline: mockState.offline,
      projects: mockState.projects as never,
      threads: mockState.envThreads as never,
      envThreads: mockState.envThreads as never,
      works: [],
      botRoster: mockState.botRoster,
      botRosterLoading: mockState.botRosterLoading,
      delegatedUnderParentKeys: new Set<string>(),
      waitingCount: mockState.waitingCount,
      headerState: resolveSilanHeaderState(mockState.facts),
      nowState: mockState.nowState,
    }),
  };
});

import { silanAppShell } from "./SilanShell";
import { SilanSidebarList } from "./SilanSidebarList";

describe("SilanSidebarList", () => {
  it("renders the manifest-driven no-bots illustration and routes draft/create actions to /bots", async () => {
    setup();
    await using screen = await render(
      <SidebarProvider defaultOpen>
        <SilanSidebarList />
      </SidebarProvider>,
      { router: "/silan" },
    );

    await expect
      .element(
        page.elementLocator(
          screen.container.querySelector('[data-silan-empty-illustration="no-bots"]')!,
        ),
      )
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Ask Silan to draft a bot…" }));
    expect(screen.router?.state.location.pathname).toBe("/bots");
    expect(screen.router?.state.location.search).toEqual({ flow: "draft" });
  });

  it("expands a project row to show active tasks and jumps to the T3 thread on click", async () => {
    setup({
      projects: [
        {
          id: ProjectId.make("proj-eremion"),
          environmentId: ENV_ID,
          title: "eremion",
          workspaceRoot: "/workspace/eremion",
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-20T00:00:00.000Z",
        },
      ],
      envThreads: [
        {
          id: ThreadId.make("thread-paste"),
          environmentId: ENV_ID,
          projectId: ProjectId.make("proj-eremion"),
          title: "Fix paste handler",
          providerInstanceId: ProviderInstanceId.make("codex"),
          deletedAt: null,
          archivedAt: null,
          settledAt: null,
          settledOverride: null,
          snoozedAt: null,
          snoozedUntil: null,
          lineage: {
            parentThreadId: null,
            rootThreadId: ThreadId.make("thread-paste"),
            relationshipToParent: null,
          },
          interactionMode: "default",
          hasActionableProposedPlan: false,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          pendingSubagentRequest: null,
          latestRun: null,
          runtime: {
            status: "running",
            activeRunId: "run-1" as never,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerName: null,
            lastError: null,
            updatedAt: "2026-11-24T15:00:00.000Z",
          },
          updatedAt: "2026-11-24T15:00:00.000Z",
        },
      ],
    });

    await using screen = await render(
      <SidebarProvider defaultOpen>
        <SilanSidebarList />
      </SidebarProvider>,
      { router: "/silan" },
    );

    const projectBtn = screen.getByRole("button", { name: /^eremion/ });
    expect(projectBtn.element().getAttribute("aria-expanded")).toBe("false");

    await userEvent.click(projectBtn);
    expect(projectBtn.element().getAttribute("aria-expanded")).toBe("true");

    const childBtn = screen.getByRole("button", { name: /Fix paste handler/ });
    await expect.element(childBtn).toBeVisible();

    await userEvent.click(childBtn);
    expect(screen.router?.state.location.pathname).toBe("/env-local/thread-paste");
  });

  it("navigates to Bot and Group pages, toggles category collapse, and shows busy Bots in the collapsed rail", async () => {
    await page.viewport(1280, 800);
    const catId = SilanBotCategoryId.make("cat-dev");
    const engId = SilanBotId.make("bot-eng");
    const tmpId = SilanBotId.make("bot-tmp");
    const grpId = SilanBotGroupId.make("grp-migration");

    setup({
      pathname: `/bots/${engId}`,
      onSilanRoute: false,
      botRoster: {
        bots: [
          {
            id: tmpId,
            environmentId: ENV_ID,
            ownerScope: SCOPE_ID,
            revision: REV_1,
            name: "Proofreader",
            avatar: { seed: "doc" },
            summary: "Checks migration copy",
            instructions: "",
            source: "silanRecruited",
            tenancy: "temporary",
            originText: "Brought in for migration order",
            leaveAt: null,
            lifecycle: "active",
            holds: [],
            reportsTo: { kind: "silan" },
            defaultRunner: {
              instanceId: ProviderInstanceId.make("claude"),
              model: "claude-sonnet-4-6",
            },
            budgetPolicy: { maxConsecutiveFailures: 3 },
            skillNoteId: null,
            categoryId: null,
            pinnedAt: null,
            sortOrder: 0,
            proposal: null,
            createdAt: "2026-11-24T08:00:00.000Z",
            updatedAt: "2026-11-24T08:00:00.000Z",
            activity: { state: "idle" },
            memberships: [],
          },
          {
            id: engId,
            environmentId: ENV_ID,
            ownerScope: SCOPE_ID,
            revision: REV_1,
            name: "Engineer",
            avatar: { seed: "eng" },
            summary: "Writes backend migrations",
            instructions: "",
            source: "ownerCreated",
            tenancy: "permanent",
            originText: null,
            leaveAt: null,
            lifecycle: "active",
            holds: [],
            reportsTo: { kind: "silan" },
            defaultRunner: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4",
            },
            budgetPolicy: { maxConsecutiveFailures: 3 },
            skillNoteId: null,
            categoryId: catId,
            pinnedAt: null,
            sortOrder: 1,
            proposal: null,
            createdAt: "2026-11-24T08:00:00.000Z",
            updatedAt: "2026-11-24T08:00:00.000Z",
            activity: {
              state: "working",
              headline: "Reordering migrations",
            },
            memberships: [],
          },
        ],
        categories: [
          {
            id: catId,
            environmentId: ENV_ID,
            ownerScope: SCOPE_ID,
            revision: REV_1,
            name: "Engineering",
            sortOrder: 1,
            collapsed: false,
            createdAt: "2026-11-24T00:00:00.000Z",
            updatedAt: "2026-11-24T00:00:00.000Z",
          },
        ],
        groups: [
          {
            id: grpId,
            environmentId: ENV_ID,
            ownerScope: SCOPE_ID,
            revision: REV_1,
            title: "Migration crew",
            goal: "Verify migration order",
            projectId: null,
            conversationId: null,
            lead: { kind: "silan" },
            members: [{ botId: engId, role: "helper" }],
            lifecycle: "active",
            createdAt: "2026-11-24T09:00:00.000Z",
            updatedAt: "2026-11-24T09:00:00.000Z",
          },
        ],
        projectGovernance: [],
        threadAssignments: [],
        pendingDecisions: [],
        sequence: 2,
      },
    });

    await using screen = await render(
      <SidebarProvider defaultOpen>
        <SilanSidebarList />
      </SidebarProvider>,
      { router: `/bots/${engId}` },
    );

    // Selected 3px cobalt bar marker on Engineer row
    expect(
      screen.container.querySelector(`[data-silan-bot-row="${engId}"][data-selected]`),
    ).not.toBeNull();

    // Temporary bot "Keep" button opens /bots/$botId?dialog=keep
    await userEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.router?.state.location.pathname).toBe(`/bots/${tmpId}`);
    expect(screen.router?.state.location.search).toEqual({ dialog: "keep" });

    // Group row navigates to /groups/$groupId
    await userEvent.click(screen.getByRole("button", { name: /^Migration crew/ }));
    expect(screen.router?.state.location.pathname).toBe(`/groups/${grpId}`);

    // Clicking category header dispatches setCollapsed mutation
    await userEvent.click(screen.getByRole("button", { name: "Engineering" }));
    expect(commandCalls).toContainEqual(
      expect.objectContaining({
        label: "silan.mutateBotCategory",
        payload: expect.objectContaining({
          input: expect.objectContaining({
            change: expect.objectContaining({
              action: "setCollapsed",
              categoryId: catId,
              collapsed: true,
            }),
          }),
        }),
      }),
    );

    // Collapsed rail renders busy Engineer woodblock avatar button
    await using railScreen = await render(
      <SidebarProvider defaultOpen={false}>{silanAppShell.rail}</SidebarProvider>,
      { router: "/silan" },
    );
    const railBotBtn = railScreen.getByRole("button", {
      name: "Engineer · Reordering migrations",
    });
    await expect.element(railBotBtn).toBeVisible();
    await userEvent.click(railBotBtn);
    expect(railScreen.router?.state.location.pathname).toBe(`/bots/${engId}`);
  });
});
