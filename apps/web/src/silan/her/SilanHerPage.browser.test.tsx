import type { EnvironmentId } from "@t3tools/contracts";
import {
  type SilanBotId,
  type SilanConversationId,
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanMemoryGrantId,
  type SilanMemoryAccessLogItem,
  type SilanMemoryEntry,
  type SilanMemoryGrantItem,
  type SilanMemorySuppression,
} from "@t3tools/contracts/silan/memory";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { AsyncResult, Atom } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { SidebarProvider } from "../../components/ui/sidebar";
import { ToastProvider } from "../../components/ui/toast";
import { render } from "../../../test/render";

const { ENV_ID, CONV_ID, SPACE_SILAN, SPACE_BILLING, BOT_ARCH, commandCalls, mockData } =
  vi.hoisted(() => ({
    ENV_ID: "env-local" as EnvironmentId,
    CONV_ID: "cccccccccccccccccccccccccccccccc" as SilanConversationId,
    SPACE_SILAN: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as SilanSpaceId,
    SPACE_BILLING: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as SilanSpaceId,
    BOT_ARCH: "bot-arch" as SilanBotId,
    commandCalls: [] as Array<{ readonly label: string; readonly payload: unknown }>,
    mockData: {
      entries: [] as SilanMemoryEntry[],
      suppressions: [] as SilanMemorySuppression[],
      accessLog: [] as SilanMemoryAccessLogItem[],
      grants: [] as SilanMemoryGrantItem[],
      spaces: [] as SilanSpaceEntry[],
      isPending: false,
      error: null as Error | null,
    },
  }));

const OWNER_SCOPE = SilanScopeId.make("s".repeat(32));
const PRINCIPAL_ID = SilanPrincipalId.make("p".repeat(32));
const MEM_ONE_ID = SilanMemoryId.make("1".repeat(32));
const MEM_TWO_ID = SilanMemoryId.make("2".repeat(32));
const MEM_SENS_ID = SilanMemoryId.make("3".repeat(32));
const GRANT_ONE_ID = SilanMemoryGrantId.make("grant-1");

function makeEntry(
  overrides: Partial<SilanMemoryEntry> & { readonly id: SilanMemoryId; readonly body: string },
): SilanMemoryEntry {
  return {
    lineageId: overrides.id,
    environmentId: ENV_ID,
    ownerScope: OWNER_SCOPE,
    revision: SilanRevision.make(1),
    scope: { kind: "global" },
    conversationId: CONV_ID,
    kind: "fact",
    origin: "userStated",
    author: { kind: "user", principalId: PRINCIPAL_ID },
    status: "active",
    sensitivity: "standard",
    confirmed: true,
    pinned: false,
    summary: overrides.body,
    source: null,
    evidenceQuote: "Original quote from user",
    reference: null,
    validFrom: "2026-11-28T10:00:00.000Z",
    validUntil: null,
    expiresAt: null,
    supersededBy: null,
    conflictWithId: null,
    consolidationBatchId: null,
    hitCount: 3,
    lastUsedAt: "2026-11-30T10:00:00.000Z",
    createdAt: "2026-11-28T10:00:00.000Z",
    updatedAt: "2026-11-28T10:00:00.000Z",
    ...overrides,
  };
}

