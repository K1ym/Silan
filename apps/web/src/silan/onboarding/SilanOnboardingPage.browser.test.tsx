import { RegistryContext } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  providers: null as unknown,
  config: null as unknown,
  discoveries: null as unknown,
  canSaveModel: null as unknown,
  canTestModel: null as unknown,
  onboardingCompletedAt: null as string | null,
  refreshProviders: vi.fn(),
  updateSilanModel: vi.fn(),
  listSilanModels: vi.fn(),
  completeOnboarding: vi.fn(),
  persistClientSettingsUpdate: vi.fn(),
  onDone: vi.fn(),
  onExit: vi.fn(),
}));

vi.mock(import("../../onboarding/firstRun"), async (original) => ({
  ...(await original()),
  completeOnboarding: state.completeOnboarding,
}));

vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useClientSettings: ((selector: (value: { onboardingCompletedAt: string | null }) => unknown) =>
    selector({ onboardingCompletedAt: state.onboardingCompletedAt })) as never,
  persistClientSettingsUpdate: state.persistClientSettingsUpdate as never,
  usePersistEnvironmentProviderInstanceMutation: (() =>
    vi.fn().mockResolvedValue(AsyncResult.success(undefined))) as never,
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({
    environments: [{ environmentId: "primary", label: "workstation" }],
    isReady: true,
  })) as never,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: ((_id: unknown, scope: string) =>
    scope === AuthProvidersManageScope || scope === AuthSettingsWriteScope) as never,
  readEnvironmentScope: (() => true) as never,
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: null,
    error: null,
    isPending: false,
    isRefreshing: false,
    refetch: vi.fn(),
  })) as never,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => state.providers) as never,
      configValueAtom: (() => state.config) as never,
      providerDiscoveriesAtom: (() => state.discoveries) as never,
      providerInstallState: (() => "providerInstallState") as never,
      discoverProviders: "discoverProviders" as never,
      refreshProviders: "refreshProviders" as never,
      updateSilanModelSettings: Object.assign("updateSilanModel", {
        permissionAtom: () => state.canSaveModel,
      }) as never,
      listSilanModels: Object.assign("listSilanModels", {
        permissionAtom: () => state.canTestModel,
      }) as never,
    },
  };
});

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: ((_registry: unknown, command: unknown, payload: unknown) => {
    if (String(command).startsWith("listSilanModels")) {
      return state.listSilanModels(payload);
    }
    return Promise.resolve(AsyncResult.success(undefined));
  }) as never,
}));

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => {
    const key = String(command);
    if (key.startsWith("refreshProviders")) return state.refreshProviders;
    if (key.startsWith("updateSilanModel")) return state.updateSilanModel;
    return vi.fn().mockResolvedValue(AsyncResult.success(undefined));
  }) as never,
}));

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { SilanOnboardingPage } from "./SilanOnboardingPage";

const primaryId = EnvironmentId.make("primary");

const readyCodex: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "0.49.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-24T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

function setup() {
  state.onboardingCompletedAt = null;
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>([readyCodex]).pipe(Atom.keepAlive);
  state.discoveries = Atom.make([]).pipe(Atom.keepAlive);
  state.config = Atom.make({
    cwd: "/home/dev/project",
    environment: { environmentId: primaryId, platform: { os: "linux", arch: "x64" } },
    keybindings: [],
    silanModelSettings: true,
    silanRuns: { modelConfigured: false },
    settings: {
      silanModel: null,
      providerInstances: {},
      projectSettingsOverrides: {},
      dismissedProviderInstances: [],
    },
  }).pipe(Atom.keepAlive);
  state.canSaveModel = Atom.make(true).pipe(Atom.keepAlive);
  state.canTestModel = Atom.make(true).pipe(Atom.keepAlive);
  state.refreshProviders.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.updateSilanModel.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.listSilanModels.mockReset().mockResolvedValue(
    AsyncResult.success({
      models: [
        { id: "claude-sonnet-5-5", name: "claude-sonnet-5-5" },
        { id: "claude-haiku-5-5", name: "claude-haiku-5-5" },
      ],
    }),
  );
  state.completeOnboarding.mockReset().mockResolvedValue(undefined);
  state.persistClientSettingsUpdate.mockReset().mockResolvedValue(undefined);
  state.onDone.mockReset();
  state.onExit.mockReset();
}

async function mountOnboarding(
  initialStep: "cover" | "setup" = "cover",
  options?: { readonly returnTo?: string },
) {
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <SilanOnboardingPage
        environmentId={primaryId}
        initialStep={initialStep}
        returnTo={options?.returnTo}
        onDone={state.onDone}
        onExit={state.onExit}
      />
    </RegistryContext.Provider>,
    { router: "/welcome" },
  );
}

