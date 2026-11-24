import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSilanCommonProviderCells,
  formatShortProviderVersion,
  listSilanReadyProviders,
} from "./silanOnboarding.logic";

function makeProvider(driver: string, overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-24T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("buildSilanCommonProviderCells", () => {
  it("builds the 6 common providers in order with Claude Code naming and managed Codex sign-in", () => {
    const providers: ReadonlyArray<ServerProvider> = [
      makeProvider("codex", {
        installed: false,
        version: null,
        status: "error",
        auth: { status: "unauthenticated" },
        setup: {
          canAuthenticate: true,
          canInstall: false,
        },
      }),
      makeProvider("claudeAgent", { version: "v2.1.4-linux" }),
      makeProvider("cursor", {
        status: "warning",
        auth: { status: "unauthenticated" },
        version: "0.49.1",
      }),
      makeProvider("opencode", {
        installed: false,
        version: null,
        status: "error",
        auth: { status: "unknown" },
      }),
      makeProvider("grok", {
        enabled: false,
        installed: false,
        version: null,
        status: "disabled",
        auth: { status: "unknown" },
      }),
    ];

    const settings = {
      providerInstances: {
        cursor: { driver: ProviderDriverKind.make("cursor"), enabled: true },
        opencode: { driver: ProviderDriverKind.make("opencode"), enabled: true },
      },
      projectSettingsOverrides: {},
    };

    const cells = buildSilanCommonProviderCells({
      providers,
      settings,
    });

    expect(cells.map((cell) => [cell.driver, cell.displayName, cell.status, cell.version])).toEqual(
      [
        ["codex", "Codex", "signIn", null],
        ["claudeAgent", "Claude Code", "ready", "2.1.4"],
        ["cursor", "Cursor", "signIn", "0.49.1"],
        ["opencode", "OpenCode", "notInstalled", null],
        ["antigravity", "Antigravity", "checking", null],
        ["grok", "Grok", "disabled", null],
      ],
    );

    expect(
      listSilanReadyProviders({
        providers,
        settings,
      }),
    ).toEqual([
      {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Claude Code",
      },
    ]);
  });

  it("extracts short semver prefixes cleanly", () => {
    expect(formatShortProviderVersion("v1.18.0-rc.2")).toBe("1.18.0");
    expect(formatShortProviderVersion("0.9")).toBe("0.9");
    expect(formatShortProviderVersion(null)).toBeNull();
  });
});
