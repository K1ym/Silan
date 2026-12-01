import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { applySilanModelPreset, createInitialSilanModelDraft } from "./silanModelCard.logic";
import {
  formatShortProviderVersion,
  listSilanReadyProviders,
  resolveSilanOnboardingSetupState,
  syncSilanOnboardingDraftFromServer,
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

describe("silanOnboarding.logic", () => {
  it("lists ready non-devReplay providers with Claude Code naming", () => {
    const providers: ReadonlyArray<ServerProvider> = [
      makeProvider("devReplay"),
      makeProvider("claudeAgent", { version: "v2.1.4-linux" }),
      makeProvider("cursor", {
        status: "warning",
        auth: { status: "unauthenticated" },
        version: "0.49.1",
      }),
    ];

    expect(
      listSilanReadyProviders({
        providers,
        settings: { providerInstances: {}, projectSettingsOverrides: {} },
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

  it("derives v6 dual-path footer readiness, spine model counts, and computer summary", () => {
    const primaryId = EnvironmentId.make("primary");
    const remoteId = EnvironmentId.make("remote-studio");
    const initialDraft = createInitialSilanModelDraft(null);

    const unconfigured = resolveSilanOnboardingSetupState({
      environmentId: primaryId,
      draft: initialDraft,
      savedModel: null,
      computers: [{ environmentId: primaryId, label: "primary", connected: true }],
    });
    expect(unconfigured).toEqual({
      isModelReady: false,
      spineModel: { ready: false },
      connectedOtherComputers: 0,
      customComputerName: null,
    });

    const configuredDraft = {
      ...applySilanModelPreset(initialDraft, "openrouter"),
      model: "google/gemini-2.5-pro",
      models: ["google/gemini-2.5-pro", "anthropic/claude-sonnet-4.5", "openai/gpt-4o"],
      keyDraft: "sk-or-v1-test",
    };
    const configured = resolveSilanOnboardingSetupState({
      environmentId: primaryId,
      draft: configuredDraft,
      savedModel: null,
      computers: [
        { environmentId: primaryId, label: "MacBook Pro", connected: true },
        { environmentId: remoteId, label: "Mac Studio", connected: true },
      ],
    });
    expect(configured).toEqual({
      isModelReady: true,
      spineModel: {
        ready: true,
        model: "google/gemini-2.5-pro",
        importedCount: 3,
      },
      connectedOtherComputers: 1,
      customComputerName: "MacBook Pro",
    });
  });

  it("syncs server model defaults only when untouched and preserves local edits after auto-save", () => {
    const saved = {
      protocol: "chatCompletions" as const,
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-sonnet-5-5",
      models: ["claude-sonnet-5-5"],
      apiKey: "••••",
    };

    const untouched = createInitialSilanModelDraft(null);
    const hydrated = syncSilanOnboardingDraftFromServer({
      draft: untouched,
      nextSavedModel: saved,
      hasLocalEdits: false,
      autoSavedModel: false,
    });
    expect(hydrated.preset).toBe("anthropic");
    expect(hydrated.model).toBe("claude-sonnet-5-5");
    expect(hydrated.models).toEqual(["claude-sonnet-5-5"]);

    const edited = {
      ...applySilanModelPreset(untouched, "anthropic"),
      model: "claude-sonnet-5-5",
      models: ["claude-sonnet-5-5", "claude-haiku-5-5"],
      keyDraft: "sk-ant-live",
    };
    expect(
      syncSilanOnboardingDraftFromServer({
        draft: edited,
        nextSavedModel: saved,
        hasLocalEdits: true,
        autoSavedModel: false,
      }),
    ).toBe(edited);

    expect(
      syncSilanOnboardingDraftFromServer({
        draft: edited,
        nextSavedModel: saved,
        hasLocalEdits: true,
        autoSavedModel: true,
      }),
    ).toEqual({
      ...edited,
      keyDraft: "",
      clearKey: false,
    });
  });
});
