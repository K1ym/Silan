import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { msg } from "gt-react";
import * as Option from "effect/Option";
import * as Pull from "effect/Pull";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { HttpClient } from "effect/http";
import {
  EnvironmentCloudEndpointUnavailableError,
  type EnvironmentCloudLinkStateResult,
  type EnvironmentConnectReachability,
  EnvironmentHttpBadRequestError,
  EnvironmentHttpConflictError,
  EnvironmentHttpForbiddenError,
  EnvironmentHttpInternalServerError,
  EnvironmentHttpUnauthorizedError,
  EnvironmentId,
  RelayClientInstallFailedError,
  type RelayClientInstallProgressEvent,
  WS_METHODS,
} from "@t3tools/contracts";
import {
  type RelayEnvironmentLinkResponse,
  type RelayManagedEndpointProviderKind,
} from "@t3tools/contracts/relay";
import { EnvironmentRegistry, EnvironmentSupervisor } from "@t3tools/client-runtime/connection";
import { request, runStream } from "@t3tools/client-runtime/rpc";
import { ManagedRelay, relayRequestFailureDetail } from "@t3tools/client-runtime/relay";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";

import { m } from "../i18n/messages";
import { resolveCloudPublicConfig } from "./publicConfig";
import {
  beginRelayClientInstall,
  cancelRelayClientInstall,
  completeRelayClientInstall,
  failRelayClientInstall,
  reportRelayClientInstallProgress,
} from "./relayClientInstallDialog";

function relayUrl(): string | null {
  return resolveCloudPublicConfig().relayUrl;
}

export class CloudEnvironmentLinkError extends Schema.TaggedError<CloudEnvironmentLinkError>()(
  "CloudEnvironmentLinkError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
    traceId: Schema.optional(Schema.String),
  },
) {}

export const isCloudEnvironmentLinkError = Schema.is(CloudEnvironmentLinkError);

const relayClientRpcError = (message: string) => (cause: unknown) =>
  new CloudEnvironmentLinkError({
    message,
    cause,
  });

const isRelayClientInstallFailedError = Schema.is(RelayClientInstallFailedError);

const RELAY_CLIENT_STATUS_TIMEOUT = "20 seconds";
const RELAY_CLIENT_INSTALL_IDLE_TIMEOUT = "60 seconds";
const RELAY_CLIENT_INSTALL_TOTAL_TIMEOUT = "4 minutes";
const TUNNEL_READY_WAIT_MS = 25_000;
const TUNNEL_READY_RETRY_DELAY = "2 seconds";

function findRelayClientInstallFailedError(cause: unknown): RelayClientInstallFailedError | null {
  if (isRelayClientInstallFailedError(cause)) {
    return cause;
  }
  if (typeof cause !== "object" || cause === null) {
    return null;
  }
  return "cause" in cause ? findRelayClientInstallFailedError(cause.cause) : null;
}

function isTimeoutErrorInChain(cause: unknown): boolean {
  if (Cause.isTimeoutError(cause)) {
    return true;
  }
  if (typeof cause !== "object" || cause === null) {
    return false;
  }
  return "cause" in cause ? isTimeoutErrorInChain(cause.cause) : false;
}

function relayClientInstallFailureMessage(cause: unknown): string {
  const installError = findRelayClientInstallFailedError(cause);
  if (installError !== null) {
    switch (installError.reason) {
      case "download_failed":
        return m(
          msg(
            "Could not download the secure connection component. Check your network or proxy settings and try again.",
          ),
        );
      case "invalid_checksum":
        return m(
          msg(
            "The downloaded secure connection component failed integrity verification. Please try again.",
          ),
        );
      case "validation_failed":
        return m(
          msg(
            "The secure connection component could not start or timed out. Check whether antivirus or system security software blocked it, then try again.",
          ),
        );
      case "write_failed":
        return m(
          msg(
            "Could not save the secure connection component on this computer. Check folder permissions or if another program locked it, then try again.",
          ),
        );
      case "install_locked":
        return m(
          msg(
            "Another secure connection setup is already in progress. Wait a moment and try again.",
          ),
        );
      case "override_missing":
        return m(
          msg("The configured secure connection component path is missing or incompatible."),
        );
      case "managed_by_policy":
      case "unsupported_platform":
        return installError.message;
    }
  }
  if (isTimeoutErrorInChain(cause)) {
    return m(
      msg(
        "Timed out while preparing the secure connection component. Check your network or proxy settings and try again.",
      ),
    );
  }
  return m(
    msg(
      "Network interrupted while preparing the secure connection component. Check your network or proxy settings and try again.",
    ),
  );
}

