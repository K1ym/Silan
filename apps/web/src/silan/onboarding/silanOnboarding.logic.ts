import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  defaultInstanceIdForDriver,
  isManagedDriverAllowed,
  type EnvironmentId,
  type ManagedPolicySummary,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";

import { welcomeAgentState } from "../../onboarding/welcomePage.logic";
import {
  canReuseSavedSilanApiKey,
  createInitialSilanModelDraft,
  resolveSilanModelDraft,
  type SilanModelDraft,
} from "./silanModelCard.logic";

const COMMON_DISPLAY_LABELS: Readonly<Record<string, string>> = {
  codex: "Codex",
  claudeAgent: "Claude Code",
  cursor: "Cursor",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  grok: "Grok",
};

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

export function syncSilanOnboardingDraftFromServer(input: {
  readonly draft: SilanModelDraft;
  readonly nextSavedModel: ServerSettings["silanModel"];
  readonly hasLocalEdits: boolean;
  readonly autoSavedModel: boolean;
}): SilanModelDraft {
  if (!input.hasLocalEdits) {
    return createInitialSilanModelDraft(input.nextSavedModel);
  }
  if (
    input.autoSavedModel &&
    canReuseSavedSilanApiKey(input.nextSavedModel, input.draft.baseUrl, input.draft.clearKey) &&
    (input.draft.keyDraft !== "" || input.draft.clearKey)
  ) {
    return {
      ...input.draft,
      keyDraft: "",
      clearKey: false,
    };
  }
  return input.draft;
}
