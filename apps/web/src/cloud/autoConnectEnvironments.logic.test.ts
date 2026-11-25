import type { RelayDiscoveredEnvironment } from "@t3tools/client-runtime/relay";
import { EnvironmentId, ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts";
import type {
  RelayClientEnvironmentRecord,
  RelayEnvironmentStatusResponse,
} from "@t3tools/contracts/relay";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { selectAutoConnectRelayEnvironments } from "./autoConnectEnvironments.logic";

function discoveredEntry(
  id: string,
  options?: {
    readonly availability?: RelayDiscoveredEnvironment["availability"];
    readonly protocolVersion?: number;
  },
): RelayDiscoveredEnvironment {
  const environmentId = EnvironmentId.make(id);
  const environment: RelayClientEnvironmentRecord = {
    environmentId,
    label: id,
    machineId: `machine-${id}`,
    endpoint: {
      providerKind: "cloudflare_tunnel",
      httpBaseUrl: `https://${id}.silan.io`,
      wsBaseUrl: `wss://${id}.silan.io`,
    },
    linkedAt: "2026-11-25T00:00:00.000Z",
    updatedAt: "2026-11-25T00:00:00.000Z",
    lastConnectedAt: null,
  };
  const status: Option.Option<RelayEnvironmentStatusResponse> =
    options?.protocolVersion === undefined
      ? Option.none()
      : Option.some({
          environmentId,
          status: "online",
          endpoint: environment.endpoint,
          descriptor: {
            environmentId,
            label: id,
            platform: { os: "linux", arch: "arm64" },
            serverVersion: "1.0.0",
            orchestrationProtocolVersion: options.protocolVersion,
            capabilities: { repositoryIdentity: true },
          },
          traceId: "trace-1",
        });
  return {
    environment,
    availability: options?.availability ?? "online",
    status,
    error: Option.none(),
  };
}

describe("selectAutoConnectRelayEnvironments", () => {
  it("auto-adds compatible same-account devices on sign-in and subsequent updates while skipping incompatible, checking, saved, and dismissed ones", () => {
    const primaryId = EnvironmentId.make("env-primary");
    const savedId = EnvironmentId.make("env-saved");
    const dismissedId = EnvironmentId.make("env-dismissed");
    const checkingId = EnvironmentId.make("env-checking");
    const incompatibleId = EnvironmentId.make("env-old");
    const compatibleId = EnvironmentId.make("env-macbook");
    const laterJoinedId = EnvironmentId.make("env-workstation");

    const initialDiscovered = new Map<string, RelayDiscoveredEnvironment>([
      [primaryId, discoveredEntry(primaryId, { protocolVersion: ORCHESTRATION_PROTOCOL_VERSION })],
      [savedId, discoveredEntry(savedId, { protocolVersion: ORCHESTRATION_PROTOCOL_VERSION })],
      [
        dismissedId,
        discoveredEntry(dismissedId, { protocolVersion: ORCHESTRATION_PROTOCOL_VERSION }),
      ],
      [checkingId, discoveredEntry(checkingId, { availability: "checking" })],
      [incompatibleId, discoveredEntry(incompatibleId, { protocolVersion: 1 })],
      [
        compatibleId,
        discoveredEntry(compatibleId, { protocolVersion: ORCHESTRATION_PROTOCOL_VERSION }),
      ],
    ]);

    const firstPass = selectAutoConnectRelayEnvironments({
      discovered: initialDiscovered,
      savedEnvironmentIds: new Set([savedId]),
      primaryEnvironmentId: primaryId,
      dismissedEnvironmentIds: new Set([dismissedId]),
      attemptedEnvironmentIds: new Set(),
    });
    expect(firstPass.map((env) => env.environmentId)).toEqual([compatibleId]);

    const nextDiscovered = new Map(initialDiscovered);
    nextDiscovered.set(
      laterJoinedId,
      discoveredEntry(laterJoinedId, { protocolVersion: ORCHESTRATION_PROTOCOL_VERSION }),
    );
    const secondPass = selectAutoConnectRelayEnvironments({
      discovered: nextDiscovered,
      savedEnvironmentIds: new Set([savedId, compatibleId]),
      primaryEnvironmentId: primaryId,
      dismissedEnvironmentIds: new Set([dismissedId]),
      attemptedEnvironmentIds: new Set([compatibleId]),
    });
    expect(secondPass.map((env) => env.environmentId)).toEqual([laterJoinedId]);
  });
});
