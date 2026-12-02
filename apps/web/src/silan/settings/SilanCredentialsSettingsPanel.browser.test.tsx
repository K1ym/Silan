import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts";
import type { SilanGetBotRosterResult } from "@t3tools/contracts/silan/bots";
import {
  SilanCredentialId,
  type SilanCredentialAuditEntry,
  type SilanCredentialSummary,
  type SilanListCredentialsResult,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanBotId,
  SilanPrincipalId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanConfigureMcpResult } from "@t3tools/contracts/silan/mcp";
import { AsyncResult, type Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const ENV_ID = EnvironmentId.make("local-machine");
const SCOPE_ID = SilanScopeId.make("personal:owner");
const PRINCIPAL_ID = SilanPrincipalId.make("owner");
const CRED_GH = SilanCredentialId.make("cred_gh_main");
const SPACE_DEV = SilanSpaceId.make("space_dev");
const BOT_RELEASE = SilanBotId.make("bot_release");

const state = vi.hoisted(() => ({
  config: null as unknown as Atom.Writable<{ readonly silanConversations?: boolean } | null>,
  credentials: null as unknown as Atom.Writable<
    AsyncResult.AsyncResult<SilanListCredentialsResult, Error>
  >,
  audit: null as unknown as Atom.Writable<
    AsyncResult.AsyncResult<{ readonly entries: ReadonlyArray<SilanCredentialAuditEntry> }, Error>
  >,
  mcpCatalog: null as unknown as Atom.Writable<
    AsyncResult.AsyncResult<SilanConfigureMcpResult, Error>
  >,
  botRoster: null as unknown as Atom.Writable<
    AsyncResult.AsyncResult<SilanGetBotRosterResult, Error>
  >,
  createCredential: vi.fn(),
  rotateCredential: vi.fn(),
  updateCredentialScope: vi.fn(),
  revokeCredential: vi.fn(),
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
        serverConfig: { silanConversations: true },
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

vi.mock(import("../spaces/silanSpacesQuery"), () => ({
  useSilanSpaces: (() => ({
    spaces: [
      {
        id: SPACE_DEV,
        title: "Silan Dev",
      },
    ],
    spacesById: new Map([[SPACE_DEV, { id: SPACE_DEV, title: "Silan Dev" }]]),
    isPending: false,
    error: null,
    refresh: vi.fn(),
  })) as never,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  state.config = Atom.make<{ readonly silanConversations?: boolean } | null>({
    silanConversations: true,
  }).pipe(Atom.keepAlive);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => state.config) as never,
    } as never,
  };
});

vi.mock(import("../../state/silan"), async () => {
  const { Atom, AsyncResult: AR } = await import("effect/reactivity");
  state.credentials = Atom.make<AsyncResult.AsyncResult<SilanListCredentialsResult, Error>>(
    AR.initial(),
  ).pipe(Atom.keepAlive);
  state.audit = Atom.make<
    AsyncResult.AsyncResult<{ readonly entries: ReadonlyArray<SilanCredentialAuditEntry> }, Error>
  >(AR.success({ entries: [] })).pipe(Atom.keepAlive);
  state.mcpCatalog = Atom.make<AsyncResult.AsyncResult<SilanConfigureMcpResult, Error>>(
    AR.success({ servers: [] }),
  ).pipe(Atom.keepAlive);
  state.botRoster = Atom.make<AsyncResult.AsyncResult<SilanGetBotRosterResult, Error>>(
    AR.initial(),
  ).pipe(Atom.keepAlive);
  const allowAtom = Atom.make(true).pipe(Atom.keepAlive);
  const makeCmd = (label: string) =>
    Object.assign(label, {
      label,
      permissionAtom: () => allowAtom,
    });
  return {
    silan: {
      credentialsAtom: () => state.credentials,
      credentialAuditAtom: () => state.audit,
      mcpSettingsAtom: () => state.mcpCatalog,
      botRosterAtom: () => state.botRoster,
      listCredentials: makeCmd("silan-list-credentials"),
      listCredentialAudit: makeCmd("silan-list-credential-audit"),
      createCredential: makeCmd("silan-create-credential"),
      rotateCredential: makeCmd("silan-rotate-credential"),
      updateCredentialScope: makeCmd("silan-update-credential-scope"),
      revokeCredential: makeCmd("silan-revoke-credential"),
    } as never,
  };
});

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { label?: string }) => {
    switch (command?.label) {
      case "silan-create-credential":
        return state.createCredential;
      case "silan-rotate-credential":
        return state.rotateCredential;
      case "silan-update-credential-scope":
        return state.updateCredentialScope;
      case "silan-revoke-credential":
        return state.revokeCredential;
      default:
        return vi.fn();
    }
  }) as never,
}));

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { SilanCredentialsSettingsPanel } from "./SilanCredentialsSettingsPanel";

function makeCredential(overrides: Partial<SilanCredentialSummary> = {}): SilanCredentialSummary {
  return {
    id: CRED_GH,
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    principalId: PRINCIPAL_ID,
    spaceId: null,
    name: "GitHub Personal Token",
    slug: "github-main",
    serviceKind: "github",
    envVarName: "GITHUB_TOKEN",
    storageKind: "local",
    externalProviderId: null,
    externalReference: null,
    previewHint: "ghp_••••9f2a",
    allowedTargets: ["silanMcp", "work", "bot"],
    usagePolicy: "askBeforeUse",
    lastUsedAt: null,
    rotatedAt: null,
    revokedAt: null,
    createdAt: IsoDateTime.make("2026-12-01T00:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-12-01T00:00:00.000Z"),
    ...overrides,
  };
}

