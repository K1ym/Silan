import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanMessageId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  type SilanConversation,
  type SilanConversationMessage,
} from "@t3tools/contracts/silan/domain";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";
import {
  buildSilanConversationSelectNav,
  validateSilanSearch,
} from "../../components/silan/SilanConversation.logic";
import SilanChatSurfacePanel from "../../components/silan/SilanChatSurfacePanel";
import { ToastProvider } from "../../components/ui/toast";
import { TooltipProvider } from "../../components/ui/tooltip";
import {
  type SilanChatSurface,
  silanTopicPanelRef,
  useRightPanelStore,
} from "../../rightPanelStore";
import { SilanForkOriginRow } from "./SilanForkOriginRow";
import { SilanTimeline } from "./stream/SilanTimeline";

const mockRefs = vi.hoisted(() => ({
  envId: "env-local" as EnvironmentId,
  spacePricing: "space-pricing" as SilanSpaceId,
  convSource: "conv-source" as SilanConversationId,
  msg2: "msg-2" as SilanMessageId,
  run2: "run-2" as SilanRunId,
  stateAtom: null as Atom.Atom<{
    readonly conversations: ReadonlyArray<SilanConversation>;
    readonly details: ReadonlyMap<
      SilanConversationId,
      { readonly conversation: SilanConversation }
    >;
  }> | null,
}));

const ENV_ID = EnvironmentId.make("env-local");
const SCOPE_ID = SilanScopeId.make("personal:local-owner");
const PRINCIPAL_ID = SilanPrincipalId.make("local-owner");
const SPACE_PRICING = SilanSpaceId.make(mockRefs.spacePricing);
const CONV_SOURCE = SilanConversationId.make(mockRefs.convSource);
const CONV_FORK = SilanConversationId.make("conv-fork");
const MSG_1 = SilanMessageId.make("msg-1");
const MSG_2 = SilanMessageId.make(mockRefs.msg2);
const MSG_3 = SilanMessageId.make("msg-3");
const RUN_2 = SilanRunId.make(mockRefs.run2);
const NOW = "2026-12-02T10:00:00.000Z";

vi.mock(import("../../state/silan"), () => {
  const falseAtom = Atom.make(false);
  const trueAtom = Atom.make(true);
  const emptyRunsAtom = Atom.make<ReadonlyMap<SilanMessageId, SilanRunSummary>>(new Map());
  const sourceRunsAtom = Atom.make<ReadonlyMap<SilanMessageId, SilanRunSummary>>(
    new Map<SilanMessageId, SilanRunSummary>([
      [
        mockRefs.msg2,
        {
          id: mockRefs.run2,
          inputMessageId: mockRefs.msg2,
          status: "completed",
          failure: null,
          materialNames: [],
        },
      ],
    ]),
  );
  const emptyRosterAtom = Atom.make(
    AsyncResult.success({
      bots: [],
      categories: [],
      groups: [],
      projectGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 1,
    }),
  );
  const emptyRequestsAtom = Atom.make([]);
  const emptyCredentialsAtom = Atom.make(AsyncResult.success({ credentials: [] }));
  const emptySpacesAtom = Atom.make(AsyncResult.success({ entries: [], nextCursor: null }));
  const emptyMountableProjectsAtom = Atom.make(AsyncResult.success({ projects: [] }));
  const emptyStateAtom = Atom.make<{
    readonly conversations: ReadonlyArray<SilanConversation>;
    readonly details: ReadonlyMap<
      SilanConversationId,
      { readonly conversation: SilanConversation }
    >;
  }>({
    conversations: [],
    details: new Map(),
  });
  const emptyNotesWorkspace = { pages: {} };
  const emptyNotesSnapshot = { summaries: new Map(), pendingSpaces: new Map() };
  const noopEditor = {
    subscribe: () => () => {},
    getState: () => emptyNotesWorkspace,
    getSnapshot: () => emptyNotesSnapshot,
    canEdit: () => false,
  };
  const makeCmd = (label: string) => ({ label, permissionAtom: () => trueAtom });
  return {
    silan: {
      canFork: () => falseAtom,
      spacesCapability: () => falseAtom,
      memoryCapability: () => falseAtom,
      understandingCapability: () => falseAtom,
      notesCapability: () => falseAtom,
      stateAtom: () => mockRefs.stateAtom ?? emptyStateAtom,
      appendUserMessage: makeCmd("silan.appendUserMessage"),
      mutateMemoryEntry: makeCmd("silan.mutateMemoryEntry"),
      mutateSpace: makeCmd("silan.mutateSpace"),
      mutateSpaceMount: makeCmd("silan.mutateSpaceMount"),
      setConversationSpace: makeCmd("silan.setConversationSpace"),
      notes: {
        mutate: makeCmd("silan.notes.mutate"),
        applyRewrite: makeCmd("silan.notes.applyRewrite"),
        editor: () => noopEditor,
      },
      spacesAtom: () => emptySpacesAtom,
      mountableProjectsAtom: () => emptyMountableProjectsAtom,
      listCredentials: makeCmd("silan.listCredentials"),
      credentialsAtom: () => emptyCredentialsAtom,
      botRosterAtom: () => emptyRosterAtom,
      conversationCredentialRequestsAtom: () => emptyRequestsAtom,
      runs: () => (conversationId: SilanConversationId) =>
        conversationId === mockRefs.convSource ? sourceRunsAtom : emptyRunsAtom,
      runBusy: () => () => falseAtom,
    },
    silanDrafts: {
      setText: vi.fn(),
    },
  } as never;
});

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: () => Atom.make(null),
    },
  };
});

