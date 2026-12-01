import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanMemoryId,
  SilanMessageId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanUnderstandingId,
  type SilanMemory,
} from "@t3tools/contracts/silan/domain";
import type { SilanListUnderstandingResult } from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { Atom } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { SidebarProvider } from "../../components/ui/sidebar";
import { ToastProvider } from "../../components/ui/toast";
import { render } from "../../../test/render";

const { ENV_ID, CONV_ID, commandCalls, mockData } = vi.hoisted(() => ({
  ENV_ID: "env-local" as EnvironmentId,
  CONV_ID: "cccccccccccccccccccccccccccccccc" as SilanConversationId,
  commandCalls: [] as Array<{ readonly label: string; readonly payload: unknown }>,
  mockData: {
    memories: [] as SilanMemory[],
    understandings: [] as SilanListUnderstandingResult["entries"][number][],
    spaces: [] as SilanSpaceEntry[],
  },
}));

const OWNER_SCOPE = SilanScopeId.make("s".repeat(32));
const PRINCIPAL_ID = SilanPrincipalId.make("p".repeat(32));
const SPACE_RELEASE = SilanSpaceId.make("a".repeat(32));
const SPACE_ESP = SilanSpaceId.make("b".repeat(32));

function setup(overrides: Partial<typeof mockData> = {}) {
  silanHerForgetQueue.reset();
  commandCalls.length = 0;
  Object.assign(mockData, {
    memories: [],
    understandings: [],
    spaces: [
      {
        id: SPACE_RELEASE,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        authorPrincipalId: PRINCIPAL_ID,
        revision: SilanRevision.make(1),
        title: "Silan 1 Release",
        goal: "Public launch",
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
        goal: "Desk display",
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
    conversations: [{ id: CONV_ID, title: "Release Retro" }],
    understandingSequence: 1,
    workSequence: 1,
  });
  const makeCmd = (label: string) => ({
    label,
    permissionAtom: () => trueAtom,
  });
  const makeQueryAtom = (tag: string) => Object.assign(Atom.make(null), { tag });
  const listAtom = makeQueryAtom("list");
  const memoryAtom = makeQueryAtom("memories");
  const mattersAtom = makeQueryAtom("matters");
  return {
    silan: {
      memoryCapability: () => trueAtom,
      understandingCapability: () => trueAtom,
      mattersCapability: () => trueAtom,
      workCapability: () => trueAtom,
      stateAtom: () => stateAtom,
      listAtom: () => listAtom,
      memoryAtom: () => memoryAtom,
      mattersAtom: () => mattersAtom,
      mutateMemory: makeCmd("mutateMemory"),
      mutateUnderstanding: makeCmd("mutateUnderstanding"),
      mutateMatter: makeCmd("mutateMatter"),
      revokeWork: makeCmd("revokeWork"),
    } as never,
    silanDrafts: {} as never,
  };
});

vi.mock("./silanHerQueries", () => {
  const understandingsAtom = Object.assign(Atom.make(null), { tag: "understandings" });
  const worksAtom = Object.assign(Atom.make(null), { tag: "works" });
  return {
    silanOwnerUnderstandingQueryAtom: () => understandingsAtom,
    silanOwnerWorkQueryAtom: () => worksAtom,
  };
});

vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: { readonly tag?: string } | null) => {
    const refresh = () => {};
    if (!atom) return { data: null, error: null, isPending: false, isSuccess: false, refresh };
    switch (atom.tag) {
      case "memories":
        return {
          data: { entries: mockData.memories, nextCursor: null },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "understandings":
        return {
          data: { entries: mockData.understandings, nextCursor: null },
          error: null,
          isPending: false,
          isSuccess: true,
          refresh,
        };
      case "matters":
        return {
          data: { entries: [], nextCursor: null },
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
    return { _tag: "Success" as const, value: {} };
  }) as never,
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (cmd: { readonly label: string }) => async (payload: unknown) => {
    commandCalls.push({ label: cmd.label, payload });
    return { _tag: "Success" as const, value: {} };
  },
}));

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { silan } from "../../state/silan";
import { silanHerForgetQueue } from "./silanHerForgetQueue";
import { SilanHerPage } from "./SilanHerPage";

const MEM_RELEASE_ID = SilanMemoryId.make("1".repeat(32));
const MEM_PAUSED_ID = SilanMemoryId.make("2".repeat(32));
const UND_CANDIDATE_ID = SilanUnderstandingId.make("3".repeat(32));
const UND_BLOCKED_ID = SilanUnderstandingId.make("4".repeat(32));
const EXP_ID = SilanExperienceId.make("e".repeat(32));

