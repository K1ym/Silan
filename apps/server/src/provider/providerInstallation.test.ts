import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstallState,
} from "@t3tools/contracts";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import * as CodexInstallation from "./CodexInstallation.ts";
import * as AntigravityInstallation from "./AntigravityInstallation.ts";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ProviderInstallation from "./providerInstallation.ts";
import { ManagedCliInstallRegistry } from "./ManagedCliReleaseResolvers.ts";
import * as ManagedNodeRuntime from "./ManagedNodeRuntime.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const testPlatformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

const instanceId = ProviderInstanceId.make("antigravity");
const driver = ProviderDriverKind.make("antigravity");
const state: ProviderInstallState = {
  driver,
  operationId: null,
  phase: "idle",
  downloadedBytes: 0,
  totalBytes: null,
  version: null,
  installedVersion: null,
  canRemove: false,
  message: null,
};

function instance(kind = driver, id = instanceId): ProviderInstance {
  return {
    instanceId: id,
    driverKind: kind,
    enabled: false,
    displayName: undefined,
    continuationIdentity: { driverKind: kind, continuationKey: instanceId },
    get orchestrationAdapter(): never {
      throw new Error("Installation must not start a provider session.");
    },
    get snapshot(): never {
      throw new Error("Installation routing must not probe the provider.");
    },
    get textGeneration(): never {
      throw new Error("Installation must not generate text.");
    },
  };
}

const makeHarness = Effect.fn("providerInstallation.test.makeHarness")(function* (
  input: {
    instance?: ProviderInstance;
    others?: ReadonlyArray<ProviderInstance>;
    settings?: Parameters<typeof ServerSettings.layerTest>[0];
  } = {},
) {
  const calls: string[] = [];
  const refreshed = yield* Deferred.make<void>();
  const lastRefreshes = yield* Queue.unbounded<void>();
  const observed = yield* Deferred.make<void>();
  const listening = yield* Deferred.make<void>();
  const installationState = yield* SubscriptionRef.make(state);
  let protectedPaths: ReadonlyArray<string> = [];
  const configured = input.instance ?? instance();
  const all = [configured, ...(input.others ?? [])];
  const refreshedInstances: ProviderInstanceId[] = [];
  let watches = 0;
  const dependencies = Layer.mergeAll(
    ServerSettings.layerTest(input.settings),
    Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
      getInstance: (id) => Effect.succeed(all.find((entry) => entry.instanceId === id)),
      listInstances: Effect.succeed(all),
    }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      refreshInstance: (id) =>
        Effect.sync(() => {
          calls.push("refresh");
          refreshedInstances.push(id);
          return [];
        }).pipe(
          Effect.tap(() => Deferred.succeed(refreshed, undefined)),
          Effect.tap(() =>
            id === all.at(-1)?.instanceId ? Queue.offer(lastRefreshes, undefined) : Effect.void,
          ),
        ),
    }),
    Layer.mock(CodexInstallation.CodexInstallation)({
      managedDirectory: "/unused-managed-codex",
      start: Effect.sync(() => {
        calls.push("codex-start");
        return { ...state, driver: ProviderDriverKind.make("codex") };
      }),
      cancel: () =>
        Effect.sync(() => {
          calls.push("codex-cancel");
          return { ...state, driver: ProviderDriverKind.make("codex") };
        }),
      state: Effect.succeed({ ...state, driver: ProviderDriverKind.make("codex") }),
      changes: Stream.succeed({ ...state, driver: ProviderDriverKind.make("codex") }),
      checkForUpdate: Effect.void,
      remove: (paths) =>
        Effect.sync(() => {
          protectedPaths = paths ?? [];
          calls.push("codex-remove");
        }),
    }),
    Layer.mock(AntigravityInstallation.AntigravityInstallation)({
      managedDirectory: "/unused-managed-runtime",
      checkForUpdate: Effect.void,
      start: Effect.sync(() => {
        calls.push("start");
        return { ...state, operationId: "install-1", phase: "downloading" as const };
      }).pipe(Effect.tap((started) => SubscriptionRef.set(installationState, started))),
      cancel: () =>
        Effect.sync(() => {
          calls.push("cancel");
          return state;
        }),
      state: Effect.succeed(state),
      changes: all.some((entry) => entry.refreshModels)
        ? SubscriptionRef.changes(installationState).pipe(
            Stream.onStart(
              Effect.sync(() => {
                watches++;
              }),
            ),
            Stream.tap(() => Deferred.succeed(listening, undefined)),
            Stream.ensuring(Deferred.succeed(observed, undefined)),
          )
        : Stream.succeed(state),
      remove: (paths) =>
        Effect.sync(() => {
          protectedPaths = paths ?? [];
          calls.push("remove");
        }),
    }),
  );
  const context = yield* Layer.build(ProviderInstallation.layer.pipe(Layer.provide(dependencies)));
  const connect = Effect.service(ProviderInstallation.ProviderInstallation).pipe(
    Effect.provide(context),
  );
  const router = yield* connect;
  return {
    router,
    connect,
    listening,
    calls,
    refreshed,
    lastRefreshes,
    watches: () => watches,
    observed,
    installationState,
    refreshedInstances,
    protectedPaths: () => protectedPaths,
  };
});

