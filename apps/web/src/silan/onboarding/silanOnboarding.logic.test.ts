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
  resolveSilanOnboardingPrimaryAction,
  resolveSilanOnboardingSetupState,
  resolveWelcomeReturnTarget,
  sanitizeWelcomeReturnTo,
  shouldEscapeExitSilanOnboarding,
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
      primaryAction: { enabled: false, disabledReason: "missingApiKey" },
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
      primaryAction: { enabled: true, disabledReason: null },
      spineModel: {
        ready: true,
        model: "google/gemini-2.5-pro",
        importedCount: 3,
      },
      connectedOtherComputers: 1,
      customComputerName: "MacBook Pro",
    });
  });

  it("gates the onboarding primary CTA until a required key or keyless local model is ready", () => {
    const initialDraft = createInitialSilanModelDraft(null);
    expect(resolveSilanOnboardingPrimaryAction({ draft: initialDraft, savedModel: null })).toEqual({
      enabled: false,
      disabledReason: "missingApiKey",
    });

    // Pasting an API key on the default OpenAI preset enables entry immediately.
    expect(
      resolveSilanOnboardingPrimaryAction({
        draft: { ...initialDraft, keyDraft: "sk-proj-live" },
        savedModel: null,
      }),
    ).toEqual({ enabled: true, disabledReason: null });

    // Local keyless presets (Ollama) enable entry without a key.
    const ollamaDraft = applySilanModelPreset(initialDraft, "ollama");
    expect(resolveSilanOnboardingPrimaryAction({ draft: ollamaDraft, savedModel: null })).toEqual({
      enabled: true,
      disabledReason: null,
    });

    // Clearing a saved cloud key disables entry with missingApiKey until re-entered.
    const saved = {
      protocol: "chatCompletions" as const,
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-6.2-sol",
      apiKey: "••••",
    };
    const savedDraft = createInitialSilanModelDraft(saved);
    expect(resolveSilanOnboardingPrimaryAction({ draft: savedDraft, savedModel: saved })).toEqual({
      enabled: true,
      disabledReason: null,
    });
    expect(
      resolveSilanOnboardingPrimaryAction({
        draft: { ...savedDraft, clearKey: true },
        savedModel: saved,
      }),
    ).toEqual({ enabled: false, disabledReason: "missingApiKey" });

    // Invalid URL or missing model on custom endpoints surface their own disabled reasons.
    expect(
      resolveSilanOnboardingPrimaryAction({
        draft: { ...initialDraft, baseUrl: "not-a-url", keyDraft: "sk-proj-live" },
        savedModel: null,
      }),
    ).toEqual({ enabled: false, disabledReason: "invalidBaseUrl" });
    expect(
      resolveSilanOnboardingPrimaryAction({
        draft: {
          ...applySilanModelPreset(initialDraft, "custom"),
          baseUrl: "https://llm.local/v1",
        },
        savedModel: null,
      }),
    ).toEqual({ enabled: false, disabledReason: "missingModel" });
  });

  it("resolves /welcome return target only for configured Settings reopenings", () => {
    expect(
      resolveWelcomeReturnTarget({ alreadyConfigured: false, returnTo: undefined, step: "cover" }),
    ).toEqual({
      showReturnToSettings: false,
      canEscapeExit: false,
      exitHref: "/",
      completeHref: "/",
    });

    expect(
      resolveWelcomeReturnTarget({
        alreadyConfigured: false,
        returnTo: "/settings/about",
        step: "setup",
      }),
    ).toEqual({
      showReturnToSettings: false,
      canEscapeExit: false,
      exitHref: "/",
      completeHref: "/",
    });

    for (const step of ["cover", "setup"] as const) {
      expect(
        resolveWelcomeReturnTarget({
          alreadyConfigured: true,
          returnTo: "/settings/about?machine=remote-1#welcome-page",
          step,
        }),
      ).toEqual({
        showReturnToSettings: true,
        canEscapeExit: true,
        exitHref: "/settings/about?machine=remote-1#welcome-page",
        completeHref: "/settings/about?machine=remote-1#welcome-page",
      });
    }

    expect(
      resolveWelcomeReturnTarget({ alreadyConfigured: true, returnTo: undefined, step: "setup" }),
    ).toEqual({
      showReturnToSettings: false,
      canEscapeExit: true,
      exitHref: "/",
      completeHref: "/",
    });

    for (const unsafe of [
      "https://evil.example/settings/about",
      "//evil.example/settings/about",
      "/welcome",
      "/notes",
      "/settings-fake",
      "javascript:alert(1)",
    ]) {
      expect(sanitizeWelcomeReturnTo(unsafe)).toBeNull();
      expect(resolveWelcomeReturnTarget({ alreadyConfigured: true, returnTo: unsafe })).toEqual({
        showReturnToSettings: false,
        canEscapeExit: true,
        exitHref: "/",
        completeHref: "/",
      });
    }
  });

  it("only handles Escape exit when configured and no dialog or overlay owns the key", () => {
    expect(
      shouldEscapeExitSilanOnboarding({
        key: "Escape",
        defaultPrevented: false,
        canEscapeExit: true,
        connectMachineOpen: false,
        targetInsideOverlay: false,
      }),
    ).toBe(true);

    expect(
      shouldEscapeExitSilanOnboarding({
        key: "Escape",
        defaultPrevented: false,
        canEscapeExit: false,
        connectMachineOpen: false,
        targetInsideOverlay: false,
      }),
    ).toBe(false);

    expect(
      shouldEscapeExitSilanOnboarding({
        key: "Escape",
        defaultPrevented: false,
        canEscapeExit: true,
        connectMachineOpen: true,
        targetInsideOverlay: false,
      }),
    ).toBe(false);

    expect(
      shouldEscapeExitSilanOnboarding({
        key: "Escape",
        defaultPrevented: false,
        canEscapeExit: true,
        connectMachineOpen: false,
        targetInsideOverlay: true,
      }),
    ).toBe(false);

    expect(
      shouldEscapeExitSilanOnboarding({
        key: "Escape",
        defaultPrevented: true,
        canEscapeExit: true,
        connectMachineOpen: false,
        targetInsideOverlay: false,
      }),
    ).toBe(false);

    expect(
      shouldEscapeExitSilanOnboarding({
        key: "Enter",
        defaultPrevented: false,
        canEscapeExit: true,
        connectMachineOpen: false,
        targetInsideOverlay: false,
      }),
    ).toBe(false);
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
