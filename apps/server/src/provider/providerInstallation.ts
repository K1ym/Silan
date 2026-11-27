import {
  AntigravitySettings,
  CodexSettings,
  executionEnvironmentPlatformFromNode,
  isProviderDriverSupportedOnPlatform,
  ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstallCancelInput,
  type ProviderInstallState,
  type ProviderInstanceId,
  ProviderSetupError,
  type ProviderSetupInput,
  type ServerSettings,
} from "@t3tools/contracts";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { isCustomProviderBinaryPath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as CodexInstallation from "./CodexInstallation.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import * as AntigravityInstallation from "./AntigravityInstallation.ts";
import { type ManagedCliInstallationError } from "./ManagedBinaryArchiveInstaller.ts";
import {
  DEFAULT_CLI_BINARY_NAME_BY_DRIVER,
  ManagedCliInstallRegistry,
} from "./ManagedCliReleaseResolvers.ts";
import * as ManagedNodeRuntime from "./ManagedNodeRuntime.ts";
import { deriveProviderInstanceConfigMap } from "./ProviderInstanceRegistryHydration.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryMutator from "./ProviderInstanceRegistryMutator.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const ANTIGRAVITY = ProviderDriverKind.make("antigravity");
const CODEX = ProviderDriverKind.make("codex");
const ACP_REGISTRY = ProviderDriverKind.make("acpRegistry");
const hasBinaryPath = Schema.is(Schema.Struct({ binaryPath: Schema.String }));
const decodeCodexSettings = Schema.decodeUnknownEffect(CodexSettings);
const decodeAntigravitySettings = Schema.decodeUnknownEffect(AntigravitySettings);

interface GenericInstallationTarget {
  readonly start: Effect.Effect<
    ProviderInstallState,
    | AntigravityInstallation.AntigravityInstallationError
    | CodexInstallation.CodexInstallationError
    | ManagedCliInstallationError
  >;
  readonly cancel: (
    operationId: string,
  ) => Effect.Effect<
    ProviderInstallState,
    | AntigravityInstallation.AntigravityInstallationError
    | CodexInstallation.CodexInstallationError
    | ManagedCliInstallationError
  >;
  readonly state: Effect.Effect<ProviderInstallState>;
  readonly changes: Stream.Stream<ProviderInstallState>;
  readonly checkForUpdate: Effect.Effect<void>;
  readonly remove: (
    protectedBinaryPaths?: ReadonlyArray<string>,
  ) => Effect.Effect<
    void,
    | AntigravityInstallation.AntigravityInstallationError
    | CodexInstallation.CodexInstallationError
    | ManagedCliInstallationError
  >;
}

export class ProviderInstallation extends Context.Service<
  ProviderInstallation,
  {
    readonly start: (
      input: ProviderSetupInput,
    ) => Effect.Effect<ProviderInstallState, ProviderSetupError>;
    readonly cancel: (
      input: ProviderInstallCancelInput,
    ) => Effect.Effect<ProviderInstallState, ProviderSetupError>;
    readonly subscribe: (
      input: ProviderSetupInput,
    ) => Stream.Stream<ProviderInstallState, ProviderSetupError>;
    readonly remove: (
      input: ProviderSetupInput,
    ) => Effect.Effect<ProviderInstallState, ProviderSetupError>;
    /** Removes a driver's Silan-downloaded runtime when no remaining instance still needs it. */
    readonly cleanupRemovedInstanceRuntime?: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly removedInstance: ProviderInstanceConfig;
      readonly remainingSettings: ServerSettings;
    }) => Effect.Effect<void>;
  }
>()("t3/provider/providerInstallation") {}