it("walks from cover to setup, connects & auto-saves default model, expands Layer 2 to import more, and finishes on Enter chat", async () => {
  setup();
  await using screen = await mountOnboarding("cover");

  await expect.element(screen.getByText("For now, that's your name")).toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Back to Settings" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Connect your other computers" }))
    .toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Get started" }));

  await expect
    .element(screen.getByRole("heading", { name: "Set up her model" }))
    .toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Browse first" })).toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Enter chat" })).toBeDisabled();
  await expect.element(screen.getByText("Enter a key to continue")).toBeInTheDocument();
  await expect.element(screen.getByLabelText("API key")).toHaveFocus();

  // Coding tools are collapsed by default on first-run setup.
  await expect.element(screen.getByText("Claude Code")).not.toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Anthropic" }));
  await userEvent.type(screen.getByLabelText("API key"), "sk-ant-secret-9999");
  await expect.element(screen.getByRole("button", { name: "Enter chat" })).toBeEnabled();

  await userEvent.click(screen.getByRole("button", { name: "Connect & fetch models" }));
  await vi.waitFor(() => expect(state.listSilanModels).toHaveBeenCalledOnce());
  // Connecting automatically picks the default model and auto-saves immediately.
  await vi.waitFor(() => expect(state.updateSilanModel).toHaveBeenCalledOnce());
  expect(state.updateSilanModel).toHaveBeenCalledWith({
    environmentId: primaryId,
    input: {
      model: {
        protocol: "chatCompletions",
        baseUrl: "https://api.anthropic.com/v1",
        model: "claude-sonnet-5-5",
        apiKey: "sk-ant-secret-9999",
      },
    },
  });
  await expect.element(screen.getByText(/Connected ·/)).toBeInTheDocument();

  // Expand Layer 2 to import an additional model.
  await userEvent.click(
    screen.getByRole("button", { name: "Edit connection or import more models" }),
  );
  await userEvent.click(screen.getByRole("checkbox", { name: "claude-haiku-5-5" }));
  await expect.element(screen.getByText("(2 imported)")).toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Test connection" }));
  await vi.waitFor(() => expect(state.listSilanModels).toHaveBeenCalledTimes(2));
  expect(state.listSilanModels).toHaveBeenLastCalledWith(
    expect.objectContaining({
      environmentId: primaryId,
      input: {
        protocol: "chatCompletions",
        baseUrl: "https://api.anthropic.com/v1",
        apiKey: "sk-ant-secret-9999",
        testModel: "claude-sonnet-5-5",
      },
    }),
  );

  await userEvent.click(screen.getByRole("button", { name: "Enter chat" }));
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.updateSilanModel).toHaveBeenLastCalledWith({
    environmentId: primaryId,
    input: {
      model: {
        protocol: "chatCompletions",
        baseUrl: "https://api.anthropic.com/v1",
        model: "claude-sonnet-5-5",
        models: ["claude-sonnet-5-5", "claude-haiku-5-5"],
        apiKey: "sk-ant-secret-9999",
      },
    },
  });
  expect(state.completeOnboarding).toHaveBeenCalledOnce();
});

it("redacts echoed secrets on failed model fetch, offers manual fallback, and preserves Browse first exit door", async () => {
  setup();
  state.listSilanModels.mockResolvedValueOnce(
    AsyncResult.fail(new Error("401 Invalid key sk-leak-token-42")),
  );
  await using screen = await mountOnboarding("setup");

  await userEvent.click(screen.getByRole("button", { name: "Anthropic" }));
  await userEvent.type(screen.getByLabelText("API key"), "sk-leak-token-42");
  await userEvent.click(screen.getByRole("button", { name: "Connect & fetch models" }));

  await expect.element(screen.getByText("401 Invalid key ••••")).toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Verify & use" })).toBeInTheDocument();
  expect(screen.container.textContent).not.toContain("sk-leak-token-42");

  // Expand Base URL, enter an invalid URL, verify primary CTA stays disabled, and verify "Browse first" exits cleanly.
  await userEvent.click(screen.getByRole("button", { name: "Change URL ▸" }));
  const urlInput = screen.getByLabelText("Base URL");
  await userEvent.clear(urlInput);
  await userEvent.type(urlInput, "not-a-valid-url");
  await expect.element(screen.getByRole("button", { name: "Enter chat" })).toBeDisabled();
  await expect.element(screen.getByText("Enter an HTTP or HTTPS base URL.")).toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Browse first" }));
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.updateSilanModel).not.toHaveBeenCalled();
  expect(state.completeOnboarding).toHaveBeenCalledOnce();
});