function setupFullFixture() {
  setup({
    memories: [
      {
        id: MEM_RELEASE_ID,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        conversationId: CONV_ID,
        authorPrincipalId: PRINCIPAL_ID,
        revision: SilanRevision.make(1),
        text: "Check rollback script before schema migration",
        kind: "practical",
        origin: "userStated",
        status: "active",
        source: { experienceId: EXP_ID, experienceRevision: SilanRevision.make(1) },
        reference: { kind: "space", id: SPACE_RELEASE, revision: SilanRevision.make(1) },
        supersededBy: null,
        createdAt: "2026-11-18T10:00:00.000Z",
        updatedAt: "2026-11-18T10:00:00.000Z",
      },
      {
        id: MEM_PAUSED_ID,
        environmentId: ENV_ID,
        ownerScope: OWNER_SCOPE,
        conversationId: null,
        authorPrincipalId: PRINCIPAL_ID,
        revision: SilanRevision.make(2),
        text: "Skip hardware news in morning brief",
        kind: "practical",
        origin: "userStated",
        status: "paused",
        source: null,
        reference: null,
        supersededBy: null,
        createdAt: "2026-11-17T10:00:00.000Z",
        updatedAt: "2026-11-17T10:00:00.000Z",
      },
    ],
    understandings: [
      {
        understanding: {
          id: UND_CANDIDATE_ID,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          conversationId: CONV_ID,
          authorPrincipalId: PRINCIPAL_ID,
          revision: SilanRevision.make(1),
          text: "Prefer low-power standby displays",
          scope: "owner",
          origin: "silanInferred",
          status: "candidate",
          confirmed: false,
          spaceId: SPACE_ESP,
          source: { experienceId: EXP_ID, experienceRevision: SilanRevision.make(1) },
          supersededBy: null,
          createdAt: "2026-11-20T10:00:00.000Z",
          updatedAt: "2026-11-20T10:00:00.000Z",
        },
        experience: {
          id: EXP_ID,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          revision: SilanRevision.make(1),
          lifecycle: "active",
          kind: "userMessage",
          conversationId: CONV_ID,
          messageId: SilanMessageId.make("m".repeat(32)),
          messageRevision: SilanRevision.make(1),
          authorPrincipalId: PRINCIPAL_ID,
          occurredAt: "2026-11-20T09:59:00.000Z",
          excerpt: "Prefer low-power standby displays",
          createdAt: "2026-11-20T09:59:00.000Z",
          updatedAt: "2026-11-20T09:59:00.000Z",
        },
        blocked: false,
        expired: false,
      },
      {
        understanding: {
          id: UND_BLOCKED_ID,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          conversationId: CONV_ID,
          authorPrincipalId: PRINCIPAL_ID,
          revision: SilanRevision.make(3),
          text: "Avoids late caffeine for sleep quality",
          scope: "owner",
          origin: "silanInferred",
          status: "retracted",
          confirmed: false,
          inferenceCategory: "health",
          source: { experienceId: EXP_ID, experienceRevision: SilanRevision.make(1) },
          supersededBy: null,
          createdAt: "2026-11-19T10:00:00.000Z",
          updatedAt: "2026-11-19T10:00:00.000Z",
        },
        experience: {
          id: EXP_ID,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          revision: SilanRevision.make(1),
          lifecycle: "active",
          kind: "userMessage",
          conversationId: CONV_ID,
          messageId: SilanMessageId.make("m".repeat(32)),
          messageRevision: SilanRevision.make(1),
          authorPrincipalId: PRINCIPAL_ID,
          occurredAt: "2026-11-19T09:59:00.000Z",
          excerpt: "Avoids late caffeine for sleep quality",
          createdAt: "2026-11-19T09:59:00.000Z",
          updatedAt: "2026-11-19T09:59:00.000Z",
        },
        blocked: true,
        expired: false,
      },
    ],
  });
}

function renderHerPage() {
  return render(
    <ToastProvider>
      <SidebarProvider>
        <SilanHerPage search={{ focus: `memory:${MEM_RELEASE_ID}` }} />
      </SidebarProvider>
    </ToastProvider>,
    { router: `/her?focus=memory:${MEM_RELEASE_ID}` },
  );
}