const ensureRelayClientAvailable = Effect.fn("linkEnvironment.ensureRelayClientAvailable")(
  function* (
    environmentId: EnvironmentId,
    onDialogOpened: () => void,
  ): Effect.fn.Return<void, CloudEnvironmentLinkError, EnvironmentRegistry.EnvironmentRegistry> {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const status = yield* registry
      .run(environmentId, request(WS_METHODS.cloudGetRelayClientStatus, {}))
      .pipe(
        Effect.timeout(RELAY_CLIENT_STATUS_TIMEOUT),
        Effect.mapError(
          (cause) =>
            new CloudEnvironmentLinkError({
              message: isTimeoutErrorInChain(cause)
                ? m(msg("Timed out while checking secure connection component availability."))
                : m(msg("Could not check secure connection component availability.")),
              cause,
            }),
        ),
      );
    if (status.status === "available") return;
    if (status.status === "unsupported") {
      return yield* new CloudEnvironmentLinkError({
        message: m(
          msg(
            "Silan cannot install the secure connection component automatically on {platform}-{arch}.",
            {
              platform: status.platform,
              arch: status.arch,
            },
          ),
        ),
      });
    }

    yield* Effect.try({
      try: () => {
        beginRelayClientInstall(status.version);
        onDialogOpened();
      },
      catch: relayClientRpcError(m(msg("Could not start secure connection setup."))),
    });

    const installEffect = Effect.scoped(
      Effect.gen(function* () {
        const pull = yield* Stream.toPull(
          registry.runStream(environmentId, runStream(WS_METHODS.cloudInstallRelayClient, {})),
        );
        let lastEvent: RelayClientInstallProgressEvent | undefined;
        while (true) {
          const chunk = yield* pull.pipe(
            Effect.timeout(RELAY_CLIENT_INSTALL_IDLE_TIMEOUT),
            Pull.catchDone(() => Effect.undefined),
          );
          if (chunk === undefined) break;
          for (const event of chunk) {
            reportRelayClientInstallProgress(event);
            lastEvent = event;
          }
        }
        return Option.fromUndefinedOr(lastEvent);
      }),
    ).pipe(
      Effect.timeout(RELAY_CLIENT_INSTALL_TOTAL_TIMEOUT),
      Effect.mapError(
        (cause) =>
          new CloudEnvironmentLinkError({
            message: relayClientInstallFailureMessage(cause),
            cause,
          }),
      ),
    );

    const installed = yield* installEffect;
    if (Option.isNone(installed) || installed.value.type !== "complete") {
      const message = m(msg("Secure connection setup did not complete."));
      return yield* new CloudEnvironmentLinkError({ message });
    }
    const installedStatus = installed.value.status;
    if (installedStatus.status !== "available") {
      const message =
        installedStatus.status === "unsupported"
          ? m(
              msg(
                "Silan cannot install the secure connection component automatically on {platform}-{arch}.",
                {
                  platform: installedStatus.platform,
                  arch: installedStatus.arch,
                },
              ),
            )
          : m(msg("The secure connection component is still unavailable after setup."));
      return yield* new CloudEnvironmentLinkError({ message });
    }
  },
);

const EnvironmentCloudApiErrorSchema = Schema.Union([
  EnvironmentHttpBadRequestError,
  EnvironmentHttpUnauthorizedError,
  EnvironmentHttpForbiddenError,
  EnvironmentHttpConflictError,
  EnvironmentHttpInternalServerError,
  EnvironmentCloudEndpointUnavailableError,
]);
type EnvironmentCloudApiError = typeof EnvironmentCloudApiErrorSchema.Type;
const isEnvironmentCloudApiError = Schema.is(EnvironmentCloudApiErrorSchema);