vi.mock(import("../spaces/silanSpacesQuery"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useSilanSpaces: () =>
      ({
        spaces: [{ id: mockRefs.spacePricing, title: "Pricing" }],
        spacesById: new Map([
          [mockRefs.spacePricing, { id: mockRefs.spacePricing, title: "Pricing" }],
        ]),
      }) as never,
  };
});

vi.mock(
  import("./thinking/WorkApproval"),
  () =>
    ({
      useConversationWorks: () => ({
        works: [],
        error: null,
        refresh: () => {},
        isExpanded: () => false,
        toggleExpanded: () => {},
      }),
      WorkEntries: () => null,
      WorkListError: () => null,
    }) as never,
);

vi.mock(
  import("../../components/silan/SilanConversation"),
  () =>
    ({
      silanEnvironmentSelectionAtom: () =>
        Atom.make({ status: "ready" as const, environmentId: mockRefs.envId }),
      SilanComposer: () => null,
      SilanConversation: () => null,
      SilanTimeline: () => null,
      SilanEnvironmentView: ({
        conversationId,
        focusMessageId,
        focusRunId,
      }: {
        readonly conversationId: SilanConversationId | null;
        readonly focusMessageId?: SilanMessageId | undefined;
        readonly focusRunId?: SilanRunId | undefined;
      }) => (
        <div
          data-testid="embedded-env-view"
          data-conversation-id={conversationId ?? ""}
          data-focus-message-id={focusMessageId ?? ""}
          data-focus-run-id={focusRunId ?? ""}
        />
      ),
    }) as never,
);

vi.mock(
  import("./stream/SilanResponse"),
  () =>
    ({
      SilanResponse: ({ message }: { readonly message: SilanConversationMessage }) => (
        <article data-testid={`reply-${message.id}`}>Reply to {message.content}</article>
      ),
    }) as never,
);

