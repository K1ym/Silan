import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import {
  SilanBotDecisionId,
  SilanBotId,
  type SilanBotDecision,
  type SilanBotRosterEntry,
  type SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import {
  SilanCredentialRequestId,
  type SilanCredentialRequestRecord,
  type SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { AsyncResult, Atom } from "effect/reactivity";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { SidebarProvider } from "../../components/ui/sidebar";
import { render } from "../../../test/render";

const { ENV_ID, VPS_ID, CONV_ID, SPACE_RELEASE, SPACE_ESP, commandCalls, mockData } = vi.hoisted(
  () => ({
    ENV_ID: "env-local" as EnvironmentId,
    VPS_ID: "env-vps" as EnvironmentId,
    CONV_ID: "cccccccccccccccccccccccccccccccc" as SilanConversationId,
    SPACE_RELEASE: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as SilanSpaceId,
    SPACE_ESP: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as SilanSpaceId,
    commandCalls: [] as Array<{ readonly label: string; readonly payload: unknown }>,
    mockData: {
      bots: [] as SilanBotRosterEntry[],
      pendingDecisions: [] as SilanBotDecision[],
      threadAssignments: [] as SilanBotThreadAssignment[],
      works: [] as SilanWork[],
      spaces: [] as SilanSpaceEntry[],
      memoryEntries: [] as Array<Pick<SilanMemoryEntry, "status">>,
      pendingCredentialRequests: [] as SilanCredentialRequestRecord[],
      remoteCredentialRequests: [] as SilanCredentialRequestRecord[],
      credentials: [] as SilanCredentialSummary[],
      localPendingCredsAtom: null as Atom.Atom<ReadonlyArray<SilanCredentialRequestRecord>> | null,
      vpsPendingCredsAtom: null as Atom.Atom<ReadonlyArray<SilanCredentialRequestRecord>> | null,
      credentialsAtom: null as Atom.Atom<
        AsyncResult.AsyncResult<{ readonly credentials: ReadonlyArray<SilanCredentialSummary> }>
      > | null,
      showMockRightPaper: false,
    },
  }),
);

const OWNER_SCOPE = SilanScopeId.make("01".repeat(16));
const PRINCIPAL_ID = SilanPrincipalId.make("02".repeat(16));
const PROJ_ID = ProjectId.make("proj-1");

function setup(overrides: Partial<typeof mockData> = {}) {
  commandCalls.length = 0;
  Object.assign(mockData, {
    bots: [],
    pendingDecisions: [],
    threadAssignments: [],
    works: [],
    spaces: [
      {
        id: SPACE_RELEASE,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        authorPrincipalId: PRINCIPAL_ID,
        revision: SilanRevision.make(1),
        title: "Silan 1 Release",
        goal: "",
        progressSummary: null,
        blocker: null,
        nextStep: null,
        origin: "userStated",
        status: "active",
        adopted: true,
        originConversationId: null,
        source: null,
        createdAt: "2026-11-18T00:00:00.000Z",
        updatedAt: "2026-11-18T00:00:00.000Z",
        mounts: [],
      },
      {
        id: SPACE_ESP,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        authorPrincipalId: PRINCIPAL_ID,
        revision: SilanRevision.make(1),
        title: "ESP32 Display",
        goal: "",
        progressSummary: null,
        blocker: null,
        nextStep: null,
        origin: "userStated",
        status: "active",
        adopted: true,
        originConversationId: null,
        source: null,
        createdAt: "2026-11-18T00:00:00.000Z",
        updatedAt: "2026-11-18T00:00:00.000Z",
        mounts: [],
      },
    ],
    memoryEntries: [],
    pendingCredentialRequests: [],
    remoteCredentialRequests: [],
    credentials: [],
    showMockRightPaper: false,
    ...overrides,
  });
  mockData.localPendingCredsAtom = Atom.make(mockData.pendingCredentialRequests);
  mockData.vpsPendingCredsAtom = Atom.make(mockData.remoteCredentialRequests);
  mockData.credentialsAtom = Atom.make(AsyncResult.success({ credentials: mockData.credentials }));
}

vi.mock(import("../../components/silan/SilanRightPanelHost"), () => ({
  SilanRightPanelHost: () =>
    mockData.showMockRightPaper ? (
      <aside data-silan-right-paper="">
        <div tabIndex={0} data-testid="mock-right-paper-surface">
          Right paper content
        </div>
      </aside>
    ) : null,
}));

vi.mock(import("../shell/silanShellState"), () => ({
  silanEnvironmentSelectionAtom: () =>
    Atom.make({ status: "ready" as const, modelConfigured: true, environmentId: ENV_ID }),
  readSilanRouteMemory: () => ({
    explicitEnvironmentId: undefined,
    conversationByEnvironment: new Map(),
  }),
  rememberSilanRouteSelection: () => {},
}));

vi.mock(import("../../state/environments"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useEnvironments: (): ReturnType<typeof actual.useEnvironments> => ({
      isReady: true,
      networkStatus: "online" as never,
      environments: [
        { environmentId: ENV_ID, label: "Local", connection: { phase: "connected" } },
        { environmentId: VPS_ID, label: "VPS", connection: { phase: "connected" } },
      ] as never,
      presentationById: new Map(),
    }),
  };
});

vi.mock(import("../../state/silan"), () => {
  const trueAtom = Atom.make(true);
  const emptyWorksAtom = Atom.make([] as ReadonlyArray<SilanWork>);
  const emptyRosterAtom = Atom.make(AsyncResult.initial());
  const emptyPendingCredsAtom = Atom.make<ReadonlyArray<SilanCredentialRequestRecord>>([]);
  const emptyCredentialsAtom = Atom.make(
    AsyncResult.success({ credentials: [] as ReadonlyArray<SilanCredentialSummary> }),
  );
  const stateAtom = Atom.make({
    conversations: [{ id: CONV_ID, title: "Migration 119 Crash", spaceId: SPACE_RELEASE }],
    understandingSequence: 1,
    workSequence: 1,
  });
  const makeCmd = (label: string) => ({
    label,
    permissionAtom: () => trueAtom,
  });
  return {
    silan: {
      workCapability: () => trueAtom,
      memoryCapability: () => trueAtom,
      understandingCapability: () => trueAtom,
      notesCapability: () => trueAtom,
      spacesCapability: () => trueAtom,
      stateAtom: () => stateAtom,
      listAtom: () => ({ tag: "list" }),
      mountableProjectsAtom: () => ({ tag: "mountable-projects" }),
      environmentWorksAtom: () => emptyWorksAtom,
      botRosterAtom: () => emptyRosterAtom,
      pendingCredentialRequestsAtom: (environmentId: EnvironmentId) =>
        (environmentId === VPS_ID
          ? mockData.vpsPendingCredsAtom
          : mockData.localPendingCredsAtom) ?? emptyPendingCredsAtom,
      credentialsAtom: () => mockData.credentialsAtom ?? emptyCredentialsAtom,
      notes: {
        list: () => ({ tag: "notes" }),
      },
      approveWork: makeCmd("approveWork"),
      revokeWork: makeCmd("revokeWork"),
      acceptWork: makeCmd("acceptWork"),
      rejectWork: makeCmd("rejectWork"),
      readWorkDiff: makeCmd("readWorkDiff"),
      runWorkGate: makeCmd("runWorkGate"),
      rebaseWork: makeCmd("rebaseWork"),
      mergeWorkFastForward: makeCmd("mergeWorkFastForward"),
      answerCredentialRequest: makeCmd("answerCredentialRequest"),
      reissueCredentialRequest: makeCmd("reissueCredentialRequest"),
    } as never,
    silanDrafts: {} as never,
  };
});

vi.mock(import("../bots/botOperations"), async (original) => {
  const actual = await original();
  const trueAtom = Atom.make(true);
  return {
    ...actual,
    silanBots: {
      ...actual.silanBots,
      decideBotRequest: { label: "decideBotRequest", permissionAtom: () => trueAtom },
      mutateBot: { label: "mutateBot", permissionAtom: () => trueAtom },
    } as never,
    useSilanBotWorkspace: () => ({
      roster: {
        bots: mockData.bots,
        categories: [],
        groups: [],
        projectGovernance: [],
        spaceGovernance: [],
        threadAssignments: mockData.threadAssignments,
        pendingDecisions: mockData.pendingDecisions,
        sequence: 1,
      },
      isPending: false,
      error: null,
      refresh: () => {},
    }),
  };
});

vi.mock("../her/silanHerQueries", () => ({
  silanMemoryEntriesQueryAtom: () => ({ tag: "memory-entries" }),
  silanOwnerWorkQueryAtom: () => ({ tag: "works" }),
}));

vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: { readonly tag?: string } | null) => {
    const refresh = () => {};
    if (!atom) return { data: null, error: null, isPending: false, isSuccess: false, refresh };
    switch (atom.tag) {
      case "works":
        return {
          data: { works: mockData.works },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "memory-entries": {
        const waitingCount = mockData.memoryEntries.filter((e) => e.status === "candidate").length;
        return {
          data: {
            entries: mockData.memoryEntries,
            nextCursor: null,
            stats: { activeCount: 0, pinnedCount: 0, waitingCount },
          },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      }
      case "notes":
        return { data: { pages: [] }, error: null, isPending: false, isSuccess: true, refresh };
      default:
        return { data: {}, error: null, isPending: false, isSuccess: true, refresh };
    }
  },
}));

