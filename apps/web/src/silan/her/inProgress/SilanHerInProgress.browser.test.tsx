import { IsoDateTime, type EnvironmentId } from "@t3tools/contracts";
import {
  type SilanConversationId,
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import type { SilanAgendaItem } from "@t3tools/contracts/silan/temporal";
import { AsyncResult, Atom } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { SidebarProvider } from "../../../components/ui/sidebar";
import { ToastProvider } from "../../../components/ui/toast";
import "~/index.css";
import { waitForSettledPopup } from "../../../../test/popup";
import { render } from "../../../../test/render";

const { ENV_ID, CONV_ID, SPACE_SILAN, commandCalls, mockData } = vi.hoisted(() => ({
  ENV_ID: "env-local" as EnvironmentId,
  CONV_ID: "cccccccccccccccccccccccccccccccc" as SilanConversationId,
  SPACE_SILAN: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as SilanSpaceId,
  commandCalls: [] as Array<{ readonly label: string; readonly payload: unknown }>,
  mockData: {
    agendaItems: [] as SilanAgendaItem[],
    spaces: [] as SilanSpaceEntry[],
  },
}));

const OWNER_SCOPE = SilanScopeId.make("s".repeat(32));
const PRINCIPAL_ID = SilanPrincipalId.make("p".repeat(32));
const MEM_DUE_ID = SilanMemoryId.make("1".repeat(32));
const MEM_UNDATED_ID = SilanMemoryId.make("2".repeat(32));

function makeAgendaItem(overrides: {
  readonly id: SilanMemoryId;
  readonly summary: string;
  readonly dueAt: IsoDateTime | null;
  readonly overdue?: boolean;
  readonly reminderState?: SilanAgendaItem["temporal"]["reminderState"];
  readonly timeStatus?: SilanAgendaItem["temporal"]["timeStatus"];
  readonly nextStep?: string | null;
}): SilanAgendaItem {
  return {
    entry: {
      id: overrides.id,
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
      summary: overrides.summary,
      body: overrides.summary,
      source: null,
      evidenceQuote: "Original note from user",
      reference: null,
      validFrom: "2026-11-28T10:00:00.000Z",
      validUntil: null,
      expiresAt: null,
      supersededBy: null,
      conflictWithId: null,
      consolidationBatchId: null,
      hitCount: 1,
      lastUsedAt: "2026-11-30T10:00:00.000Z",
      createdAt: "2026-11-28T10:00:00.000Z",
      updatedAt: "2026-11-28T10:00:00.000Z",
    },
    temporal: {
      lineageId: overrides.id,
      timeStatus: overrides.timeStatus ?? "todo",
      startAt: null,
      endAt: null,
      dueAt: overrides.dueAt,
      allDay: true,
      timezone: "UTC",
      fuzzyWhen: overrides.dueAt === null ? "End of month" : null,
      recurrence: null,
      nextStep: overrides.nextStep ?? null,
      remindAt: null,
      snoozedUntil: null,
      nextRemindAt: null,
      reminderState: overrides.reminderState ?? "none",
      lastFiredAt: null,
      completedAt: null,
      occurrenceIndex: 0,
      migratedFromSpaceId: null,
      sortAt: overrides.dueAt,
      updatedAt: IsoDateTime.make("2026-12-01T10:00:00.000Z"),
      overdue: overrides.overdue ?? false,
    },
    spaceTitle: null,
  };
}

function setup(items: SilanAgendaItem[]) {
  commandCalls.length = 0;
  mockData.agendaItems = items;
  mockData.spaces = [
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
  ];
}

vi.mock(import("../../shell/silanShellState"), () => ({
  silanEnvironmentSelectionAtom: () =>
    Atom.make({ status: "ready" as const, modelConfigured: true, environmentId: ENV_ID }),
  readSilanRouteMemory: () => ({
    explicitEnvironmentId: undefined,
    conversationByEnvironment: new Map(),
  }),
  rememberSilanRouteSelection: () => {},
}));

vi.mock(import("../../../state/silan"), () => {
  const trueAtom = Atom.make(true);
  const stateAtom = Atom.make({
    conversations: [{ id: CONV_ID, title: "Travel planning" }],
    memorySequence: 1,
    understandingSequence: 1,
    workSequence: 1,
  });
  const botRosterAtom = Atom.make(
    AsyncResult.success({
      bots: [],
      categories: [],
      groups: [],
      projectGovernance: [],
      spaceGovernance: [],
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

vi.mock("../silanHerQueries", () => {
  const trueAtom = Atom.make(true);
  const makeCmd = (label: string) => ({
    label,
    permissionAtom: () => trueAtom,
  });
  return {
    listMemoryEntriesRpcCommand: makeCmd("listMemoryEntries"),
    searchMemoryEntriesRpcCommand: makeCmd("searchMemoryEntries"),
    mutateMemoryEntryRpcCommand: makeCmd("mutateMemoryEntry"),
    revokeMemoryGrantRpcCommand: makeCmd("revokeMemoryGrant"),
    listConsolidationRunsRpcCommand: makeCmd("listConsolidationRuns"),
    runMemoryConsolidationRpcCommand: makeCmd("runMemoryConsolidation"),
    undoConsolidationBatchRpcCommand: makeCmd("undoConsolidationBatch"),
    acknowledgeMemoryRestorationRpcCommand: makeCmd("acknowledgeMemoryRestoration"),
    silanMemoryEntriesQueryAtom: () => Object.assign(Atom.make(null), { tag: "memory-entries" }),
    silanMemoryAccessLogQueryAtom: () => Object.assign(Atom.make(null), { tag: "access-log" }),
    silanMemoryGrantsQueryAtom: () => Object.assign(Atom.make(null), { tag: "grants" }),
    silanConsolidationRunsQueryAtom: () => Object.assign(Atom.make(null), { tag: "consolidation" }),
    silanOwnerWorkQueryAtom: () => Object.assign(Atom.make(null), { tag: "works" }),
    silanMemorySourceNoteQueryAtom: () =>
      Object.assign(Atom.make(null), { tag: "memory-source-note" }),
    silanMemoryTransitionsQueryAtom: () =>
      Object.assign(Atom.make(null), { tag: "memory-transitions" }),
  };
});

vi.mock("./silanTemporalQueries", () => {
  const trueAtom = Atom.make(true);
  const makeCmd = (label: string) => ({
    label,
    permissionAtom: () => trueAtom,
  });
  return {
    setMemoryTemporalRpcCommand: makeCmd("silan-set-memory-temporal"),
    mutateMemoryTemporalRpcCommand: makeCmd("silan-mutate-memory-temporal"),
    exportAgendaIcsRpcCommand: makeCmd("silan-export-agenda-ics"),
    silanAgendaQueryAtom: () => Object.assign(Atom.make(null), { tag: "agenda" }),
    silanNowAgendaQueryAtom: () => Object.assign(Atom.make(null), { tag: "agenda" }),
    downloadAgendaIcsFile: () => {},
  };
});

vi.mock("../../../state/query", () => ({
  useEnvironmentQuery: (atom: { readonly tag?: string } | null) => {
    const refresh = () => {};
    if (!atom) return { data: null, error: null, isPending: false, isSuccess: false, refresh };
    switch (atom.tag) {
      case "memory-entries":
        return {
          data: {
            entries: [],
            nextCursor: null,
            suppressions: [],
            stats: { activeCount: 0, pinnedCount: 0, waitingCount: 0 },
          },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "consolidation":
        return {
          data: {
            batches: [],
            nextCursor: null,
            restorations: [],
            restorationsNextCursor: null,
            dailyUsage: {
              usageDay: "2026-12-04",
              calls: 0,
              tokens: 0,
              costUsd: 0,
              maxCalls: 6,
              maxTokens: 120_000,
              maxCostUsd: 0.5,
              budgetExceeded: false,
            },
          },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "agenda":
        return {
          data: {
            items: mockData.agendaItems,
            firedRemindersCount: mockData.agendaItems.filter(
              (item) => item.temporal.reminderState === "fired",
            ).length,
            overdueCount: mockData.agendaItems.filter((item) => item.temporal.overdue).length,
          },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "memory-transitions":
        return {
          data: { transitions: [] },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      default:
        return { data: { works: [] }, error: null, isPending: false, isSuccess: true, refresh };
    }
  },
}));

vi.mock(import("../../spaces/silanSpacesQuery"), async (original) => ({
  ...(await original()),
  useSilanSpaces: () => ({
    spaces: mockData.spaces,
    spacesById: new Map(mockData.spaces.map((space) => [space.id, space])),
    isPending: false,
    error: null,
    refresh: () => {},
  }),
}));

vi.mock("../../../state/use-atom-command", () => ({
  useAtomCommand: (cmd: { readonly label: string }) => async (payload: unknown) => {
    commandCalls.push({ label: cmd.label, payload });
    if (cmd.label === "silan-mutate-memory-temporal") {
      const input = (
        payload as {
          readonly input: {
            readonly memoryId: SilanMemoryId;
            readonly change: { readonly action: string; readonly undoId?: string };
          };
        }
      ).input;
      const item =
        mockData.agendaItems.find((entry) => entry.entry.id === input.memoryId) ??
        mockData.agendaItems[0]!;
      return {
        _tag: "Success" as const,
        value: {
          item: {
            ...item,
            temporal: {
              ...item.temporal,
              timeStatus: input.change.action === "complete" ? "done" : "todo",
            },
          },
          ...(input.change.action === "undo"
            ? {}
            : {
                undo: {
                  undoId: "undo-token-1",
                  expiresAt: IsoDateTime.make("2026-12-04T12:00:05.000Z"),
                },
              }),
        },
      };
    }
    return { _tag: "Success" as const, value: {} };
  },
}));

import { SilanHerPage } from "../SilanHerPage";

describe("SilanHerPage In progress tab", () => {
  it("switches to In progress, completes an item, and runs undo from the 5-second toast", async () => {
    setup([
      makeAgendaItem({
        id: MEM_DUE_ID,
        summary: "Renew passport",
        dueAt: IsoDateTime.make("2026-12-01T23:59:59.000Z"),
        overdue: true,
        reminderState: "fired",
        nextStep: "Book morning slot",
      }),
      makeAgendaItem({
        id: MEM_UNDATED_ID,
        summary: "Move apartments",
        dueAt: null,
        timeStatus: "in_progress",
        nextStep: "Contact movers",
      }),
    ]);

    await using screen = await render(
      <ToastProvider>
        <SidebarProvider>
          <SilanHerPage search={{ tab: "about" }} />
        </SidebarProvider>
      </ToastProvider>,
      { router: "/her" },
    );

    const inProgressTab = screen.getByRole("tab", { name: /In progress/ });
    await expect.element(inProgressTab).toBeVisible();
    await userEvent.click(inProgressTab);

    // Rerender with the updated search param (matching TanStack Router navigation in production).
    await screen.rerender(
      <ToastProvider>
        <SidebarProvider>
          <SilanHerPage search={{ tab: "inProgress" }} />
        </SidebarProvider>
      </ToastProvider>,
    );

    await expect.element(screen.getByText("Renew passport")).toBeVisible();
    await expect.element(screen.getByText("Move apartments")).toBeVisible();

    const completeBtn = screen.getByRole("button", { name: "Complete Renew passport" });
    await userEvent.click(completeBtn);

    const undoToast = page.getByRole("dialog");
    await waitForSettledPopup(undoToast);
    await userEvent.click(undoToast.getByRole("button", { name: "Undo" }));

    await vi.waitFor(() => {
      const mutations = commandCalls.filter(
        (call) => call.label === "silan-mutate-memory-temporal",
      );
      expect(mutations).toHaveLength(2);
      expect(mutations[0]?.payload).toMatchObject({
        environmentId: ENV_ID,
        input: {
          memoryId: MEM_DUE_ID,
          change: { action: "complete" },
        },
      });
      expect(mutations[1]?.payload).toMatchObject({
        environmentId: ENV_ID,
        input: {
          memoryId: MEM_DUE_ID,
          change: { action: "undo", undoId: "undo-token-1" },
        },
      });
    });
  });
});