function makeMessage(
  conversationId: SilanConversationId,
  id: SilanMessageId,
  ordinal: number,
  content: string,
): SilanConversationMessage {
  return {
    id,
    conversationId,
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    authorPrincipalId: PRINCIPAL_ID,
    kind: "user",
    ordinal,
    content,
    lifecycle: "active",
    revision: SilanRevision.make(1),
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const sourceConversation: SilanConversation = {
  id: CONV_SOURCE,
  environmentId: ENV_ID,
  ownerScope: SCOPE_ID,
  spaceId: SPACE_PRICING,
  forkedFrom: null,
  createdByPrincipalId: PRINCIPAL_ID,
  title: "Q4 Pricing Review",
  lifecycle: "active",
  revision: SilanRevision.make(1),
  messageCount: 3,
  lastMessageAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
};

const forkConversation: SilanConversation = {
  id: CONV_FORK,
  environmentId: ENV_ID,
  ownerScope: SCOPE_ID,
  spaceId: SPACE_PRICING,
  forkedFrom: {
    conversationId: CONV_SOURCE,
    messageId: MSG_2,
    runId: RUN_2,
  },
  forkOriginSummary: {
    status: "active",
    title: "Q4 Pricing Review",
    spaceId: SPACE_PRICING,
  },
  createdByPrincipalId: PRINCIPAL_ID,
  title: "Q4 Pricing Review",
  lifecycle: "active",
  revision: SilanRevision.make(1),
  messageCount: 1,
  lastMessageAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
};

const messagesByConversation = new Map<
  SilanConversationId,
  ReadonlyArray<SilanConversationMessage>
>([
  [
    CONV_SOURCE,
    [
      makeMessage(CONV_SOURCE, MSG_1, 1, "First pricing question"),
      makeMessage(CONV_SOURCE, MSG_2, 2, "Fork point pricing tier question"),
      makeMessage(CONV_SOURCE, MSG_3, 3, "Follow-up after fork"),
    ],
  ],
  [CONV_FORK, [makeMessage(CONV_FORK, MSG_1, 1, "Branch continuation")]],
]);

const conversationsById = new Map<SilanConversationId, SilanConversation>([
  [CONV_SOURCE, sourceConversation],
  [CONV_FORK, forkConversation],
]);

const spacesById = new Map([[SPACE_PRICING, { title: "Pricing" }]]);

function ForkOriginHarness() {
  const navigate = useNavigate();
  const rawSearch = useRouterState({
    select: (state) => state.location.search as Record<string, unknown>,
  });
  const search = validateSilanSearch(rawSearch);
  const activeConversationId = search.conversationId ?? CONV_FORK;
  const activeConversation = conversationsById.get(activeConversationId) ?? null;
  const messages = messagesByConversation.get(activeConversationId) ?? [];
  const hostRef = silanTopicPanelRef(ENV_ID, activeConversationId);

  return (
    <TooltipProvider>
      <ToastProvider>
        <div className="flex h-120 flex-col overflow-hidden">
          {activeConversation?.forkedFrom ? (
            <SilanForkOriginRow
              conversation={activeConversation}
              cachedSourceConversation={sourceConversation}
              spacesById={spacesById}
              onNavigateToOrigin={(origin) => {
                const nav = buildSilanConversationSelectNav({
                  currentExplicitEnvironmentId: search.environmentId,
                  targetEnvironmentId: ENV_ID,
                  conversationId: origin.conversationId,
                  focusMessageId: origin.messageId,
                  focusRunId: origin.runId,
                });
                void navigate({ to: nav.to, search: nav.search });
              }}
            />
          ) : null}
          <SilanTimeline
            key={activeConversationId}
            environmentId={ENV_ID}
            conversationId={activeConversationId}
            hostRef={hostRef}
            conversation={activeConversation}
            conversations={[sourceConversation, forkConversation]}
            messages={messages}
            focusMessageId={search.focusMessageId}
            focusRunId={search.focusRunId}
            notes={[]}
            memories={[]}
            understandingSupported={false}
            noteReference={null}
            onOpenNotes={() => {}}
            onOpenWorkInPanel={() => {}}
            modelConfigured
            canSave
            detailFailure={null}
            detailError={false}
            retry={() => {}}
            onConflict={() => {}}
            onDenied={() => {}}
            pending={false}
            more={null}
          />
        </div>
      </ToastProvider>
    </TooltipProvider>
  );
}

it("navigates to the source conversation and highlights the fork-point message on click", async () => {
  await using screen = await render(<ForkOriginHarness />, {
    router: `/?conversationId=${CONV_FORK}`,
  });
  using _timers = fakeTimers();
  using scrollIntoViewSpy = vi
    .spyOn(HTMLElement.prototype, "scrollIntoView")
    .mockImplementation(() => {});

  const originButton = screen.getByRole("button", { name: "Forked from Q4 Pricing Review" });
  await expect.element(originButton).toBeInTheDocument();

  await userEvent.click(originButton);

  await vi.waitFor(() => {
    expect(screen.router?.state.location.search).toMatchObject({
      conversationId: CONV_SOURCE,
      focusMessageId: MSG_2,
      focusRunId: RUN_2,
    });
  });

  const anchor = screen.container.querySelector<HTMLElement>(
    `[data-silan-fork-anchor="true"][data-silan-run-id="${RUN_2}"]`,
  );
  expect(anchor).not.toBeNull();
  await vi.waitFor(() => {
    expect(anchor?.getAttribute("data-arrived")).toBe("true");
  });
  await expect.element(screen.getByText("Forked here")).toBeInTheDocument();
  expect(scrollIntoViewSpy).toHaveBeenCalledWith(expect.objectContaining({ block: "center" }));

  await act(() => {
    vi.advanceTimersByTime(2_200);
  });
  await vi.waitFor(() => {
    expect(anchor?.getAttribute("data-arrived")).toBe("false");
  });
});

function EmbeddedRightPanelForkHarness() {
  const hostRef = silanTopicPanelRef(ENV_ID, CONV_FORK);
  const surface = useRightPanelStore((state) =>
    state.byThreadKey[scopedThreadKey(hostRef)]?.surfaces.find(
      (entry): entry is SilanChatSurface => entry.kind === "silan-chat",
    ),
  );
  if (!surface) return null;
  return (
    <TooltipProvider>
      <aside data-silan-right-paper="" data-open="true" className="flex h-120 flex-col">
        <SilanChatSurfacePanel hostRef={hostRef} environmentId={ENV_ID} surface={surface} />
      </aside>
    </TooltipProvider>
  );
}

it("renders the forked-from label in the right-panel embedded chat and switches to the source topic on click", async () => {
  const hostRef = silanTopicPanelRef(ENV_ID, CONV_FORK);
  mockRefs.stateAtom = Atom.make({
    conversations: [sourceConversation, forkConversation],
    details: new Map([
      [CONV_SOURCE, { conversation: sourceConversation }],
      [CONV_FORK, { conversation: forkConversation }],
    ]),
  });
  useRightPanelStore.setState({ byThreadKey: {}, silanNotesByEnvironment: {} });
  useRightPanelStore.getState().openSilanChat(hostRef, {
    sessionKey: "right-fork-test",
    conversationId: CONV_FORK,
    ...(forkConversation.title ? { title: forkConversation.title } : {}),
  });

  await using screen = await render(<EmbeddedRightPanelForkHarness />, {
    router: false, // SilanChatSurfacePanel binds rightPanelStore directly without router navigation.
  });

  const originButton = screen.getByRole("button", { name: "Forked from Q4 Pricing Review" });
  await expect.element(originButton).toBeInTheDocument();

  await userEvent.click(originButton);

  const envView = screen.getByTestId("embedded-env-view");
  await expect.element(envView).toHaveAttribute("data-conversation-id", CONV_SOURCE);
  await expect.element(envView).toHaveAttribute("data-focus-message-id", MSG_2);
  await expect.element(envView).toHaveAttribute("data-focus-run-id", RUN_2);
  await expect.element(originButton).not.toBeInTheDocument();
});