function decodedRelayClientError(message: string) {
  return (cause: ManagedRelay.ManagedRelayClientError) => {
    const failed = cause._tag === "ManagedRelayRequestFailedError" ? cause : undefined;
    const traceId = "traceId" in cause ? cause.traceId : undefined;
    const detail = (failed && relayRequestFailureDetail(failed)) ?? cause.message;
    return new CloudEnvironmentLinkError({
      message: detail ? m(msg("{message}: {detail}", { message, detail })) : message,
      cause,
      ...(traceId ? { traceId } : {}),
    });
  };
}

function findEnvironmentCloudApiError(cause: unknown): EnvironmentCloudApiError | null {
  if (isEnvironmentCloudApiError(cause)) {
    return cause;
  }
  if (typeof cause !== "object" || cause === null) {
    return null;
  }
  return "cause" in cause ? findEnvironmentCloudApiError(cause.cause) : null;
}

function localizedEnvironmentCloudApiErrorMessage(error: EnvironmentCloudApiError): string | null {
  if (error._tag === "EnvironmentCloudEndpointUnavailableError") {
    const reason =
      error.reason ??
      (error.message === "Managed endpoint runtime could not be started."
        ? "runtime-not-started"
        : error.message === "Timed out while recovering the managed endpoint tunnel."
          ? "recovery-timed-out"
          : error.message === "Managed endpoint origin could not be confirmed."
            ? "origin-unconfirmed"
            : undefined);
    switch (reason) {
      case "origin-unconfirmed":
        return m(
          msg(
            "Could not establish a secure connection right now. Check your network and try again.",
          ),
        );
      case "recovery-timed-out":
        return m(
          msg(
            "The secure connection is still being rebuilt in the background. Try again in a minute or two.",
          ),
        );
      case "runtime-not-started":
        return m(
          msg(
            "Could not start the secure connection component on this computer. Check whether security software blocked it, then try again.",
          ),
        );
    }
  }
  if (
    error._tag === "EnvironmentHttpBadRequestError" &&
    (error.message === "This computer is not signed in to Silan Connect." ||
      error.message === "Link this environment to Silan Connect first.")
  ) {
    return m(msg("This computer is not signed in to Silan Connect. Sign in and try again."));
  }
  if (
    error._tag === "EnvironmentHttpConflictError" &&
    error.message === "The managed tunnel configuration changed during registration."
  ) {
    return m(msg("The secure connection configuration changed while setting up. Try again."));
  }
  return null;
}

/** `msg()` sentences: the failure alone, and the same failure followed by the server's `{detail}`. */
interface EnvironmentFailureCopy {
  readonly message: string;
  readonly withDetail: string;
}

const environmentApiError = (copy: EnvironmentFailureCopy) => (cause: unknown) => {
  const environmentError = findEnvironmentCloudApiError(cause);
  if (environmentError) {
    const localized = localizedEnvironmentCloudApiErrorMessage(environmentError);
    return new CloudEnvironmentLinkError({
      message: localized ?? m(copy.withDetail, { detail: environmentError.message }),
      cause,
    });
  }
  return new CloudEnvironmentLinkError({
    message: m(copy.message),
    cause,
  });
};

function endpointOrigin(httpBaseUrl: string) {
  const url = new URL(httpBaseUrl);
  return {
    localHttpHost: "127.0.0.1",
    localHttpPort: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
  };
}

const MANAGED_ENDPOINT_PROVIDER_KIND =
  "cloudflare_tunnel" satisfies RelayManagedEndpointProviderKind;

function ensureLinkedEnvironmentMatches(input: {
  readonly expectedEnvironmentId: string;
  readonly expectedProviderKind: RelayManagedEndpointProviderKind;
  readonly link: RelayEnvironmentLinkResponse;
}): Effect.Effect<void, CloudEnvironmentLinkError> {
  if (input.link.environmentId !== input.expectedEnvironmentId) {
    return new CloudEnvironmentLinkError({
      message: m(msg("Relay returned credentials for a different environment.")),
    });
  }
  if (input.link.endpoint.providerKind !== input.expectedProviderKind) {
    return new CloudEnvironmentLinkError({
      message: m(msg("Relay returned credentials for a different endpoint provider.")),
    });
  }
  return Effect.void;
}

