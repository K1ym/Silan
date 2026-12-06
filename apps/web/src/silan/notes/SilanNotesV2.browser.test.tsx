import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanConversationTitle,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeContextEpoch,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type {
  SilanMutateNotesInput,
  SilanNoteBacklink,
  SilanNoteBlockData,
  SilanNotePage,
} from "@t3tools/contracts/silan/notes";
import { SilanSpaceGoal, type SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { createBlock } from "@t3tools/notes/core/block-tree";
import { MENTION_CHAR } from "@t3tools/notes/core/inline-content";
import { AtomRegistry } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { clickPopupItem, waitForSettledPopup } from "../../../test/popup";
import { render } from "../../../test/render";

const mockHarness = {
  environmentId: EnvironmentId.make("env-notes-v2"),
  editor: null as InstanceType<
    typeof import("@t3tools/client-runtime/state/silanNotes").SilanNotesEditor
  > | null,
  spaces: [] as ReadonlyArray<SilanSpaceEntry>,
  backlinksByTarget: new Map<string, ReadonlyArray<SilanNoteBacklink>>(),
};

vi.mock(import("../../state/silan"), async () => {
  const Effect = await import("effect/Effect");
  const { AsyncResult, Atom: EffectAtom } = await import("effect/reactivity");
  const { emptySilanState } = await import("@t3tools/client-runtime/state/silan");
  const { SilanBotId: BotId } = await import("@t3tools/contracts/silan/domain");
  return {
    silan: {
      stateAtom: () => EffectAtom.make(emptySilanState),
      runs: () => () => EffectAtom.make(new Map()),
      runActiveTools: () => () => () => EffectAtom.make([]),
      botRosterAtom: () =>
        EffectAtom.make(
          AsyncResult.success({
            bots: [{ id: BotId.make("bot-linmo"), name: "Lin Mo" }],
            categories: [],
            groups: [],
            pendingDecisions: [],
          } as never),
        ),
      stopRun: {
        atom: EffectAtom.fn(() => {
          throw new Error("unused");
        }),
        permissionAtom: () => EffectAtom.make(true),
      },
      notesCapability: () => EffectAtom.make(true),
      notes: {
        editor: () => mockHarness.editor,
        listBacklinks: ({ input }: { readonly input: { readonly objectId: string } }) =>
          EffectAtom.make(
            AsyncResult.success({
              backlinks: mockHarness.backlinksByTarget.get(input.objectId) ?? [],
            }),
          ),
        mutate: {
          permissionAtom: () => EffectAtom.make(true),
        },
        rewriteSelection: {
          label: "silan-rewrite-note-selection",
          run: () =>
            Effect.succeed({
              text: "To prevent rollback issues, drop indexes before tables.",
            }),
          permissionAtom: () => EffectAtom.make(true),
        },
        rememberSelection: {
          label: "silan-remember-note-selection",
          run: () => Effect.die("unused"),
          permissionAtom: () => EffectAtom.make(true),
        },
      },
    } as never,
    silanDrafts: { setText: vi.fn() } as never,
  };
});

vi.mock(import("../spaces/silanSpacesQuery"), async () => {
  const { extractSilanProjectMonogram } = await import("@t3tools/client-runtime/state/silan");
  return {
    getSilanSpaceMonogram: (title: string) => extractSilanProjectMonogram(title),
    useSilanSpaces: () => ({
      spaces: mockHarness.spaces,
      spacesById: new Map(mockHarness.spaces.map((entry) => [entry.id, entry])),
      isPending: false,
      error: null,
      refresh: () => undefined,
    }),
  } as never;
});

vi.mock(import("../shell/silanShellState"), () => {
  return {
    focusSilanComposer: () => undefined,
    readSilanRouteMemory: () => ({
      explicitEnvironmentId: undefined,
      conversationByEnvironment: new Map(),
    }),
    useSilanRememberedConversationId: () => null,
    useSilanShellEnvironmentState: () => ({
      environmentId: mockHarness.environmentId,
      selection: { status: "ready" as const, environmentId: mockHarness.environmentId },
      offline: false,
      onSilanRoute: false,
      pathname: "/notes",
    }),
  } as never;
});

vi.mock(import("../../state/noteFiles"), () => ({
  useNoteFileStore: () => null,
}));

import { SilanNotesEditor } from "@t3tools/client-runtime/state/silanNotes";
import SilanNotesPanel from "../../components/silan/SilanNotesPanel";
import { SidebarProvider } from "../../components/ui/sidebar";
import { ToastProvider } from "../../components/ui/toast";
import { useRightPanelStore } from "../../rightPanelStore";
import { SilanNotesSidebar } from "./SilanNotesSidebar";

function createTestHarness() {
  localStorage.clear();
  mockHarness.backlinksByTarget = new Map();
  const envId = EnvironmentId.make("env-notes-v2");
  const owner = SilanPrincipalId.make("owner");
  const scope = SilanScopeId.make("owner");
  const now = "2026-11-24T14:20:00.000Z";
  const clientAuthor = { principalId: owner, actor: "client" as const };
  const silanAuthor = { principalId: owner, actor: "silan" as const };
  const botId = SilanBotId.make("bot-linmo");

  const spaceSilanId = SilanSpaceId.make("space-silan");
  const spaceEspId = SilanSpaceId.make("space-esp");

  const makeSpace = (id: SilanSpaceId, title: string, goal: string): SilanSpaceEntry => ({
    id,
    environmentId: envId,
    ownerScope: scope,
    authorPrincipalId: owner,
    revision: SilanRevision.make(1),
    title: SilanConversationTitle.make(title),
    goal: SilanSpaceGoal.make(goal),
    progressSummary: null,
    blocker: null,
    nextStep: null,
    origin: "userStated",
    status: "active",
    adopted: true,
    originConversationId: null,
    source: null,
    createdAt: now,
    updatedAt: now,
    mounts: [],
  });

  mockHarness.spaces = [
    makeSpace(spaceSilanId, "Silan 1 Release", "Ship Silan 1"),
    makeSpace(spaceEspId, "ESP32 E-ink", "Low-power desk display"),
  ];

  const mainId = SilanWorkObjectId.make("note-main");
  const childId = SilanWorkObjectId.make("note-child");
  const looseId = SilanWorkObjectId.make("note-loose");
  const archivedId = SilanWorkObjectId.make("note-archived");
  const trashedId = SilanWorkObjectId.make("note-trashed");
  const mutationsLog: SilanMutateNotesInput[] = [];

  const makeHeader = (
    id: SilanWorkObjectId,
    title: string,
    lifecycle: SilanNotePage["lifecycle"],
    spaceId: SilanSpaceId | null,
    fields?: SilanNotePage["fields"],
  ): SilanNotePage => ({
    id,
    kind: "note",
    environmentId: envId,
    ownerScope: scope,
    spaceId,
    revision: SilanRevision.make(2),
    lifecycle,
    readOnly: false,
    title,
    ...(fields ? { fields } : {}),
    createdAt: now,
    updatedAt: now,
    createdBy: clientAuthor,
    updatedBy: silanAuthor,
    participants: [clientAuthor, silanAuthor],
  });

  const headersById = new Map<SilanWorkObjectId, SilanNotePage>([
    [mainId, makeHeader(mainId, "Migration check", "active", spaceSilanId, { row_order: 1000 })],
    [
      childId,
      makeHeader(childId, "11/21 Sync", "active", spaceSilanId, {
        parent_id: mainId,
        row_order: 1000,
      }),
    ],
    [looseId, makeHeader(looseId, "Weekend Hangzhou route", "active", null, { row_order: 1000 })],
    [archivedId, makeHeader(archivedId, "Old roadmap", "archived", spaceSilanId)],
    [trashedId, makeHeader(trashedId, "Discarded scratch", "trashed", null)],
  ]);

  const mainBlocks = [
    createBlock("b-user", "text", {
      content: [
        {
          text: "In order to prevent rollback issues, we need to make sure that indexes drop before tables!",
        },
      ],
      order: 1000,
    }),
    createBlock("b-h2", "heading2", {
      content: [{ text: "Fix & cleanup" }],
      order: 2000,
    }),
    createBlock("b-silan", "text", {
      content: [{ text: "Moved table creation to 118 and cleaned draft migrations." }],
      order: 3000,
    }),
    createBlock("b-bot", "text", {
      content: [{ text: "Verified SQLite down migration drops index first." }],
      order: 4000,
    }),
  ];

  const editor = new SilanNotesEditor({
    list: async (_after, lifecycle = "active") => ({
      pages: [...headersById.values()].filter((p) => p.lifecycle === lifecycle),
      nextCursor: null,
    }),
    read: async (id) => {
      const header = headersById.get(id) ?? headersById.get(mainId)!;
      if (id !== mainId) {
        const single = createBlock(`root-${id}`, "text", {
          content: [{ text: `Body of ${header.title}` }],
          order: 1000,
        });
        return {
          page: header,
          blocks: new Map([
            [
              single.id,
              {
                id: single.id,
                revision: header.revision,
                data: single as unknown as SilanNoteBlockData,
                createdBy: clientAuthor,
                updatedBy: clientAuthor,
              },
            ],
          ]),
          history: [],
        };
      }
      return {
        page: header,
        blocks: new Map([
          [
            "b-user",
            {
              id: "b-user",
              revision: SilanRevision.make(1),
              data: mainBlocks[0] as unknown as SilanNoteBlockData,
              createdBy: clientAuthor,
              updatedBy: clientAuthor,
            },
          ],
          [
            "b-h2",
            {
              id: "b-h2",
              revision: SilanRevision.make(1),
              data: mainBlocks[1] as unknown as SilanNoteBlockData,
              createdBy: clientAuthor,
              updatedBy: clientAuthor,
            },
          ],
          [
            "b-silan",
            {
              id: "b-silan",
              revision: SilanRevision.make(2),
              data: mainBlocks[2] as unknown as SilanNoteBlockData,
              createdBy: silanAuthor,
              updatedBy: silanAuthor,
            },
          ],
          [
            "b-bot",
            {
              id: "b-bot",
              revision: SilanRevision.make(2),
              data: mainBlocks[3] as unknown as SilanNoteBlockData,
              createdBy: silanAuthor,
              updatedBy: silanAuthor,
              botAuthorId: botId,
            },
          ],
        ]),
        history: [
          {
            revision: SilanRevision.make(2),
            author: silanAuthor,
            createdAt: now,
            action: "edit",
            partCount: 1,
            removedBlockIds: [],
          },
        ],
      };
    },
    mutate: async (command) => {
      mutationsLog.push(command);
      return {
        receipt: {
          commandId: command.commandId,
          operation: "mutateNotes",
          environmentId: envId,
          principalId: owner,
          targetScope: scope,
          revision: SilanRevision.make(10),
          committedAt: now,
        },
        changes: command.mutations.map((m) => {
          const nextRev = SilanRevision.make(
            ("expectedRevision" in m ? m.expectedRevision : 0) + 1,
          );
          const nextLifecycle =
            m.action === "archive"
              ? ("archived" as const)
              : m.action === "trash"
                ? ("trashed" as const)
                : m.action === "permanentlyDelete"
                  ? null
                  : ("active" as const);
          if (nextLifecycle === null) {
            headersById.delete(m.objectId);
          } else {
            const prev = headersById.get(m.objectId);
            if (prev) {
              headersById.set(m.objectId, {
                ...prev,
                revision: nextRev,
                lifecycle: nextLifecycle,
                ...(m.action === "edit" && m.spaceId !== undefined ? { spaceId: m.spaceId } : {}),
                ...(m.action === "setReadOnly" ? { readOnly: m.readOnly } : {}),
              });
            } else if (m.action === "create") {
              headersById.set(
                m.objectId,
                makeHeader(m.objectId, m.title, "active", m.spaceId ?? null, m.fields),
              );
            }
          }
          return {
            objectId: m.objectId,
            revision: nextRev,
            lifecycle: nextLifecycle,
          };
        }),
        scopeContextEpoch: SilanScopeContextEpoch.make(1),
      };
    },
  });

  mockHarness.environmentId = envId;
  mockHarness.editor = editor;
  useRightPanelStore.setState({
    ...useRightPanelStore.getState(),
    silanNotesByEnvironment: {
      [envId]: { pageId: mainId, reference: null },
    },
  });

  return {
    envId,
    editor,
    mainId,
    childId,
    looseId,
    archivedId,
    spaceSilanId,
    spaceEspId,
    mutationsLog,
  };
}

describe("Notes nested sidebar space filtering, space moves, and co-editing main surface", () => {
  it("filters notes by All / Space / Other, preserves subpages, and searches with space path", async () => {
    await page.viewport(1360, 860);
    createTestHarness();
    const registry = AtomRegistry.make();

    await using screen = await render(
      <RegistryContext value={registry}>
        <SidebarProvider>
          <div className="flex h-dvh w-full">
            <div className="flex w-72 shrink-0 flex-col">
              <SilanNotesSidebar />
            </div>
          </div>
        </SidebarProvider>
      </RegistryContext>,
      { router: "/notes" },
    );

    const sidebar = screen.getByTestId("silan-notes-sidebar");
    const filterBar = screen.getByTestId("silan-notes-space-filter");
    await expect.element(sidebar.getByText("Migration check")).toBeVisible();
    await expect.element(sidebar.getByText("11/21 Sync")).toBeVisible();
    await expect.element(sidebar.getByText("Weekend Hangzhou route")).toBeVisible();

    // Filter to `Other`: shows only unfiled notes.
    await userEvent.click(filterBar.getByRole("button", { name: /^Other/ }));
    await expect.element(sidebar.getByText("Other (not in any space)")).toBeVisible();
    await expect.element(sidebar.getByText("Weekend Hangzhou route")).toBeVisible();
    await expect.element(sidebar.getByText("Migration check")).not.toBeInTheDocument();

    // Filter back to `All`: both space and Other groups appear.
    await userEvent.click(filterBar.getByRole("button", { name: /^All/ }));
    await expect.element(sidebar.getByText("Migration check")).toBeVisible();
    await expect.element(sidebar.getByText("Other (quick notes)")).toBeVisible();

    // Fold subpages on `Migration check` and verify out-hung chevron sits strictly outside the active highlight card.
    const collapseButton = sidebar.getByRole("button", { name: "Collapse subpages" });
    const activeRowBox = screen.container.querySelector<HTMLElement>(
      '[data-silan-note-row="note-main"]',
    )!;
    expect(collapseButton.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      activeRowBox.getBoundingClientRect().left,
    );
    const spaceChip = screen.container.querySelector<HTMLElement>(
      '[data-silan-notes-fchip="space"]',
    )!;
    expect(spaceChip.getBoundingClientRect().width).toBeLessThanOrEqual(80.5);

    await userEvent.click(collapseButton);
    await expect.element(sidebar.getByText("11/21 Sync")).not.toBeInTheDocument();
    await userEvent.click(sidebar.getByRole("button", { name: "Expand subpages" }));
    await expect.element(sidebar.getByText("11/21 Sync")).toBeVisible();

    // Search shows space path and quick-create option.
    const searchInput = sidebar.getByRole("textbox", {
      name: "Search or create…",
    });
    await userEvent.fill(searchInput, "Sync");
    await expect.element(sidebar.getByText("Silan 1 Release / Migration check")).toBeVisible();
    await expect.element(sidebar.getByRole("button", { name: '+ New "Sync"' })).toBeVisible();
    await userEvent.click(sidebar.getByRole("button", { name: "Clear search" }));
    await expect
      .element(sidebar.getByRole("button", { name: "Weekend Hangzhou route" }))
      .toBeVisible();
  });

  it("moves notes into spaces via batch bar and switches between Archive and Recently deleted subviews", async () => {
    await page.viewport(1360, 860);
    const { spaceEspId, mutationsLog } = createTestHarness();
    const registry = AtomRegistry.make();

    await using screen = await render(
      <RegistryContext value={registry}>
        <SidebarProvider>
          <div className="flex h-dvh w-full">
            <div className="flex w-72 shrink-0 flex-col">
              <SilanNotesSidebar />
            </div>
          </div>
        </SidebarProvider>
      </RegistryContext>,
      { router: "/notes" },
    );

    const sidebar = screen.getByTestId("silan-notes-sidebar");
    const looseRowButton = sidebar.getByRole("button", { name: "Weekend Hangzhou route" });
    await expect.element(looseRowButton).toBeVisible();

    // Ctrl+Click multi-selects rows and batch-moves them into `ESP32 E-ink`.
    await userEvent.click(looseRowButton, { modifiers: ["Control"] });
    const batchBar = screen.getByTestId("silan-notes-batch-bar");
    await expect.element(batchBar.getByText("2 selected")).toBeVisible();
    await userEvent.click(batchBar.getByRole("button", { name: "Move to space…" }));
    await clickPopupItem(page.getByRole("menuitem", { name: /ESP32 E-ink/ }));

    await vi.waitFor(() => {
      expect(mutationsLog).toHaveLength(1);
      expect(mutationsLog[0]?.mutations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: "edit",
            objectId: "note-loose",
            spaceId: spaceEspId,
          }),
        ]),
      );
    });
    await expect.element(batchBar).not.toBeInTheDocument();

    // Sticky bottom footer switches to Archive & Recently deleted subviews with Restore / Delete permanently.
    await userEvent.click(sidebar.getByRole("button", { name: /^Archive/ }));
    const archiveView = screen.getByTestId("silan-notes-subview-archive");
    await expect.element(archiveView.getByText("Old roadmap")).toBeVisible();
    await userEvent.click(archiveView.getByRole("button", { name: "Restore" }));
    await vi.waitFor(() => {
      expect(archiveView.element().textContent).not.toContain("Old roadmap");
    });
    await userEvent.click(archiveView.getByRole("button", { name: "Back to notes" }));

    await userEvent.click(
      screen.getByTestId("silan-notes-sidebar").getByRole("button", { name: /^Recently deleted/ }),
    );
    const trashView = screen.getByTestId("silan-notes-subview-trash");
    await expect.element(trashView.getByText("Discarded scratch")).toBeVisible();
  });

  it("renders space breadcrumb, three-party authorship bars, review pill, TOC, and morphs SelectionActions in place with undoable replace", async () => {
    await page.viewport(1400, 860);
    const { envId } = createTestHarness();
    const registry = AtomRegistry.make();

    await using screen = await render(
      <RegistryContext value={registry}>
        <SidebarProvider>
          <div className="flex h-dvh w-full">
            <SilanNotesPanel environmentId={envId} online />
          </div>
        </SidebarProvider>
      </RegistryContext>,
      { router: "/notes" },
    );

    // Topbar shows Space breadcrumb link, review pill ("Silan edited 1 sections"), space metadata chip, and right-side TOC.
    const topbar = screen.getByTestId("silan-notes-topbar");
    const spaceCrumbLink = topbar.getByRole("link", { name: "Silan 1 Release" });
    await expect.element(spaceCrumbLink).toBeVisible();
    expect(spaceCrumbLink.element().getAttribute("href")).toBe("/spaces/space-silan");
    await expect.element(topbar.getByText("Migration check")).toBeVisible();
    await expect
      .element(screen.getByTestId("silan-note-space-chip").getByText("Space · Silan 1 Release"))
      .toBeVisible();
    const reviewPill = screen.getByTestId("silan-notes-review-pill");
    await expect.element(reviewPill.getByText("Silan edited 1 sections")).toBeVisible();

    const toc = screen.getByTestId("silan-note-toc");
    await expect.element(toc.getByText("Fix & cleanup")).toBeVisible();

    // Verify 2px ochre Silan marker and 2px grey Bot marker on blocks.
    await vi.waitFor(() => {
      const silanBlock = screen.container.querySelector('.block[data-block-id="b-silan"]');
      const botBlock = screen.container.querySelector('.block[data-block-id="b-bot"]');
      expect(silanBlock?.getAttribute("data-silan-author")).toBe("silan");
      expect(botBlock?.getAttribute("data-silan-author")).toBe("bot");
      expect(botBlock?.getAttribute("data-silan-author-badge")).toContain("Lin Mo");
    });

    // Clicking `Next ↓` opens the floating authorship popover; verify opaque background and overlay shadow in light & dark modes.
    await userEvent.click(reviewPill.getByRole("button", { name: "Next ↓" }));
    const authorshipCard = page.getByTestId("silan-note-authorship-card");
    await expect.element(authorshipCard).toBeVisible();
    const lightCardStyle = getComputedStyle(authorshipCard.element());
    expect(lightCardStyle.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(lightCardStyle.boxShadow).not.toBe("none");
    const lightTocStyle = getComputedStyle(toc.element());
    expect(lightTocStyle.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    document.documentElement.classList.add("dark");
    try {
      const darkCardStyle = getComputedStyle(authorshipCard.element());
      expect(darkCardStyle.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
      expect(darkCardStyle.boxShadow).not.toBe("none");
    } finally {
      document.documentElement.classList.remove("dark");
    }
    await userEvent.click(authorshipCard.getByRole("button", { name: "Keep" }));
    await expect.element(reviewPill).not.toBeInTheDocument();
    expect(
      screen.container
        .querySelector('.block[data-block-id="b-silan"]')
        ?.getAttribute("data-silan-author"),
    ).toBeNull();

    // Clicking "Discuss with her" opens a new right-panel Silan chat without navigating away from /notes.
    await userEvent.click(topbar.getByRole("button", { name: "Discuss with Silan" }));
    expect(screen.router?.state.location.pathname).toBe("/notes");
    const notesPanel = useRightPanelStore.getState().byThreadKey[`${envId}:silan-notes:main`];
    expect(notesPanel?.isOpen).toBe(true);
    expect(notesPanel?.surfaces).toHaveLength(1);
    expect(notesPanel?.surfaces[0]).toMatchObject({
      kind: "silan-chat",
      conversationId: null,
      notePageId: "note-main",
    });

    // Select prose inside `b-user` to trigger `SelectionActions`, morph in place on `Tighten`, and apply `Replace ⏎`.
    const userEditable = screen.container.querySelector<HTMLElement>(
      '.block[data-block-id="b-user"] .block__editable',
    )!;
    userEditable.focus();
    const textNode = userEditable.firstChild!;
    const domRange = document.createRange();
    domRange.setStart(textNode, 0);
    domRange.setEnd(textNode, (textNode.textContent ?? "").length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(domRange);
    document.dispatchEvent(new Event("selectionchange"));

    const selectionBar = page.getByTestId("silan-selection-actions");
    await expect.element(selectionBar).toBeVisible();
    expect(selectionBar.element().getAttribute("data-morphed")).toBeNull();
    expect(getComputedStyle(selectionBar.element()).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(getComputedStyle(selectionBar.element()).boxShadow).not.toBe("none");

    await userEvent.click(selectionBar.getByRole("button", { name: "Tighten" }));
    await expect.element(selectionBar).toHaveAttribute("data-morphed", "true");
    await expect.element(page.getByTestId("silan-selection-preview")).toBeVisible();
    const replaceButton = selectionBar.getByRole("button", { name: "Replace ⏎" });
    await expect.element(replaceButton).toBeEnabled();
    expect(getComputedStyle(selectionBar.element()).boxShadow).not.toBe("none");
    await vi.waitFor(() => {
      const morphedRect = selectionBar.element().getBoundingClientRect();
      const selectedRect = userEditable.getBoundingClientRect();
      expect(morphedRect.bottom <= selectedRect.top || morphedRect.top >= selectedRect.bottom).toBe(
        true,
      );
    });

    await userEvent.click(replaceButton);
    await expect.element(selectionBar).not.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(userEditable.textContent).not.toContain("In order to");
      expect(userEditable.textContent).toContain("To prevent rollback issues");
    });

    // Cmd/Ctrl+Z undoes the in-place replacement cleanly.
    userEditable.focus();
    await expect.element(page.elementLocator(userEditable)).toHaveFocus();
    await userEvent.keyboard("{Control>}z{/Control}");
    await vi.waitFor(() => {
      expect(userEditable.textContent).toContain("In order to prevent rollback issues");
    });
  });

  it("guards B04 section delete with 5s undo restoring content, order, and Silan authorship mark", async () => {
    await page.viewport(1400, 860);
    const { envId } = createTestHarness();
    const registry = AtomRegistry.make();

    await using screen = await render(
      <ToastProvider>
        <RegistryContext value={registry}>
          <SidebarProvider>
            <div className="flex h-dvh w-full">
              <SilanNotesPanel environmentId={envId} online />
            </div>
          </SidebarProvider>
        </RegistryContext>
      </ToastProvider>,
      { router: "/notes" },
    );

    const reviewPill = screen.getByTestId("silan-notes-review-pill");
    await expect.element(reviewPill.getByText("Silan edited 1 sections")).toBeVisible();

    await userEvent.click(reviewPill.getByRole("button", { name: "Next ↓" }));
    const authorshipCard = page.getByTestId("silan-note-authorship-card");
    await expect.element(authorshipCard).toBeVisible();

    await userEvent.click(authorshipCard.getByRole("button", { name: "Delete this section" }));

    const deleteSectionToast = page.getByRole("dialog", { name: "Deleted Silan's section" });
    await waitForSettledPopup(deleteSectionToast);
    await vi.waitFor(() => {
      expect(screen.container.querySelector('.block[data-block-id="b-silan"]')).toBeNull();
    });
    await expect.element(reviewPill).not.toBeInTheDocument();

    await userEvent.click(deleteSectionToast.getByRole("button", { name: "Undo" }));
    await expect.element(deleteSectionToast).not.toBeInTheDocument();

    await vi.waitFor(() => {
      const blocks = [...screen.container.querySelectorAll<HTMLElement>(".block[data-block-id]")];
      const ids = blocks.map((node) => node.dataset.blockId);
      expect(ids).toEqual(["b-user", "b-h2", "b-silan", "b-bot"]);
      const restored = blocks.find((node) => node.dataset.blockId === "b-silan");
      expect(restored?.textContent).toContain("Moved table creation to 118");
      expect(restored?.getAttribute("data-silan-author")).toBe("silan");
    });
    await expect.element(reviewPill.getByText("Silan edited 1 sections")).toBeVisible();
  });

  it("guards B20 note archive and trash with 5s undo toast and permanent delete with SilanConfirmDialog", async () => {
    await page.viewport(1360, 860);
    createTestHarness();
    const registry = AtomRegistry.make();

    await using screen = await render(
      <ToastProvider>
        <RegistryContext value={registry}>
          <SidebarProvider>
            <div className="flex h-dvh w-full">
              <div className="flex w-72 shrink-0 flex-col">
                <SilanNotesSidebar />
              </div>
            </div>
          </SidebarProvider>
        </RegistryContext>
      </ToastProvider>,
      { router: "/notes" },
    );

    const sidebar = screen.getByTestId("silan-notes-sidebar");
    await expect.element(sidebar.getByText("Weekend Hangzhou route")).toBeVisible();

    // Archive via row menu -> 5s undo toast -> Undo restores the note into the active list.
    const moreLooseOptions = sidebar.getByRole("button", {
      name: "More options for Weekend Hangzhou route",
    });
    await userEvent.click(moreLooseOptions);
    await clickPopupItem(page.getByRole("menuitem", { name: "Archive" }));
    const archiveToast = page.getByRole("dialog", { name: 'Archived "Weekend Hangzhou route"' });
    await waitForSettledPopup(archiveToast);
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-silan-note-row="note-loose"]')).toBeNull();
    });

    await userEvent.click(archiveToast.getByRole("button", { name: "Undo" }));
    await expect.element(archiveToast).not.toBeInTheDocument();
    await expect.element(sidebar.getByText("Weekend Hangzhou route")).toBeVisible();

    // Move to Recently deleted via row menu -> 5s undo toast -> Undo restores the note.
    await expect.element(moreLooseOptions).toBeVisible();
    await userEvent.click(moreLooseOptions);
    await clickPopupItem(page.getByRole("menuitem", { name: "Delete" }));
    const trashToast = page.getByRole("dialog", {
      name: 'Moved "Weekend Hangzhou route" to Recently deleted',
    });
    await waitForSettledPopup(trashToast);
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-silan-note-row="note-loose"]')).toBeNull();
    });

    await userEvent.click(trashToast.getByRole("button", { name: "Undo" }));
    await expect.element(trashToast).not.toBeInTheDocument();
    await expect.element(sidebar.getByText("Weekend Hangzhou route")).toBeVisible();

    // Permanent delete from Recently deleted -> SilanConfirmDialog with neutral Cancel + brick-red confirm.
    await userEvent.click(sidebar.getByRole("button", { name: /^Recently deleted/ }));
    const trashView = screen.getByTestId("silan-notes-subview-trash");
    await expect.element(trashView.getByText("Discarded scratch")).toBeVisible();
    await userEvent.click(trashView.getByRole("button", { name: "Delete permanently" }));

    const dialog = page.getByRole("dialog", { name: 'Delete "Discarded scratch" permanently?' });
    await waitForSettledPopup(dialog);
    await expect.element(dialog.getByText('Delete "Discarded scratch" permanently?')).toBeVisible();
    await expect
      .element(
        dialog.getByText(
          "This permanently removes the note and its version history. It cannot be restored.",
        ),
      )
      .toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();

    await userEvent.click(dialog.getByRole("button", { name: "Delete permanently" }));
    await expect.element(page.getByText('Deleted "Discarded scratch" permanently')).toBeVisible();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(trashView.getByText("Discarded scratch")).not.toBeInTheDocument();
  });

  it("renders B2 quiet footer backlinks (omitted at 0), jumps to source block, and handles active/archived inline wikilinks", async () => {
    await page.viewport(1360, 860);
    const { envId, editor, mainId, childId, looseId, archivedId } = createTestHarness();
    const registry = AtomRegistry.make();
    const spaceSilanId = SilanSpaceId.make("space-silan");
    const blockId = "b-user" as import("@t3tools/contracts/silan/domain").SilanNoteBlockId;

    // Seed archived note + inline active & archived mentions inside mainId's first block.
    await editor.listAllLifecycles();
    await editor.refresh(mainId);
    await editor.refresh(childId);
    const currentMain = editor.getState().pages[mainId]!;
    const firstBlock = currentMain.block_tree.by_id["b-user"]!;
    editor.commit(
      [
        {
          type: "set",
          path: ["pages", mainId, "block_tree", "by_id", "b-user"],
          value: {
            ...firstBlock,
            content: [
              { text: "See " },
              { text: MENTION_CHAR, mention: { kind: "page", page_id: childId } },
              { text: " and archived " },
              { text: MENTION_CHAR, mention: { kind: "page", page_id: archivedId } },
              { text: "." },
            ],
          },
        },
      ],
      false,
    );

    // 1. Zero backlinks on looseId -> footer section MUST NOT render at all.
    mockHarness.backlinksByTarget = new Map([
      [
        childId,
        [
          {
            sourceObjectId: mainId,
            sourceTitle: "Migration check",
            sourceSpaceId: spaceSilanId,
            sourceBlockId: blockId,
            excerpt: "See 11/21 Sync and archived Old roadmap.",
            updatedAt: "2026-11-24T14:20:00.000Z",
          },
        ],
      ],
    ]);

    useRightPanelStore.getState().updateSilanNotesPanel(envId, { pageId: looseId });
    await using screen = await render(
      <ToastProvider>
        <RegistryContext value={registry}>
          <SidebarProvider>
            <div className="flex h-dvh w-full">
              <SilanNotesPanel environmentId={envId} online />
            </div>
          </SidebarProvider>
        </RegistryContext>
      </ToastProvider>,
      { router: "/notes" },
    );

    await expect.element(screen.getByText("Body of Weekend Hangzhou route")).toBeVisible();
    expect(screen.container.querySelector('[data-testid="silan-note-backlinks"]')).toBeNull();

    // 2. Switch to mainId: verify active & degraded archived inline wikilinks.
    useRightPanelStore.getState().updateSilanNotesPanel(envId, { pageId: mainId });
    await vi.waitFor(() => {
      const archivedMention = screen.container.querySelector<HTMLElement>(
        `.mention[data-mention="page"][data-page="${archivedId}"]`,
      );
      expect(archivedMention?.dataset.state).toBe("trashed");
    });

    // Clicking degraded archived link does NOT switch away from mainId.
    const archivedMentionEl = screen.container.querySelector<HTMLElement>(
      `.mention[data-mention="page"][data-page="${archivedId}"]`,
    )!;
    archivedMentionEl.click();
    expect(useRightPanelStore.getState().silanNotesByEnvironment[envId]?.pageId).toBe(mainId);

    // Clicking active inline wikilink switches to childId.
    const activeMentionEl = screen.container.querySelector<HTMLElement>(
      `.mention[data-mention="page"][data-page="${childId}"]`,
    )!;
    activeMentionEl.click();
    await vi.waitFor(() => {
      expect(useRightPanelStore.getState().silanNotesByEnvironment[envId]?.pageId).toBe(childId);
    });

    // 3. On childId, quiet footer backlinks render with "Mentioned in" + source title + excerpt.
    const backlinksSection = screen.getByTestId("silan-note-backlinks");
    await expect.element(backlinksSection).toBeVisible();
    await expect.element(backlinksSection.getByText("Mentioned in")).toBeVisible();
    await expect.element(backlinksSection.getByText("Migration check")).toBeVisible();
    await expect.element(backlinksSection.getByText(/and archived Old roadmap/)).toBeVisible();

    // Clicking backlink row switches back to source note mainId.
    await userEvent.click(backlinksSection.getByTestId("silan-note-backlink-row"));
    await vi.waitFor(() => {
      expect(useRightPanelStore.getState().silanNotesByEnvironment[envId]?.pageId).toBe(mainId);
    });
  });
});