vi.mock(import("../spaces/silanSpacesQuery"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useSilanSpaces: () => ({
      spaces: mockData.spaces,
      spacesById: new Map(mockData.spaces.map((space) => [space.id, space])),
      isPending: false,
      error: null,
      refresh: () => {},
    }),
  };
});

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (cmd: { readonly label: string }) => async (payload: unknown) => {
    commandCalls.push({ label: cmd.label, payload });
    return { _tag: "Success" as const, value: {} };
  },
}));

import { SilanInboxPage } from "./SilanInboxPage";

function makeStandardBots(botEngId: SilanBotId, botDraftId: SilanBotId): SilanBotRosterEntry[] {
  return [
    {
      id: botEngId,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      revision: SilanRevision.make(1),
      name: "Engineer",
      avatar: { seed: "eng" },
      summary: "Migration specialist",
      instructions: "",
      source: "ownerCreated",
      tenancy: "permanent",
      spaceId: null,
      originText: null,
      leaveAt: null,
      lifecycle: "active",
      holds: [],
      reportsTo: { kind: "silan" },
      defaultRunner: {
        kind: "codingCli",
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.5",
      },
      budgetPolicy: { maxConsecutiveFailures: 3 },
      skillNoteId: null,
      categoryId: null,
      pinnedAt: null,
      sortOrder: 0,
      proposal: null,
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-25T14:00:00.000Z",
      activity: { state: "needsYou" },
      memberships: [],
      spaceMemberships: [],
    },
    {
      id: botDraftId,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      revision: SilanRevision.make(2),
      name: "Perf Inspector",
      avatar: { seed: "qa" },
      summary: "Monitors frame sizes",
      instructions: "",
      source: "silanRecruited",
      tenancy: "permanent",
      spaceId: null,
      originText: null,
      leaveAt: null,
      lifecycle: "proposed",
      holds: [],
      reportsTo: { kind: "silan" },
      defaultRunner: {
        kind: "codingCli",
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.5",
      },
      budgetPolicy: { maxConsecutiveFailures: 3 },
      skillNoteId: null,
      categoryId: null,
      pinnedAt: null,
      sortOrder: 1,
      proposal: {
        rationale: "Read-only bot to watch WebSocket payload regressions",
        sourceConversationId: CONV_ID,
        suggestedMemberships: [],
        suggestedSpaceMemberships: [
          { spaceId: SPACE_ESP, role: "reviewer", access: "readOnly", maxHelpers: 0 },
        ],
      },
      createdAt: "2026-11-25T13:45:00.000Z",
      updatedAt: "2026-11-25T13:45:00.000Z",
      activity: { state: "idle" },
      memberships: [],
      spaceMemberships: [],
    },
  ];
}

