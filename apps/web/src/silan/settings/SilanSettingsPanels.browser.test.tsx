import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  type ServerProvider,
  type UnifiedSettings,
} from "@t3tools/contracts";
import type { SilanConfigureMcpResult } from "@t3tools/contracts/silan/mcp";
import * as Cause from "effect/Cause";
import { AsyncResult, type Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const ENV_ID = EnvironmentId.make("local-machine");

const state = vi.hoisted(() => ({
  settings: null as unknown as UnifiedSettings,
  providers: null as unknown as Atom.Writable<ReadonlyArray<ServerProvider>>,
  config: null as unknown as Atom.Writable<{
    readonly silanMcpSettings?: boolean;
    readonly telemetryConfigured?: boolean;
    readonly settings?: { readonly telemetryEnabled: boolean };
  } | null>,
  mcpCatalog: null as unknown as Atom.Writable<
    AsyncResult.AsyncResult<SilanConfigureMcpResult, Error>
  >,
  updateSettings: vi.fn(),
  updateServerSettings: vi.fn(),
  configureMcp: vi.fn(),
}));

vi.mock(import("../../components/settings/SettingsScopeContext"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useSettingsScope: (() => ({
      environment: {
        environmentId: ENV_ID,
        label: "Local Linux",
        connection: { phase: "connected", error: null, traceId: null },
        serverConfig: { silanMcpSettings: true },
      },
      scope: { kind: "environment", label: "Local Linux", environmentIds: [ENV_ID] },
      connectedEnvironments: [],
      environments: [],
      groups: [],
      targets: [],
      search: {},
      singleEnvironment: true,
      selectScope: vi.fn(),
    })) as never,
    useOptionalSettingsScope: (() => null) as never,
  };
});

vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => state.settings) as never,
  useUpdateEnvironmentSettings: (() => state.updateSettings) as never,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => true) as never,
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => ENV_ID) as never,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>([]).pipe(Atom.keepAlive);
  state.config = Atom.make<{
    readonly silanMcpSettings?: boolean;
    readonly telemetryConfigured?: boolean;
    readonly settings?: { readonly telemetryEnabled: boolean };
  } | null>({
    silanMcpSettings: true,
    telemetryConfigured: false,
    settings: { telemetryEnabled: true },
  }).pipe(Atom.keepAlive);
  return {
    ...actual,
    primaryServerConfigAtom: state.config as never,
    providersIgnoringCheckedAtAtom: (() => state.providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => state.config) as never,
      updateSettings: Object.assign("serverUpdateSettings", {
        label: "update-server-settings",
      }),
    } as never,
  };
});

vi.mock(import("../../state/silan"), async () => {
  const { Atom, AsyncResult: AR } = await import("effect/reactivity");
  state.mcpCatalog = Atom.make<AsyncResult.AsyncResult<SilanConfigureMcpResult, Error>>(
    AR.initial(),
  ).pipe(Atom.keepAlive);
  const allowAtom = Atom.make(true).pipe(Atom.keepAlive);
  return {
    silan: {
      mcpSettingsAtom: () => state.mcpCatalog,
      configureMcp: Object.assign("silanConfigureMcp", {
        label: "configure-mcp",
        permissionAtom: () => allowAtom,
      }),
    } as never,
  };
});

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { label?: string }) => {
    if (command?.label === "configure-mcp") return state.configureMcp;
    if (command?.label === "update-server-settings") return state.updateServerSettings;
    return vi.fn();
  }) as never,
}));

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { AboutSettingsPanel } from "../../components/settings/SettingsPanels";
import { SilanDelegationSettingsPanel } from "./SilanDelegationSettingsPanel";
import { SilanMcpSettingsPanel } from "./SilanMcpSettingsPanel";

function setup() {
  state.settings = DEFAULT_UNIFIED_SETTINGS;
  state.updateSettings.mockReset();
  state.updateServerSettings.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.configureMcp.mockReset().mockResolvedValue(AsyncResult.success({ servers: [] }));
  appAtomRegistry.set(state.config, {
    silanMcpSettings: true,
    telemetryConfigured: false,
    settings: { telemetryEnabled: true },
  });
  appAtomRegistry.set(
    state.mcpCatalog,
    AsyncResult.success({
      servers: [
        {
          id: "0123456789abcdef",
          name: "GitHub",
          transport: "http",
          status: "ready",
          tools: [
            { name: "search_issues", enabled: true, category: "read", requiresWrite: false },
            {
              name: "create_pull_request",
              enabled: true,
              category: "write",
              requiresWrite: true,
            },
          ],
        },
        {
          id: "fedcba9876543210",
          name: "Local Docs",
          transport: "stdio",
          status: "unavailable",
          tools: [],
        },
      ],
    }),
  );
}

