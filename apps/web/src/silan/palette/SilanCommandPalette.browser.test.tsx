import { EnvironmentId, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { SilanBotId, type SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
  type SilanConversation,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { openCommandPalette } from "../../commandPaletteBus";
import { CommandPalette } from "../../components/CommandPalette";
import { useCommandPaletteStore } from "../../commandPaletteStore";
import { silanTopicPanelRef, useRightPanelStore } from "../../rightPanelStore";

const {
  ENV_ID,
  OWNER_SCOPE,
  PRINCIPAL_ID,
  SPACE_RELEASE,
  SPACE_ESP,
  CONV_ID,
  NOTE_ID,
  BOT_ID,
  INITIAL_CONVERSATION,
  commandCalls,
  mockState,
} = vi.hoisted(() => {
  const envId = "env-local" as EnvironmentId;
  const ownerScope = "s".repeat(32) as SilanScopeId;
  const convId = "c".repeat(32) as SilanConversationId;
  const initialConversation: SilanConversation = {
    id: convId,
    environmentId: envId,
    ownerScope,
    createdByPrincipalId: "p".repeat(32) as SilanPrincipalId,
    revision: 2 as SilanRevision,
    title: "Pick a 27-inch monitor",
    spaceId: null,
    lifecycle: "active",
    messageCount: 1 as SilanConversation["messageCount"],
    lastMessageAt: "2026-11-20T00:00:00.000Z",
    createdAt: "2026-11-20T00:00:00.000Z",
    updatedAt: "2026-11-20T00:00:00.000Z",
  };
  return {
    ENV_ID: envId,
    OWNER_SCOPE: ownerScope,
    PRINCIPAL_ID: "p".repeat(32) as SilanPrincipalId,
    SPACE_RELEASE: "a".repeat(32) as SilanSpaceId,
    SPACE_ESP: "b".repeat(32) as SilanSpaceId,
    CONV_ID: convId,
    NOTE_ID: "d".repeat(32) as SilanWorkObjectId,
    BOT_ID: "e".repeat(32) as SilanBotId,
    INITIAL_CONVERSATION: initialConversation,
    commandCalls: [] as Array<{ readonly label: string; readonly payload: unknown }>,
    mockState: {
      spaces: [] as ReadonlyArray<SilanSpaceEntry>,
      conversations: [initialConversation] as ReadonlyArray<SilanConversation>,
      notes: [] as ReadonlyArray<SilanNotePage>,
      bots: [] as ReadonlyArray<SilanBotRosterEntry>,
    },
  };
});

vi.mock("../../state/environments", async (original) => {
  const actual = await original<typeof import("../../state/environments")>();
  return {
    ...actual,
    useEnvironments: () => ({
      isReady: true,
      environments: [
        {
          environmentId: ENV_ID,
          label: "Local",
          entry: { target: { _tag: "PrimaryConnectionTarget" } },
          connection: { phase: "connected" },
          serverConfig: {
            silanConversations: true,
            silanModelSettings: true,
            silanNotes: true,
            environment: { capabilities: {} },
          },
        },
      ] as never,
    }),
    usePrimaryEnvironmentId: () => ENV_ID,
  };
});

vi.mock("../shell/silanShellState", async (original) => {
  const actual = await original<typeof import("../shell/silanShellState")>();
  return {
    ...actual,
    useSilanShellEnvironmentState: () => ({
      environmentId: ENV_ID,
      explicitEnvironmentId: undefined,
      activeConversationId: CONV_ID,
      works: [],
    }),
  };
});

vi.mock("../../state/silan", async () => {
  const { Atom } = await import("effect/reactivity");
  const trueAtom = Atom.make(true);
  const stateAtom = Atom.make({
    generation: 1,
    afterSequence: 0,
    matterSequence: 0,
    memorySequence: 0,
    understandingSequence: 0,
    workSequence: 0,
    conversations: [INITIAL_CONVERSATION] as ReadonlyArray<SilanConversation>,
    conversationCursor: null,
    details: new Map(),
    pending: new Map(),
  });
  return {
    silan: {
      notesCapability: () => trueAtom,
      understandingCapability: () => trueAtom,
      stateAtom: () => stateAtom,
      listAtom: () => ({ tag: "list" }),
      notes: {
        list: () => ({ tag: "notes" }),
      },
    } as never,
    silanDrafts: {} as never,
  };
});

vi.mock("./silanPaletteCommands", async () => {
  const { Atom } = await import("effect/reactivity");
  const trueAtom = Atom.make(true);
  return {
    mutateSilanSpaceCommand: {
      label: "silan-mutate-space",
      permissionAtom: () => trueAtom,
    },
    setSilanConversationSpaceCommand: {
      label: "silan-set-conversation-space",
      permissionAtom: () => trueAtom,
    },
  };
});

vi.mock("../spaces/silanSpacesQuery", async (original) => {
  const actual = await original<typeof import("../spaces/silanSpacesQuery")>();
  return {
    ...actual,
    useSilanSpaces: () => ({
      spaces: mockState.spaces,
      spacesById: new Map(mockState.spaces.map((space) => [space.id, space])),
      isPending: false,
      error: null,
      refresh: () => {},
    }),
  };
});

vi.mock("../bots/botOperations", () => ({
  useSilanBotWorkspace: () => ({
    roster: {
      bots: mockState.bots,
      categories: [],
      groups: [],
      projects: [],
    },
    isPending: false,
    error: null,
    refresh: () => {},
  }),
}));

vi.mock("../her/silanHerQueries", () => ({
  silanOwnerUnderstandingQueryAtom: () => ({ tag: "understandings" }),
  silanOwnerWorkQueryAtom: () => ({ tag: "works" }),
}));

vi.mock("../../state/query", async (original) => {
  const actual = await original<typeof import("../../state/query")>();
  return {
    ...actual,
    useEnvironmentQuery: (atom: { readonly tag?: string } | null) => {
      const refresh = () => {};
      if (!atom)
        return {
          data: null,
          dataUpdatedAt: 0,
          error: null,
          failure: null,
          isPending: false,
          isSuccess: false,
          refresh,
        };
      if (atom.tag === "notes") {
        return {
          data: { pages: mockState.notes, nextCursor: null },
          dataUpdatedAt: 1,
          error: null,
          failure: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      }
      if (atom.tag === "understandings") {
        return {
          data: { entries: [], nextCursor: null },
          dataUpdatedAt: 1,
          error: null,
          failure: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      }
      return {
        data: {},
        dataUpdatedAt: 1,
        error: null,
        failure: null,
        isPending: false,
        isSuccess: true,
        refresh,
      };
    },
  };
});

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (cmd: { readonly label: string }) => async (payload: unknown) => {
    commandCalls.push({ label: cmd.label, payload });
    if (cmd.label === "silan-mutate-space") {
      return {
        _tag: "Success" as const,
        value: {
          space: {
            id: SPACE_RELEASE,
            title: "Release Hub",
          },
          mounts: [],
        },
      };
    }
    if (cmd.label === "silan-set-conversation-space") {
      return {
        _tag: "Success" as const,
        value: {
          conversation: {
            ...mockState.conversations[0]!,
            spaceId: SPACE_ESP,
          },
        },
      };
    }
    return { _tag: "Success" as const, value: {} };
  },
}));

function setup() {
  commandCalls.length = 0;
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  useRightPanelStore.setState(useRightPanelStore.getInitialState(), true);
  mockState.spaces = [
    {
      id: SPACE_ESP,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      authorPrincipalId: PRINCIPAL_ID,
      revision: SilanRevision.make(1),
      title: "ESP32 Desk Display",
      goal: "Desktop hardware & e-ink",
      progressSummary: null,
      blocker: null,
      nextStep: null,
      origin: "userStated",
      status: "active",
      adopted: true,
      originConversationId: null,
      source: null,
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
      mounts: [],
    },
    {
      id: SPACE_RELEASE,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      authorPrincipalId: PRINCIPAL_ID,
      revision: SilanRevision.make(1),
      title: "Silan 1 Launch",
      goal: "Public launch checklist",
      progressSummary: null,
      blocker: null,
      nextStep: null,
      origin: "userStated",
      status: "active",
      adopted: true,
      originConversationId: null,
      source: null,
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
      mounts: [],
    },
  ];
  mockState.conversations = [INITIAL_CONVERSATION];
  mockState.notes = [
    {
      id: NOTE_ID,
      kind: "note",
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      spaceId: SPACE_RELEASE,
      revision: SilanRevision.make(1),
      lifecycle: "active",
      readOnly: false,
      title: "Launch Walkthrough Checklist",
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
      createdBy: { principalId: PRINCIPAL_ID, actor: "client" },
      updatedBy: { principalId: PRINCIPAL_ID, actor: "client" },
      participants: [],
    },
  ];
  mockState.bots = [
    {
      id: BOT_ID,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      revision: SilanRevision.make(1),
      name: "QA Inspector",
      summary: "Runs Silan 1 launch regression checks",
      instructions: null,
      lifecycle: "active",
      origin: { kind: "manual" },
      avatar: { seed: "qa" },
      defaultRunner: {
        driver: ProviderDriverKind.make("codex"),
        instanceId: ProviderInstanceId.make("codex"),
      },
      categoryId: null,
      projectIds: [],
      skillIds: [],
      mcpServerNames: [],
      holds: [],
      consecutiveFailures: 0,
      activity: { state: "idle", updatedAt: "2026-11-20T00:00:00.000Z" },
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
    } as never,
  ];
}

describe("SilanCommandPalette", () => {
  it("cycles scopes with Tab, moves current topic to a Space, creates a Space, and opens a Note in Right Panel on Mod+Enter", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>, {
      router: "/silan",
    });

    openCommandPalette({});
    const input = page.getByPlaceholder("Search spaces, topics, notes, Bots, or settings…");
    await expect.element(input).toHaveFocus();

    // Tab cycles scope from All -> Spaces, Shift+Tab cycles back to All
    await userEvent.keyboard("{Tab}");
    await expect
      .element(page.getByRole("tab", { name: "Spaces" }))
      .toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect
      .element(page.getByRole("tab", { name: "All" }))
      .toHaveAttribute("aria-selected", "true");

    // Enter 2nd-level Move-to-Space flow, verify Backspace returns, then move topic into ESP32 Desk Display
    await page.getByRole("option", { name: /Move current topic to space/i }).click();
    const moveInput = page.getByPlaceholder(/Choose a space for "Pick a 27-inch monitor"/);
    await expect.element(moveInput).toHaveFocus();
    await userEvent.keyboard("{Backspace}");
    await expect
      .element(page.getByPlaceholder("Search spaces, topics, notes, Bots, or settings…"))
      .toHaveFocus();

    await page.getByRole("option", { name: /Move current topic to space/i }).click();
    await page.getByRole("option", { name: /ESP32 Desk Display/ }).click();
    await vi.waitFor(() => {
      expect(commandCalls.some((call) => call.label === "silan-set-conversation-space")).toBe(true);
      expect(useCommandPaletteStore.getState().open).toBe(false);
    });

    // Reopen with prefilled query -> Create space directly from query
    openCommandPalette({ query: "Release Hub" });
    await page.getByRole("option", { name: /New space/i }).click();
    await vi.waitFor(() => {
      expect(commandCalls.some((call) => call.label === "silan-mutate-space")).toBe(true);
      expect(useCommandPaletteStore.getState().open).toBe(false);
    });

    // Reopen -> filter to Notes via Tab x3 -> press Control+Enter to open Note in Right Panel
    openCommandPalette({ query: "Launch Walkthrough" });
    const reopenInput = page.getByPlaceholder("Search spaces, topics, notes, Bots, or settings…");
    await expect.element(reopenInput).toHaveFocus();
    await userEvent.keyboard("{Tab}{Tab}{Tab}");
    await expect
      .element(page.getByRole("tab", { name: "Notes" }))
      .toHaveAttribute("aria-selected", "true");
    await expect
      .element(page.getByRole("option", { name: /Launch Walkthrough Checklist/ }))
      .toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");

    await vi.waitFor(() => {
      const panelRef = silanTopicPanelRef(ENV_ID, CONV_ID);
      const surfaces =
        useRightPanelStore.getState().byThreadKey[`${panelRef.environmentId}:${panelRef.threadId}`]
          ?.surfaces ?? [];
      expect(surfaces).toContainEqual(
        expect.objectContaining({
          kind: "silan-note",
          pageId: NOTE_ID,
        }),
      );
    });
  });
});
