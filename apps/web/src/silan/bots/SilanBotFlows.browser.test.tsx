import "../../index.css";

import { EnvironmentId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import {
  SilanBotGroupId,
  SilanBotId,
  type SilanBotGroup,
  type SilanBotRosterEntry,
  type SilanGetBotRosterResult,
} from "@t3tools/contracts/silan/bots";
import {
  SilanConversationTitle,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
} from "@t3tools/contracts/silan/domain";
import { SilanSpaceGoal, type SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { SidebarProvider } from "../../components/ui/sidebar";
import { render } from "../../../test/render";
import { CreateBotDialog } from "./BotFlows";
import { silanBots } from "./botOperations";
import { buildRunnerOptions } from "./SilanBotAvatar";
import { SilanBotPage } from "./SilanBotPage";
import { DissolveGroupDialog, SilanGroupPage } from "./SilanGroupPage";

const ENV_ID = EnvironmentId.make("env-local");
const SCOPE_ID = SilanScopeId.make("owner");
const OWNER_ID = SilanPrincipalId.make("owner");
const BOT_A = SilanBotId.make("bot-a");
const GROUP_ID = SilanBotGroupId.make("grp-1");
const SPACE_SILAN = SilanSpaceId.make("space-silan");
const SPACE_RESEARCH = SilanSpaceId.make("space-research");
const MOUNT_EREMION = SilanSpaceMountId.make("mount-eremion");
const PROJ_EREMION = ProjectId.make("proj-1");
const NOW = "2026-11-25T00:00:00.000Z";

const SAMPLE_SPACES: ReadonlyArray<SilanSpaceEntry> = [
  {
    id: SPACE_SILAN,
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    authorPrincipalId: OWNER_ID,
    revision: SilanRevision.make(1),
    title: SilanConversationTitle.make("Silan 1 Release"),
    goal: SilanSpaceGoal.make("Ship Silan 1"),
    progressSummary: null,
    blocker: null,
    nextStep: null,
    origin: "userStated",
    status: "active",
    adopted: true,
    originConversationId: null,
    source: null,
    createdAt: NOW,
    updatedAt: NOW,
    mounts: [
      {
        id: MOUNT_EREMION,
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        spaceId: SPACE_SILAN,
        revision: SilanRevision.make(1),
        kind: "project",
        projectId: PROJ_EREMION,
        label: null,
        isDefault: true,
        sortOrder: 0,
        repoTitle: "eremion",
        workspaceRoot: "/workspace/eremion",
        status: "ready",
        missing: false,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
  },
  {
    id: SPACE_RESEARCH,
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    authorPrincipalId: OWNER_ID,
    revision: SilanRevision.make(1),
    title: SilanConversationTitle.make("AI Hardware Weekly"),
    goal: SilanSpaceGoal.make("Weekly hardware notes"),
    progressSummary: null,
    blocker: null,
    nextStep: null,
    origin: "userStated",
    status: "active",
    adopted: true,
    originConversationId: null,
    source: null,
    createdAt: NOW,
    updatedAt: NOW,
    mounts: [],
  },
];

const mockState = vi.hoisted(() => ({
  calls: [] as Array<{ readonly label: string; readonly value: unknown }>,
  roster: null as SilanGetBotRosterResult | null,
  reset() {
    mockState.calls = [];
    mockState.roster = null;
  },
}));

vi.mock("../../components/ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <div>{text}</div>,
}));

vi.mock("../shell/silanShellState", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shell/silanShellState")>();
  return {
    ...actual,
    silanEnvironmentSelectionAtom: () =>
      Atom.make({ status: "ready" as const, environmentId: ENV_ID }),
  };
});

vi.mock("../../state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/server")>();
  return {
    ...actual,
    providersIgnoringCheckedAtAtom: () =>
      Atom.make([
        {
          instanceId: ProviderInstanceId.make("codex"),
          driver: "codex",
          displayName: "Codex",
          enabled: true,
          installed: true,
          status: "ready",
          isDefault: true,
          auth: { status: "authenticated" },
          models: [{ slug: "gpt-5.4", name: "GPT-5.4", isDefault: true, isCustom: false }],
        },
      ] as never),
  };
});

