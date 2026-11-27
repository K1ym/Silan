import {
  AuthProvidersManageScope,
  isProviderDriverSupportedOnConfig,
  isProviderDriverSupportedOnPlatform,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerConfig,
  type ServerSettings,
  unsupportedProviderDriversForPlatform,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildProviderInstanceOverridePatch,
  buildResetDefaultProviderInstanceMutation,
  hasCustomProviderInstanceSettings,
  isDefaultProviderInstanceVisibleInList,
  resolveRemoteOperateAccess,
} from "./ProviderSettingsPanel.logic";

describe("buildProviderInstanceOverridePatch", () => {
  const projectId = ProjectId.make("project-a");
  const instanceId = ProviderInstanceId.make("codex_work");

  it("writes the same choice to every checkout of the project", () => {
    const siblingId = ProjectId.make("project-a-worktree");
    const settings: Pick<ServerSettings, "projectSettingsOverrides"> = {
      projectSettingsOverrides: {
        [siblingId]: { newWorktreesStartFromOrigin: true },
      },
    };

    expect(
      buildProviderInstanceOverridePatch(settings, [projectId, siblingId], instanceId, false),
    ).toEqual({
      [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      [siblingId]: {
        newWorktreesStartFromOrigin: true,
        providerInstances: { [instanceId]: { enabled: false } },
      },
    });
  });

  it("resets the only override by clearing the whole project entry", () => {
    const settings: Pick<ServerSettings, "projectSettingsOverrides"> = {
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
      },
    };

    expect(
      buildProviderInstanceOverridePatch(settings, [projectId], instanceId, undefined),
    ).toEqual({ [projectId]: null });
  });

  it("sends providerInstances: {} explicitly when clearing the last instance override leaves other keys", () => {
    const settings: Pick<ServerSettings, "projectSettingsOverrides"> = {
      projectSettingsOverrides: {
        [projectId]: {
          newWorktreesStartFromOrigin: true,
          providerInstances: { [instanceId]: { enabled: true } },
        },
      },
    };

    expect(
      buildProviderInstanceOverridePatch(settings, [projectId], instanceId, undefined),
    ).toEqual({
      [projectId]: { newWorktreesStartFromOrigin: true, providerInstances: {} },
    });
  });
});

describe("remote operate access", () => {
  it("does not treat the old orchestration grant as provider management", () => {
    expect(
      resolveRemoteOperateAccess({
        session: {
          authenticated: true,
          scopes: ["orchestration:operate"],
          auth: { serverUpdateScope: "environment:maintain" },
        },
        isPending: false,
        hasError: false,
      }),
    ).toBe("denied");
  });

  it("accepts the orchestration grant from a server that predates providers:manage", () => {
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: true, scopes: ["orchestration:operate"], auth: {} },
        isPending: false,
        hasError: false,
      }),
    ).toBe("granted");
  });
  it("derives access from the environment session's granted scopes", () => {
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: true, scopes: [AuthProvidersManageScope] },
        isPending: false,
        hasError: false,
      }),
    ).toBe("granted");
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: true, scopes: ["orchestration:read"] },
        isPending: false,
        hasError: false,
      }),
    ).toBe("denied");
    expect(
      resolveRemoteOperateAccess({
        session: { authenticated: false },
        isPending: false,
        hasError: false,
      }),
    ).toBe("denied");
  });
});

