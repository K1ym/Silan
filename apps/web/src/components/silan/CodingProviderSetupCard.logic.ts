import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  defaultInstanceIdForDriver,
  isBotExecutionProviderReady,
  isManagedDriverAllowed,
  ProviderDriverKind,
  resolveProjectProviderInstanceEnabled,
  type EnvironmentId,
  type ManagedPolicySummary,
  type ProviderInstallState,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
  type SilanCodingProviderInstallMethod,
  type SilanCodingProviderSetupCard,
  type SilanRunActivity,
} from "@t3tools/contracts";

import { welcomeAgentState } from "../../onboarding/welcomePage.logic";

export interface CodingProviderSetupReadyItem {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
}

export type CodingProviderSetupRowStatus =
  | "checking"
  | "ready"
  | "signIn"
  | "disabled"
  | "notInstalled";

export interface CodingProviderSetupRow {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
  readonly kind: SilanCodingProviderInstallMethod;
  readonly status: CodingProviderSetupRowStatus;
  readonly provider: ServerProvider | undefined;
  readonly terminalCommand?: string | null | undefined;
  readonly settingsSearch?:
    | {
        readonly environmentId?: EnvironmentId | undefined;
        readonly instanceId?: ProviderInstanceId | undefined;
      }
    | undefined;
}

const DEFAULT_SETUP_CARD_DRIVERS: ReadonlyArray<{
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
  readonly kind: SilanCodingProviderInstallMethod;
}> = [
  { driver: ProviderDriverKind.make("codex"), displayName: "Codex", kind: "managed" },
  { driver: ProviderDriverKind.make("antigravity"), displayName: "Antigravity", kind: "managed" },
  { driver: ProviderDriverKind.make("claudeAgent"), displayName: "Claude Code", kind: "terminal" },
];

export function extractCodingProviderSetupCard(
  activity: ReadonlyArray<SilanRunActivity> | null | undefined,
): SilanCodingProviderSetupCard | null {
  if (!activity || activity.length === 0) return null;

  // Walk newest-first so the latest attempt wins if the turn retried.
  for (let index = activity.length - 1; index >= 0; index -= 1) {
    const entry = activity[index];
    if (entry?.kind === "providerSetup" && entry.reason === "needsCodingProvider") {
      return entry.card;
    }
  }

  return null;
}

export function isManagedInstallActive(
  installation: ProviderInstallState | null | undefined,
): boolean {
  return (
    installation?.phase === "downloading" ||
    installation?.phase === "extracting" ||
    installation?.phase === "verifying"
  );
}

export function computeManagedInstallPercent(
  installation: ProviderInstallState | null | undefined,
): number | null {
  if (!installation || installation.phase !== "downloading") return null;
  if (installation.totalBytes === null || installation.totalBytes <= 0) return null;
  const pct = Math.round((installation.downloadedBytes / installation.totalBytes) * 100);
  return Math.max(0, Math.min(100, pct));
}

function resolveRowStatus(input: {
  readonly providers: ReadonlyArray<ServerProvider> | null | undefined;
  readonly provider: ServerProvider | undefined;
  readonly kind: SilanCodingProviderInstallMethod;
  readonly settings:
    | Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">
    | null
    | undefined;
  readonly fallbackInstalled?: boolean | undefined;
  readonly fallbackAuthenticated?: boolean | undefined;
}): CodingProviderSetupRowStatus {
  const { providers, provider, kind, settings, fallbackInstalled, fallbackAuthenticated } = input;
  if (providers == null) {
    if (fallbackInstalled) return fallbackAuthenticated ? "ready" : "signIn";
    return "checking";
  }
  if (provider === undefined) {
    if (fallbackInstalled) return fallbackAuthenticated ? "ready" : "signIn";
    return "notInstalled";
  }
  if (
    isBotExecutionProviderReady(provider) &&
    (!settings || resolveProjectProviderInstanceEnabled(settings, null, provider.instanceId))
  ) {
    return "ready";
  }

  const state = welcomeAgentState(provider, settings);
  if (state === "checking") return "checking";
  if (state === "disabled") {
    // Managed providers like Antigravity start disabled when unconfigured; offer one-click
    // install directly (which enables + installs in one click) rather than a two-step Turn on.
    return kind === "managed" && !provider.installed && provider.setup?.canInstall !== false
      ? "notInstalled"
      : "disabled";
  }
  if (state === "signIn") return "signIn";
  if (
    provider.installed &&
    provider.setup?.canAuthenticate &&
    provider.auth.status !== "authenticated"
  ) {
    return "signIn";
  }
  return "notInstalled";
}

