import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  defaultInstanceIdForDriver,
  isManagedDriverAllowed,
  ProviderDriverKind,
  type EnvironmentId,
  type ManagedPolicySummary,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";

import { isBrokenVersion, welcomeAgentState } from "../../onboarding/welcomePage.logic";
import { resolveSilanModelDraft, type SilanModelDraft } from "./silanModelCard.logic";

/**
 * The 6 primary coding providers shown in the Onboarding v5 2x3 matrix
 * (`uiux-direction.md` section 14).
 */
const SILAN_COMMON_PROVIDER_DRIVERS = [
  ProviderDriverKind.make("codex"),
  ProviderDriverKind.make("claudeAgent"),
  ProviderDriverKind.make("cursor"),
  ProviderDriverKind.make("opencode"),
  ProviderDriverKind.make("antigravity"),
  ProviderDriverKind.make("grok"),
] as const;

const COMMON_DISPLAY_LABELS: Readonly<Record<string, string>> = {
  codex: "Codex",
  claudeAgent: "Claude Code",
  cursor: "Cursor",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  grok: "Grok",
};

type SilanCommonProviderStatus =
  | "checking"
  | "ready"
  | "signIn"
  | "notInstalled"
  | "disabled"
  | "attention";

export interface SilanCommonProviderCell {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
  readonly version: string | null;
  readonly status: SilanCommonProviderStatus;
  readonly provider: ServerProvider | undefined;
}

interface SilanReadyProviderBadge {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
}

export function formatShortProviderVersion(rawVersion: string | null | undefined): string | null {
  if (!rawVersion) return null;
  const trimmed = rawVersion.trim().replace(/^v/i, "");
  if (!trimmed) return null;
  const match = /^\d+\.\d+(?:\.\d+)?/.exec(trimmed);
  return match ? match[0] : trimmed.slice(0, 12);
}

function classifySilanOnboardingProvider(
  provider: ServerProvider | undefined,
  settings:
    | Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">
    | null
    | undefined,
): SilanCommonProviderStatus {
  if (provider === undefined) return "checking";
  const state = welcomeAgentState(provider, settings);
  if (state === "checking") return "checking";
  if (state === "ready") return "ready";
  if (state === "disabled") return "disabled";
  if (state === "signIn") return "signIn";
  if (state === "install") {
    // Managed Codex offers browser ChatGPT sign-in even without a pre-installed CLI.
    if (provider.driver === "codex" && provider.setup?.canAuthenticate === true) {
      return "signIn";
    }
    return "notInstalled";
  }
  return isBrokenVersion(provider) ? "attention" : "attention";
}

export function buildSilanCommonProviderCells(input: {
  readonly providers: ReadonlyArray<ServerProvider> | null | undefined;
  readonly settings:
    | Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">
    | null
    | undefined;
  readonly policy?: ManagedPolicySummary | undefined;
}): ReadonlyArray<SilanCommonProviderCell> {
  const { providers, settings, policy } = input;
  return SILAN_COMMON_PROVIDER_DRIVERS.filter((driver) =>
    isManagedDriverAllowed(policy, driver),
  ).map((driver) => {
    const defaultId = defaultInstanceIdForDriver(driver);
    const provider =
      providers?.find((candidate) => candidate.instanceId === defaultId) ??
      providers?.find((candidate) => candidate.driver === driver);
    const customDisplayName =
      provider && provider.instanceId !== defaultId ? provider.displayName?.trim() : undefined;
    const displayName =
      customDisplayName ||
      COMMON_DISPLAY_LABELS[driver] ||
      provider?.displayName?.trim() ||
      (provider ? resolveProviderInstanceDisplayName(provider) : String(driver));
    const version =
      providers == null
        ? null
        : formatShortProviderVersion(provider?.installedVersion ?? provider?.version);
    const status =
      providers == null ? "checking" : classifySilanOnboardingProvider(provider, settings);
    return {
      driver,
      instanceId: provider?.instanceId ?? defaultId,
      displayName,
      version,
      status,
      provider,
    };
  });
}

export function listSilanReadyProviders(input: {
  readonly providers: ReadonlyArray<ServerProvider> | null | undefined;
  readonly settings:
    | Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">
    | null
    | undefined;
  readonly policy?: ManagedPolicySummary | undefined;
}): ReadonlyArray<SilanReadyProviderBadge> {
  const { providers, settings, policy } = input;
  if (!providers) return [];
  const badges: SilanReadyProviderBadge[] = [];
  for (const provider of providers) {
    if (provider.instanceId === "devReplay" || provider.driver === "devReplay") continue;
    if (!isManagedDriverAllowed(policy, provider.driver)) continue;
    if (welcomeAgentState(provider, settings) !== "ready") continue;
    const defaultId = defaultInstanceIdForDriver(provider.driver);
    const customDisplayName =
      provider.instanceId !== defaultId ? provider.displayName?.trim() : undefined;
    badges.push({
      instanceId: provider.instanceId,
      driver: provider.driver,
      displayName:
        customDisplayName ||
        COMMON_DISPLAY_LABELS[provider.driver] ||
        provider.displayName?.trim() ||
        resolveProviderInstanceDisplayName(provider),
    });
  }
  return badges;
}

const GENERIC_COMPUTER_LABELS = new Set([
  "primary",
  "local",
  "localhost",
  "127.0.0.1",
  "this machine",
  "this computer",
]);

interface SilanOnboardingComputerCandidate {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
}

interface SilanOnboardingSetupState {
  readonly isModelReady: boolean;
  readonly spineModel:
    | {
        readonly ready: true;
        readonly model: string;
        readonly importedCount: number;
      }
    | {
        readonly ready: false;
      };
  readonly connectedOtherComputers: number;
  readonly customComputerName: string | null;
}

export function resolveSilanOnboardingSetupState(input: {
  readonly environmentId: EnvironmentId;
  readonly draft: SilanModelDraft;
  readonly savedModel: ServerSettings["silanModel"];
  readonly computers: ReadonlyArray<SilanOnboardingComputerCandidate>;
}): SilanOnboardingSetupState {
  const resolution = resolveSilanModelDraft(input.draft, {
    savedModel: input.savedModel,
    allowEmptyExit: true,
  });

  const savedModelsList = input.savedModel?.models ?? [];
  const candidateImports = input.draft.models.length > 0 ? input.draft.models : savedModelsList;

  const spineModel: SilanOnboardingSetupState["spineModel"] =
    resolution.kind === "valid"
      ? (() => {
          const uniqueModels = new Set(
            candidateImports.map((entry) => entry.trim()).filter((entry) => entry.length > 0),
          );
          uniqueModels.add(resolution.value.model);
          return {
            ready: true,
            model: resolution.value.model,
            importedCount: uniqueModels.size,
          };
        })()
      : { ready: false };

  let connectedOtherComputers = 0;
  let currentLabel: string | null = null;
  for (const computer of input.computers) {
    if (computer.environmentId === input.environmentId) {
      currentLabel = computer.label.trim();
    } else if (computer.connected) {
      connectedOtherComputers += 1;
    }
  }

  const customComputerName =
    currentLabel && !GENERIC_COMPUTER_LABELS.has(currentLabel.toLowerCase()) ? currentLabel : null;

  return {
    isModelReady: resolution.kind === "valid",
    spineModel,
    connectedOtherComputers,
    customComputerName,
  };
}
