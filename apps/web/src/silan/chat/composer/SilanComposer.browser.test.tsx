import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  type ServerConfig,
} from "@t3tools/contracts";
import {
  type SilanConversation as Conversation,
  SilanConversationId,
  SilanConversationTitle,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { RegistryProvider } from "@effect/atom-react";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../../test/render";
import { resetOnceComposerOverrides } from "../../../components/silan/silanComposerPill.logic";
import {
  composerOverrideScopeKey,
  deleteComposerOverrideState,
  readComposerOverrideState,
  updateComposerOverrideState,
} from "./composerOverridesStore";
import { SilanComposer } from "./SilanComposer";

interface DraftRecord {
  readonly text: string;
  readonly pending: null;
  readonly materials: ReadonlyArray<{ readonly name: string; readonly text: string }>;
  readonly attachments: ReadonlyArray<never>;
}

const mocks = vi.hoisted(() => {
  const emptyDraft: DraftRecord = {
    text: "",
    pending: null,
    materials: [],
    attachments: [],
  };
  const savedModel = {
    protocol: "chatCompletions" as const,
    baseUrl: "https://openrouter.ai/api/v1",
    model: "openai/gpt-6.2-sol",
    models: ["openai/gpt-6.2-sol", "anthropic/claude-sonnet-5-5"],
    apiKey: "••••",
  };
  return {
    emptyDraft,
    savedModel,
    appendCalls: [] as Array<unknown>,
    draftAtoms: new Map<string, ReturnType<typeof Atom.make<DraftRecord>>>(),
  };
});

vi.mock(import("../../../state/server"), async (original) => {
  const actual = await original();
  const configAtom = Atom.make<ServerConfig | null>({
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      silanModel: mocks.savedModel,
    },
  } as unknown as ServerConfig);
  const allowAtom = Atom.make(true);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: () => configAtom,
      updateSilanModelSettings: {
        ...actual.serverEnvironment.updateSilanModelSettings,
        permissionAtom: () => allowAtom,
      },
    },
  };
});

vi.mock("../../../state/silan", () => {
  const allowAtom = Atom.make(true);
  const noRunAtom = Atom.make(null);
  const noRosterAtom = Atom.make(AsyncResult.initial());
  const noServerQueueAtom = Atom.make(false);
  const emptyQueuedAtom = Atom.make<ReadonlyArray<never>>([]);
  const getDraftAtom = (envId: EnvironmentId, convId: SilanConversationId | null) => {
    const key = `${envId}:${convId ?? "__draft__"}`;
    let atom = mocks.draftAtoms.get(key);
    if (!atom) {
      atom = Atom.make<DraftRecord>(mocks.emptyDraft);
      mocks.draftAtoms.set(key, atom);
    }
    return atom;
  };
  return {
    silan: {
      createConversation: { _tag: "createConversation", permissionAtom: () => allowAtom },
      appendUserMessage: { _tag: "appendUserMessage", permissionAtom: () => allowAtom },
      stopRun: { _tag: "stopRun", permissionAtom: () => allowAtom },
      mutateQueue: { _tag: "mutateQueue" },
      listQueue: { _tag: "listQueue" },
      activeRun: () => () => noRunAtom,
      latestRun: () => () => noRunAtom,
      botRosterAtom: () => noRosterAtom,
      queueCapability: () => noServerQueueAtom,
      queuedMessages: () => () => emptyQueuedAtom,
    },
    silanDrafts: {
      atom: getDraftAtom,
      setText: (
        registry: AtomRegistry.AtomRegistry,
        envId: EnvironmentId,
        convId: SilanConversationId | null,
        text: string,
      ) => {
        const atom = getDraftAtom(envId, convId);
        registry.set(atom, { ...registry.get(atom), text });
      },
      update: (
        registry: AtomRegistry.AtomRegistry,
        envId: EnvironmentId,
        convId: SilanConversationId | null,
        updater: (prev: DraftRecord) => DraftRecord,
      ) => {
        const atom = getDraftAtom(envId, convId);
        registry.set(atom, updater(registry.get(atom)));
      },
      editAttachments: () => {},
      editMaterials: () => {},
      settlePending: (
        registry: AtomRegistry.AtomRegistry,
        envId: EnvironmentId,
        convId: SilanConversationId | null,
      ) => {
        const atom = getDraftAtom(envId, convId);
        registry.set(atom, { ...registry.get(atom), pending: null });
      },
      discardPending: () => {},
    },
  };
});

vi.mock("../../../state/use-atom-command", () => ({
  useAtomCommand:
    (command: { readonly _tag?: string }) => async (payload: { readonly input?: unknown }) => {
      if (command._tag === "appendUserMessage") {
        mocks.appendCalls.push(payload.input);
      }
      return { _tag: "Success" as const, value: {} };
    },
}));

vi.mock("../../../assets/assetUrls", () => ({
  useAssetUrls: () => [],
}));

const ENV_ID = EnvironmentId.make("env-composer-test");
const CONV_ID = SilanConversationId.make("conv-composer-test");
const SCOPE_KEY = composerOverrideScopeKey(ENV_ID, CONV_ID);