export interface CloudLinkTarget {
  readonly environmentId: EnvironmentId;
}

export type CloudLinkState = EnvironmentCloudLinkStateResult;

// Linking can install the relay client and start a managed tunnel before it answers.
const CLOUD_LINK_REQUEST_TIMEOUT_MS = 60_000;

type ConnectedEnvironmentHttpRequest<A, E, R> = Parameters<
  typeof executeConnectedEnvironmentHttpRequest<"connect", A, E, R>
>[0];

/** Runs on the target environment with this client's own credentials for it. */
const connectRequest = <A, E, R>(
  target: CloudLinkTarget,
  input: Omit<ConnectedEnvironmentHttpRequest<A, E, R>, "group" | "timeoutMs">,
  failure: EnvironmentFailureCopy,
) =>
  Effect.flatMap(EnvironmentRegistry.EnvironmentRegistry, (registry) =>
    registry.run(
      target.environmentId,
      executeConnectedEnvironmentHttpRequest({
        ...input,
        group: "connect",
        timeoutMs: CLOUD_LINK_REQUEST_TIMEOUT_MS,
      }),
    ),
  ).pipe(Effect.mapError(environmentApiError(failure)));

const preparedEndpoint = (target: CloudLinkTarget) =>
  Effect.flatMap(EnvironmentRegistry.EnvironmentRegistry, (registry) =>
    registry.run(
      target.environmentId,
      Effect.flatMap(EnvironmentSupervisor.EnvironmentSupervisor, (supervisor) =>
        SubscriptionRef.get(supervisor.prepared),
      ),
    ),
  ).pipe(
    Effect.mapError(
      environmentApiError({
        message: msg("Could not reach the environment."),
        withDetail: msg("Could not reach the environment: {detail}"),
      }),
    ),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(
            new CloudEnvironmentLinkError({ message: m(msg("The environment is not connected.")) }),
          ),
        onSome: ({ httpBaseUrl, target }) =>
          Effect.succeed({
            httpBaseUrl,
            wsBaseUrl:
              target._tag === "PrimaryConnectionTarget"
                ? target.wsBaseUrl
                : httpBaseUrl.replace(/^http/, "ws"),
          }),
      }),
    ),
  );

type CloudLinkServices = EnvironmentRegistry.EnvironmentRegistry | HttpClient.HttpClient;

export const readCloudLinkState: (input: {
  readonly target: CloudLinkTarget;
}) => Effect.Effect<CloudLinkState | null, CloudEnvironmentLinkError, CloudLinkServices> =
  Effect.fn("linkEnvironment.readCloudLinkState")(function* (input: {
    readonly target: CloudLinkTarget;
  }) {
    return yield* connectRequest(
      input.target,
      {
        method: "GET",
        url: (urls) => urls.linkState(),
        request: ({ client, headers }) => client.linkState({ headers }),
      },
      {
        message: msg("Could not read environment cloud link state."),
        withDetail: msg("Could not read environment cloud link state: {detail}"),
      },
    );
  });

/** Runs the environment's Silan Connect reachability check now; the link state then reports it. */
export const checkCloudReachability: (input: {
  readonly target: CloudLinkTarget;
}) => Effect.Effect<EnvironmentConnectReachability, CloudEnvironmentLinkError, CloudLinkServices> =
  Effect.fn("linkEnvironment.checkCloudReachability")(function* (input: {
    readonly target: CloudLinkTarget;
  }) {
    return yield* connectRequest(
      input.target,
      {
        method: "POST",
        url: (urls) => urls.checkReachability(),
        request: ({ client, headers }) => client.checkReachability({ headers }),
      },
      {
        message: msg("Could not check Silan Connect."),
        withDetail: msg("Could not check Silan Connect: {detail}"),
      },
    );
  });