it("keeps fetched models and Layer 2 open when auto-save updates serverConfig.settings.silanModel", async () => {
  setup();
  const configAtom = state.config as Atom.Writable<Record<string, unknown>>;
  state.updateSilanModel.mockImplementation(
    async ({ input }: { input: { model: Record<string, unknown> | null } }) => {
      const current = appAtomRegistry.get(configAtom);
      const currentSettings = (current.settings ?? {}) as Record<string, unknown>;
      appAtomRegistry.set(configAtom, {
        ...current,
        silanRuns: { modelConfigured: input.model !== null },
        settings: {
          ...currentSettings,
          silanModel:
            input.model === null
              ? null
              : {
                  ...input.model,
                  apiKey: "••••",
                },
        },
      });
      return AsyncResult.success(undefined);
    },
  );

  await using screen = await mountOnboarding("setup");

  await userEvent.click(screen.getByRole("button", { name: "Anthropic" }));
  await userEvent.type(screen.getByLabelText("API key"), "sk-ant-secret-9999");
  await userEvent.click(screen.getByRole("button", { name: "Connect & fetch models" }));

  await vi.waitFor(() => expect(state.updateSilanModel).toHaveBeenCalledOnce());
  await expect.element(screen.getByText(/Connected ·/)).toBeInTheDocument();

  await userEvent.click(
    screen.getByRole("button", { name: "Edit connection or import more models" }),
  );
  await expect
    .element(screen.getByRole("checkbox", { name: "claude-haiku-5-5" }))
    .toBeInTheDocument();

  // Refreshing the list triggers another auto-save; Layer 2 must remain open with the fetched list intact.
  await userEvent.click(screen.getByRole("button", { name: "Refresh list" }));
  await vi.waitFor(() => expect(state.updateSilanModel).toHaveBeenCalledTimes(2));
  await expect
    .element(screen.getByRole("button", { name: "Hide connection & model list" }))
    .toBeInTheDocument();
  await expect
    .element(screen.getByRole("checkbox", { name: "claude-haiku-5-5" }))
    .toBeInTheDocument();

  await userEvent.click(screen.getByRole("checkbox", { name: "claude-haiku-5-5" }));
  await expect.element(screen.getByText("(2 imported)")).toBeInTheDocument();
});

it("shows Back to Settings on a configured cover reopened from Settings and returns there via click or Escape", async () => {
  setup();
  state.onboardingCompletedAt = "2026-11-24T00:00:00.000Z";
  await using screen = await mountOnboarding("cover", {
    returnTo: "/settings/about?machine=remote-1",
  });

  const backButton = screen.getByRole("button", { name: "Back to Settings" });
  await expect.element(backButton).toBeVisible();
  await userEvent.click(backButton);
  expect(state.onExit).toHaveBeenCalledWith("/settings/about?machine=remote-1");
  expect(state.onDone).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  expect(state.onExit).toHaveBeenCalledTimes(2);
  expect(state.onExit).toHaveBeenLastCalledWith("/settings/about?machine=remote-1");

  // Setup step also exposes Back to Settings and returns to Settings on Browse first.
  await userEvent.click(screen.getByRole("button", { name: "Get started" }));
  const setupBackButton = screen.getByRole("button", { name: "Back to Settings" });
  await expect.element(setupBackButton).toBeVisible();
  await userEvent.click(setupBackButton);
  expect(state.onExit).toHaveBeenCalledTimes(3);
  expect(state.onExit).toHaveBeenLastCalledWith("/settings/about?machine=remote-1");

  await userEvent.click(screen.getByRole("button", { name: "Browse first" }));
  await vi.waitFor(() => expect(state.onExit).toHaveBeenCalledTimes(4));
  expect(state.onExit).toHaveBeenLastCalledWith("/settings/about?machine=remote-1");
  expect(state.onDone).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Ollama" }));
  await userEvent.click(screen.getByRole("button", { name: "Enter chat" }));
  await vi.waitFor(() => expect(state.onExit).toHaveBeenCalledTimes(5));
  expect(state.onExit).toHaveBeenLastCalledWith("/settings/about?machine=remote-1");
  expect(state.onDone).not.toHaveBeenCalled();
});

it("does not preventDefault Escape on first-run onboarding when escape exit is unavailable", async () => {
  setup();
  await using _screen = await mountOnboarding("cover");

  const escapeEvent = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
  window.dispatchEvent(escapeEvent);
  expect(escapeEvent.defaultPrevented).toBe(false);
  expect(state.onExit).not.toHaveBeenCalled();
  expect(state.onDone).not.toHaveBeenCalled();
});