describe("provider installation routing", () => {
  it.effect.each([
    { phase: "succeeded", enabled: true, checkFails: false, expectedChecks: 1 },
    { phase: "succeeded", enabled: true, checkFails: true, expectedChecks: 1 },
    { phase: "succeeded", enabled: false, checkFails: false, expectedChecks: 0 },
    { phase: "cancelled", enabled: true, checkFails: false, expectedChecks: 0 },
    { phase: "failed", enabled: true, checkFails: false, expectedChecks: 0 },
  ] as const)(
    "checks account access once after installation is $phase, enabled=$enabled, checkFails=$checkFails",
    ({ phase, enabled, checkFails, expectedChecks }) =>
      Effect.gen(function* () {
        let checks = 0;
        const harness = yield* makeHarness({
          instance: Object.assign(instance(), {
            enabled,
            refreshModels: () =>
              Effect.sync(() => {
                checks++;
              }).pipe(
                Effect.andThen(
                  checkFails
                    ? Effect.fail(
                        new ProviderDriverError({
                          driver,
                          instanceId,
                          detail: "Sign in required.",
                        }),
                      )
                    : Effect.void,
                ),
              ),
          }),
        });
        yield* Effect.gen(function* () {
          const first = yield* harness.connect;
          const second = yield* harness.connect;
          yield* Effect.all([first.start({ instanceId }), second.start({ instanceId })], {
            concurrency: "unbounded",
          });
          yield* Deferred.await(harness.listening);
        }).pipe(Effect.scoped);
        assert.isFalse(yield* Deferred.isDone(harness.observed));
        assert.strictEqual(checks, 0);
        yield* SubscriptionRef.set(harness.installationState, {
          ...state,
          operationId: "install-1",
          phase,
          installedVersion: phase === "succeeded" ? "1.5.1" : null,
        });
        yield* Deferred.await(harness.observed);
        if (expectedChecks > 0) yield* Deferred.await(harness.refreshed);
        assert.strictEqual(checks, expectedChecks);
        assert.deepEqual(
          harness.calls,
          expectedChecks > 0 ? ["start", "start", "refresh"] : ["start", "start"],
        );
      }).pipe(Effect.scoped, Effect.provide(testPlatformLayer)),
  );

  it.effect(
    "checks every enabled instance on the managed runtime once, whichever instance started the install",
    () =>
      Effect.gen(function* () {
        const checked: string[] = [];
        const managed = (id: string, enabled: boolean) =>
          Object.assign(instance(driver, ProviderInstanceId.make(id)), {
            enabled,
            refreshModels: () =>
              Effect.sync(() => {
                checked.push(id);
              }),
          });
        const work = managed("antigravity_work", true);
        const personal = managed("antigravity_personal", true);
        const harness = yield* makeHarness({
          // The disabled default instance is listed first, as server.getConfig lists it.
          instance: managed("antigravity", false),
          others: [managed("antigravity_custom", true), work, personal],
          settings: {
            providerInstances: {
              [ProviderInstanceId.make("antigravity_custom")]: {
                driver,
                config: { binaryPath: "/external/agy" },
              },
            },
          },
        });
        yield* Effect.gen(function* () {
          const first = yield* harness.connect;
          const second = yield* harness.connect;
          yield* Effect.all(
            [first.start({ instanceId }), second.start({ instanceId: personal.instanceId })],
            { concurrency: "unbounded" },
          );
          yield* Deferred.await(harness.listening);
        }).pipe(Effect.scoped);
        yield* SubscriptionRef.set(harness.installationState, {
          ...state,
          operationId: "install-1",
          phase: "succeeded",
          installedVersion: "1.5.8",
        });
        yield* Deferred.await(harness.observed);
        // Instances refresh in list order, so the last one's refresh ends a watch's pass.
        yield* Queue.take(harness.lastRefreshes);
        assert.deepEqual(checked, [work.instanceId, personal.instanceId]);
        // Let every other watch of this install finish its pass; none may refresh again.
        yield* Queue.takeN(harness.lastRefreshes, harness.watches() - 1);
        assert.deepEqual(checked, [work.instanceId, personal.instanceId]);
        assert.deepEqual(harness.refreshedInstances, [work.instanceId, personal.instanceId]);
        assert.strictEqual(harness.watches(), 1);
      }).pipe(Effect.scoped, Effect.provide(testPlatformLayer)),
  );

  it.effect("keeps external installs manual without hiding shared install status", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: {
          providerInstances: {
            [ProviderInstanceId.make("antigravity")]: {
              driver: ProviderDriverKind.make("antigravity"),
              config: { binaryPath: "/external/agy" },
            },
          },
        },
      });
      const start = yield* Effect.flip(harness.router.start({ instanceId }));
      const remove = yield* Effect.flip(harness.router.remove({ instanceId }));
      assert.include(start.detail, "custom executable");
      assert.include(remove.detail, "custom executable");
      const observed = yield* Stream.runCollect(harness.router.subscribe({ instanceId }));
      assert.deepEqual(Array.from(observed), [state]);
      assert.deepEqual(harness.calls, []);
    }).pipe(Effect.scoped, Effect.provide(testPlatformLayer)),
  );

  it.effect("protects another instance's binary found through its own PATH", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const platform = yield* HostProcess.Platform;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-provider-install-route-" });
      const binary = platform === "win32" ? "agy-test.exe" : "agy-test";
      const executable = path.join(directory, binary);
      yield* fs.writeFileString(executable, "test");
      yield* fs.chmod(executable, 0o755);
      const other = ProviderInstanceId.make("antigravity-work");
      const harness = yield* makeHarness({
        settings: {
          providerInstances: {
            [other]: {
              driver,
              config: { binaryPath: binary },
              environment: [{ name: "PATH", value: directory, sensitive: false }],
            },
          },
        },
      });
      yield* harness.router.remove({ instanceId });
      assert.include(harness.protectedPaths(), executable);
      assert.deepEqual(harness.calls, ["remove", "refresh"]);
    }).pipe(Effect.scoped, Effect.provide(testPlatformLayer)),
  );

  it.effect(
    "routes generic managed CLI installs and reference-counts cleanupRemovedInstanceRuntime",
    () =>
      Effect.gen(function* () {
        const opencodeDriver = ProviderDriverKind.make("opencode");
        const opencodeId = ProviderInstanceId.make("opencode");
        const opencodeWorkId = ProviderInstanceId.make("opencode_work");
        const fxDriver = ProviderDriverKind.make("fx");
        const fxId = ProviderInstanceId.make("fx");
        const calls: string[] = [];
        const opencodeState: ProviderInstallState = {
          ...state,
          driver: opencodeDriver,
        };
        const fxState: ProviderInstallState = {
          ...state,
          driver: fxDriver,
        };
        const all = [instance(opencodeDriver, opencodeId), instance(fxDriver, fxId)];
        const managedLayer = Layer.succeed(ManagedCliInstallRegistry, {
          get: (kind) =>
            kind === opencodeDriver
              ? {
                  driver: opencodeDriver,
                  displayName: "OpenCode",
                  managedDirectory: "/unused/opencode",
                  isSupportedOnHost: true,
                  resolve: Effect.succeed(null),
                  managedRuntimeBytes: Effect.succeed(null),
                  start: Effect.sync(() => {
                    calls.push("opencode-start");
                    return { ...opencodeState, operationId: "op-1", phase: "downloading" as const };
                  }),
                  cancel: () => Effect.succeed(opencodeState),
                  state: Effect.succeed(opencodeState),
                  changes: Stream.succeed({
                    ...opencodeState,
                    operationId: "op-1",
                    phase: "succeeded" as const,
                  }),
                  checkForUpdate: Effect.void,
                  remove: () =>
                    Effect.sync(() => {
                      calls.push("opencode-remove");
                    }),
                }
              : kind === fxDriver
                ? {
                    driver: fxDriver,
                    displayName: "fx",
                    managedDirectory: "/unused/fx",
                    isSupportedOnHost: false,
                    resolve: Effect.succeed(null),
                    managedRuntimeBytes: Effect.succeed(null),
                    start: Effect.die("unsupported host must not start"),
                    cancel: () => Effect.succeed(fxState),
                    state: Effect.succeed(fxState),
                    changes: Stream.succeed(fxState),
                    checkForUpdate: Effect.void,
                    remove: () => Effect.void,
                  }
                : undefined,
          list: [],
          resolveExecutablePath: () => Effect.succeed(null),
        });
        const dependencies = Layer.mergeAll(
          ServerSettings.layerTest(),
          managedLayer,
          Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
            getInstance: (id) => Effect.succeed(all.find((entry) => entry.instanceId === id)),
            listInstances: Effect.succeed(all),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            refreshInstance: () => Effect.succeed([]),
          }),
          Layer.mock(CodexInstallation.CodexInstallation)({ managedDirectory: "/unused-codex" }),
          Layer.mock(AntigravityInstallation.AntigravityInstallation)({
            managedDirectory: "/unused-agy",
          }),
        );
        const context = yield* Layer.build(
          ProviderInstallation.layer.pipe(Layer.provide(dependencies)),
        );
        const router = yield* ProviderInstallation.ProviderInstallation.pipe(
          Effect.provide(context),
        );

        yield* router.start({ instanceId: opencodeId });
        assert.include(calls, "opencode-start");

        const unsupportedError = yield* Effect.flip(router.start({ instanceId: fxId }));
        assert.include(unsupportedError.detail, "not supported on this host");

        // Another instance still uses OpenCode managed runtime -> must NOT remove it.
        yield* router.cleanupRemovedInstanceRuntime!({
          instanceId: opencodeId,
          removedInstance: { driver: opencodeDriver, enabled: true },
          remainingSettings: {
            ...DEFAULT_SERVER_SETTINGS,
            providerInstances: {
              [opencodeWorkId]: { driver: opencodeDriver, enabled: true },
            },
            dismissedProviderInstances: [opencodeId],
          },
        });
        assert.notInclude(calls, "opencode-remove");

        // Last instance removed -> removes managed runtime.
        yield* router.cleanupRemovedInstanceRuntime!({
          instanceId: opencodeWorkId,
          removedInstance: { driver: opencodeDriver, enabled: true },
          remainingSettings: {
            ...DEFAULT_SERVER_SETTINGS,
            providerInstances: {},
            dismissedProviderInstances: [opencodeId],
          },
        });
        assert.include(calls, "opencode-remove");
      }).pipe(Effect.scoped, Effect.provide(testPlatformLayer)),
  );

  it.effect(
    "emits two-stage node -> provider progress when installing an npx ACP agent via managed Node",
    () =>
      Effect.gen(function* () {
        const acpDriver = ProviderDriverKind.make("acpRegistry");
        const acpId = ProviderInstanceId.make("acp_gemini");
        const nodeReady = yield* Deferred.make<void>();
        const prepareReady = yield* Deferred.make<void>();
        const nodeStateRef = yield* SubscriptionRef.make<ProviderInstallState>({
          ...state,
          driver: acpDriver,
          step: "node",
          stepIndex: 1,
          stepTotal: 2,
          phase: "downloading",
          downloadedBytes: 512,
          totalBytes: 1024,
        });
        const all = [instance(acpDriver, acpId)];
        const dependencies = Layer.mergeAll(
          ServerSettings.layerTest({
            providerInstances: {
              [acpId]: {
                driver: acpDriver,
                config: { source: "registry", agentId: "gemini" },
              },
            },
          }),
          Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
            getInstance: (id) => Effect.succeed(all.find((entry) => entry.instanceId === id)),
            listInstances: Effect.succeed(all),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            refreshInstance: () => Effect.succeed([]),
          }),
          Layer.mock(CodexInstallation.CodexInstallation)({ managedDirectory: "/unused-codex" }),
          Layer.mock(AntigravityInstallation.AntigravityInstallation)({
            managedDirectory: "/unused-agy",
          }),
          Layer.mock(ManagedNodeRuntime.ManagedNodeRuntime)({
            isSupported: true,
            managedDirectory: "/unused-node",
            resolveBinDirectory: Effect.succeed(null),
            ensureBinDirectory: Deferred.await(nodeReady).pipe(Effect.as("/unused-node/bin")),
            changes: SubscriptionRef.changes(nodeStateRef),
            removeIfUnused: () => Effect.succeed({ removed: false }),
          }),
          Layer.mock(AcpRegistrySupport.AcpRegistryCatalog)({
            inspect: () =>
              Effect.succeed({
                status: "unprepared" as const,
                agentId: "gemini",
                version: "1.0.0",
                distribution: "npx" as const,
              }),
            prepare: () =>
              Deferred.await(prepareReady).pipe(
                Effect.as({
                  agentId: "gemini",
                  version: "1.0.0",
                  distribution: "npx" as const,
                  prepared: true,
                }),
              ),
          }),
        );
        const context = yield* Layer.build(
          ProviderInstallation.layer.pipe(Layer.provide(dependencies)),
        );
        const router = yield* ProviderInstallation.ProviderInstallation.pipe(
          Effect.provide(context),
        );

        const started = yield* router.start({ instanceId: acpId });
        assert.strictEqual(started.step, "node");
        assert.strictEqual(started.stepIndex, 1);
        assert.strictEqual(started.stepTotal, 2);
        assert.strictEqual(started.phase, "downloading");

        yield* Deferred.succeed(nodeReady, undefined);
        const providerStep = yield* router.subscribe({ instanceId: acpId }).pipe(
          Stream.filter((entry) => entry.step === "provider"),
          Stream.runHead,
        );
        assert.isTrue(providerStep._tag === "Some");
        if (providerStep._tag === "Some") {
          assert.strictEqual(providerStep.value.stepIndex, 2);
          assert.strictEqual(providerStep.value.stepTotal, 2);
        }

        yield* Deferred.succeed(prepareReady, undefined);
        const finished = yield* router.subscribe({ instanceId: acpId }).pipe(
          Stream.filter((entry) => entry.phase === "succeeded"),
          Stream.runHead,
        );
        assert.isTrue(finished._tag === "Some");
        if (finished._tag === "Some") {
          assert.strictEqual(finished.value.installedVersion, "1.0.0");
          assert.isNull(finished.value.step);
        }
      }).pipe(Effect.scoped, Effect.provide(testPlatformLayer)),
  );
});