export const updateCloudPreferences: (input: {
  readonly target: CloudLinkTarget;
  readonly publishAgentActivity: boolean;
  readonly holdWebhooksWhileOffline?: boolean;
}) => Effect.Effect<CloudLinkState, CloudEnvironmentLinkError, CloudLinkServices> = Effect.fn(
  "linkEnvironment.updateCloudPreferences",
)(function* (input: {
  readonly target: CloudLinkTarget;
  readonly publishAgentActivity: boolean;
  readonly holdWebhooksWhileOffline?: boolean;
}) {
  const { target, ...payload } = input;
  return yield* connectRequest(
    target,
    {
      method: "POST",
      url: (urls) => urls.preferences(),
      request: ({ client, headers }) => client.preferences({ headers, payload }),
    },
    {
      message: msg("Could not update environment cloud preferences."),
      withDetail: msg("Could not update environment cloud preferences: {detail}"),
    },
  );
});

export const unlinkEnvironmentFromCloud: (input: {
  readonly target: CloudLinkTarget;
  readonly clerkToken: string | null;
}) => Effect.Effect<
  void,
  CloudEnvironmentLinkError,
  CloudLinkServices | ManagedRelay.ManagedRelayClient
> = Effect.fn("linkEnvironment.unlinkEnvironmentFromCloud")(function* (input: {
  readonly target: CloudLinkTarget;
  readonly clerkToken: string | null;
}) {
  yield* connectRequest(
    input.target,
    {
      method: "POST",
      url: (urls) => urls.unlink(),
      request: ({ client, headers }) => client.unlink({ headers }),
    },
    {
      message: msg("Could not unlink the environment from cloud."),
      withDetail: msg("Could not unlink the environment from cloud: {detail}"),
    },
  );

  const configuredRelayUrl = relayUrl();
  if (configuredRelayUrl && input.clerkToken) {
    const relayClient = yield* ManagedRelay.ManagedRelayClient;
    yield* relayClient
      .unlinkEnvironment({
        clerkToken: input.clerkToken,
        environmentId: input.target.environmentId,
      })
      .pipe(
        Effect.mapError(
          decodedRelayClientError(
            m(
              msg(
                "Disconnected locally, but Silan Connect did not confirm it removed this environment",
              ),
            ),
          ),
        ),
      );
  }
});

export type CloudLinkMode = "managed" | "publish_only";

const PUBLISH_ONLY_PROVIDER_KIND = "manual" satisfies RelayManagedEndpointProviderKind;

const isTransientTunnelStartupCause = (
  cause: Extract<EnvironmentConnectReachability, { status: "unreachable" }>["cause"],
) =>
  cause === "connector_not_ready" ||
  cause === "no_connector" ||
  cause === "dns_failed" ||
  cause === "timeout";

const waitForManagedTunnelConnected = Effect.fn("linkEnvironment.waitForManagedTunnelConnected")(
  function* (target: CloudLinkTarget) {
    const deadline = (yield* Clock.currentTimeMillis) + TUNNEL_READY_WAIT_MS;
    let lastReason: string | null = null;
    while (true) {
      const reachability = yield* checkCloudReachability({ target });
      if (reachability.status === "reachable") {
        return;
      }
      lastReason = reachability.reason;
      const now = yield* Clock.currentTimeMillis;
      if (!isTransientTunnelStartupCause(reachability.cause) || now >= deadline) {
        return yield* new CloudEnvironmentLinkError({
          message:
            lastReason ||
            m(
              msg(
                "The secure connection component was installed, but this computer could not connect to Silan Connect. Check your network or firewall settings and try again.",
              ),
            ),
        });
      }
      yield* Effect.sleep(TUNNEL_READY_RETRY_DELAY);
    }
  },
);

export const linkEnvironmentToCloud: (input: {
  readonly target: CloudLinkTarget;
  readonly clerkToken: string;
  readonly mode?: CloudLinkMode;
}) => Effect.Effect<
  void,
  CloudEnvironmentLinkError,
  CloudLinkServices | ManagedRelay.ManagedRelayClient