function setup(credentials: ReadonlyArray<SilanCredentialSummary>) {
  state.createCredential.mockReset();
  state.rotateCredential.mockReset();
  state.updateCredentialScope.mockReset();
  state.revokeCredential.mockReset();
  appAtomRegistry.set(state.config, { silanConversations: true });
  appAtomRegistry.set(state.credentials, AsyncResult.success({ credentials }));
  appAtomRegistry.set(state.audit, AsyncResult.success({ entries: [] }));
  appAtomRegistry.set(
    state.mcpCatalog,
    AsyncResult.success({
      servers: [
        {
          id: "0123456789abcdef",
          name: "GitHub MCP",
          transport: "http",
          status: "ready",
          tools: [],
          credentialBindings: [
            { kind: "header", header: "Authorization", prefix: "Bearer ", credentialId: CRED_GH },
          ],
        },
      ],
    }),
  );
  appAtomRegistry.set(
    state.botRoster,
    AsyncResult.success({
      bots: [{ id: BOT_RELEASE, name: "Release Bot" }],
      categories: [],
      groups: [],
      projectGovernance: [],
      threadAssignments: [
        {
          threadId: ThreadId.make("thread-release"),
          botId: BOT_RELEASE,
          headline: "Pre-release check",
          credentialBindings: [{ credentialId: CRED_GH, envVar: "GITHUB_TOKEN" }],
        },
      ],
      pendingDecisions: [],
      sequence: 1,
    } as unknown as SilanGetBotRosterResult),
  );
}

describe("SilanCredentialsSettingsPanel", () => {
  it("keeps secret inputs write-only, clears them on dialog close and submit, and never echoes raw values", async () => {
    const rawSecret = "ghp_superSecretWriteOnlyToken9f2a";
    const createdCred = makeCredential({ previewHint: "ghp_••••9f2a" });
    setup([]);
    state.createCredential.mockImplementation(async () => {
      appAtomRegistry.set(state.credentials, AsyncResult.success({ credentials: [createdCred] }));
      return AsyncResult.success({ credential: createdCred });
    });

    await using _screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SilanCredentialsSettingsPanel />
      </RegistryContext.Provider>,
      { router: "/settings/secrets" },
    );

    // Open Create dialog, verify security attributes, fill secret, then close via Cancel.
    await userEvent.click(page.getByRole("button", { name: "Add credential" }));
    const secretInput = page.getByLabelText("Secret value");
    await expect.element(secretInput).toHaveAttribute("type", "password");
    await expect.element(secretInput).toHaveAttribute("autocomplete", "off");
    await expect.element(secretInput).toHaveAttribute("data-1p-ignore", "true");

    await secretInput.fill(rawSecret);
    await expect.element(secretInput).toHaveValue(rawSecret);

    await userEvent.click(page.getByRole("button", { name: "Cancel" }));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    // Reopen Create dialog: the secret field must be completely empty.
    await userEvent.click(page.getByRole("button", { name: "Add credential" }));
    const reopenedInput = page.getByLabelText("Secret value");
    await expect.element(reopenedInput).toHaveValue("");

    // Submit a secret: input clears immediately and page only displays server digest.
    await reopenedInput.fill(rawSecret);
    await userEvent.click(page.getByRole("button", { name: "Save credential" }));

    await vi.waitFor(() => expect(state.createCredential).toHaveBeenCalledTimes(1));
    expect(state.createCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: ENV_ID,
        input: expect.objectContaining({
          source: { kind: "local", value: rawSecret },
        }),
      }),
    );
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(page.getByText("ghp_••••9f2a").first()).toBeVisible();
    expect(document.body.textContent ?? "").not.toContain(rawSecret);
  });

  it("shows dynamic consequences and focuses Cancel first in the revoke confirmation dialog", async () => {
    const cred = makeCredential();
    setup([cred]);
    state.revokeCredential.mockResolvedValue(
      AsyncResult.success({
        credentialId: CRED_GH,
        revokedAt: IsoDateTime.make("2026-12-02T01:00:00.000Z"),
        purged: false,
      }),
    );

    await using _screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SilanCredentialsSettingsPanel />
      </RegistryContext.Provider>,
      { router: "/settings/secrets" },
    );

    // Select the credential row to open the detail panel, then click Revoke.
    await userEvent.click(page.getByText("GitHub Personal Token"));
    await userEvent.click(page.getByRole("button", { name: "Revoke", exact: true }));

    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();

    // Dynamic consequences list both the bound MCP server and the Bot.
    await expect.element(dialog.getByText(/GitHub MCP/)).toBeVisible();
    await expect.element(dialog.getByText(/Release Bot/)).toBeVisible();

    // Safe focus flow: Cancel button receives initial focus, not Confirm revoke.
    const cancelBtn = dialog.getByRole("button", { name: "Cancel" });
    await expect.element(cancelBtn).toHaveFocus();

    // Explicit click on Confirm revoke submits revokeCredential(purge: false).
    await userEvent.click(dialog.getByRole("button", { name: "Confirm revoke" }));
    await vi.waitFor(() =>
      expect(state.revokeCredential).toHaveBeenCalledWith({
        environmentId: ENV_ID,
        input: { credentialId: CRED_GH, purge: false },
      }),
    );
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });
});