function setup(overrides: Partial<typeof mockData> = {}) {
  silanHerForgetQueue.reset();
  commandCalls.length = 0;
  Object.assign(mockData, {
    entries: [],
    suppressions: [],
    accessLog: [],
    grants: [],
    isPending: false,
    error: null,
    spaces: [
      {
        id: SPACE_SILAN,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        authorPrincipalId: PRINCIPAL_ID,
        revision: SilanRevision.make(1),
        title: "Silan Dev",
        goal: "Build",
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
        id: SPACE_BILLING,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        authorPrincipalId: PRINCIPAL_ID,
        revision: SilanRevision.make(1),
        title: "Billing",
        goal: "Ledger",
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
    ...overrides,
  });
}

vi.mock(import("../shell/silanShellState"), () => ({
  silanEnvironmentSelectionAtom: () =>
    Atom.make({ status: "ready" as const, modelConfigured: true, environmentId: ENV_ID }),
  rememberSilanRouteSelection: () => {},
}));

vi.mock(import("../../state/silan"), () => {
  const trueAtom = Atom.make(true);
  const stateAtom = Atom.make({
    conversations: [{ id: CONV_ID, title: "Migration Review" }],
    memorySequence: 1,
    understandingSequence: 1,
    workSequence: 1,
  });
  const botRosterAtom = Atom.make(
    AsyncResult.success({
      bots: [{ id: BOT_ARCH, name: "Arch Reviewer", lifecycle: "active" }],
      categories: [],
      groups: [],
      projectGovernance: [],
      spaceGovernance: [
        {
          spaceId: SPACE_SILAN,
          memberships: [{ botId: BOT_ARCH }],
        },
      ],
    }),
  );
  const makeCmd = (label: string) => ({
    label,
    permissionAtom: () => trueAtom,
  });
  const listAtom = Object.assign(Atom.make(null), { tag: "list" });
  return {
    silan: {
      memoryCapability: () => trueAtom,
      workCapability: () => trueAtom,
      botsCapability: () => trueAtom,
      stateAtom: () => stateAtom,
      botRosterAtom: () => botRosterAtom,
      listAtom: () => listAtom,
      revokeWork: makeCmd("revokeWork"),
    } as never,
    silanDrafts: {} as never,
  };
});

vi.mock("./silanHerQueries", () => {
  const trueAtom = Atom.make(true);
  const makeCmd = (label: string) => ({
    label,
    permissionAtom: () => trueAtom,
  });
  const entriesAtom = Object.assign(Atom.make(null), { tag: "memory-entries" });
  const accessLogAtom = Object.assign(Atom.make(null), { tag: "memory-access-log" });
  const grantsAtom = Object.assign(Atom.make(null), { tag: "memory-grants" });
  const worksAtom = Object.assign(Atom.make(null), { tag: "works" });
  return {
    listMemoryEntriesRpcCommand: makeCmd("listMemoryEntries"),
    searchMemoryEntriesRpcCommand: makeCmd("searchMemoryEntries"),
    mutateMemoryEntryRpcCommand: makeCmd("mutateMemoryEntry"),
    revokeMemoryGrantRpcCommand: makeCmd("revokeMemoryGrant"),
    silanMemoryEntriesQueryAtom: () => entriesAtom,
    silanMemoryAccessLogQueryAtom: () => accessLogAtom,
    silanMemoryGrantsQueryAtom: () => grantsAtom,
    silanOwnerWorkQueryAtom: () => worksAtom,
    silanOwnerUnderstandingQueryAtom: () => Object.assign(Atom.make(null), { tag: "und" }),
  };
});

vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: { readonly tag?: string } | null) => {
    const refresh = () => {};
    if (!atom) return { data: null, error: null, isPending: false, isSuccess: false, refresh };
    switch (atom.tag) {
      case "memory-entries":
        if (mockData.isPending) {
          return { data: null, error: null, isPending: true, isSuccess: false, refresh };
        }
        if (mockData.error) {
          return { data: null, error: mockData.error, isPending: false, isSuccess: false, refresh };
        }
        return {
          data: {
            entries: mockData.entries,
            nextCursor: null,
            suppressions: mockData.suppressions,
            stats: {
              activeCount: mockData.entries.filter((e) => e.status === "active").length,
              pinnedCount: mockData.entries.filter((e) => e.status === "active" && e.pinned).length,
              waitingCount: mockData.entries.filter((e) => e.status === "candidate").length,
            },
          },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "memory-access-log":
        return {
          data: { entries: mockData.accessLog, nextCursor: null },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "memory-grants":
        return {
          data: { grants: mockData.grants },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "works":
        return {
          data: { works: [] },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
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

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: (async (
    _registry: unknown,
    cmd: { readonly label: string },
    payload: unknown,
  ) => {
    commandCalls.push({ label: cmd.label, payload });
    return { _tag: "Success" as const, value: { deleted: true } };
  }) as never,
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (cmd: { readonly label: string }) => async (payload: unknown) => {
    commandCalls.push({ label: cmd.label, payload });
    if (cmd.label === "searchMemoryEntries") {
      return { _tag: "Success" as const, value: { entries: mockData.entries.slice(0, 1) } };
    }
    if (cmd.label === "mutateMemoryEntry") {
      const change = (payload as { input: { change: { memoryId?: SilanMemoryId } } }).input.change;
      const existing =
        mockData.entries.find((e) => e.id === change.memoryId) ?? mockData.entries[0];
      return {
        _tag: "Success" as const,
        value: {
          entry: existing
            ? { ...existing, revision: (existing.revision + 1) as SilanRevision }
            : undefined,
          deleted: false,
        },
      };
    }
    return { _tag: "Success" as const, value: { revoked: true } };
  },
}));

import { silanHerForgetQueue } from "./silanHerForgetQueue";
import { SilanHerPage } from "./SilanHerPage";

function setupConsoleFixture() {
  setup({
    entries: [
      makeEntry({
        id: MEM_ONE_ID,
        body: "Always use shadow tables on billing_ledger",
        scope: { kind: "space", spaceId: SPACE_SILAN },
        pinned: true,
        updatedAt: "2026-11-30T10:00:00.000Z",
      }),
      makeEntry({
        id: MEM_TWO_ID,
        body: "Keep weekly summaries under five bullets",
        scope: { kind: "global" },
        updatedAt: "2026-11-29T10:00:00.000Z",
      }),
      makeEntry({
        id: MEM_SENS_ID,
        body: "Wednesday evenings reserved for family clinic visits",
        scope: { kind: "global" },
        kind: "preference",
        sensitivity: "sensitive",
        updatedAt: "2026-11-28T10:00:00.000Z",
      }),
    ],
    accessLog: [
      {
        id: 11,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        actorKind: "silan",
        botId: null,
        conversationId: CONV_ID,
        runId: null,
        workId: null,
        threadId: null,
        memoryId: MEM_ONE_ID,
        memoryRevision: SilanRevision.make(1),
        noteObjectId: null,
        noteSectionId: null,
        layer: "L2",
        accessKind: "opened",
        grantId: null,
        crossSpace: true,
        sourceSpaceId: SPACE_SILAN,
        targetSpaceId: SPACE_BILLING,
        createdAt: "2026-11-30T12:00:00.000Z",
        conversationTitle: "Migration Review",
        sourceSpaceTitle: "Silan Dev",
        targetSpaceTitle: "Billing",
        botName: null,
      },
    ],
    grants: [
      {
        grantId: GRANT_ONE_ID,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        memoryId: MEM_ONE_ID,
        lineageId: MEM_ONE_ID,
        botId: BOT_ARCH,
        grantScope: "standing",
        workId: null,
        threadId: null,
        grantedBy: "silan",
        sourceRunId: null,
        reason: "Enforce lock-free schema rule",
        expiresAt: null,
        revokedAt: null,
        revokedBy: null,
        createdAt: "2026-11-29T10:00:00.000Z",
        botName: "Arch Reviewer",
        workTitle: null,
      },
    ],
  });
}

function renderHerPage() {
  return render(
    <ToastProvider>
      <SidebarProvider>
        <SilanHerPage search={{}} />
      </SidebarProvider>
    </ToastProvider>,
    { router: "/her" },
  );
}

describe("SilanHerPage keyboard, focus, selection, and provenance", () => {
  it("moves focus with J/K, selects current row with X for batch actions, and ignores keys inside inputs or IME", async () => {
    setupConsoleFixture();
    await using screen = await renderHerPage();

    await expect
      .element(screen.getByText(/Always use shadow tables on billing_ledger/))
      .toBeVisible();

    // J focuses the first row, J again moves to the second row, X selects ONLY the second row.
    await userEvent.keyboard("j");
    const firstRow = document.querySelector(`[data-silan-her-row-id="${MEM_ONE_ID}"]`);
    expect(firstRow?.getAttribute("data-focused")).toBe("true");

    await userEvent.keyboard("j");
    const secondRow = document.querySelector(`[data-silan-her-row-id="${MEM_TWO_ID}"]`);
    expect(secondRow?.getAttribute("data-focused")).toBe("true");

    await userEvent.keyboard("x");
    await expect.element(screen.getByText("1 selected")).toBeVisible();

    // P pins the selected row only (MEM_TWO_ID).
    await userEvent.keyboard("p");
    await vi.waitFor(() => {
      const pinCalls = commandCalls.filter(
        (call) =>
          call.label === "mutateMemoryEntry" &&
          (call.payload as { input: { change: { action: string } } }).input.change.action ===
            "setPinned",
      );
      expect(pinCalls).toHaveLength(1);
      expect(
        (pinCalls[0]!.payload as { input: { change: { memoryId: string } } }).input.change.memoryId,
      ).toBe(MEM_TWO_ID);
    });

    // Focus search input with `/` and type `p` + `Enter`: must NOT trigger pin or create a memory.
    const callsBeforeSearch = commandCalls.length;
    await userEvent.keyboard("/");
    const searchInput = screen.getByRole("searchbox", { name: "Search memories" });
    await expect.element(searchInput).toHaveFocus();
    await userEvent.type(searchInput, "shadow{Enter}");
    expect(
      commandCalls.slice(callsBeforeSearch).filter((c) => c.label === "mutateMemoryEntry"),
    ).toHaveLength(0);

    // IME composition (keyCode 229) must never trigger batch actions.
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Backspace", keyCode: 229, bubbles: true }),
    );
    expect(silanHerForgetQueue.getHiddenKeys(ENV_ID).size).toBe(0);
  });

  it("opens provenance panel with Enter, shows real cross-space citations, revokes Bot grants, and keeps sensitive entries read-only + revoke", async () => {
    setupConsoleFixture();
    await using screen = await renderHerPage();

    await userEvent.keyboard("j");
    await userEvent.keyboard("{Enter}");

    const detailPanel = page.getByRole("complementary", { name: "Memory details & provenance" });
    await expect.element(detailPanel).toBeVisible();
    await expect.element(detailPanel.getByText("Migration Review")).toBeVisible();
    await expect
      .element(detailPanel.getByText("Cross-space · From space “Silan Dev”"))
      .toBeVisible();
    await expect.element(detailPanel.getByText(/Enforce lock-free schema rule/)).toBeVisible();

    await userEvent.click(detailPanel.getByRole("button", { name: "Revoke" }));
    await vi.waitFor(() => {
      expect(commandCalls.some((call) => call.label === "revokeMemoryGrant")).toBe(true);
    });

    // Escape closes the provenance panel cleanly before clicking another row (also covers narrow viewports).
    await userEvent.keyboard("{Escape}");
    await expect.element(detailPanel).not.toBeInTheDocument();

    // Open the sensitive memory: shows restriction notice and NO grant-to-Bot button.
    await userEvent.click(screen.getByText("Wednesday evenings reserved for family clinic visits"));
    await expect
      .element(
        detailPanel.getByText(
          "This entry is Sensitive. Silan does not automatically grant it to external Bots.",
        ),
      )
      .toBeVisible();
    expect(document.querySelector("[data-silan-her-grant-btn]")).toBeNull();
  });

  it("defers forget via Backspace without resurrecting across unmount/remount, and renders loading/error/empty states", async () => {
    setupConsoleFixture();
    {
      await using screen = await renderHerPage();
      await expect
        .element(screen.getByText(/Always use shadow tables on billing_ledger/))
        .toBeVisible();
      await userEvent.keyboard("j");
      await userEvent.keyboard("{Backspace}");
      await expect
        .element(screen.getByText(/Always use shadow tables on billing_ledger/))
        .not.toBeInTheDocument();
      expect(commandCalls.filter((call) => call.label === "mutateMemoryEntry")).toHaveLength(0);
    }

    // Remount within the 5s undo window: forgotten row must stay hidden.
    {
      await using remounted = await renderHerPage();
      await expect
        .element(remounted.getByText("Keep weekly summaries under five bullets"))
        .toBeVisible();
      await expect
        .element(remounted.getByText(/Always use shadow tables on billing_ledger/))
        .not.toBeInTheDocument();
    }

    // Loading state (static bars, no shimmer).
    setup({ isPending: true });
    {
      await using screen = await renderHerPage();
      await expect.element(screen.getByText("Loading memories…")).toBeVisible();
    }

    // Error state with Retry.
    setup({ error: new Error("offline") });
    {
      await using screen = await renderHerPage();
      await expect
        .element(screen.getByText("Could not connect to local memory store"))
        .toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Retry" })).toBeVisible();
    }

    // First-time empty state.
    setup({ entries: [], suppressions: [] });
    {
      await using screen = await renderHerPage();
      await expect.element(screen.getByText("Nothing remembered yet")).toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Remember first entry" }))
        .toBeVisible();
    }
  });
});