const sampleConversation: Conversation = {
  id: CONV_ID,
  environmentId: ENV_ID,
  ownerScope: SilanScopeId.make("scope-1"),
  createdByPrincipalId: SilanPrincipalId.make("owner-1"),
  lifecycle: "active",
  revision: SilanRevision.make(1),
  title: SilanConversationTitle.make("Test topic"),
  messageCount: NonNegativeInt.make(1),
  lastMessageAt: IsoDateTime.make("2026-11-24T12:00:00.000Z"),
  createdAt: IsoDateTime.make("2026-11-24T12:00:00.000Z"),
  updatedAt: IsoDateTime.make("2026-11-24T12:00:00.000Z"),
};

const sampleAuthor = {
  principalId: SilanPrincipalId.make("owner-1"),
  actor: "client" as const,
};

const sampleNote: SilanNotePage = {
  id: SilanWorkObjectId.make("note-1"),
  kind: "note",
  environmentId: ENV_ID,
  ownerScope: SilanScopeId.make("scope-1"),
  title: "Release Checklist",
  lifecycle: "active",
  readOnly: false,
  revision: SilanRevision.make(1),
  createdAt: IsoDateTime.make("2026-11-24T12:00:00.000Z"),
  updatedAt: IsoDateTime.make("2026-11-24T12:00:00.000Z"),
  createdBy: sampleAuthor,
  updatedBy: sampleAuthor,
  participants: [sampleAuthor],
};

function setup() {
  mocks.appendCalls = [];
  mocks.draftAtoms.clear();
  deleteComposerOverrideState(SCOPE_KEY);
}

it("clears the once-model pill and next send override after external retry resets the store", async () => {
  setup();
  await page.viewport(1280, 800);

  await using screen = await render(
    <RegistryProvider>
      <div className="pt-105">
        <SilanComposer
          environmentId={ENV_ID}
          conversationId={CONV_ID}
          draftSpaceId={null}
          conversation={sampleConversation}
          modelConfigured
          noteReference={null}
          notes={[]}
          memories={[]}
          onOpenNotes={vi.fn()}
          onNewTopic={vi.fn()}
          canSave
          onCreated={vi.fn(async () => {})}
          onConflict={vi.fn()}
          onDenied={vi.fn()}
          pinEnvironment={vi.fn(async () => {})}
        />
      </div>
    </RegistryProvider>,
  );

  const capsule = () => screen.container.querySelector<HTMLElement>("[data-silan-model-capsule]");
  expect(capsule()?.textContent).toContain("gpt-6.2-sol");

  await userEvent.click(screen.getByRole("button", { name: /Model gpt-6\.2-sol/ }));
  await userEvent.click(screen.getByRole("button", { name: "This turn" }));
  await userEvent.click(screen.getByRole("option", { name: "claude-sonnet-5-5" }));

  expect(capsule()?.textContent).toContain("claude-sonnet-5-5");
  expect(readComposerOverrideState(SCOPE_KEY).onceModel).toBe("anthropic/claude-sonnet-5-5");

  // Simulate SilanTimeline.recoverRun resetting the once-override after retry succeeds.
  updateComposerOverrideState(SCOPE_KEY, resetOnceComposerOverrides);

  await expect
    .element(screen.getByRole("button", { name: /Model gpt-6\.2-sol/ }))
    .toBeInTheDocument();

  const textarea = screen.getByLabelText("Message for Silan");
  await userEvent.type(textarea, "Next message");
  await userEvent.click(screen.getByRole("button", { name: "Send message" }));

  await vi.waitFor(() => {
    expect(mockAppendCount()).toBe(1);
  });
  const sent = mocks.appendCalls[0] as {
    readonly runRequest?: { readonly model?: string };
  };
  expect(sent.runRequest?.model).toBeUndefined();
});

function mockAppendCount() {
  return mocks.appendCalls.length;
}

it("ignores IME Enter (keyCode 229) when the @ mention popover is open", async () => {
  setup();
  await page.viewport(1280, 800);

  await using screen = await render(
    <RegistryProvider>
      <SilanComposer
        environmentId={ENV_ID}
        conversationId={CONV_ID}
        draftSpaceId={null}
        conversation={sampleConversation}
        modelConfigured
        noteReference={null}
        notes={[sampleNote]}
        memories={[]}
        onOpenNotes={vi.fn()}
        onNewTopic={vi.fn()}
        canSave
        onCreated={vi.fn(async () => {})}
        onConflict={vi.fn()}
        onDenied={vi.fn()}
        pinEnvironment={vi.fn(async () => {})}
      />
    </RegistryProvider>,
  );

  const textarea = screen.getByLabelText("Message for Silan");
  await userEvent.type(textarea, "@Rel");

  await expect.element(screen.getByText("Release Checklist")).toBeInTheDocument();

  const element = textarea.element() as HTMLTextAreaElement;
  const imeEvent = new KeyboardEvent("keydown", {
    key: "Enter",
    keyCode: 229,
    bubbles: true,
    cancelable: true,
  });
  element.dispatchEvent(imeEvent);

  expect(imeEvent.defaultPrevented).toBe(false);
  expect(element.value).toBe("@Rel");
});