function setupFourCategoryInbox() {
  const botEngId = SilanBotId.make("bot-eng");
  const botDraftId = SilanBotId.make("bot-draft");
  const decId = SilanBotDecisionId.make("dec-1");
  const workId = SilanWorkId.make("55".repeat(16));

  setup({
    bots: makeStandardBots(botEngId, botDraftId),
    pendingDecisions: [
      {
        id: decId,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        botId: botEngId,
        projectId: PROJ_ID,
        threadId: ThreadId.make("th-1"),
        workId: null,
        runtimeRequestId: null,
        kind: "fileChange",
        prompt: "Delete 2 unused draft migration files?\n[files: 115_seed.ts, 116_tmp.ts]",
        verdict: "pendingUser",
        reason: "Matched rule: deleting tracked files.",
        canUndo: false,
        createdAt: "2026-11-25T14:06:00.000Z",
        decidedAt: null,
      },
    ],
    threadAssignments: [
      {
        threadId: ThreadId.make("th-1"),
        botId: botEngId,
        spaceId: SPACE_RELEASE,
        projectId: PROJ_ID,
        roleInTask: "helper",
        parentThreadId: null,
        delegationDepth: 1,
        effectiveAccess: "workspaceWrite",
        workId: null,
        groupId: null,
        conversationId: CONV_ID,
        headline: "Clean migrations",
        createdAt: "2026-11-25T14:00:00.000Z",
        updatedAt: "2026-11-25T14:06:00.000Z",
      },
    ],
    works: [
      {
        id: workId,
        conversationId: CONV_ID,
        environmentId: ENV_ID,
        principalId: PRINCIPAL_ID,
        ownerScope: OWNER_SCOPE,
        title: "118/119 schema order & 120 rollback verified",
        goal: "Fix schema migration order",
        categories: ["write"],
        budget: 5,
        botId: botEngId,
        spaceId: SPACE_RELEASE,
        inputs: [],
        executor: { kind: "t3Provider" },
        resource: {
          kind: "projectWorktree",
          projectId: PROJ_ID,
          spaceId: SPACE_RELEASE,
          directory: "/tmp/wt",
          branch: "silan/mig-118",
          baseCommit: "abc1234",
        },
        expiresAt: "2026-11-26T00:00:00.000Z",
        status: "approved",
        revision: SilanRevision.make(3),
        acceptance: [{ description: "Migrations pass" }],
        delegation: {
          attempt: 1,
          threadId: ThreadId.make("th-work-1"),
          sourceRunId: SilanRunId.make("a9".repeat(16)),
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.5",
          status: "executed",
          requestedAt: "2026-11-25T13:00:00.000Z",
          finishedAt: "2026-11-25T13:30:00.000Z",
          events: [],
          progress: {
            revision: SilanRevision.make(1),
            steps: [],
            files: ["118_silan.ts"],
            tests: { passed: 42, failed: 0, total: 42 },
          },
          result: {
            status: "verified",
            files: [],
            filesTruncated: false,
            finalMessage: "[diff: +84 -19] Read-only review complete.",
            checkpoint: null,
            experience: {
              experienceId: SilanExperienceId.make("e9".repeat(16)),
              experienceRevision: SilanRevision.make(1),
            },
          },
        },
      },
    ],
    memoryEntries: [{ status: "candidate" }],
    remoteCredentialRequests: [
      {
        id: SilanCredentialRequestId.make("req_vps_pending"),
        environmentId: VPS_ID,
        ownerScope: OWNER_SCOPE,
        conversationId: CONV_ID,
        runId: SilanRunId.make("a9".repeat(16)),
        spaceId: null,
        label: "VPS Deploy Key",
        reason: "Need deploy key on VPS",
        serviceKind: "generic",
        suggestedName: "vps_deploy_key",
        suggestedEnvVar: "VPS_DEPLOY_KEY",
        suggestedScope: "global",
        url: null,
        saveMode: "vault",
        status: "pending",
        credentialId: null,
        autoContinue: true,
        origin: { kind: "silan" },
        createdAt: IsoDateTime.make("2026-11-25T14:00:00.000Z"),
        resolvedAt: null,
        expiresAt: IsoDateTime.make("2099-01-01T00:00:00.000Z"),
      },
    ],
  });

  return { botEngId, botDraftId, decId, workId };
}