vi.mock("../../state/entities", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/entities")>();
  return {
    ...actual,
    useProjects: () => [
      {
        id: PROJ_EREMION,
        environmentId: ENV_ID,
        title: "eremion",
        workspaceRoot: "/workspace/eremion",
        defaultModelSelection: null,
        scripts: [],
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    useThreadShells: () => [],
  };
});

vi.mock("../spaces/silanSpacesQuery", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../spaces/silanSpacesQuery")>();
  return {
    ...actual,
    useSilanSpaces: () => ({
      spaces: SAMPLE_SPACES,
      spacesById: new Map(SAMPLE_SPACES.map((entry) => [entry.id, entry])),
      isPending: false,
      error: null,
      refresh: () => undefined,
    }),
  };
});

vi.mock("./botOperations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./botOperations")>();
  return {
    ...actual,
    useSilanBotWorkspace: () => ({
      roster: mockState.roster,
      isPending: false,
      error: null,
      refresh: () => undefined,
    }),
    useBotSkillNote: () => ({
      data: null,
      isPending: false,
      error: null,
      refresh: () => undefined,
    }),
  };
});

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { readonly label: string }) => {
    return async (value: unknown) => {
      mockState.calls.push({ label: command.label, value });
      if (command.label === silanBots.mutateBot.label) {
        return AsyncResult.success({
          bot: { id: "bot-created" },
          memberships: [],
          spaceMemberships: [],
          receipt: {},
        });
      }
      if (command.label === silanBots.stopBot.label) {
        return AsyncResult.success({
          bot: { id: "bot-a" },
          interruptedThreadIds: ["thread-1"],
          receipt: {},
        });
      }
      if (command.label === silanBots.mutateBotGroup.label) {
        return AsyncResult.success({
          group: { id: "grp-1" },
          receipt: {},
        });
      }
      if (command.label === silanBots.setSpaceGovernance.label) {
        return AsyncResult.success({
          governance: {},
          receipt: {},
        });
      }
      if (command.label === silanBots.launchBotThread.label) {
        return AsyncResult.success({
          threadId: "thread-launched",
          assignment: {},
          escalationTarget: { kind: "silan" },
          escalationWarning: null,
          receipt: {},
        });
      }
      return AsyncResult.success({});
    };
  },
}));

vi.mock("../../state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => async (value: unknown) => {
    mockState.calls.push({ label: "orchestration:startTurn", value });
    return AsyncResult.success({});
  },
}));

async function setup() {
  mockState.reset();
  await page.viewport(1280, 900);
}

function makeGroup(): SilanBotGroup {
  return {
    id: GROUP_ID,
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    revision: SilanRevision.make(2),
    title: "Release Gate",
    goal: "Verify migration 118 before cutover",
    spaceId: SPACE_SILAN,
    projectId: PROJ_EREMION,
    conversationId: null,
    lead: { kind: "silan" },
    members: [{ botId: BOT_A, role: "helper" }],
    lifecycle: "active",
    createdAt: NOW as never,
    updatedAt: NOW as never,
  };
}

const SAMPLE_PROVIDER_ENTRIES = [
  {
    instanceId: ProviderInstanceId.make("codex"),
    driverKind: "codex" as never,
    displayName: "Codex",
    enabled: true,
    installed: true,
    status: "ready" as const,
    isDefault: true,
    isAvailable: true,
    snapshot: {} as never,
    models: [{ slug: "gpt-5.4", name: "GPT-5.4" }] as never,
  },
];