describe("Unified Settings v2 Silan panels", () => {
  it("updates delegation approval, ask-before switches, and ScrubField task limits", async () => {
    setup();
    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SilanDelegationSettingsPanel />
      </RegistryContext.Provider>,
      { router: "/settings/delegation" },
    );

    await screen.getByRole("radio", { name: "Ask me every time" }).click();
    expect(state.updateSettings).toHaveBeenCalledWith({
      silanDelegation: { approval: "user" },
    });

    await screen.getByRole("switch", { name: "Send externally" }).click();
    expect(state.updateSettings).toHaveBeenCalledWith({
      silanDelegation: { askBefore: [{ kind: "action", action: "send" }] },
    });

    const retriesSpin = screen.getByRole("spinbutton", { name: "Max retries per task" });
    retriesSpin.element().focus();
    await userEvent.keyboard("{ArrowUp}");
    expect(state.updateSettings).toHaveBeenCalledWith({
      silanDelegation: { maxAttempts: 4 },
    });
  });

  it("expands MCP server permissions and updates 3-state tool access or restarts disconnected servers", async () => {
    setup();
    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SilanMcpSettingsPanel />
      </RegistryContext.Provider>,
      { router: "/settings/mcp" },
    );

    await expect.element(page.getByText("Available")).toBeVisible();
    await expect.element(page.getByText("Disconnected")).toBeVisible();

    await screen.getByRole("button", { name: "Permissions" }).click();
    const toolGroup = screen.getByRole("radiogroup", { name: "Access for search_issues" });
    await toolGroup.getByRole("radio", { name: "Read & write" }).click();

    expect(state.configureMcp).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: {
        action: "setTool",
        serverId: "0123456789abcdef",
        tool: "search_issues",
        enabled: true,
        category: "write",
      },
    });
  });

  it("requires confirmation before removing an MCP server and shows failures inside the dialog", async () => {
    setup();
    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SilanMcpSettingsPanel />
      </RegistryContext.Provider>,
      { router: "/settings/mcp" },
    );

    const removeButtons = screen.getByRole("button", { name: "Remove" });
    await removeButtons.first().click();

    // Clicking Remove must open the confirm dialog instead of firing the RPC immediately.
    expect(state.configureMcp).not.toHaveBeenCalled();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText('Remove "GitHub"?')).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Cancel" })).toBeVisible();

    // Canceling closes the dialog without mutating.
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(state.configureMcp).not.toHaveBeenCalled();

    // A failed removal keeps the dialog open and reports the error inside it.
    state.configureMcp.mockResolvedValueOnce(
      AsyncResult.failure(Cause.fail(new Error("remove failed"))),
    );
    await removeButtons.first().click();
    await expect.element(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Remove server" }).click();
    await expect.element(dialog.getByRole("alert")).toBeVisible();
    expect(state.configureMcp).toHaveBeenCalledTimes(1);

    // Retrying succeeds and closes the dialog.
    state.configureMcp.mockResolvedValueOnce(AsyncResult.success({ servers: [] }));
    await dialog.getByRole("button", { name: "Remove server" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(state.configureMcp).toHaveBeenLastCalledWith({
      environmentId: ENV_ID,
      input: {
        action: "remove",
        serverId: "0123456789abcdef",
      },
    });
  });

  it("disables telemetry switch when unconfigured and writes telemetryEnabled when configured", async () => {
    setup();
    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <AboutSettingsPanel />
      </RegistryContext.Provider>,
      { router: "/settings/about" },
    );

    const telemetrySwitch = screen.getByRole("switch", { name: "Anonymous usage telemetry" });
    await expect.element(telemetrySwitch).toBeDisabled();
    await expect.element(telemetrySwitch).not.toBeChecked();
    await expect
      .element(
        page.getByText("No telemetry endpoint is configured in this build, so nothing is sent."),
      )
      .toBeVisible();

    appAtomRegistry.set(state.config, {
      silanMcpSettings: true,
      telemetryConfigured: true,
      settings: { telemetryEnabled: true },
    });

    await expect.element(telemetrySwitch).toBeEnabled();
    await expect.element(telemetrySwitch).toBeChecked();
    await expect
      .element(
        page.getByText(
          "Send anonymous usage stats and error reports to help fix bugs and improve Silan. Never includes chat contents or keys.",
        ),
      )
      .toBeVisible();

    await telemetrySwitch.click();
    expect(state.updateServerSettings).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: { patch: { telemetryEnabled: false } },
    });
  });
});
