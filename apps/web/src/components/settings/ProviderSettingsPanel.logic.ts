import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import {
  AuthProvidersManageScope,
  defaultInstanceIdForDriver,
  type EnvironmentId,
  isProviderInstanceDismissed,
  isUnconfiguredDefaultInstanceEnabled,
  type ProjectId,
  type ProjectSettingsOverrides,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ProviderInstanceMutation,
  resolveProviderInstanceEnabled,
  sessionGrantsScope,
  type ServerSettings,
  type SessionGrantInput,
} from "@t3tools/contracts";

export interface ProviderEnvironmentOptionLike {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export function isProviderSettingsEnvironmentAvailable(input: {
  readonly connectionPhase: EnvironmentConnectionPhase;
  readonly hasServerConfig: boolean;
}): boolean {
  return input.connectionPhase === "connected" && input.hasServerConfig;
}

export function buildProviderEnvironmentOptions<T extends ProviderEnvironmentOptionLike>(
  environments: ReadonlyArray<T>,
  primaryEnvironmentId: EnvironmentId | null,
  environmentIds?: readonly EnvironmentId[],
): ReadonlyArray<T> {
  const allowed = environmentIds ? new Set(environmentIds) : null;
  return environments
    .filter((environment) => !allowed || allowed.has(environment.environmentId))
    .toSorted((left, right) => {
      const leftIsPrimary = left.environmentId === primaryEnvironmentId;
      const rightIsPrimary = right.environmentId === primaryEnvironmentId;
      if (leftIsPrimary !== rightIsPrimary) {
        return leftIsPrimary ? -1 : 1;
      }
      return (
        left.label.localeCompare(right.label) ||
        String(left.environmentId).localeCompare(String(right.environmentId))
      );
    });
}

export function resolveSelectedProviderEnvironmentId(
  environments: ReadonlyArray<ProviderEnvironmentOptionLike>,
  selectedEnvironmentId: EnvironmentId | null,
  primaryEnvironmentId: EnvironmentId | null,
): EnvironmentId | null {
  if (
    selectedEnvironmentId !== null &&
    environments.some((environment) => environment.environmentId === selectedEnvironmentId)
  ) {
    return selectedEnvironmentId;
  }
  if (
    primaryEnvironmentId !== null &&
    environments.some((environment) => environment.environmentId === primaryEnvironmentId)
  ) {
    return primaryEnvironmentId;
  }
  return environments[0]?.environmentId ?? null;
}

export type ProviderEnvironmentAccess =
  | { readonly kind: "editable" }
  | { readonly kind: "loading"; readonly reason: "config" | "permissions" }
  | { readonly kind: "read-only" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "error" };

export type ProviderOperateAccess = "granted" | "denied" | "pending";

export function resolveRemoteOperateAccess(input: {
  readonly session: SessionGrantInput | null;
  readonly isPending: boolean;
  readonly hasError: boolean;
}): ProviderOperateAccess {
  if (input.hasError) return "denied";
  if (input.session === null) return input.isPending ? "pending" : "denied";
  return sessionGrantsScope(input.session, AuthProvidersManageScope) ? "granted" : "denied";
}

/** Send providerInstances even when empty; omission preserves the stored map for older clients. */

export function buildProviderInstanceOverridePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectIds: readonly ProjectId[],
  instanceId: ProviderInstanceId,
  value: boolean | undefined,
): Record<ProjectId, ProjectSettingsOverrides | null> {
  const patch: Record<ProjectId, ProjectSettingsOverrides | null> = {};
  for (const projectId of projectIds) {
    const current = settings.projectSettingsOverrides[projectId];
    const instances = { ...current?.providerInstances };
    const instance = { ...instances[instanceId] };
    if (value === undefined) delete instance.enabled;
    else instance.enabled = value;
    if (Object.keys(instance).length > 0) instances[instanceId] = instance;
    else delete instances[instanceId];

    const { providerInstances: _omit, ...rest } = current ?? {};
    const nextEntry: ProjectSettingsOverrides = { ...rest, providerInstances: instances };
    patch[projectId] =
      Object.keys(rest).length === 0 && Object.keys(instances).length === 0 ? null : nextEntry;
  }
  return patch;
}

export function classifyProviderEnvironmentAccess(input: {
  readonly connectionPhase: EnvironmentConnectionPhase;
  readonly hasServerConfig: boolean;
  readonly operateAccess: ProviderOperateAccess;
}): ProviderEnvironmentAccess {
  if (input.connectionPhase === "error") {
    return { kind: "error" };
  }
  if (input.connectionPhase !== "connected") {
    return { kind: "unavailable" };
  }
  if (!input.hasServerConfig) {
    return { kind: "loading", reason: "config" };
  }
  if (input.operateAccess === "pending") {
    return { kind: "loading", reason: "permissions" };
  }
  if (input.operateAccess === "denied") {
    return { kind: "read-only" };
  }
  return { kind: "editable" };
}

function isEmptyProviderConfigValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") {
    return Object.values(value).every(isEmptyProviderConfigValue);
  }
  return false;
}

/** True only when an instance overrides fields beyond its enabled switch. */
export function hasCustomProviderInstanceSettings(
  instance: ProviderInstanceConfig | undefined,
): boolean {
  if (instance === undefined) return false;
  if (instance.displayName !== undefined && instance.displayName.trim().length > 0) return true;
  if (instance.accentColor !== undefined && instance.accentColor.trim().length > 0) return true;
  if (instance.environment !== undefined && instance.environment.length > 0) return true;
  if (
    instance.config !== undefined &&
    instance.config !== null &&
    typeof instance.config === "object" &&
    !Array.isArray(instance.config)
  ) {
    for (const [key, value] of Object.entries(instance.config as Record<string, unknown>)) {
      if (key === "enabled") continue;
      if (!isEmptyProviderConfigValue(value)) return true;
    }
  }
  return false;
}

/** Clears custom fields on a default slot without deleting it or re-enabling a disabled provider. */
export function buildResetDefaultProviderInstanceMutation(
  driverKind: ProviderDriverKind,
  currentInstance: ProviderInstanceConfig | undefined,
): ProviderInstanceMutation {
  const instanceId = defaultInstanceIdForDriver(driverKind);
  const currentEnabled = resolveProviderInstanceEnabled(currentInstance ?? { driver: driverKind });
  return {
    operation: "upsert",
    instanceId,
    instance: {
      driver: driverKind,
      enabled: currentEnabled,
    },
  };
}

export function isDefaultProviderInstanceVisibleInList(input: {
  readonly driver: ProviderDriverKind;
  readonly defaultInstanceId: ProviderInstanceId;
  readonly hasDefaultInstance: boolean;
  readonly explicitInstance: ProviderInstanceConfig | undefined;
  readonly dismissedProviderInstances?: ReadonlyArray<ProviderInstanceId> | undefined;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
}): boolean {
  if (input.explicitInstance !== undefined) {
    return true;
  }
  if (!input.hasDefaultInstance) {
    return false;
  }
  if (
    isProviderInstanceDismissed(
      { dismissedProviderInstances: input.dismissedProviderInstances },
      input.defaultInstanceId,
    )
  ) {
    return false;
  }
  return (
    isUnconfiguredDefaultInstanceEnabled(input.defaultInstanceId) ||
    input.defaultInstanceId === input.targetInstanceId
  );
}
