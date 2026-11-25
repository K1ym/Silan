import { orchestrationProtocolCompatibilityError } from "@t3tools/client-runtime/connection";
import type { RelayDiscoveredEnvironment } from "@t3tools/client-runtime/relay";
import { EnvironmentId } from "@t3tools/contracts";
import type { RelayClientEnvironmentRecord } from "@t3tools/contracts/relay";
import * as Option from "effect/Option";

const AUTO_CONNECT_DISMISSED_STORAGE_KEY = "silan:connect-auto-join-dismissed:v1";

interface DismissedStore {
  readonly byAccount: Record<string, ReadonlyArray<string>>;
}

function readDismissedStore(): DismissedStore {
  if (typeof window === "undefined") return { byAccount: {} };
  try {
    const raw = window.localStorage.getItem(AUTO_CONNECT_DISMISSED_STORAGE_KEY);
    if (!raw) return { byAccount: {} };
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "byAccount" in parsed &&
      typeof parsed.byAccount === "object" &&
      parsed.byAccount !== null
    ) {
      const byAccount: Record<string, ReadonlyArray<string>> = {};
      for (const [accountId, ids] of Object.entries(parsed.byAccount as Record<string, unknown>)) {
        if (Array.isArray(ids)) {
          byAccount[accountId] = ids.filter((id): id is string => typeof id === "string");
        }
      }
      return { byAccount };
    }
  } catch {
    // Ignore corrupt or unavailable localStorage; auto-connect stays non-fatal.
  }
  return { byAccount: {} };
}

function writeDismissedStore(store: DismissedStore): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(AUTO_CONNECT_DISMISSED_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore quota or privacy-mode storage errors.
  }
}

export function readDismissedAutoConnectIds(accountId: string): ReadonlySet<EnvironmentId> {
  const ids = readDismissedStore().byAccount[accountId] ?? [];
  return new Set(ids.map((id) => EnvironmentId.make(id)));
}

export function dismissAutoConnectEnvironment(
  accountId: string,
  environmentId: EnvironmentId,
): void {
  const store = readDismissedStore();
  const current = store.byAccount[accountId] ?? [];
  if (current.includes(environmentId)) return;
  writeDismissedStore({
    byAccount: {
      ...store.byAccount,
      [accountId]: [...current, environmentId],
    },
  });
}

export function clearDismissedAutoConnectEnvironment(
  accountId: string,
  environmentId: EnvironmentId,
): void {
  const store = readDismissedStore();
  const current = store.byAccount[accountId];
  if (!current || !current.includes(environmentId)) return;
  writeDismissedStore({
    byAccount: {
      ...store.byAccount,
      [accountId]: current.filter((id) => id !== environmentId),
    },
  });
}

export interface AutoConnectCandidateInput {
  readonly discovered: ReadonlyMap<string, RelayDiscoveredEnvironment>;
  readonly savedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly dismissedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly attemptedEnvironmentIds: ReadonlySet<EnvironmentId>;
}

/**
 * Selects newly discovered, protocol-compatible same-account relay environments
 * that should automatically join the local connection catalog.
 */
export function selectAutoConnectRelayEnvironments(
  input: AutoConnectCandidateInput,
): ReadonlyArray<RelayClientEnvironmentRecord> {
  const candidates: Array<RelayClientEnvironmentRecord> = [];
  for (const { environment, availability, status } of input.discovered.values()) {
    const id = environment.environmentId;
    if (id === input.primaryEnvironmentId) continue;
    if (input.savedEnvironmentIds.has(id)) continue;
    if (input.dismissedEnvironmentIds.has(id)) continue;
    if (input.attemptedEnvironmentIds.has(id)) continue;
    if (availability === "checking") continue;

    const descriptor = Option.getOrNull(status)?.descriptor;
    if (descriptor !== undefined && orchestrationProtocolCompatibilityError(descriptor) !== null) {
      continue;
    }

    candidates.push(environment);
  }
  return candidates;
}