export function buildCodingProviderSetupRows(input: {
  readonly providers: ReadonlyArray<ServerProvider> | null | undefined;
  readonly settings:
    | Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">
    | null
    | undefined;
  readonly policy?: ManagedPolicySummary | undefined;
  readonly card?: SilanCodingProviderSetupCard | null | undefined;
}): {
  readonly rows: ReadonlyArray<CodingProviderSetupRow>;
  readonly readyProviders: ReadonlyArray<CodingProviderSetupReadyItem>;
} {
  const { providers, settings, policy, card } = input;

  const readyProviders: CodingProviderSetupReadyItem[] = [];
  for (const provider of providers ?? []) {
    if (!isManagedDriverAllowed(policy, provider.driver)) continue;
    if (settings && !resolveProjectProviderInstanceEnabled(settings, null, provider.instanceId)) {
      continue;
    }
    if (!isBotExecutionProviderReady(provider)) continue;
    readyProviders.push({
      instanceId: provider.instanceId,
      driver: provider.driver,
      displayName: resolveProviderInstanceDisplayName(provider),
    });
  }

  if (card && card.options.length > 0) {
    const rows: CodingProviderSetupRow[] = [];
    for (const option of card.options) {
      const driver = ProviderDriverKind.make(option.driver);
      if (!isManagedDriverAllowed(policy, driver)) continue;
      const provider =
        providers?.find((candidate) => candidate.instanceId === option.instanceId) ??
        providers?.find((candidate) => candidate.driver === driver);
      const status = resolveRowStatus({
        providers,
        provider,
        kind: option.installMethod,
        settings,
        fallbackInstalled: option.installed,
        fallbackAuthenticated: option.authenticated,
      });
      rows.push({
        driver,
        instanceId: provider?.instanceId ?? option.instanceId,
        displayName: option.displayName,
        kind: option.installMethod,
        status,
        provider,
        ...(option.terminalCommand !== undefined
          ? { terminalCommand: option.terminalCommand }
          : {}),
        ...(option.settingsSearch !== undefined ? { settingsSearch: option.settingsSearch } : {}),
      });
    }
    return { rows, readyProviders };
  }

  const rows: CodingProviderSetupRow[] = DEFAULT_SETUP_CARD_DRIVERS.filter((spec) =>
    isManagedDriverAllowed(policy, spec.driver),
  ).map((spec) => {
    const defaultId = defaultInstanceIdForDriver(spec.driver);
    const provider =
      providers?.find((candidate) => candidate.instanceId === defaultId) ??
      providers?.find((candidate) => candidate.driver === spec.driver);
    const customLabel =
      provider && provider.instanceId !== defaultId ? provider.displayName?.trim() : undefined;
    const displayName =
      customLabel ||
      spec.displayName ||
      provider?.displayName?.trim() ||
      (provider ? resolveProviderInstanceDisplayName(provider) : String(spec.driver));

    return {
      driver: spec.driver,
      instanceId: provider?.instanceId ?? defaultId,
      displayName,
      kind: spec.kind,
      status: resolveRowStatus({
        providers,
        provider,
        kind: spec.kind,
        settings,
      }),
      provider,
    };
  });

  return { rows, readyProviders };
}
