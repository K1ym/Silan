import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstallState,
  type ServerProvider,
  type SilanCodingProviderSetupCard,
  type SilanRunActivity,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildCodingProviderSetupRows,
  computeManagedInstallPercent,
  extractCodingProviderSetupCard,
  isManagedInstallActive,
} from "./CodingProviderSetupCard.logic";

const envId = EnvironmentId.make("primary");

function makeProvider(
  overrides: Omit<Partial<ServerProvider>, "driver"> & { driver: string },
): ServerProvider {
  const { driver: rawDriver, ...rest } = overrides;
  const driver = ProviderDriverKind.make(rawDriver);
  const instanceId = rest.instanceId ?? ProviderInstanceId.make(rawDriver);
  return {
    instanceId,
    driver,
    enabled: true,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unauthenticated" },
    checkedAt: "2026-11-26T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...rest,
  };
}

function makeCard(
  overrides: Partial<SilanCodingProviderSetupCard> = {},
): SilanCodingProviderSetupCard {
  return {
    reason: "needsCodingProvider",
    environmentId: envId,
    platformOs: "windows",
    requestedBotName: "审美设计师",
    settingsPath: "/settings/providers",
    options: [
      {
        instanceId: ProviderInstanceId.make("codex"),
        driver: "codex",
        displayName: "Codex",
        installed: false,
        authenticated: false,
        installMethod: "managed",
        settingsPath: "/settings/providers",
      },
      {
        instanceId: ProviderInstanceId.make("antigravity"),
        driver: "antigravity",
        displayName: "Antigravity",
        installed: false,
        authenticated: false,
        installMethod: "managed",
        settingsPath: "/settings/providers",
      },
      {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: "claudeAgent",
        displayName: "Claude Code",
        installed: false,
        authenticated: false,
        installMethod: "terminal",
        terminalCommand: "irm https://claude.ai/install.ps1 | iex",
        settingsPath: "/settings/providers",
      },
    ],
    ...overrides,
  };
}

describe("extractCodingProviderSetupCard", () => {
  it("extracts the latest providerSetup needsCodingProvider card from SilanRunActivity", () => {
    const firstCard = makeCard({ requestedBotName: "Old Bot" });
    const latestCard = makeCard({ requestedBotName: "审美设计师" });
    const activity: ReadonlyArray<SilanRunActivity> = [
      { kind: "providerSetup", reason: "needsCodingProvider", card: firstCard },
      { kind: "tool", tool: "readNote", target: "notes/ui.md" },
      { kind: "providerSetup", reason: "needsCodingProvider", card: latestCard },
    ];

    expect(extractCodingProviderSetupCard(activity)).toEqual(latestCard);
  });

  it("returns null when activity has no providerSetup card", () => {
    expect(extractCodingProviderSetupCard(undefined)).toBeNull();
    expect(
      extractCodingProviderSetupCard([{ kind: "tool", tool: "readNote", target: "notes/ui.md" }]),
    ).toBeNull();
  });
});

describe("managed install progress helpers", () => {
  it("clamps download progress percentage and reports active phases", () => {
    const downloading: ProviderInstallState = {
      driver: ProviderDriverKind.make("antigravity"),
      phase: "downloading",
      downloadedBytes: 64_000_000,
      totalBytes: 100_000_000,
      operationId: "op-1",
      version: "1.0.0",
      installedVersion: null,
      source: null,
      canRemove: false,
      message: null,
    };
    expect(isManagedInstallActive(downloading)).toBe(true);
    expect(computeManagedInstallPercent(downloading)).toBe(64);
    expect(computeManagedInstallPercent({ ...downloading, totalBytes: null })).toBeNull();
    expect(isManagedInstallActive({ ...downloading, phase: "extracting" })).toBe(true);
    expect(isManagedInstallActive({ ...downloading, phase: "idle" })).toBe(false);
  });
});

describe("buildCodingProviderSetupRows", () => {
  it("orders Codex, Antigravity, and Claude Code by default and respects card options including settingsOnly", () => {
    const defaultResult = buildCodingProviderSetupRows({
      providers: [
        makeProvider({
          driver: "codex",
          installed: false,
          setup: { canInstall: true, canAuthenticate: true },
        }),
        makeProvider({
          driver: "antigravity",
          installed: true,
          auth: { status: "unauthenticated" },
          status: "warning",
        }),
        makeProvider({ driver: "claudeAgent", enabled: false, installed: false }),
      ],
      settings: {
        providerInstances: {
          [ProviderInstanceId.make("antigravity")]: {
            driver: ProviderDriverKind.make("antigravity"),
            enabled: true,
          },
        },
        projectSettingsOverrides: {},
      },
    });

    expect(defaultResult.readyProviders).toEqual([]);
    expect(defaultResult.rows.map((row) => [row.driver, row.kind, row.status])).toEqual([
      ["codex", "managed", "notInstalled"],
      ["antigravity", "managed", "signIn"],
      ["claudeAgent", "terminal", "disabled"],
    ]);

    const cardResult = buildCodingProviderSetupRows({
      providers: [makeProvider({ driver: "cursor", installed: false })],
      settings: { providerInstances: {}, projectSettingsOverrides: {} },
      card: makeCard({
        options: [
          {
            instanceId: ProviderInstanceId.make("cursor"),
            driver: "cursor",
            displayName: "Cursor",
            installed: false,
            authenticated: false,
            installMethod: "settingsOnly",
            settingsPath: "/settings/providers",
          },
        ],
      }),
    });
    expect(cardResult.rows.map((row) => [row.driver, row.kind])).toEqual([
      ["cursor", "settingsOnly"],
    ]);
  });

  it("offers direct one-click install for unconfigured, uninstalled managed providers", () => {
    const result = buildCodingProviderSetupRows({
      providers: [
        makeProvider({
          driver: "antigravity",
          enabled: false,
          installed: false,
          status: "disabled",
          setup: { canInstall: true, canAuthenticate: true },
        }),
      ],
      settings: { providerInstances: {}, projectSettingsOverrides: {} },
    });

    expect(result.rows.find((row) => row.driver === "antigravity")?.status).toBe("notInstalled");
  });

  it("uses isBotExecutionProviderReady to exclude devReplay and unauthenticated auth-capable providers", () => {
    const result = buildCodingProviderSetupRows({
      providers: [
        makeProvider({
          driver: "devReplay",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
        }),
        makeProvider({
          driver: "antigravity",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "unknown" },
          setup: { canInstall: true, canAuthenticate: true },
        }),
        makeProvider({
          driver: "codex",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
        }),
      ],
      settings: {
        providerInstances: {
          [ProviderInstanceId.make("antigravity")]: {
            driver: ProviderDriverKind.make("antigravity"),
            enabled: true,
          },
        },
        projectSettingsOverrides: {},
      },
    });

    expect(result.readyProviders).toEqual([
      { instanceId: "codex", driver: "codex", displayName: "Codex" },
    ]);
    expect(result.rows.find((row) => row.driver === "codex")?.status).toBe("ready");
    expect(result.rows.find((row) => row.driver === "antigravity")?.status).toBe("signIn");
  });
});