> = Effect.fn("linkEnvironment.linkEnvironmentToCloud")(function* (input: {
  readonly target: CloudLinkTarget;
  readonly clerkToken: string;
  readonly mode?: CloudLinkMode;
}) {
  const configuredRelayUrl = relayUrl();
  if (!configuredRelayUrl) {
    return yield* new CloudEnvironmentLinkError({
      message: m(msg("{name} is not configured.", { name: "T3CODE_RELAY_URL" })),
    });
  }
  const managedTunnelsEnabled = (input.mode ?? "managed") === "managed";
  const providerKind = managedTunnelsEnabled
    ? MANAGED_ENDPOINT_PROVIDER_KIND
    : PUBLISH_ONLY_PROVIDER_KIND;
  const relayClient = yield* ManagedRelay.ManagedRelayClient;
  // The environment only signs a proof for the loopback origin this request reaches it on.
  const endpoint = yield* preparedEndpoint(input.target);
  let installDialogOpened = false;

  yield* Effect.gen(function* () {
    if (managedTunnelsEnabled) {
      yield* ensureRelayClientAvailable(input.target.environmentId, () => {
        installDialogOpened = true;
      });
    }

    const challenge = yield* relayClient
      .createEnvironmentLinkChallenge({
        clerkToken: input.clerkToken,
        payload: {
          notificationsEnabled: true,
          liveActivitiesEnabled: true,
          managedTunnelsEnabled,
        },
      })
      .pipe(
        Effect.mapError(
          decodedRelayClientError(
            m(
              msg("{url} failed", {
                url: `${configuredRelayUrl}/v1/client/environment-link-challenges`,
              }),
            ),
          ),
        ),
      );
    const proof = yield* connectRequest(
      input.target,
      {
        method: "POST",
        url: (urls) => urls.linkProof(),
        request: ({ client, headers }) =>
          client.linkProof({
            headers,
            payload: {
              challenge: challenge.challenge,
              relayIssuer: configuredRelayUrl,
              endpoint: { ...endpoint, providerKind },
              origin: endpointOrigin(endpoint.httpBaseUrl),
            },
          }),
      },
      {
        message: msg("Could not obtain environment link proof."),
        withDetail: msg("Could not obtain environment link proof: {detail}"),
      },
    );
    const link = yield* relayClient
      .linkEnvironment({
        clerkToken: input.clerkToken,
        payload: {
          proof,
          notificationsEnabled: true,
          liveActivitiesEnabled: true,
          managedTunnelsEnabled,
        },
      })
      .pipe(
        Effect.mapError(
          decodedRelayClientError(
            m(msg("{url} failed", { url: `${configuredRelayUrl}/v1/client/environment-links` })),
          ),
        ),
      );
    yield* ensureLinkedEnvironmentMatches({
      expectedEnvironmentId: input.target.environmentId,
      expectedProviderKind: providerKind,
      link,
    });

    yield* connectRequest(
      input.target,
      {
        method: "POST",
        url: (urls) => urls.relayConfig(),
        request: ({ client, headers }) =>
          client.relayConfig({
            headers,
            payload: {
              relayUrl: configuredRelayUrl,
              relayIssuer: link.relayIssuer,
              cloudUserId: link.cloudUserId,
              environmentCredential: link.environmentCredential,
              cloudMintPublicKey: link.cloudMintPublicKey,
              endpointRuntime: link.endpointRuntime,
            },
          }),
      },
      {
        message: msg("Could not set up the secure connection on this computer. Try again."),
        withDetail: msg("Could not set up the secure connection on this computer: {detail}"),
      },
    );

    if (managedTunnelsEnabled && installDialogOpened) {
      yield* waitForManagedTunnelConnected(input.target);
      completeRelayClientInstall();
    }
  }).pipe(
    Effect.tapError((error) =>
      installDialogOpened ? Effect.sync(() => failRelayClientInstall(error.message)) : Effect.void,
    ),
    Effect.tapDefect(() =>
      installDialogOpened
        ? Effect.sync(() =>
            failRelayClientInstall(
              m(msg("Could not finish setting up the secure connection. Please try again.")),
            ),
          )
        : Effect.void,
    ),
    Effect.onInterrupt(() =>
      installDialogOpened ? Effect.sync(() => cancelRelayClientInstall()) : Effect.void,
    ),
  );
});
