import "../../index.css";

import { EnvironmentId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import {
  SilanBotGroupId,
  SilanBotId,
  type SilanBotGroup,
  type SilanBotRosterEntry,
} from "@t3tools/contracts/silan/bots";
import { SilanRevision, SilanScopeId } from "@t3tools/contracts/silan/domain";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { CreateBotDialog } from "./BotFlows";
import { silanBots } from "./botOperations";
import { buildRunnerOptions } from "./SilanBotAvatar";
import { DissolveGroupDialog } from "./SilanGroupPage";

const mockState = vi.hoisted(() => ({
  calls: [] as Array<{ readonly label: string; readonly value: unknown }>,
  reset() {
    mockState.calls = [];
  },
}));

vi.mock("../../components/ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <div>{text}</div>,
}));

vi.mock("../../state/entities", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/entities")>();
  return {
    ...actual,
    useProjects: () => [
      {
        id: "proj-1" as never,
        environmentId: "env-local" as never,
        title: "Silan Desktop",
        workspaceRoot: "/workspace/silan",
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-11-24T00:00:00.000Z",
        updatedAt: "2026-11-24T00:00:00.000Z",
      },
    ],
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
      return AsyncResult.success({});
    };
  },
}));

const ENV_ID = EnvironmentId.make("env-local");
const SCOPE_ID = SilanScopeId.make("owner");
const BOT_A = SilanBotId.make("bot-a");
const GROUP_ID = SilanBotGroupId.make("grp-1");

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
    projectId: ProjectId.make("proj-1"),
    conversationId: null,
    lead: { kind: "silan" },
    members: [{ botId: BOT_A, role: "helper" }],
    lifecycle: "active",
    createdAt: "2026-11-24T00:00:00.000Z" as never,
    updatedAt: "2026-11-24T00:00:00.000Z" as never,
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
  it("validates required fields, shuffles composer portrait, and submits CreateBotDialog", async () => {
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
    await userEvent.click(createButton);

    await vi.waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("bot-created");
    });
    const mutateCall = mockState.calls.find((c) => c.label === silanBots.mutateBot.label);
    expect(mutateCall).toBeDefined();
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
});
