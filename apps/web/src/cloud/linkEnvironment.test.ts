import {
  type DesktopBridge,
  EnvironmentId,
  RelayClientInstallFailedError,
  type RelayClientInstallProgressEvent,
  type RelayClientStatus,
  WS_METHODS,
} from "@t3tools/contracts";
import { RelayWebClientId } from "@t3tools/contracts/relay";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient } from "effect/http";
import { afterEach, beforeEach, vi } from "vite-plus/test";
import {
  AVAILABLE_CONNECTION_STATE,
  type PreparedConnection,
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  EnvironmentSupervisor,
} from "@t3tools/client-runtime/connection";
import { type RpcSession } from "@t3tools/client-runtime/rpc";
import { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import { __resetDesktopPrimaryAuthForTests } from "../environments/primary/desktopAuth";

import {
  linkEnvironmentToCloud,
  readCloudLinkState,
  unlinkEnvironmentFromCloud,
} from "./linkEnvironment";

const TARGET = {
  environmentId: "environment-1",
  label: "Desktop",
  httpBaseUrl: "http://127.0.0.1:3000",
  wsBaseUrl: "ws://127.0.0.1:3000",
};

const SAVED_SERVICE_TARGET = {
  environmentId: "saved-service",
  label: "Service",
  httpBaseUrl: "http://127.0.0.1:3773",
  wsBaseUrl: "ws://127.0.0.1:3773",
};

const relayClientInstallDialog = vi.hoisted(() => ({
  begin: vi.fn(),
  cancel: vi.fn(),
  reportProgress: vi.fn(),
  complete: vi.fn(),
  fail: vi.fn(),
  finish: vi.fn(),
}));

vi.mock("./relayClientInstallDialog", () => ({
  beginRelayClientInstall: relayClientInstallDialog.begin,
  cancelRelayClientInstall: relayClientInstallDialog.cancel,
  reportRelayClientInstallProgress: relayClientInstallDialog.reportProgress,
  completeRelayClientInstall: relayClientInstallDialog.complete,
  failRelayClientInstall: relayClientInstallDialog.fail,
  finishRelayClientInstall: relayClientInstallDialog.finish,
}));

const createProof = vi.fn(() => Effect.succeed("dpop-proof"));
const layerDpopSigner = Layer.succeed(
  ManagedRelay.ManagedRelayDpopSigner,
  ManagedRelay.ManagedRelayDpopSigner.of({
    thumbprint: Effect.succeed("thumbprint"),
    createProof,
  }),
);

function layerRelay() {
  const layerHttp = layerRemoteHttpClient(globalThis.fetch);
  return Layer.mergeAll(
    layerHttp,
    ManagedRelay.layer({
      relayUrl: "https://relay.example.test",
      clientId: RelayWebClientId,
    }).pipe(Layer.provideMerge(layerDpopSigner), Layer.provide(layerHttp)),
  );
}

function layerRegistry(options?: {
  readonly status?: RelayClientStatus;
  readonly installEvents?: ReadonlyArray<RelayClientInstallProgressEvent>;
  readonly installStream?: Stream.Stream<
    RelayClientInstallProgressEvent,
    RelayClientInstallFailedError
  >;
}) {
  return Layer.effect(
    EnvironmentRegistry.EnvironmentRegistry,
    Effect.gen(function* () {
      const client = {
        [WS_METHODS.cloudGetRelayClientStatus]: () =>
          Effect.succeed(options?.status ?? { status: "available", version: "2026.6.0" }),
        [WS_METHODS.cloudInstallRelayClient]: () =>
          options?.installStream ?? Stream.fromIterable(options?.installEvents ?? []),
      } as unknown as RpcSession["client"];
      const session: RpcSession = {
        client,
        initialConfig: Effect.never,
        subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
        ready: Effect.void,
        probe: Effect.void,
        inboundFrames: Effect.succeed(0),
        closed: Effect.never,
      };
      const makeSupervisor = Effect.fn(function* (prepared: Option.Option<PreparedConnection>) {
        return EnvironmentSupervisor.EnvironmentSupervisor.of({
          target: new PrimaryConnectionTarget({
            environmentId: EnvironmentId.make(TARGET.environmentId),
            label: TARGET.label,
            httpBaseUrl: TARGET.httpBaseUrl,
            wsBaseUrl: TARGET.wsBaseUrl,
          }),
          state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
          session: yield* SubscriptionRef.make(Option.some(session)),
          prepared: yield* SubscriptionRef.make(prepared),
          connect: Effect.void,
          disconnect: Effect.void,
          retryNow: Effect.void,
        } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      });
      const supervisors = new Map([
        [
          TARGET.environmentId,
          yield* makeSupervisor(
            Option.some({
              environmentId: EnvironmentId.make(TARGET.environmentId),
              label: TARGET.label,
              httpBaseUrl: TARGET.httpBaseUrl,
              socketUrl: `${TARGET.wsBaseUrl}/ws`,
              httpAuthorization: { _tag: "Bearer", token: "desktop-bearer-token" },
              target: new PrimaryConnectionTarget({
                environmentId: EnvironmentId.make(TARGET.environmentId),
                label: TARGET.label,
                httpBaseUrl: TARGET.httpBaseUrl,
                wsBaseUrl: TARGET.wsBaseUrl,
              }),
            }),
          ),
        ],
        [
          SAVED_SERVICE_TARGET.environmentId,
          yield* makeSupervisor(
            Option.some({
              environmentId: EnvironmentId.make(SAVED_SERVICE_TARGET.environmentId),
              label: SAVED_SERVICE_TARGET.label,
              httpBaseUrl: SAVED_SERVICE_TARGET.httpBaseUrl,
              socketUrl: `${SAVED_SERVICE_TARGET.wsBaseUrl}/ws`,
              httpAuthorization: { _tag: "Bearer", token: "saved-service-token" },
              target: new BearerConnectionTarget({
                environmentId: EnvironmentId.make(SAVED_SERVICE_TARGET.environmentId),
                label: SAVED_SERVICE_TARGET.label,
                connectionId: "saved-service-connection",
              }),
            }),
          ),
        ],
      ]);
      const supervisorFor = (environmentId: EnvironmentId) => supervisors.get(environmentId)!;
      const registry = {
        run: <A, E, R>(environmentId: EnvironmentId, effect: Effect.Effect<A, E, R>) =>
          Effect.provideService(
            effect,
            EnvironmentSupervisor.EnvironmentSupervisor,
            supervisorFor(environmentId),
          ),
        runStream: <A, E, R>(environmentId: EnvironmentId, stream: Stream.Stream<A, E, R>) =>
          Stream.provideService(
            stream,
            EnvironmentSupervisor.EnvironmentSupervisor,
            supervisorFor(environmentId),
          ),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"];
      return EnvironmentRegistry.EnvironmentRegistry.of(registry);
    }),
  );
}

function layerServices(options?: Parameters<typeof layerRegistry>[0]) {
  return Layer.mergeAll(layerRelay(), layerRegistry(options));
}

function withServices<A, E>(
  effect: Effect.Effect<
    A,
    E,
    | HttpClient.HttpClient
    | ManagedRelay.ManagedRelayClient
    | EnvironmentRegistry.EnvironmentRegistry
  >,
  options?: Parameters<typeof layerRegistry>[0],
) {
  return effect.pipe(Effect.provide(layerServices(options)));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.test");
});

afterEach(() => {
  __resetDesktopPrimaryAuthForTests();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("web cloud link environment client", () => {
  it.effect("reads link state from the chosen environment with its own credentials", () =>
    Effect.gen(function* () {
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        Response.json({
          linked: true,
          cloudUserId: "user-1",
          relayUrl: "https://relay.example.test",
          relayIssuer: "https://relay.example.test",
          managedTunnelActive: true,
          publishAgentActivity: false,
        }),
      );
      vi.stubGlobal("fetch", fetchMock);
      vi.stubGlobal("window", {
        location: { origin: "t3code://app" },
        desktopBridge: {
          getLocalEnvironmentBearerToken: vi.fn().mockResolvedValue("desktop-bearer-token"),
        } as unknown as DesktopBridge,
      });

      for (const [target, token] of [
        [TARGET, "desktop-bearer-token"],
        [SAVED_SERVICE_TARGET, "saved-service-token"],
      ] as const) {
        fetchMock.mockClear();
        yield* withServices(
          readCloudLinkState({
            target: { environmentId: EnvironmentId.make(target.environmentId) },
          }),
        );

        const [input, init] = fetchMock.mock.calls[0]!;
        const request = new Request(input, init);
        expect(new URL(request.url).origin).toBe(target.httpBaseUrl);
        expect(request.credentials).not.toBe("include");
        expect(request.headers.get("authorization")).toBe(`Bearer ${token}`);
      }
    }),
  );

  it.effect("reports why the relay kept the environment after a local unlink", () =>
    Effect.gen(function* () {
      const fetchMock = vi.fn((input: RequestInfo | URL) =>
        Promise.resolve(
          String(input).startsWith("https://relay.example.test/")
            ? Response.json(
                {
                  _tag: "RelayInternalError",
                  code: "internal_error",
                  reason: "upstream_unavailable",
                  traceId: "trace-unlink",
                },
                { status: 500 },
              )
            : Response.json({ ok: true, endpointRuntimeStatus: null }),
        ),
      );
      vi.stubGlobal("fetch", fetchMock);
      vi.stubGlobal("window", {
        location: { origin: "t3code://app" },
        desktopBridge: {
          getLocalEnvironmentBearerToken: vi.fn().mockResolvedValue("desktop-bearer-token"),
        } as unknown as DesktopBridge,
      });

      const error = yield* withServices(
        unlinkEnvironmentFromCloud({
          target: { environmentId: EnvironmentId.make(TARGET.environmentId) },
          clerkToken: "clerk-token",
        }),
      ).pipe(Effect.flip);

      expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
        "http://127.0.0.1:3000/api/connect/unlink",
        "https://relay.example.test/v1/client/environment-links/environment-1",
      ]);
      expect(error).toMatchObject({
        _tag: "CloudEnvironmentLinkError",
        message:
          "Disconnected locally, but Silan Connect did not confirm it removed this computer: Silan Connect encountered an internal error (upstream_unavailable).",
        traceId: "trace-unlink",
      });
    }),
  );

  it.effect(
    "surfaces the server relay client failure reason instead of a generic download message",
    () =>
      Effect.gen(function* () {
        const error = yield* withServices(
          linkEnvironmentToCloud({
            target: { environmentId: EnvironmentId.make(TARGET.environmentId) },
            clerkToken: "clerk-token",
          }),
          {
            status: { status: "missing", version: "2026.10.4" },
            installStream: Stream.fail(
              new RelayClientInstallFailedError({
                reason: "validation_failed",
                message: "The downloaded relay client binary did not run.",
              }),
            ),
          },
        ).pipe(Effect.flip);

        expect(error.message).toContain("antivirus");
        expect(relayClientInstallDialog.fail).toHaveBeenCalledExactlyOnceWith(error.message);
        expect(relayClientInstallDialog.complete).not.toHaveBeenCalled();
      }),
  );

  it.effect("fails with a timeout when the install progress stream stalls", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const fiber = yield* withServices(
        linkEnvironmentToCloud({
          target: { environmentId: EnvironmentId.make(TARGET.environmentId) },
          clerkToken: "clerk-token",
        }),
        {
          status: { status: "missing", version: "2026.10.4" },
          installStream: Stream.concat(
            Stream.succeed<RelayClientInstallProgressEvent>({
              type: "progress",
              stage: "downloading",
            }).pipe(Stream.tap(() => Deferred.succeed(started, undefined))),
            Stream.never,
          ),
        },
      ).pipe(Effect.flip, Effect.forkChild);

      yield* Deferred.await(started);
      yield* TestClock.adjust("61 seconds");

      const error = yield* Fiber.join(fiber);
      expect(error.message).toContain("Timed out");
      expect(relayClientInstallDialog.fail).toHaveBeenCalledExactlyOnceWith(error.message);
    }),
  );

  it.effect("resets the install dialog if linking is interrupted mid-install", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const fiber = yield* withServices(
        linkEnvironmentToCloud({
          target: { environmentId: EnvironmentId.make(TARGET.environmentId) },
          clerkToken: "clerk-token",
        }),
        {
          status: { status: "missing", version: "2026.10.4" },
          installStream: Stream.concat(
            Stream.succeed<RelayClientInstallProgressEvent>({
              type: "progress",
              stage: "downloading",
            }).pipe(Stream.tap(() => Deferred.succeed(started, undefined))),
            Stream.never,
          ),
        },
      ).pipe(Effect.forkChild);

      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);

      expect(relayClientInstallDialog.cancel).toHaveBeenCalledTimes(1);
      expect(relayClientInstallDialog.fail).not.toHaveBeenCalled();
      expect(relayClientInstallDialog.complete).not.toHaveBeenCalled();
    }),
  );

  it.effect("marks setup complete only after tunnel reachability confirms reachable", () =>
    Effect.gen(function* () {
      const firstReachability = yield* Deferred.make<void>();
      let reachabilityCalls = 0;
      const fetchMock = vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://relay.example.test/v1/client/environment-link-challenges") {
          return Promise.resolve(
            Response.json({ challenge: "challenge-1", expiresAt: "2026-12-01T00:00:00Z" }),
          );
        }
        if (url === "http://127.0.0.1:3000/api/connect/link-proof") {
          return Promise.resolve(Response.json("signed-link-proof"));
        }
        if (url === "https://relay.example.test/v1/client/environment-links") {
          return Promise.resolve(
            Response.json({
              ok: true,
              environmentId: TARGET.environmentId,
              relayIssuer: "https://relay.example.test",
              cloudUserId: "user-1",
              environmentCredential: "cred-1",
              cloudMintPublicKey: "mint-pub",
              endpoint: {
                providerKind: "cloudflare_tunnel",
                httpBaseUrl: "https://env-1.relay.example.test",
                wsBaseUrl: "wss://env-1.relay.example.test",
              },
              endpointRuntime: {
                providerKind: "cloudflare_tunnel",
                connectorToken: "token-1",
                tunnelId: "tunnel-1",
                tunnelName: "env-1",
              },
            }),
          );
        }
        if (url === "http://127.0.0.1:3000/api/connect/relay-config") {
          return Promise.resolve(
            Response.json({
              ok: true,
              endpointRuntimeStatus: {
                status: "running",
                providerKind: "cloudflare_tunnel",
                pid: 42,
              },
            }),
          );
        }
        if (url === "http://127.0.0.1:3000/api/connect/reachability") {
          reachabilityCalls += 1;
          expect(relayClientInstallDialog.complete).not.toHaveBeenCalled();
          if (reachabilityCalls === 1) {
            Deferred.doneUnsafe(firstReachability, Exit.void);
          }
          return Promise.resolve(
            Response.json(
              reachabilityCalls === 1
                ? {
                    status: "unreachable",
                    checkedAt: "2026-11-26T10:00:00Z",
                    cause: "connector_not_ready",
                    reason: "cloudflared has not connected to Cloudflare yet.",
                    hint: null,
                    fix: "Wait a minute.",
                  }
                : {
                    status: "reachable",
                    checkedAt: "2026-11-26T10:00:02Z",
                    readyConnections: 2,
                    protocol: "quic",
                  },
            ),
          );
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      });
      vi.stubGlobal("fetch", fetchMock);
      vi.stubGlobal("window", {
        location: { origin: "t3code://app" },
        desktopBridge: {
          getLocalEnvironmentBearerToken: vi.fn().mockResolvedValue("desktop-bearer-token"),
        } as unknown as DesktopBridge,
      });

      const fiber = yield* withServices(
        linkEnvironmentToCloud({
          target: { environmentId: EnvironmentId.make(TARGET.environmentId) },
          clerkToken: "clerk-token",
        }),
        {
          status: { status: "missing", version: "2026.10.4" },
          installEvents: [
            { type: "progress", stage: "downloading" },
            { type: "progress", stage: "activating" },
            {
              type: "complete",
              status: {
                status: "available",
                executablePath: "/managed/cloudflared",
                source: "managed",
                version: "2026.10.4",
              },
            },
          ],
        },
      ).pipe(Effect.forkChild);

      yield* Deferred.await(firstReachability);
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(fiber);

      expect(reachabilityCalls).toBe(2);
      expect(relayClientInstallDialog.complete).toHaveBeenCalledTimes(1);
      expect(relayClientInstallDialog.fail).not.toHaveBeenCalled();
    }),
  );

  it.effect("fails setup instead of marking ready when tunnel edge is unreachable", () =>
    Effect.gen(function* () {
      const fetchMock = vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://relay.example.test/v1/client/environment-link-challenges") {
          return Promise.resolve(
            Response.json({ challenge: "challenge-1", expiresAt: "2026-12-01T00:00:00Z" }),
          );
        }
        if (url === "http://127.0.0.1:3000/api/connect/link-proof") {
          return Promise.resolve(Response.json("signed-link-proof"));
        }
        if (url === "https://relay.example.test/v1/client/environment-links") {
          return Promise.resolve(
            Response.json({
              ok: true,
              environmentId: TARGET.environmentId,
              relayIssuer: "https://relay.example.test",
              cloudUserId: "user-1",
              environmentCredential: "cred-1",
              cloudMintPublicKey: "mint-pub",
              endpoint: {
                providerKind: "cloudflare_tunnel",
                httpBaseUrl: "https://env-1.relay.example.test",
                wsBaseUrl: "wss://env-1.relay.example.test",
              },
              endpointRuntime: {
                providerKind: "cloudflare_tunnel",
                connectorToken: "token-1",
                tunnelId: "tunnel-1",
                tunnelName: "env-1",
              },
            }),
          );
        }
        if (url === "http://127.0.0.1:3000/api/connect/relay-config") {
          return Promise.resolve(
            Response.json({
              ok: true,
              endpointRuntimeStatus: {
                status: "running",
                providerKind: "cloudflare_tunnel",
                pid: 42,
              },
            }),
          );
        }
        if (url === "http://127.0.0.1:3000/api/connect/reachability") {
          return Promise.resolve(
            Response.json({
              status: "unreachable",
              checkedAt: "2026-11-26T10:00:00Z",
              cause: "edge_unreachable",
              reason: "Port 7844 to Cloudflare edge is blocked.",
              hint: null,
              fix: "Allow outbound port 7844.",
            }),
          );
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      });
      vi.stubGlobal("fetch", fetchMock);
      vi.stubGlobal("window", {
        location: { origin: "t3code://app" },
        desktopBridge: {
          getLocalEnvironmentBearerToken: vi.fn().mockResolvedValue("desktop-bearer-token"),
        } as unknown as DesktopBridge,
      });

      const error = yield* withServices(
        linkEnvironmentToCloud({
          target: { environmentId: EnvironmentId.make(TARGET.environmentId) },
          clerkToken: "clerk-token",
        }),
        {
          status: { status: "missing", version: "2026.10.4" },
          installEvents: [
            { type: "progress", stage: "downloading" },
            {
              type: "complete",
              status: {
                status: "available",
                executablePath: "/managed/cloudflared",
                source: "managed",
                version: "2026.10.4",
              },
            },
          ],
        },
      ).pipe(Effect.flip);

      expect(error.message).toBe("Port 7844 to Cloudflare edge is blocked.");
      expect(relayClientInstallDialog.complete).not.toHaveBeenCalled();
      expect(relayClientInstallDialog.fail).toHaveBeenCalledExactlyOnceWith(error.message);
    }),
  );

  it.effect.each([
    {
      name: "origin-unconfirmed reason",
      status: 503,
      body: {
        _tag: "EnvironmentCloudEndpointUnavailableError",
        message: "Managed endpoint origin could not be confirmed.",
        reason: "origin-unconfirmed",
        endpointRuntimeStatus: { status: "disabled" },
      },
      expectedMessage:
        "Could not establish a secure connection right now. Check your network and try again.",
    },
    {
      name: "legacy origin-unconfirmed response without reason",
      status: 503,
      body: {
        _tag: "EnvironmentCloudEndpointUnavailableError",
        message: "Managed endpoint origin could not be confirmed.",
        endpointRuntimeStatus: { status: "disabled" },
      },
      expectedMessage:
        "Could not establish a secure connection right now. Check your network and try again.",
    },
    {
      name: "recovery-timed-out reason",
      status: 503,
      body: {
        _tag: "EnvironmentCloudEndpointUnavailableError",
        message: "Timed out while recovering the managed endpoint tunnel.",
        reason: "recovery-timed-out",
        endpointRuntimeStatus: { status: "disabled" },
      },
      expectedMessage:
        "The secure connection is still being rebuilt in the background. Try again in a minute or two.",
    },
    {
      name: "not-linked 400 error",
      status: 400,
      body: {
        _tag: "EnvironmentHttpBadRequestError",
        message: "This computer is not signed in to Silan Connect.",
      },
      expectedMessage: "This computer is not signed in to Silan Connect. Sign in and try again.",
    },
  ])("maps relay-config $name to user-facing copy", ({ status, body, expectedMessage }) =>
    Effect.gen(function* () {
      const fetchMock = vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://relay.example.test/v1/client/environment-link-challenges") {
          return Promise.resolve(
            Response.json({ challenge: "challenge-1", expiresAt: "2026-12-01T00:00:00Z" }),
          );
        }
        if (url === "http://127.0.0.1:3000/api/connect/link-proof") {
          return Promise.resolve(Response.json("signed-link-proof"));
        }
        if (url === "https://relay.example.test/v1/client/environment-links") {
          return Promise.resolve(
            Response.json({
              ok: true,
              environmentId: TARGET.environmentId,
              relayIssuer: "https://relay.example.test",
              cloudUserId: "user-1",
              environmentCredential: "cred-1",
              cloudMintPublicKey: "mint-pub",
              endpoint: {
                providerKind: "cloudflare_tunnel",
                httpBaseUrl: "https://env-1.relay.example.test",
                wsBaseUrl: "wss://env-1.relay.example.test",
              },
              endpointRuntime: {
                providerKind: "cloudflare_tunnel",
                connectorToken: "token-1",
                tunnelId: "tunnel-1",
                tunnelName: "env-1",
              },
            }),
          );
        }
        if (url === "http://127.0.0.1:3000/api/connect/relay-config") {
          return Promise.resolve(Response.json(body, { status }));
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      });
      vi.stubGlobal("fetch", fetchMock);
      vi.stubGlobal("window", {
        location: { origin: "t3code://app" },
        desktopBridge: {
          getLocalEnvironmentBearerToken: vi.fn().mockResolvedValue("desktop-bearer-token"),
        } as unknown as DesktopBridge,
      });

      const error = yield* withServices(
        linkEnvironmentToCloud({
          target: { environmentId: EnvironmentId.make(TARGET.environmentId) },
          clerkToken: "clerk-token",
        }),
        {
          status: {
            status: "available",
            executablePath: "/managed/cloudflared",
            source: "managed",
            version: "2026.10.4",
          },
        },
      ).pipe(Effect.flip);

      expect(error.message).toBe(expectedMessage);
    }),
  );
});