describe("SilanBotFlows browser interactions", () => {
  it("validates required fields, adds a 0-mount research space, and submits spaceMemberships in CreateBotDialog", async () => {
    await setup();
    const onCreated = vi.fn();

    await using _screen = await render(
      <CreateBotDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        categories={[]}
        providerEntries={SAMPLE_PROVIDER_ENTRIES}
        onCreated={onCreated}
      />,
      { router: "/bots" },
    );

    const createButton = page.getByRole("button", { name: "Create Bot" });
    await userEvent.click(createButton);
    await expect.element(page.getByRole("alert")).toHaveTextContent("Enter a name for this Bot.");
    expect(mockState.calls).toHaveLength(0);

    await userEvent.click(page.getByRole("button", { name: "Shuffle portrait" }));
    await userEvent.type(page.getByPlaceholder("e.g. Release Warden"), "Schema Guard");
    await userEvent.type(
      page.getByPlaceholder("What this Bot owns and checks first"),
      "Audits SQLite migrations and rollback safety",
    );

    // Add second space (`AI Hardware Weekly`, 0-mount pure research space) and verify context-aware role label.
    await userEvent.click(page.getByRole("button", { name: "+ Join space" }));
    await expect.element(page.getByText("Member (notes & topics)")).toBeVisible();

    await userEvent.click(createButton);

    await vi.waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("bot-created");
    });
    const mutateCall = mockState.calls.find((c) => c.label === silanBots.mutateBot.label);
    expect(mutateCall).toBeDefined();
    expect(mutateCall?.value).toMatchObject({
      environmentId: ENV_ID,
      input: {
        change: {
          action: "create",
          name: "Schema Guard",
          spaceMemberships: [
            { spaceId: SPACE_SILAN, role: "member", access: "workspaceWrite" },
            { spaceId: SPACE_RESEARCH, role: "member", access: "workspaceWrite" },
          ],
        },
      },
    });
  });

  it("renders Bot profile joined-spaces strip, pill composer without directory chip, and mutates space permissions", async () => {
    await setup();
    mockState.roster = {
      bots: [
        {
          id: BOT_A,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(1),
          name: "Engineer",
          avatar: { seed: "eng" },
          summary: "Owns migrations and Effect service boundaries.",
          instructions: "",
          source: "ownerCreated",
          tenancy: "permanent",
          spaceId: null,
          originText: null,
          leaveAt: null,
          lifecycle: "active",
          holds: [],
          reportsTo: { kind: "silan" },
          defaultRunner: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          budgetPolicy: { maxConsecutiveFailures: 3, dailyCostUsdLimit: 25 },
          skillNoteId: null,
          categoryId: null,
          pinnedAt: null,
          sortOrder: 0,
          proposal: null,
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "working", headline: "Updating migration 120" },
          memberships: [],
          spaceMemberships: [
            {
              environmentId: ENV_ID,
              ownerScope: SCOPE_ID,
              spaceId: SPACE_SILAN,
              botId: BOT_A,
              revision: SilanRevision.make(1),
              role: "reviewer",
              access: "readOnly",
              whoCanAssign: "silanOnly",
              maxHelpers: 0,
              allowedActions: [],
              grantedBy: "user",
              createdAt: NOW as never,
              updatedAt: NOW as never,
            },
            {
              environmentId: ENV_ID,
              ownerScope: SCOPE_ID,
              spaceId: SPACE_RESEARCH,
              botId: BOT_A,
              revision: SilanRevision.make(1),
              role: "member",
              access: "workspaceWrite",
              whoCanAssign: "spaceLead",
              maxHelpers: 2,
              allowedActions: [],
              grantedBy: "user",
              createdAt: NOW as never,
              updatedAt: NOW as never,
            },
          ],
        },
      ],
      categories: [],
      groups: [],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };

    await using screen = await render(
      <SidebarProvider>
        <SilanBotPage botId={BOT_A} search={{ environmentId: ENV_ID, tab: "chat" }} />
      </SidebarProvider>,
      { router: "/bots/bot-a" },
    );

    const strip = screen.getByTestId("bot-joined-spaces-strip");
    await expect.element(strip.getByText("Joined spaces · 2")).toBeVisible();
    await expect.element(strip.getByText("Read-only")).toBeVisible();
    // Composer has no project/directory picker capsule.
    expect(screen.container.querySelector('[aria-label^="Choose project"]')).toBeNull();

    // Render `Spaces & permissions` tab (`tab: "access"`) and update whoCanAssign via `silan.setSpaceGovernance`.
    await screen.rerender(
      <SidebarProvider>
        <SilanBotPage botId={BOT_A} search={{ environmentId: ENV_ID, tab: "access" }} />
      </SidebarProvider>,
    );
    const permTab = screen.getByTestId("bot-spaces-permissions-tab");
    await expect.element(permTab.getByText("0 mounts · Pure research space")).toBeVisible();
    await expect.element(permTab.getByText("Member (notes & topics)")).toBeVisible();
    await expect.element(permTab.getByText("Reviewer (strictly read-only)")).toBeVisible();

    await userEvent.click(
      permTab.getByRole("combobox", { name: "Who may assign in Silan 1 Release" }),
    );
    await userEvent.click(page.getByRole("option", { name: "Space lead may assign" }));

    await vi.waitFor(() => {
      const govCall = mockState.calls.find((c) => c.label === silanBots.setSpaceGovernance.label);
      expect(govCall?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          spaceId: SPACE_SILAN,
          memberships: [
            {
              operation: "upsert",
              botId: BOT_A,
              role: "reviewer",
              access: "readOnly",
              whoCanAssign: "spaceLead",
            },
          ],
        },
      });
    });
  });

  it("enforces stop-before-dissolve when a Group still has active Bot tasks", async () => {
    await setup();
    const onDissolved = vi.fn();
    const group: SilanBotGroup & { readonly _entry?: SilanBotRosterEntry } = makeGroup();

    await using _screen = await render(
      <DissolveGroupDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        group={group}
        activeBotIds={[BOT_A]}
        primaryBotName="Schema Guard"
        activeCount={2}
        onDissolved={onDissolved}
      />,
      { router: "/groups/grp-1" },
    );

    await expect
      .element(
        page.getByText("Schema Guard still has 2 active task(s) running in this Group", {
          exact: false,
        }),
      )
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Archive Group instead" })).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Stop tasks & dissolve" }));

    await vi.waitFor(() => {
      expect(onDissolved).toHaveBeenCalledTimes(1);
    });
    expect(mockState.calls.map((call) => call.label)).toEqual([
      silanBots.stopBot.label,
      silanBots.mutateBotGroup.label,
    ]);
  });

  it("excludes unauthenticated, uninstalled, and devReplay providers and links to Settings when none are ready", async () => {
    await setup();
    const mixedEntries = [
      ...SAMPLE_PROVIDER_ENTRIES,
      {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driverKind: "claudeAgent" as never,
        displayName: "Claude",
        enabled: true,
        installed: true,
        status: "warning" as const,
        isDefault: true,
        isAvailable: true,
        snapshot: { auth: { status: "unauthenticated" } } as never,
        models: [{ slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" }] as never,
      },
      {
        instanceId: ProviderInstanceId.make("cursor"),
        driverKind: "cursor" as never,
        displayName: "Cursor",
        enabled: true,
        installed: false,
        status: "error" as const,
        isDefault: true,
        isAvailable: false,
        snapshot: { auth: { status: "unknown" } } as never,
        models: [{ slug: "cursor-default", name: "Cursor" }] as never,
      },
      {
        instanceId: ProviderInstanceId.make("devReplay"),
        driverKind: "acpRegistry" as never,
        displayName: "Replay (dev)",
        enabled: true,
        installed: true,
        status: "ready" as const,
        isDefault: false,
        isAvailable: true,
        snapshot: { auth: { status: "unknown" } } as never,
        models: [{ slug: "showcase", name: "Showcase" }] as never,
      },
    ];
    expect(buildRunnerOptions(mixedEntries).map((item) => item.instanceId)).toEqual(["codex"]);

    const unreadyOnly = mixedEntries.slice(1);
    expect(buildRunnerOptions(unreadyOnly)).toEqual([]);

    await using _screen = await render(
      <CreateBotDialog
        open
        onOpenChange={() => {}}
        environmentId={ENV_ID}
        categories={[]}
        providerEntries={unreadyOnly}
      />,
      { router: "/bots" },
    );

    await expect.element(page.getByTestId("bot-runner-empty")).toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "Sign in in Settings" }))
      .toHaveAttribute("href", "/settings/providers");
    await expect.element(page.getByRole("button", { name: "Create Bot" })).toBeDisabled();
  });

  it("renders Group bound space, presence pill, @mention popover, and dispatches via Space mount", async () => {
    await setup();
    await page.viewport(1600, 960);
    const botQa = SilanBotId.make("bot-qa");
    mockState.roster = {
      bots: [
        {
          id: BOT_A,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(1),
          name: "Engineer",
          avatar: { seed: "eng" },
          summary: "Owns migrations.",
          instructions: "",
          source: "ownerCreated",
          tenancy: "permanent",
          spaceId: null,
          originText: null,
          leaveAt: null,
          lifecycle: "active",
          holds: [],
          reportsTo: { kind: "silan" },
          defaultRunner: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          budgetPolicy: { maxConsecutiveFailures: 3 },
          skillNoteId: null,
          categoryId: null,
          pinnedAt: null,
          sortOrder: 0,
          proposal: null,
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "working", headline: "Running regression suite" },
          memberships: [],
          spaceMemberships: [],
        },
        {
          id: botQa,
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          revision: SilanRevision.make(3),
          name: "QA",
          avatar: { seed: "qa" },
          summary: "Read-only auditor.",
          instructions: "",
          source: "ownerCreated",
          tenancy: "temporary",
          spaceId: SPACE_SILAN,
          originText: "Temporary migration reviewer",
          leaveAt: null,
          lifecycle: "active",
          holds: [],
          reportsTo: { kind: "silan" },
          defaultRunner: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          budgetPolicy: { maxConsecutiveFailures: 3 },
          skillNoteId: null,
          categoryId: null,
          pinnedAt: null,
          sortOrder: 1,
          proposal: null,
          createdAt: NOW as never,
          updatedAt: NOW as never,
          activity: { state: "needsYou", headline: "Waiting for your call" },
          memberships: [],
          spaceMemberships: [],
        },
      ],
      categories: [],
      groups: [
        {
          ...makeGroup(),
          lead: { kind: "bot", botId: botQa },
          members: [
            { botId: BOT_A, role: "helper" },
            { botId: botQa, role: "reviewer" },
          ],
        },
      ],
      projectGovernance: [],
      spaceGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    };

    await using screen = await render(
      <SidebarProvider>
        <SilanGroupPage groupId={GROUP_ID} search={{ environmentId: ENV_ID, panel: "manage" }} />
      </SidebarProvider>,
      { router: "/groups/grp-1" },
    );

    await expect.element(screen.getByText("1 working · 1 waiting on you")).toBeVisible();
    await expect.element(page.getByText("QA leads · 2")).toBeVisible();
    await expect.element(page.getByText("Shares mounts and notes in this space")).toBeVisible();

    const composerForm = screen.container.querySelector(
      "form[data-silan-composer]",
    ) as HTMLFormElement;
    expect(composerForm?.getAttribute("data-pill-layout")).toBe("idle");

    // Trigger Switch space on the inline This Group card -> temporary Bot conflict -> atomic Remove from Group first
    await userEvent.click(page.getByTestId("group-switch-space-trigger"));
    await userEvent.click(page.getByRole("menuitem", { name: "AI Hardware Weekly" }));
    await expect.element(page.getByTestId("group-temp-bot-space-dialog")).toBeVisible();
    await userEvent.click(page.getByTestId("group-space-conflict-remove-bot"));

    await vi.waitFor(() => {
      const atomicCall = mockState.calls.find((c) => c.label === silanBots.mutateBotGroup.label);
      expect(atomicCall?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          change: {
            action: "update",
            groupId: GROUP_ID,
            spaceId: SPACE_RESEARCH,
            lead: { kind: "silan" },
            members: [{ botId: BOT_A, role: "helper" }],
          },
        },
      });
    });

    // Also verify Remove from space -> Keep as permanent -> mutateBot(keepTemporary) then mutateBotGroup(spaceId: null)
    mockState.calls = [];
    await userEvent.click(page.getByTestId("group-remove-space-btn"));
    await expect.element(page.getByTestId("group-temp-bot-space-dialog")).toBeVisible();
    await userEvent.click(page.getByTestId("group-space-conflict-keep-permanent"));

    await vi.waitFor(() => {
      expect(mockState.calls.map((c) => c.label)).toEqual([
        silanBots.mutateBot.label,
        silanBots.mutateBotGroup.label,
      ]);
      expect(mockState.calls[0]?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          change: {
            action: "keepTemporary",
            botId: botQa,
            expectedRevision: 3,
          },
        },
      });
      expect(mockState.calls[1]?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          change: {
            action: "update",
            groupId: GROUP_ID,
            spaceId: null,
          },
        },
      });
    });

    const composer = screen.container.querySelector(
      "textarea[data-silan-composer-input]",
    ) as HTMLTextAreaElement;
    expect(composer).not.toBeNull();

    await userEvent.click(composer);
    await userEvent.type(composer, "@");
    const atPop = screen.getByTestId("group-at-popover");
    await expect.element(atPop).toBeVisible();
    await expect.element(atPop.getByText("Engineer")).toBeVisible();
    await expect.element(atPop.getByText("QA")).toBeVisible();

    await userEvent.keyboard("{Enter}");
    expect(composer.value).toBe("@Engineer ");

    await userEvent.type(composer, "Add DROP INDEX before DROP TABLE{Enter}");

    await vi.waitFor(() => {
      const launchCall = mockState.calls.find((c) => c.label === silanBots.launchBotThread.label);
      expect(launchCall?.value).toMatchObject({
        environmentId: ENV_ID,
        input: {
          botId: BOT_A,
          spaceId: SPACE_SILAN,
          mountId: MOUNT_EREMION,
          projectId: PROJ_EREMION,
          groupId: GROUP_ID,
          roleInTask: "helper",
          initialMessage: "@Engineer Add DROP INDEX before DROP TABLE",
        },
      });
    });
  });
});