describe("SilanHerPage", () => {
  it("confirms candidates, resumes paused memories, and revises or moves a memory in place", async () => {
    const memReleaseId = MEM_RELEASE_ID;
    const memPausedId = MEM_PAUSED_ID;
    const undCandidateId = UND_CANDIDATE_ID;
    setupFullFixture();
    await using screen = await renderHerPage();

    await expect.element(screen.getByText("From chat citation")).toBeVisible();
    await expect.element(screen.getByText("Paused · Not active")).toBeVisible();

    // Confirm candidate understanding
    await userEvent.click(screen.getByRole("button", { name: "Yes, keep it" }));
    expect(commandCalls.at(-1)).toMatchObject({
      label: "mutateUnderstanding",
      payload: {
        environmentId: ENV_ID,
        input: {
          change: {
            action: "revise",
            confirm: true,
            understandingId: undCandidateId,
          },
        },
      },
    });

    // Resume paused memory
    await userEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(commandCalls.at(-1)).toMatchObject({
      label: "mutateMemory",
      payload: {
        environmentId: ENV_ID,
        input: {
          change: {
            action: "resume",
            memoryId: memPausedId,
          },
        },
      },
    });

    // Inline revise active memory
    await userEvent.click(screen.getByRole("button", { name: "Revise" }));
    const editor = screen.getByRole("textbox", { name: "Memory text" });
    await userEvent.clear(editor);
    await userEvent.type(editor, "Always add CONCURRENTLY to large index migrations");
    await userEvent.click(screen.getByRole("button", { name: "Save revision" }));
    expect(commandCalls.at(-1)).toMatchObject({
      label: "mutateMemory",
      payload: {
        environmentId: ENV_ID,
        input: {
          change: {
            action: "revise",
            memoryId: memReleaseId,
            text: "Always add CONCURRENTLY to large index migrations",
          },
        },
      },
    });

    // Move memory to another Space
    await userEvent.click(screen.getByRole("button", { name: "Move space…" }));
    await userEvent.click(page.getByRole("menuitem", { name: /ESP32 Display/ }));
    expect(commandCalls.at(-1)).toMatchObject({
      label: "mutateMemory",
      payload: {
        environmentId: ENV_ID,
        input: {
          change: {
            action: "revise",
            memoryId: memReleaseId,
            spaceId: SPACE_ESP,
          },
        },
      },
    });
  });

  it("filters on search Enter without recording and saves explicitly from the record bar", async () => {
    setupFullFixture();
    await using screen = await renderHerPage();

    // Search only filters: pressing Enter in search NEVER records a new memory
    const callsBeforeSearch = commandCalls.length;
    const searchInput = page.getByRole("searchbox", { name: "Filter memories" }).first();
    await userEvent.type(searchInput, "Hold non-urgent items after 11 PM{Enter}");
    expect(commandCalls).toHaveLength(callsBeforeSearch);

    // No-match state offers explicit promote action that opens & focuses the record bar at end
    const promoteButton = screen.getByRole("button", { name: "Save this as a new memory…" });
    await expect.element(promoteButton).toBeVisible();
    await userEvent.click(promoteButton);

    const recordInput = screen.getByRole("textbox", { name: "New memory" });
    await expect.element(recordInput).toBeVisible();
    await expect.element(recordInput).toHaveFocus();
    await expect.element(recordInput).toHaveValue("Hold non-urgent items after 11 PM");
    const rawRecordEl = recordInput.element() as HTMLInputElement;
    expect(rawRecordEl.selectionStart).toBe(rawRecordEl.value.length);
    expect(rawRecordEl.selectionEnd).toBe(rawRecordEl.value.length);

    // Selecting a space scope and pressing Enter inside the record bar saves explicitly
    const scopeSelect = screen.getByRole("combobox", { name: "Scope" });
    await userEvent.selectOptions(scopeSelect, SPACE_RELEASE);
    await userEvent.click(recordInput);
    await userEvent.keyboard("{Enter}");
    expect(commandCalls.at(-1)).toMatchObject({
      label: "mutateMemory",
      payload: {
        environmentId: ENV_ID,
        input: {
          change: {
            action: "record",
            origin: "userStated",
            text: "Hold non-urgent items after 11 PM",
            spaceId: SPACE_RELEASE,
          },
        },
      },
    });
  });

  it("defers forgetting until the undo window closes and restores blocked categories", async () => {
    const memReleaseId = MEM_RELEASE_ID;
    const undBlockedId = UND_BLOCKED_ID;
    setupFullFixture();
    await using screen = await renderHerPage();
    using refreshSpy = vi.spyOn(appAtomRegistry, "refresh");

    // Deferred forget: immediate collapse + Undo restores without server request; dismiss commits
    const callsBeforeForget = commandCalls.length;
    const forgetButtons = screen.getByRole("button", { name: "Forget" });
    await userEvent.click(forgetButtons.first());
    expect(commandCalls).toHaveLength(callsBeforeForget);
    await expect.element(page.getByText("Memory forgotten")).toBeVisible();
    expect(document.querySelector('[data-collapsed="true"]')).not.toBeNull();

    await userEvent.click(page.getByRole("button", { name: "Undo" }));
    expect(commandCalls).toHaveLength(callsBeforeForget);

    await userEvent.click(forgetButtons.first());
    expect(commandCalls).toHaveLength(callsBeforeForget);
    await expect.element(page.getByText("Memory forgotten")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Dismiss notification" }).first());
    await vi.waitFor(() => {
      expect(commandCalls).toHaveLength(callsBeforeForget + 1);
    });
    expect(commandCalls.at(-1)).toMatchObject({
      label: "mutateMemory",
      payload: {
        environmentId: ENV_ID,
        input: {
          change: {
            action: "forget",
            memoryId: memReleaseId,
          },
        },
      },
    });
    expect(refreshSpy).toHaveBeenCalledWith(silan.memoryAtom(ENV_ID, null));

    // Expand collapsed "Won't guess" section and restore a blocked inference category
    const blockedToggle = screen.getByRole("button", { name: "Won't guess (1)" });
    await expect.element(blockedToggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(blockedToggle);
    await expect.element(blockedToggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("Health & wellbeing")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(commandCalls.at(-1)).toMatchObject({
      label: "mutateUnderstanding",
      payload: {
        environmentId: ENV_ID,
        input: {
          change: {
            action: "unblock",
            understandingId: undBlockedId,
            expectedRevision: SilanRevision.make(3),
          },
        },
      },
    });
  });

  it("keeps a pending forget hidden across unmount/remount and hides the mist list when forgetting the last memory", async () => {
    setup({
      memories: [
        {
          id: MEM_RELEASE_ID,
          environmentId: ENV_ID,
          ownerScope: OWNER_SCOPE,
          conversationId: CONV_ID,
          authorPrincipalId: PRINCIPAL_ID,
          revision: SilanRevision.make(1),
          text: "Check rollback script before schema migration",
          kind: "practical",
          origin: "userStated",
          status: "active",
          source: { experienceId: EXP_ID, experienceRevision: SilanRevision.make(1) },
          reference: { kind: "space", id: SPACE_RELEASE, revision: SilanRevision.make(1) },
          supersededBy: null,
          createdAt: "2026-11-18T10:00:00.000Z",
          updatedAt: "2026-11-18T10:00:00.000Z",
        },
      ],
    });

    await using screen = await render(
      <ToastProvider>
        <SidebarProvider>
          <SilanHerPage search={{}} />
        </SidebarProvider>
      </ToastProvider>,
      { router: "/her" },
    );

    await expect
      .element(screen.getByText("Check rollback script before schema migration"))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Forget" }));
    await expect.element(page.getByText("Memory forgotten")).toBeVisible();
    // Empty mist container must disappear immediately when the last row is pending-forgotten.
    expect(screen.container.querySelector('[data-silan-her-list="collapsible"]')).toBeNull();

    // Unmount and remount /her within the 5s undo window: the memory must not resurrect.
    await screen.rerender(
      <ToastProvider>
        <SidebarProvider>{null}</SidebarProvider>
      </ToastProvider>,
    );
    await screen.rerender(
      <ToastProvider>
        <SidebarProvider>
          <SilanHerPage search={{}} />
        </SidebarProvider>
      </ToastProvider>,
    );
    expect(screen.container.querySelector('[data-silan-her-list="collapsible"]')).toBeNull();
    expect(commandCalls).toHaveLength(0);

    // Undo from the still-visible toast restores the memory without sending a delete.
    await userEvent.click(page.getByRole("button", { name: "Undo" }));
    await expect
      .element(screen.getByText("Check rollback script before schema migration"))
      .toBeVisible();
    expect(commandCalls).toHaveLength(0);
  });

  it("prefills and focuses the end of the record bar when clicking an empty-state example card without saving", async () => {
    setup();

    await using screen = await render(
      <ToastProvider>
        <SidebarProvider>
          <SilanHerPage search={{}} />
        </SidebarProvider>
      </ToastProvider>,
      { router: "/her" },
    );

    await expect.element(screen.getByText("Pick one to try, edit before saving")).toBeVisible();

    const exampleText = "Keep weekly reports to bullet points, at most 5 items";
    await userEvent.click(screen.getByRole("button", { name: new RegExp(exampleText) }));

    // Clicking a starter card must NOT record immediately and must NOT pollute search
    expect(commandCalls).toHaveLength(0);
    const searchInput = page.getByRole("searchbox", { name: "Filter memories" }).first();
    await expect.element(searchInput).toHaveValue("");

    const recordInput = screen.getByRole("textbox", { name: "New memory" });
    await expect.element(recordInput).toBeVisible();
    await expect.element(recordInput).toHaveFocus();
    await expect.element(recordInput).toHaveValue(exampleText);
    const rawRecordEl = recordInput.element() as HTMLInputElement;
    expect(rawRecordEl.selectionStart).toBe(exampleText.length);
    expect(rawRecordEl.selectionEnd).toBe(exampleText.length);
  });
});