describe("default provider instance settings state", () => {
  const codexDriver = ProviderDriverKind.make("codex");
  const claudeDriver = ProviderDriverKind.make("claudeAgent");
  const opencodeDriver = ProviderDriverKind.make("opencode");
  const codexId = ProviderInstanceId.make("codex");
  const claudeId = ProviderInstanceId.make("claudeAgent");
  const opencodeId = ProviderInstanceId.make("opencode");

  it("does not mark a merely disabled provider instance as dirty", () => {
    expect(hasCustomProviderInstanceSettings(undefined)).toBe(false);
    expect(hasCustomProviderInstanceSettings({ driver: codexDriver, enabled: false })).toBe(false);
    expect(
      hasCustomProviderInstanceSettings({
        driver: opencodeDriver,
        enabled: false,
        config: { enabled: false, binaryPath: "", customModels: [] },
      }),
    ).toBe(false);
    expect(
      hasCustomProviderInstanceSettings({
        driver: codexDriver,
        enabled: false,
        config: { binaryPath: "/opt/codex/bin/codex" },
      }),
    ).toBe(true);
    expect(
      hasCustomProviderInstanceSettings({
        driver: claudeDriver,
        enabled: true,
        displayName: "Work Claude",
      }),
    ).toBe(true);
  });

  it("resets custom settings while keeping a disabled Codex or Claude disabled", () => {
    expect(
      buildResetDefaultProviderInstanceMutation(codexDriver, {
        driver: codexDriver,
        enabled: false,
        displayName: "Custom",
        config: { binaryPath: "/opt/codex" },
      }),
    ).toEqual({
      operation: "upsert",
      instanceId: codexId,
      instance: { driver: codexDriver, enabled: false },
    });

    expect(
      buildResetDefaultProviderInstanceMutation(claudeDriver, {
        driver: claudeDriver,
        enabled: true,
        config: { binaryPath: "/opt/claude" },
      }),
    ).toEqual({
      operation: "upsert",
      instanceId: claudeId,
      instance: { driver: claudeDriver, enabled: true },
    });
  });

  it("hides dismissed default slots including Codex and Claude until re-added", () => {
    expect(
      isDefaultProviderInstanceVisibleInList({
        driver: codexDriver,
        defaultInstanceId: codexId,
        hasDefaultInstance: true,
        explicitInstance: undefined,
        dismissedProviderInstances: [],
      }),
    ).toBe(true);
    expect(
      isDefaultProviderInstanceVisibleInList({
        driver: codexDriver,
        defaultInstanceId: codexId,
        hasDefaultInstance: true,
        explicitInstance: undefined,
        dismissedProviderInstances: [codexId],
      }),
    ).toBe(false);
    expect(
      isDefaultProviderInstanceVisibleInList({
        driver: opencodeDriver,
        defaultInstanceId: opencodeId,
        hasDefaultInstance: true,
        explicitInstance: undefined,
        dismissedProviderInstances: [],
      }),
    ).toBe(false);
    expect(
      isDefaultProviderInstanceVisibleInList({
        driver: opencodeDriver,
        defaultInstanceId: opencodeId,
        hasDefaultInstance: true,
        explicitInstance: { driver: opencodeDriver, enabled: false },
        dismissedProviderInstances: [],
      }),
    ).toBe(true);
  });

  it("filters drivers by target server host OS and arch rather than browser UA", () => {
    const fx = ProviderDriverKind.make("fx");
    const cursor = ProviderDriverKind.make("cursor");
    const codex = ProviderDriverKind.make("codex");

    expect(isProviderDriverSupportedOnPlatform(fx, { os: "windows", arch: "x64" })).toBe(false);
    expect(isProviderDriverSupportedOnPlatform(fx, { os: "darwin", arch: "arm64" })).toBe(true);
    expect(isProviderDriverSupportedOnPlatform(fx, { os: "linux", arch: "x64" })).toBe(true);
    expect(isProviderDriverSupportedOnPlatform(cursor, { os: "windows", arch: "arm64" })).toBe(
      false,
    );
    expect(isProviderDriverSupportedOnPlatform(cursor, { os: "windows", arch: "x64" })).toBe(true);
    expect(
      unsupportedProviderDriversForPlatform([codex, fx, cursor], { os: "windows", arch: "arm64" }),
    ).toEqual([fx, cursor]);

    // Remote Linux server config still supports fx regardless of client OS; Windows server hides fx.
    const linuxServer = {
      environment: { platform: { os: "linux", arch: "x64" } },
      unsupportedProviderDrivers: [],
    } as unknown as Pick<ServerConfig, "environment" | "unsupportedProviderDrivers">;
    const windowsServer = {
      environment: { platform: { os: "windows", arch: "x64" } },
      unsupportedProviderDrivers: [fx],
    } as unknown as Pick<ServerConfig, "environment" | "unsupportedProviderDrivers">;

    expect(isProviderDriverSupportedOnConfig(linuxServer, fx)).toBe(true);
    expect(isProviderDriverSupportedOnConfig(windowsServer, fx)).toBe(false);
    expect(isProviderDriverSupportedOnConfig(windowsServer, codex)).toBe(true);
  });
});