const make = Effect.fn("makeProviderInstallation")(function* () {
  const antigravityInstallation = yield* AntigravityInstallation.AntigravityInstallation;
  const codexInstallation = yield* CodexInstallation.CodexInstallation;
  const managedCliRegistry = yield* Effect.serviceOption(ManagedCliInstallRegistry);
  const managedNodeRuntime = yield* Effect.serviceOption(ManagedNodeRuntime.ManagedNodeRuntime);
  const acpRegistryCatalog = yield* Effect.serviceOption(AcpRegistrySupport.AcpRegistryCatalog);
  const instanceMutator = yield* Effect.serviceOption(
    ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator,
  );
  const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettingsModule.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const hostPlatform = executionEnvironmentPlatformFromNode(
    yield* HostProcess.Platform,
    yield* HostProcess.Architecture,
  );
  const scope = yield* Effect.scope;
  // A start during a running install joins it, so one operation is checked once whichever instance asked.
  let accountCheckOperation: string | undefined;

  interface AcpInstallTracker {
    readonly stateRef: SubscriptionRef.SubscriptionRef<ProviderInstallState>;
    readonly gate: Semaphore.Semaphore;
    running?:
      | {
          readonly operationId: string;
          readonly fiber: Fiber.Fiber<void, never>;
        }
      | undefined;
  }
  const acpTrackers = new Map<ProviderInstanceId, AcpInstallTracker>();

  const getOrCreateAcpTracker = Effect.fn("ProviderInstallation.getOrCreateAcpTracker")(function* (
    instanceId: ProviderInstanceId,
  ) {
    const existing = acpTrackers.get(instanceId);
    if (existing !== undefined) return existing;
    const stateRef = yield* SubscriptionRef.make<ProviderInstallState>({
      driver: ACP_REGISTRY,
      operationId: null,
      phase: "idle",
      downloadedBytes: 0,
      totalBytes: null,
      version: null,
      installedVersion: null,
      executablePath: null,
      source: null,
      step: null,
      stepIndex: null,
      stepTotal: null,
      managedRuntimeBytes: null,
      canRemove: false,
      message: null,
    });
    const gate = yield* Semaphore.make(1);
    const tracker: AcpInstallTracker = { stateRef, gate };
    acpTrackers.set(instanceId, tracker);
    return tracker;
  });

  const extractAcpAgentId = (
    instanceId: ProviderInstanceId,
    operation: string,
    config: unknown,
  ): Effect.Effect<string, ProviderSetupError> => {
    const cfg =
      config !== null && typeof config === "object" ? (config as Record<string, unknown>) : null;
    const agentId = typeof cfg?.agentId === "string" ? cfg.agentId.trim() : "";
    if (cfg === null || cfg.source === "local" || !agentId) {
      return Effect.fail(
        new ProviderSetupError({
          instanceId,
          operation,
          detail: "Managed installation is only available for ACP Registry agents.",
        }),
      );
    }
    return Effect.succeed(agentId);
  };

  const isRunningPhase = (phase: ProviderInstallState["phase"]): boolean =>
    phase === "downloading" || phase === "extracting" || phase === "verifying";

  const readEntries = Effect.fn("ProviderInstallation.readEntries")(function* (
    instanceId: ProviderInstanceId,
    operation: string,
  ) {
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(
        () =>
          new ProviderSetupError({
            instanceId,
            operation,
            detail: "Could not read provider installation settings.",
          }),
      ),
    );
    return deriveProviderInstanceConfigMap(current);
  });

  const configuredBinaryPath = (config: unknown): string =>
    hasBinaryPath(config) ? config.binaryPath.trim() : "";

  const isInstanceUsingCustomBinary = (driver: ProviderDriverKind, config: unknown): boolean => {
    const binaryPath = configuredBinaryPath(config);
    if (!binaryPath) return false;
    const defaultName = DEFAULT_CLI_BINARY_NAME_BY_DRIVER[String(driver)] ?? String(driver);
    return isCustomProviderBinaryPath(binaryPath, defaultName);
  };

  const resolveInstallationTarget = (
    driver: ProviderDriverKind,
  ):
    | { readonly kind: "codex"; readonly installation: GenericInstallationTarget }
    | { readonly kind: "antigravity"; readonly installation: GenericInstallationTarget }
    | {
        readonly kind: "managedCli";
        readonly installation: GenericInstallationTarget;
        readonly isSupportedOnHost: boolean;
      }
    | undefined => {
    if (driver === CODEX) return { kind: "codex", installation: codexInstallation };
    if (driver === ANTIGRAVITY) {
      return { kind: "antigravity", installation: antigravityInstallation };
    }
    if (Option.isSome(managedCliRegistry)) {
      const managed = managedCliRegistry.value.get(driver);
      if (managed !== undefined) {
        return {
          kind: "managedCli",
          installation: managed,
          isSupportedOnHost: managed.isSupportedOnHost,
        };
      }
    }
    return undefined;
  };

  const requireInstance = Effect.fn("ProviderInstallation.requireInstance")(function* (
    instanceId: ProviderInstanceId,
    operation: string,
    managedOnly = false,
  ) {
    const instance = yield* instances.getInstance(instanceId);
    const target =
      instance === undefined ? undefined : resolveInstallationTarget(instance.driverKind);
    if (instance === undefined || target === undefined) {
      return yield* new ProviderSetupError({
        instanceId,
        operation,
        detail: "Managed installation is not available for this provider instance.",
      });
    }
    if (
      operation === "install" &&
      (!isProviderDriverSupportedOnPlatform(instance.driverKind, hostPlatform) ||
        (target.kind === "managedCli" && !target.isSupportedOnHost))
    ) {
      return yield* new ProviderSetupError({
        instanceId,
        operation,
        detail: "This provider is not supported on this host operating system or architecture.",
      });
    }
    const entries = yield* readEntries(instanceId, operation);
    const invalidConfig = () =>
      new ProviderSetupError({
        instanceId,
        operation,
        detail: "The provider instance configuration is invalid.",
      });
    if (target.kind === "codex") {
      const config = yield* decodeCodexSettings(entries[instanceId]?.config ?? {}).pipe(
        Effect.mapError(invalidConfig),
      );
      if (config.setupMode !== "managed") {
        return yield* new ProviderSetupError({
          instanceId,
          operation,
          detail: "Choose managed setup to install Codex in Silan.",
        });
      }
      if (managedOnly && config.binaryPath && config.binaryPath !== "codex") {
        return yield* new ProviderSetupError({
          instanceId,
          operation,
          detail:
            "This instance uses a custom executable. Clear its binary path to manage installation in Silan.",
        });
      }
    } else if (target.kind === "antigravity") {
      const config = yield* decodeAntigravitySettings(entries[instanceId]?.config ?? {}).pipe(
        Effect.mapError(invalidConfig),
      );
      if (managedOnly && config.binaryPath) {
        return yield* new ProviderSetupError({
          instanceId,
          operation,
          detail:
            "This instance uses a custom executable. Clear its binary path to manage installation in Silan.",
        });
      }
    } else if (
      managedOnly &&
      isInstanceUsingCustomBinary(instance.driverKind, entries[instanceId]?.config)
    ) {
      return yield* new ProviderSetupError({
        instanceId,
        operation,
        detail:
          "This instance uses a custom executable. Clear its binary path to manage installation in Silan.",
      });
    }
    return { installation: target.installation, driver: instance.driverKind, kind: target.kind };
  });

  const failure =
    (instanceId: ProviderInstanceId) =>
    (
      error:
        | AntigravityInstallation.AntigravityInstallationError
        | CodexInstallation.CodexInstallationError
        | ManagedCliInstallationError,
    ) =>
      new ProviderSetupError({ instanceId, operation: error.operation, detail: error.detail });

  const collectProtectedPaths = Effect.fn("ProviderInstallation.collectProtectedPaths")(function* (
    entries: Readonly<Record<string, ProviderInstanceConfig>>,
  ) {
    const protectedPaths = yield* Effect.forEach(
      Object.values(entries),
      Effect.fnUntraced(function* (entry) {
        if (!hasBinaryPath(entry.config) || !entry.config.binaryPath.trim()) {
          return [];
        }
        const binaryPath = entry.config.binaryPath.trim();
        const resolved = yield* resolveCommandPath(binaryPath, {
          env: yield* mergeProviderInstanceEnvironment(entry.environment),
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        );
        return resolved === null ? [binaryPath] : [binaryPath, resolved];
      }),
    );
    return protectedPaths.flat();
  });

  const rebuildAndRefreshDriverInstances = Effect.fn(
    "ProviderInstallation.rebuildAndRefreshDriverInstances",
  )(function* (driver: ProviderDriverKind) {
    const allInstances = yield* instances.listInstances;
    const matchingIds = allInstances
      .filter((instance) => instance.driverKind === driver)
      .map((instance) => instance.instanceId);
    if (Option.isSome(instanceMutator) && matchingIds.length > 0) {
      yield* instanceMutator.value.rebuild(matchingIds);
    }
    yield* Effect.forEach(matchingIds, (id) => providers.refreshInstance(id), { discard: true });
  });

  // Every instance without a custom executable runs the one managed runtime, so an install
  // replaces the runtime behind all of their model lists, not only the instance that asked.
  const checkManagedRuntimeInstances = Effect.fn(
    "ProviderInstallation.checkManagedRuntimeInstances",
  )(function* (instanceId: ProviderInstanceId) {
    const entries = yield* readEntries(instanceId, "install");
    for (const instance of yield* instances.listInstances) {
      if (instance.driverKind !== ANTIGRAVITY || !instance.enabled || !instance.refreshModels) {
        continue;
      }
      const config = yield* decodeAntigravitySettings(
        entries[instance.instanceId]?.config ?? {},
      ).pipe(Effect.option);
      if (Option.isNone(config) || config.value.binaryPath) continue;
      yield* instance.refreshModels().pipe(Effect.ignore({ log: true }));
      yield* providers.refreshInstance(instance.instanceId);
    }
  });

  const startAcpInstall = Effect.fn("ProviderInstallation.startAcpInstall")(function* (
    instanceId: ProviderInstanceId,
    agentId: string,
  ) {
    if (Option.isNone(acpRegistryCatalog)) {
      return yield* new ProviderSetupError({
        instanceId,
        operation: "install",
        detail: "ACP Registry catalog is unavailable on this server.",
      });
    }
    const catalog = acpRegistryCatalog.value;
    const tracker = yield* getOrCreateAcpTracker(instanceId);
    return yield* tracker.gate.withPermit(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(tracker.stateRef);
        if (isRunningPhase(current.phase)) return current;
        const operationId = yield* random.uuidV4();
        const needsManagedNode = yield* Effect.gen(function* () {
          if (Option.isNone(managedNodeRuntime) || !managedNodeRuntime.value.isSupported) {
            return false;
          }
          const existingManagedNode = yield* managedNodeRuntime.value.resolveBinDirectory;
          if (existingManagedNode !== null) return false;
          const inspection = yield* catalog
            .inspect({
              source: "registry",
              enabled: true,
              agentId,
              distribution: "auto",
              commandPath: "",
              commandArgs: [],
              authMethodId: "",
              customModels: [],
            })
            .pipe(Effect.option);
          return (
            Option.isSome(inspection) &&
            inspection.value.status === "unprepared" &&
            inspection.value.distribution === "npx"
          );
        });
        const initial: ProviderInstallState = {
          ...current,
          operationId,
          phase: "downloading",
          downloadedBytes: 0,
          totalBytes: null,
          step: needsManagedNode ? "node" : "provider",
          stepIndex: 1,
          stepTotal: needsManagedNode ? 2 : 1,
          message: needsManagedNode
            ? "Downloading Node.js runtime."
            : `Installing ACP agent ${agentId}.`,
        };
        yield* SubscriptionRef.set(tracker.stateRef, initial);

        const work = Effect.gen(function* () {
          if (needsManagedNode && Option.isSome(managedNodeRuntime)) {
            const nodeRuntime = managedNodeRuntime.value;
            const mirrorFiber = yield* nodeRuntime.changes.pipe(
              Stream.runForEach((nodeState) =>
                SubscriptionRef.update(tracker.stateRef, (value): ProviderInstallState => {
                  if (value.operationId !== operationId || value.step !== "node") return value;
                  return {
                    ...value,
                    phase:
                      nodeState.phase === "extracting" || nodeState.phase === "verifying"
                        ? nodeState.phase
                        : "downloading",
                    downloadedBytes: nodeState.downloadedBytes,
                    totalBytes: nodeState.totalBytes,
                    message: nodeState.message ?? "Downloading Node.js runtime.",
                  };
                }),
              ),
              Effect.forkScoped,
            );
            yield* nodeRuntime.ensureBinDirectory.pipe(
              Effect.ensuring(Fiber.interrupt(mirrorFiber)),
            );
            yield* SubscriptionRef.update(tracker.stateRef, (value): ProviderInstallState => ({
              ...value,
              phase: "downloading",
              downloadedBytes: 0,
              totalBytes: null,
              step: "provider",
              stepIndex: 2,
              stepTotal: 2,
              message: `Installing ACP agent ${agentId}.`,
            }));
          }

          const prepared = yield* catalog.prepare({ agentId });
          yield* SubscriptionRef.update(tracker.stateRef, (value): ProviderInstallState => ({
            ...value,
            phase: "succeeded",
            source: "managed",
            version: prepared.version,
            installedVersion: prepared.version,
            canRemove: true,
            step: null,
            stepIndex: null,
            stepTotal: null,
            message: null,
          }));
          yield* providers.refreshInstance(instanceId).pipe(Effect.ignore({ log: true }));
        }).pipe(
          Effect.scoped,
          Effect.onExit((exit) =>
            Exit.isFailure(exit)
              ? SubscriptionRef.update(tracker.stateRef, (value): ProviderInstallState => {
                  if (value.operationId !== operationId || value.phase === "succeeded") {
                    return value;
                  }
                  const cancelled = Cause.hasInterruptsOnly(exit.cause);
                  const error = Cause.findErrorOption(exit.cause);
                  const detail =
                    Option.isSome(error) &&
                    typeof (error.value as { detail?: unknown }).detail === "string"
                      ? (error.value as { detail: string }).detail
                      : `Could not install ACP agent ${agentId}.`;
                  return {
                    ...value,
                    phase: cancelled ? "cancelled" : "failed",
                    step: null,
                    stepIndex: null,
                    stepTotal: null,
                    message: cancelled ? "Installation cancelled." : detail,
                  };
                })
              : Effect.void,
          ),
          Effect.ignoreCause,
          Effect.ensuring(
            Effect.sync(() => {
              if (tracker.running?.operationId === operationId) tracker.running = undefined;
            }),
          ),
        );

        const fiber = yield* Effect.forkIn(Effect.interruptible(work), scope);
        tracker.running = { operationId, fiber };
        return initial;
      }).pipe(Effect.uninterruptible),
    );
  });

  const start = Effect.fn("ProviderInstallation.start")(function* (input: ProviderSetupInput) {
    const instance = yield* instances.getInstance(input.instanceId);
    if (instance?.driverKind === ACP_REGISTRY) {
      const entries = yield* readEntries(input.instanceId, "install");
      const agentId = yield* extractAcpAgentId(
        input.instanceId,
        "install",
        entries[input.instanceId]?.config,
      );
      return yield* startAcpInstall(input.instanceId, agentId);
    }
    const { installation, driver, kind } = yield* requireInstance(
      input.instanceId,
      "install",
      true,
    );
    const started = yield* installation.start.pipe(Effect.mapError(failure(input.instanceId)));
    if (
      driver === ANTIGRAVITY &&
      started.operationId !== null &&
      accountCheckOperation !== started.operationId
    ) {
      accountCheckOperation = started.operationId;
      // Installation outlives the request and may finish while every client is disconnected.
      yield* installation.changes.pipe(
        Stream.filter(
          (state) =>
            state.operationId !== started.operationId ||
            state.phase === "succeeded" ||
            state.phase === "failed" ||
            state.phase === "cancelled",
        ),
        Stream.runHead,
        Effect.flatMap((result) =>
          Option.isSome(result) &&
          result.value.operationId === started.operationId &&
          result.value.phase === "succeeded"
            ? checkManagedRuntimeInstances(input.instanceId)
            : Effect.void,
        ),
        Effect.ignore({ log: true }),
        Effect.forkIn(scope),
      );
    } else if (kind === "managedCli" && started.operationId !== null) {
      const opId = started.operationId;
      yield* installation.changes.pipe(
        Stream.filter(
          (state) =>
            state.operationId !== opId ||
            state.phase === "succeeded" ||
            state.phase === "failed" ||
            state.phase === "cancelled",
        ),
        Stream.runHead,
        Effect.flatMap((result) =>
          Option.isSome(result) &&
          result.value.operationId === opId &&
          result.value.phase === "succeeded"
            ? rebuildAndRefreshDriverInstances(driver)
            : Effect.void,
        ),
        Effect.ignore({ log: true }),
        Effect.forkIn(scope),
      );
    }
    return started;
  });

  const cancel = Effect.fn("ProviderInstallation.cancel")(function* (
    input: ProviderInstallCancelInput,
  ) {
    const instance = yield* instances.getInstance(input.instanceId);
    if (instance?.driverKind === ACP_REGISTRY) {
      const tracker = yield* getOrCreateAcpTracker(input.instanceId);
      return yield* tracker.gate.withPermit(
        Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(tracker.stateRef);
          if (current.operationId !== input.operationId) {
            return yield* new ProviderSetupError({
              instanceId: input.instanceId,
              operation: "cancel-install",
              detail:
                "This installation is no longer current. Refresh its status before cancelling.",
            });
          }
          if (tracker.running?.operationId === input.operationId && isRunningPhase(current.phase)) {
            yield* Fiber.interrupt(tracker.running.fiber);
          }
          return yield* SubscriptionRef.get(tracker.stateRef);
        }),
      );
    }
    const { installation } = yield* requireInstance(input.instanceId, "cancel-install");
    return yield* installation
      .cancel(input.operationId)
      .pipe(Effect.mapError(failure(input.instanceId)));
  });

  // Watching an installation is when its owner can act on an update, so the
  // lookup runs then, in the background, unless update checks are off.
  const subscribe = (input: ProviderSetupInput) =>
    Stream.unwrap(
      instances.getInstance(input.instanceId).pipe(
        Effect.flatMap((instance) => {
          if (instance?.driverKind === ACP_REGISTRY) {
            return getOrCreateAcpTracker(input.instanceId).pipe(
              Effect.map((tracker) => SubscriptionRef.changes(tracker.stateRef)),
            );
          }
          return requireInstance(input.instanceId, "observe-install").pipe(
            Effect.tap(({ installation }) =>
              settings.getSettings.pipe(
                Effect.flatMap((current) =>
                  current.enableProviderUpdateChecks
                    ? Effect.forkDetach(installation.checkForUpdate)
                    : Effect.void,
                ),
                Effect.ignore,
              ),
            ),
            Effect.map(({ installation }) => installation.changes),
          );
        }),
      ),
    );

  const remove = Effect.fn("ProviderInstallation.remove")(function* (input: ProviderSetupInput) {
    const instance = yield* instances.getInstance(input.instanceId);
    if (instance?.driverKind === ACP_REGISTRY) {
      const entries = yield* readEntries(input.instanceId, "remove-install");
      const agentId = yield* extractAcpAgentId(
        input.instanceId,
        "remove-install",
        entries[input.instanceId]?.config,
      );
      if (Option.isSome(acpRegistryCatalog)) {
        yield* acpRegistryCatalog.value.uninstallManagedBinary({ agentId }).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderSetupError({
                instanceId: input.instanceId,
                operation: "remove-install",
                detail: cause.detail,
              }),
          ),
        );
      }
      const tracker = yield* getOrCreateAcpTracker(input.instanceId);
      yield* SubscriptionRef.update(tracker.stateRef, (current): ProviderInstallState => ({
        ...current,
        operationId: null,
        phase: "idle",
        downloadedBytes: 0,
        totalBytes: null,
        installedVersion: null,
        source: null,
        step: null,
        stepIndex: null,
        stepTotal: null,
        managedRuntimeBytes: null,
        canRemove: false,
        message: null,
      }));
      yield* providers.refreshInstance(input.instanceId);
      return yield* SubscriptionRef.get(tracker.stateRef);
    }
    const { installation, driver, kind } = yield* requireInstance(
      input.instanceId,
      "remove-install",
      true,
    );
    const entries = yield* readEntries(input.instanceId, "remove-install");
    const protectedPaths = yield* collectProtectedPaths(entries);
    yield* installation.remove(protectedPaths).pipe(Effect.mapError(failure(input.instanceId)));
    if (kind === "managedCli") {
      yield* rebuildAndRefreshDriverInstances(driver);
    } else {
      const allInstances = yield* instances.listInstances;
      yield* Effect.forEach(
        allInstances.filter((instance) => instance.driverKind === driver),
        (instance) => providers.refreshInstance(instance.instanceId),
        { discard: true },
      );
    }
    return yield* installation.state;
  });

  const cleanupRemovedInstanceRuntime = Effect.fn(
    "ProviderInstallation.cleanupRemovedInstanceRuntime",
  )(function* (input: {
    readonly instanceId: ProviderInstanceId;
    readonly removedInstance: ProviderInstanceConfig;
    readonly remainingSettings: ServerSettings;
  }) {
    const driver = input.removedInstance.driver;
    if (driver === ACP_REGISTRY) {
      if (Option.isNone(acpRegistryCatalog)) return;
      const cfg =
        input.removedInstance.config !== null && typeof input.removedInstance.config === "object"
          ? (input.removedInstance.config as Record<string, unknown>)
          : null;
      if (cfg === null || cfg.source === "local") return;
      const agentId = typeof cfg.agentId === "string" ? cfg.agentId.trim() : "";
      if (!agentId) return;
      yield* acpRegistryCatalog.value
        .uninstallManagedBinary({ agentId })
        .pipe(Effect.ignore({ log: true }));
      if (Option.isSome(managedNodeRuntime)) {
        yield* managedNodeRuntime.value
          .removeIfUnused(input.remainingSettings)
          .pipe(Effect.ignore({ log: true }));
      }
      return;
    }

    const target = resolveInstallationTarget(driver);
    if (target === undefined) return;
    // Keep the shared managed runtime if any remaining explicit or active default instance still uses it.
    const remainingEntries = deriveProviderInstanceConfigMap(input.remainingSettings);
    const stillUsesManagedRuntime = Object.entries(remainingEntries).some(([id, entry]) => {
      if (id === input.instanceId || entry.driver !== driver) return false;
      const explicit = Object.hasOwn(input.remainingSettings.providerInstances, id);
      if (!explicit && driver !== CODEX && driver !== ProviderDriverKind.make("claudeAgent")) {
        return false;
      }
      return !isInstanceUsingCustomBinary(driver, entry.config);
    });
    if (stillUsesManagedRuntime) return;

    const protectedPaths = yield* collectProtectedPaths(remainingEntries);
    yield* target.installation.remove(protectedPaths).pipe(Effect.ignore({ log: true }));
    if (target.kind === "managedCli") {
      yield* rebuildAndRefreshDriverInstances(driver).pipe(Effect.ignore({ log: true }));
    }
  });

  return { start, cancel, subscribe, remove, cleanupRemovedInstanceRuntime };
});

export const layer = Layer.effect(ProviderInstallation, make());