async function waitForSelectedCard(container: HTMLElement, selectedIndex: number | null) {
  await vi.waitFor(() => {
    const cards = [...container.querySelectorAll("[data-silan-inb-card]")];
    for (const [index, card] of cards.entries()) {
      expect(card.hasAttribute("data-selected")).toBe(index === selectedIndex);
    }
  });
}

describe("SilanInboxPage", () => {
  it("renders 4-category cards, filters by space, and shows cross-machine + Her footer", async () => {
    setupFourCategoryInbox();

    await using screen = await render(
      <SidebarProvider>
        <SilanInboxPage search={{}} />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    await expect.element(screen.getByText("3 pending items")).toBeVisible();
    await expect.element(screen.getByText("115_seed.ts")).toBeVisible();
    await expect.element(screen.getByText("42/42 passed · +84 −19")).toBeVisible();
    await expect.element(screen.getByText("VPS has 1 pending")).toBeVisible();
    await expect.element(screen.getByText("Silan noted 1 item to review ·")).toBeVisible();

    // Filter to ESP32 Display space -> updates URL search and filters list
    await userEvent.click(screen.getByRole("tab", { name: /ESP32 Display/ }));
    await vi.waitFor(() => {
      expect(screen.router?.state.location.searchStr).toContain(`space=${SPACE_ESP}`);
    });
  });

  it("dispatches approval, Bot proposal, and verified work mutations from inbox cards", async () => {
    const { botDraftId, decId, workId } = setupFourCategoryInbox();

    await using screen = await render(
      <SidebarProvider>
        <SilanInboxPage search={{}} />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    await expect.element(screen.getByText("3 pending items")).toBeVisible();

    // Approve urgent deletion request
    const allowDeleteButton = screen.getByRole("button", { name: /Allow delete/ });
    await userEvent.click(allowDeleteButton);
    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(1);
      expect(commandCalls.at(-1)).toMatchObject({
        label: "decideBotRequest",
        payload: {
          environmentId: ENV_ID,
          input: {
            decisionId: decId,
            decision: "approve",
          },
        },
      });
    });

    // Accept Bot proposal once the previous card mutation releases busyCardKey
    const acceptProposalButton = screen.getByRole("button", { name: "Create and enable" });
    await expect.element(acceptProposalButton).toBeEnabled();
    await userEvent.click(acceptProposalButton);
    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(2);
      expect(commandCalls.at(-1)).toMatchObject({
        label: "mutateBot",
        payload: {
          environmentId: ENV_ID,
          input: {
            change: {
              action: "acceptProposal",
              botId: botDraftId,
              expectedRevision: 2,
            },
          },
        },
      });
    });

    // Return for changes calls rejectWork; Accept changes calls acceptWork (never claims git merge)
    const rejectWorkButton = screen.getByRole("button", { name: "Return for changes" });
    await expect.element(rejectWorkButton).toBeEnabled();
    const acceptWorkButton = screen.getByRole("button", { name: "Accept changes" });
    await expect.element(acceptWorkButton).toBeEnabled();
    await userEvent.click(acceptWorkButton);
    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(3);
      expect(commandCalls.at(-1)).toMatchObject({
        label: "acceptWork",
        payload: {
          environmentId: ENV_ID,
          input: {
            conversationId: CONV_ID,
            workId,
            expectedRevision: 3,
            attempt: 1,
          },
        },
      });
    });
  });

  it("renders the calm corner-flower empty state when no items wait", async () => {
    setup();

    await using screen = await render(
      <SidebarProvider>
        <SilanInboxPage search={{}} />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    await expect.element(screen.getByTestId("silan-inbox-calm-empty")).toBeVisible();
    await expect.element(screen.getByText("Nothing pending")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "View completed today" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "View Decided for you" }))
      .toBeVisible();
  });

  it("navigates cards with J/K and arrows, binds Enter/D/Backspace to the selected card, and never decides a card on Escape", async () => {
    const botEngId = SilanBotId.make("bot-eng");
    const botDraftId = SilanBotId.make("bot-draft");
    const decId = SilanBotDecisionId.make("dec-kbd");

    setup({
      bots: makeStandardBots(botEngId, botDraftId),
      pendingDecisions: [
        {
          id: decId,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          botId: botEngId,
          projectId: PROJ_ID,
          threadId: ThreadId.make("th-kbd"),
          workId: null,
          runtimeRequestId: null,
          kind: "fileChange",
          prompt: "Delete 2 unused draft migration files?",
          verdict: "pendingUser",
          reason: "Matched rule: deleting tracked files.",
          canUndo: false,
          createdAt: "2026-11-25T14:06:00.000Z",
          decidedAt: null,
        },
      ],
    });

    await using screen = await render(
      <SidebarProvider>
        <SilanInboxPage search={{}} />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    await expect.element(screen.getByText("2 pending items")).toBeVisible();

    // Without selection, Escape and Enter must NOT decide the top urgent card
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Enter}");
    expect(commandCalls).toHaveLength(0);

    // J selects the first card and highlights it; Escape clears selection without deciding
    await userEvent.keyboard("j");
    await waitForSelectedCard(screen.container, 0);

    await userEvent.keyboard("{Escape}");
    await waitForSelectedCard(screen.container, null);
    expect(commandCalls).toHaveLength(0);

    // Move to second card (proposal) with ArrowDown x2, press D to dismiss the selected card only
    await userEvent.keyboard("{ArrowDown}");
    await waitForSelectedCard(screen.container, 0);
    await userEvent.keyboard("{ArrowDown}");
    await waitForSelectedCard(screen.container, 1);
    await userEvent.keyboard("d");
    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(1);
      expect(commandCalls.at(-1)).toMatchObject({
        label: "mutateBot",
        payload: {
          environmentId: ENV_ID,
          input: {
            change: {
              action: "rejectProposal",
              botId: botDraftId,
              expectedRevision: 2,
            },
          },
        },
      });
    });

    // Wait for busyCardKey to release before triggering the next keyboard mutation
    await expect.element(screen.getByRole("button", { name: /Allow delete/ })).toBeEnabled();

    // Move back up to first card with K and press Enter to approve it
    await userEvent.keyboard("k");
    await waitForSelectedCard(screen.container, 0);
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(2);
      expect(commandCalls.at(-1)).toMatchObject({
        label: "decideBotRequest",
        payload: {
          environmentId: ENV_ID,
          input: {
            decisionId: decId,
            decision: "approve",
          },
        },
      });
    });
  });

  it("ignores inbox shortcuts while focus is in the right paper, the sidebar, or an interactive child button", async () => {
    const botEngId = SilanBotId.make("bot-eng");
    const botDraftId = SilanBotId.make("bot-draft");
    const decId = SilanBotDecisionId.make("dec-scope");

    setup({
      showMockRightPaper: true,
      bots: makeStandardBots(botEngId, botDraftId),
      pendingDecisions: [
        {
          id: decId,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          botId: botEngId,
          projectId: PROJ_ID,
          threadId: ThreadId.make("th-scope"),
          workId: null,
          runtimeRequestId: null,
          kind: "fileChange",
          prompt: "Delete 2 unused draft migration files?",
          verdict: "pendingUser",
          reason: "Matched rule: deleting tracked files.",
          canUndo: false,
          createdAt: "2026-11-25T14:06:00.000Z",
          decidedAt: null,
        },
      ],
    });

    await using screen = await render(
      <SidebarProvider>
        <aside data-testid="mock-sidebar">
          <div tabIndex={0} data-testid="mock-sidebar-surface">
            Sidebar item
          </div>
        </aside>
        <SilanInboxPage search={{}} />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    await expect.element(screen.getByText("2 pending items")).toBeVisible();

    // Select the first card, then move focus into the right paper.
    await userEvent.keyboard("j");
    await waitForSelectedCard(screen.container, 0);

    const rightPaperSurface = screen.getByTestId("mock-right-paper-surface");
    (rightPaperSurface.element() as HTMLElement).focus();
    await expect.element(rightPaperSurface).toHaveFocus();
    await userEvent.keyboard("d{Backspace}jk{Enter}");
    expect(commandCalls).toHaveLength(0);
    await waitForSelectedCard(screen.container, 0);

    // Move focus into the sidebar.
    const sidebarSurface = screen.getByTestId("mock-sidebar-surface");
    (sidebarSurface.element() as HTMLElement).focus();
    await expect.element(sidebarSurface).toHaveFocus();
    await userEvent.keyboard("d{Backspace}jk{Enter}");
    expect(commandCalls).toHaveLength(0);
    await waitForSelectedCard(screen.container, 0);

    // Move focus onto an interactive child button inside the selected card.
    const denyButton = screen.getByRole("button", { name: /Deny/ });
    (denyButton.element() as HTMLElement).focus();
    await expect.element(denyButton).toHaveFocus();
    await userEvent.keyboard("d{Backspace}jk");
    expect(commandCalls).toHaveLength(0);
    await waitForSelectedCard(screen.container, 0);
  });

  it("surfaces pending credential request cards in inbox and dispatches answerCredentialRequest", async () => {
    const botEngId = SilanBotId.make("bot-eng");
    const botDraftId = SilanBotId.make("bot-draft");
    const reqId = SilanCredentialRequestId.make("req_inbox_token");

    setup({
      bots: makeStandardBots(botEngId, botDraftId),
      pendingCredentialRequests: [
        {
          id: reqId,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          conversationId: CONV_ID,
          runId: SilanRunId.make("a8".repeat(16)),
          spaceId: SPACE_RELEASE,
          label: "NPM Publish Token",
          reason: "Publish release package from CI gate",
          serviceKind: "npm",
          suggestedName: "npm_publish_token",
          suggestedEnvVar: "NPM_TOKEN",
          suggestedScope: "space",
          url: null,
          saveMode: "vault",
          status: "pending",
          credentialId: null,
          autoContinue: true,
          origin: {
            kind: "botThread",
            threadId: ThreadId.make("th-cred-1"),
            turnItemId: TurnItemId.make("item-cred-1"),
            botId: botEngId,
          },
          createdAt: IsoDateTime.make("2026-11-25T14:05:00.000Z"),
          resolvedAt: null,
          expiresAt: IsoDateTime.make("2099-01-01T00:00:00.000Z"),
        },
      ],
    });

    await using screen = await render(
      <SidebarProvider>
        <SilanInboxPage search={{}} />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    await expect.element(screen.getByText("NPM Publish Token").first()).toBeVisible();
    const declineButton = screen.getByRole("button", { name: "Not now" });
    await userEvent.click(declineButton);

    await vi.waitFor(() => {
      expect(commandCalls.some((c) => c.label === "answerCredentialRequest")).toBe(true);
      expect(commandCalls.find((c) => c.label === "answerCredentialRequest")).toMatchObject({
        label: "answerCredentialRequest",
        payload: {
          environmentId: ENV_ID,
          input: {
            requestId: reqId,
            reply: { action: "decline" },
          },
        },
      });
    });
  });

  it("gates fast-forward merge behind explicit high-risk path checkboxes in inbox Git Handoff cards", async () => {
    const botEngId = SilanBotId.make("bot-eng");
    const botDraftId = SilanBotId.make("bot-draft");
    const workId = SilanWorkId.make("77".repeat(16));
    const headCommit = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const baseCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    setup({
      bots: makeStandardBots(botEngId, botDraftId).slice(0, 1),
      works: [
        {
          id: workId,
          conversationId: CONV_ID,
          environmentId: ENV_ID,
          principalId: PRINCIPAL_ID,
          ownerScope: OWNER_SCOPE,
          title: "Relay auth hardening",
          goal: "Harden tunnel relay handshake",
          categories: ["write"],
          budget: 5,
          botId: botEngId,
          spaceId: SPACE_RELEASE,
          inputs: [],
          executor: { kind: "t3Provider" },
          resource: {
            kind: "projectWorktree",
            projectId: PROJ_ID,
            spaceId: SPACE_RELEASE,
            directory: "/tmp/wt-relay",
            branch: "silan/relay-auth",
            baseCommit,
          },
          expiresAt: "2026-11-26T00:00:00.000Z",
          status: "approved",
          revision: SilanRevision.make(4),
          acceptance: [{ description: "Host gate passes" }],
          delegation: {
            attempt: 1,
            threadId: ThreadId.make("th-work-handoff"),
            sourceRunId: SilanRunId.make("a9".repeat(16)),
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.5",
            status: "executed",
            requestedAt: "2026-11-25T13:00:00.000Z",
            finishedAt: "2026-11-25T13:30:00.000Z",
            events: [],
            result: {
              status: "verified",
              files: [
                {
                  path: "infra/relay/src/index.ts",
                  sizeBytes: 1024,
                  sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                },
              ],
              filesTruncated: false,
              finalMessage: "Hardened relay auth.",
              checkpoint: null,
              experience: {
                experienceId: SilanExperienceId.make("e8".repeat(16)),
                experienceRevision: SilanRevision.make(1),
              },
              gitHandoff: {
                branch: "silan/relay-auth",
                baseCommit,
                headCommit,
                collectionStatus: "complete",
                dirtyWorktree: false,
                uncommittedCount: 0,
                aheadCount: 1,
                diffStat: { filesChanged: 1, insertions: 24, deletions: 6 },
                changedEntries: [{ path: "infra/relay/src/index.ts", status: "modified" }],
                highRiskPaths: ["infra/relay/src/index.ts"],
              },
              verification: {
                status: "verified",
                criteria: [],
                at: IsoDateTime.make("2026-11-25T13:29:00.000Z"),
                experience: {
                  experienceId: SilanExperienceId.make("e8".repeat(16)),
                  experienceRevision: SilanRevision.make(1),
                },
                gateReceipts: [
                  {
                    headCommit,
                    kind: "hostGate",
                    targetPaths: ["infra/relay/src/index.test.ts"],
                    exitCode: 0,
                    allPassed: true,
                    summary: "[gate] ALL PASSED",
                    at: IsoDateTime.make("2026-11-25T13:29:00.000Z"),
                  },
                ],
              },
            },
          },
        },
      ],
    });

    await using screen = await render(
      <SidebarProvider>
        <SilanInboxPage search={{}} />
      </SidebarProvider>,
      { router: "/inbox" },
    );

    const mergeButton = screen.container.querySelector(
      "[data-silan-merge-ff-btn]",
    ) as HTMLButtonElement | null;
    expect(mergeButton).not.toBeNull();
    expect(mergeButton?.disabled).toBe(true);

    const riskCheckbox = screen.container.querySelector(
      '[data-silan-high-risk-checkbox="infra/relay/src/index.ts"]',
    ) as HTMLInputElement | null;
    expect(riskCheckbox).not.toBeNull();
    await userEvent.click(riskCheckbox!);

    await vi.waitFor(() => {
      expect(mergeButton?.disabled).toBe(false);
    });

    await userEvent.click(mergeButton!);
    await vi.waitFor(() => {
      const mergeCall = commandCalls.find((c) => c.label === "mergeWorkFastForward");
      expect(mergeCall).toMatchObject({
        label: "mergeWorkFastForward",
        payload: {
          environmentId: ENV_ID,
          input: {
            workId,
            expectedHeadCommit: headCommit,
            acknowledgeHighRiskPaths: true,
          },
        },
      });
    });
  });
});
