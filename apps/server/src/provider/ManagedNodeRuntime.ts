// @effect-diagnostics nodeBuiltinImport:off - Effect has no incremental digest stream.
import {
  ProviderDriverKind,
  type ProviderInstallState,
  type ServerSettings,
} from "@t3tools/contracts";
import { cliArchiveTarCommand, parseChecksums } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { mergePathEntries } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as NodeCrypto from "node:crypto";

import * as ServerConfig from "../config.ts";
import { computeDirectoryBytes, extractZipArchive } from "./ManagedBinaryArchiveInstaller.ts";

const DEFAULT_MANAGED_NODE_VERSION = "22.16.0";
const DEFAULT_NODE_DIST_BASE_URL = "https://nodejs.org/dist";
const MAX_NODE_ARCHIVE_BYTES = 256 * 1024 * 1024;
const DOWNLOAD_TIMEOUT = "30 minutes";
const EXTRACT_TIMEOUT = "5 minutes";
const STAGING_STALE_AFTER_MS = 24 * 60 * 60_000;
const NODE_INSTALL_DRIVER = ProviderDriverKind.make("acpRegistry");

const SafeNodeVersion = Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+$/u));
const decodeSafeNodeVersion = Schema.decodeEffect(SafeNodeVersion);

const ActiveNodeRelease = Schema.Struct({
  version: SafeNodeVersion,
});

const InstalledNodeRecord = Schema.Struct({
  version: SafeNodeVersion,
  binRelativePath: Schema.String,
  nodeExecutableName: Schema.String,
  npmExecutableName: Schema.String,
  sha256: Schema.String,
  bytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

const PackageReceiptDistribution = Schema.Struct({
  distribution: Schema.String,
});

const decodeActiveNodeRelease = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ActiveNodeRelease),
);
const encodeActiveNodeRelease = Schema.encodeEffect(Schema.fromJsonString(ActiveNodeRelease));
const decodeInstalledNodeRecord = Schema.decodeUnknownEffect(
  Schema.fromJsonString(InstalledNodeRecord),
);
const encodeInstalledNodeRecord = Schema.encodeEffect(Schema.fromJsonString(InstalledNodeRecord));
const decodePackageReceiptDistribution = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PackageReceiptDistribution),
);

class ManagedNodeRuntimeError extends Schema.TaggedError<ManagedNodeRuntimeError>()(
  "ManagedNodeRuntimeError",
  {
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

interface ManagedNodeArchiveSpec {
  readonly version: string;
  readonly archiveName: string;
  readonly format: "tar.gz" | "zip";
  readonly archiveUrl: string;
  readonly checksumsUrl: string;
  readonly binRelativePath: string;
  readonly nodeExecutableName: string;
  readonly npmExecutableName: string;
}

interface ManagedNodeInstallation {
  readonly version: string;
  readonly binDirectory: string;
  readonly nodeExecutablePath: string;
  readonly npmExecutablePath: string;
  readonly bytes: number;
}

export function managedNodeArchiveSpec(
  platform: NodeJS.Platform,
  arch: string,
  version: string = DEFAULT_MANAGED_NODE_VERSION,
  distBaseUrl: string = DEFAULT_NODE_DIST_BASE_URL,
): ManagedNodeArchiveSpec | undefined {
  const base = `${distBaseUrl.replace(/\/+$/u, "")}/v${version}`;
  if (platform === "darwin" && (arch === "arm64" || arch === "x64")) {
    const stem = `node-v${version}-darwin-${arch}`;
    return {
      version,
      archiveName: `${stem}.tar.gz`,
      format: "tar.gz",
      archiveUrl: `${base}/${stem}.tar.gz`,
      checksumsUrl: `${base}/SHASUMS256.txt`,
      binRelativePath: `${stem}/bin`,
      nodeExecutableName: "node",
      npmExecutableName: "npm",
    };
  }
  if (platform === "linux" && (arch === "x64" || arch === "arm64")) {
    const stem = `node-v${version}-linux-${arch}`;
    return {
      version,
      archiveName: `${stem}.tar.gz`,
      format: "tar.gz",
      archiveUrl: `${base}/${stem}.tar.gz`,
      checksumsUrl: `${base}/SHASUMS256.txt`,
      binRelativePath: `${stem}/bin`,
      nodeExecutableName: "node",
      npmExecutableName: "npm",
    };
  }
  if (platform === "win32" && (arch === "x64" || arch === "arm64")) {
    const stem = `node-v${version}-win-${arch}`;
    return {
      version,
      archiveName: `${stem}.zip`,
      format: "zip",
      archiveUrl: `${base}/${stem}.zip`,
      checksumsUrl: `${base}/SHASUMS256.txt`,
      binRelativePath: stem,
      nodeExecutableName: "node.exe",
      npmExecutableName: "npm.cmd",
    };
  }
  return undefined;
}

/** Prepends Silan's managed Node bin dir to a child env only; never mutates the host PATH. */
export function withManagedNodePath(
  environment: NodeJS.ProcessEnv,
  binDirectory: string,
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
  const pathKey =
    platform === "win32"
      ? (Object.keys(environment).find((key) => key.toLowerCase() === "path") ?? "Path")
      : "PATH";
  return {
    ...environment,
    [pathKey]: mergePathEntries(binDirectory, environment[pathKey], platform),
  };
}

interface ManagedNodeRuntimeOptions {
  readonly baseDir: string;
  readonly providerStatusCacheDir: string;
  readonly version?: string;
  readonly distBaseUrl?: string;
}

interface ManagedNodeRuntimeShape {
  readonly isSupported: boolean;
  readonly managedDirectory: string;
  readonly resolveInstalled: Effect.Effect<ManagedNodeInstallation | null>;
  readonly resolveBinDirectory: Effect.Effect<string | null>;
  readonly ensureInstalled: Effect.Effect<ManagedNodeInstallation, ManagedNodeRuntimeError>;
  readonly ensureBinDirectory: Effect.Effect<string, ManagedNodeRuntimeError>;
  readonly state: Effect.Effect<ProviderInstallState>;
  readonly changes: Stream.Stream<ProviderInstallState>;
  readonly removeIfUnused: (
    settings: ServerSettings,
  ) => Effect.Effect<{ readonly removed: boolean }>;
}

export class ManagedNodeRuntime extends Context.Service<
  ManagedNodeRuntime,
  ManagedNodeRuntimeShape
>()("t3/provider/ManagedNodeRuntime") {
  static readonly layer = Layer.effect(
    ManagedNodeRuntime,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return yield* makeManagedNodeRuntime({
        baseDir: config.baseDir,
        providerStatusCacheDir: config.providerStatusCacheDir,
      });
    }),
  );
}

const isManagedNodeRuntimeError = Schema.is(ManagedNodeRuntimeError);

const makeNodeError = (operation: string, detail: string, cause?: unknown) =>
  new ManagedNodeRuntimeError({ operation, detail, ...(cause === undefined ? {} : { cause }) });

const wrapNodeError =
  (operation: string, fallbackDetail: string) =>
  (cause: unknown): ManagedNodeRuntimeError =>
    isManagedNodeRuntimeError(cause) ? cause : makeNodeError(operation, fallbackDetail, cause);

const extractTarArchive = Effect.fn("ManagedNodeRuntime.extractTarArchive")(function* (input: {
  readonly archivePath: string;
  readonly destination: string;
  readonly platform: NodeJS.Platform;
  readonly environment: NodeJS.ProcessEnv;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const tarCommand = cliArchiveTarCommand(input.platform, input.environment);
  const exitCode = yield* spawner
    .exitCode(
      ChildProcess.make(tarCommand, ["-xzf", input.archivePath, "-C", input.destination], {
        env: input.environment,
        extendEnv: false,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
      }),
    )
    .pipe(Effect.timeout(EXTRACT_TIMEOUT));
  if (Number(exitCode) !== 0) {
    return yield* makeNodeError(
      "extract",
      `Failed to extract the managed Node.js archive (exit code ${Number(exitCode)}).`,
    );
  }
});

export const makeManagedNodeRuntime = Effect.fn("ManagedNodeRuntime.make")(function* (
  options: ManagedNodeRuntimeOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const random = yield* SecureRandom.SecureRandom;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const environment = yield* HostProcess.Environment;

  const targetVersion = options.version ?? DEFAULT_MANAGED_NODE_VERSION;
  const distBaseUrl = options.distBaseUrl ?? DEFAULT_NODE_DIST_BASE_URL;
  const archiveSpec = managedNodeArchiveSpec(platform, arch, targetVersion, distBaseUrl);
  const isSupported = archiveSpec !== undefined;

  const toolsDirectory = path.join(options.baseDir, "tools");
  const managedDirectory = path.join(toolsDirectory, "node");
  const activePath = path.join(managedDirectory, "active.json");
  const packageReceiptsDirectory = path.join(
    options.providerStatusCacheDir,
    "acp-registry",
    "package-installs",
  );
  const gate = yield* Semaphore.make(1);

  const stateRef = yield* SubscriptionRef.make<ProviderInstallState>({
    driver: NODE_INSTALL_DRIVER,
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: targetVersion,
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

  const readCompletedVersion = Effect.fn("ManagedNodeRuntime.readCompletedVersion")(function* (
    version: string,
  ): Effect.fn.Return<ManagedNodeInstallation, ManagedNodeRuntimeError> {
    const versionDir = path.join(managedDirectory, version);
    const recordText = yield* fs
      .readFileString(path.join(versionDir, ".install-complete.json"))
      .pipe(
        Effect.mapError(wrapNodeError("resolve", "Managed Node.js install record is missing.")),
      );
    const record = yield* decodeInstalledNodeRecord(recordText).pipe(
      Effect.mapError(wrapNodeError("resolve", "Managed Node.js install record is invalid.")),
    );
    const binDirectory = path.resolve(versionDir, record.binRelativePath);
    if (!binDirectory.startsWith(`${path.resolve(versionDir)}${path.sep}`)) {
      return yield* makeNodeError("resolve", "Managed Node.js bin directory escaped its root.");
    }
    const nodeExecutablePath = path.join(binDirectory, record.nodeExecutableName);
    const npmExecutablePath = path.join(binDirectory, record.npmExecutableName);
    const [nodeExists, npmExists] = yield* Effect.all([
      fs.exists(nodeExecutablePath).pipe(Effect.orElseSucceed(() => false)),
      fs.exists(npmExecutablePath).pipe(Effect.orElseSucceed(() => false)),
    ]);
    if (!nodeExists || !npmExists) {
      return yield* makeNodeError("resolve", "Managed Node.js executable is missing.");
    }
    return {
      version: record.version,
      binDirectory,
      nodeExecutablePath,
      npmExecutablePath,
      bytes: record.bytes,
    };
  });

  const resolveInstalled: Effect.Effect<ManagedNodeInstallation | null> = Effect.gen(function* () {
    const pointerText = yield* fs.readFileString(activePath).pipe(Effect.option);
    if (Option.isNone(pointerText)) return null;
    const pointer = yield* decodeActiveNodeRelease(pointerText.value).pipe(Effect.option);
    if (Option.isNone(pointer)) return null;
    const installed = yield* readCompletedVersion(pointer.value.version).pipe(Effect.option);
    return Option.getOrNull(installed);
  }).pipe(Effect.orElseSucceed(() => null));

  const pruneInactiveVersions = Effect.gen(function* () {
    const pointerText = yield* fs.readFileString(activePath);
    const pointer = yield* decodeActiveNodeRelease(pointerText);
    for (const entry of yield* fs.readDirectory(managedDirectory)) {
      if (entry === pointer.version || entry === "active.json" || entry.startsWith(".")) continue;
      yield* fs
        .remove(path.join(managedDirectory, entry), { recursive: true, force: true })
        .pipe(Effect.ignore);
    }
  }).pipe(Effect.ignore);

  const installNode = Effect.fn("ManagedNodeRuntime.installNode")(
    function* (spec: ManagedNodeArchiveSpec, operationId: string) {
      yield* decodeSafeNodeVersion(spec.version).pipe(
        Effect.mapError(wrapNodeError("verify", "Managed Node.js version format is unsafe.")),
      );
      const destination = path.join(managedDirectory, spec.version);

      const activate = Effect.fn("ManagedNodeRuntime.activate")(
        function* (installed: ManagedNodeInstallation) {
          const tempDir = yield* fs.makeTempDirectoryScoped({
            directory: managedDirectory,
            prefix: ".active-",
          });
          const tempPointer = path.join(tempDir, "active.json");
          yield* fs.writeFileString(
            tempPointer,
            yield* encodeActiveNodeRelease({ version: spec.version }),
            { flag: "wx", mode: 0o600 },
          );
          yield* fs.rename(tempPointer, activePath);
          yield* pruneInactiveVersions;
          const totalBytes = yield* computeDirectoryBytes(managedDirectory).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          );
          yield* SubscriptionRef.update(stateRef, (current): ProviderInstallState => ({
            ...current,
            operationId,
            phase: "succeeded",
            source: "managed",
            version: spec.version,
            installedVersion: spec.version,
            executablePath: installed.nodeExecutablePath,
            managedRuntimeBytes: totalBytes,
            canRemove: true,
            step: "node",
            stepIndex: 1,
            stepTotal: 2,
            message: null,
          }));
        },
        Effect.scoped,
        Effect.uninterruptible,
      );

      if (yield* fs.exists(destination)) {
        const existing = yield* readCompletedVersion(spec.version).pipe(Effect.option);
        if (Option.isSome(existing)) {
          yield* activate(existing.value);
          return existing.value;
        }
        yield* fs.remove(destination, { recursive: true, force: true });
      }

      const checksumText = yield* http.execute(HttpClientRequest.get(spec.checksumsUrl)).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.text),
        Effect.mapError((cause) =>
          makeNodeError(
            "verify",
            `Cannot verify the download checksum for Node.js ${spec.version} (SHASUMS256.txt is unavailable), so managed installation is unavailable. Install Node.js locally instead.`,
            cause,
          ),
        ),
      );
      const expectedSha256 = parseChecksums(checksumText).get(spec.archiveName);
      if (expectedSha256 === undefined) {
        return yield* makeNodeError(
          "verify",
          `Cannot verify the download checksum for Node.js ${spec.version} (SHASUMS256.txt did not list ${spec.archiveName}), so managed installation is unavailable. Install Node.js locally instead.`,
        );
      }

      yield* fs.makeDirectory(managedDirectory, { recursive: true });
      const staging = yield* fs.makeTempDirectoryScoped({
        directory: managedDirectory,
        prefix: ".install-",
      });
      const downloadPath = path.join(staging, spec.archiveName);
      const runtimeDir = path.join(staging, "runtime");
      yield* fs.makeDirectory(runtimeDir, { recursive: true });

      const response = yield* http
        .execute(HttpClientRequest.get(spec.archiveUrl))
        .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
      const contentLengthHeader = response.headers["content-length"];
      const totalBytes =
        contentLengthHeader !== undefined && /^\d+$/u.test(contentLengthHeader.trim())
          ? Number.parseInt(contentLengthHeader.trim(), 10)
          : null;

      yield* SubscriptionRef.update(stateRef, (current): ProviderInstallState => ({
        ...current,
        operationId,
        phase: "downloading",
        downloadedBytes: 0,
        totalBytes,
        version: spec.version,
        step: "node",
        stepIndex: 1,
        stepTotal: 2,
        message: `Downloading Node.js ${spec.version}.`,
      }));

      const hash = NodeCrypto.createHash("sha256");
      let downloadedBytes = 0;
      let lastProgressAt = yield* Clock.currentTimeMillis;

      yield* response.stream.pipe(
        Stream.tap((chunk) =>
          Effect.gen(function* () {
            downloadedBytes += chunk.byteLength;
            if (downloadedBytes > MAX_NODE_ARCHIVE_BYTES) {
              return yield* makeNodeError(
                "download",
                "The Node.js download exceeded the maximum allowed archive size.",
              );
            }
            hash.update(chunk);
            const now = yield* Clock.currentTimeMillis;
            if (now - lastProgressAt >= 200 || downloadedBytes === totalBytes) {
              lastProgressAt = now;
              yield* SubscriptionRef.update(stateRef, (current) => ({
                ...current,
                downloadedBytes,
              }));
            }
          }),
        ),
        Stream.run(fs.sink(downloadPath, { flag: "wx", mode: 0o600 })),
        Effect.timeout(DOWNLOAD_TIMEOUT),
      );

      const actualSha256 = hash.digest("hex");
      if (actualSha256 !== expectedSha256) {
        return yield* makeNodeError(
          "verify",
          "The Node.js download failed SHA-256 verification. Nothing was installed.",
        );
      }

      yield* SubscriptionRef.update(stateRef, (current): ProviderInstallState => ({
        ...current,
        downloadedBytes,
        phase: "extracting",
        step: "node",
        stepIndex: 1,
        stepTotal: 2,
        message: `Extracting Node.js ${spec.version}.`,
      }));

      if (spec.format === "zip") {
        yield* extractZipArchive({
          driver: "node",
          archivePath: downloadPath,
          destination: runtimeDir,
          platform,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.mapError((cause) => makeNodeError("extract", cause.detail, cause)),
        );
      } else {
        yield* extractTarArchive({
          archivePath: downloadPath,
          destination: runtimeDir,
          platform,
          environment,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      }

      yield* SubscriptionRef.update(stateRef, (current): ProviderInstallState => ({
        ...current,
        phase: "verifying",
        step: "node",
        stepIndex: 1,
        stepTotal: 2,
        message: `Verifying Node.js ${spec.version}.`,
      }));

      const binDir = path.resolve(runtimeDir, spec.binRelativePath);
      const nodeExe = path.join(binDir, spec.nodeExecutableName);
      const npmExe = path.join(binDir, spec.npmExecutableName);
      const [nodeExists, npmExists] = yield* Effect.all([
        fs.exists(nodeExe).pipe(Effect.orElseSucceed(() => false)),
        fs.exists(npmExe).pipe(Effect.orElseSucceed(() => false)),
      ]);
      if (!nodeExists || !npmExists) {
        return yield* makeNodeError(
          "verify",
          `The extracted Node.js archive did not contain ${spec.nodeExecutableName} and ${spec.npmExecutableName}.`,
        );
      }
      if (platform !== "win32") {
        yield* fs.chmod(nodeExe, 0o755).pipe(Effect.ignore);
        yield* fs.chmod(npmExe, 0o755).pipe(Effect.ignore);
      }

      const bytes = yield* computeDirectoryBytes(runtimeDir).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      yield* fs.writeFileString(
        path.join(runtimeDir, ".install-complete.json"),
        yield* encodeInstalledNodeRecord({
          version: spec.version,
          binRelativePath: spec.binRelativePath,
          nodeExecutableName: spec.nodeExecutableName,
          npmExecutableName: spec.npmExecutableName,
          sha256: actualSha256,
          bytes,
        }),
        { flag: "wx", mode: 0o600 },
      );

      const moveRuntime = fs.rename(runtimeDir, destination);
      yield* platform === "win32"
        ? moveRuntime.pipe(Effect.retry({ times: 10, schedule: Schedule.spaced("100 millis") }))
        : moveRuntime;

      const installed = yield* readCompletedVersion(spec.version);
      yield* activate(installed);
      return installed;
    },
    Effect.scoped,
    Effect.mapError(
      wrapNodeError(
        "install",
        "Could not install Silan's managed Node.js runtime. Check network connectivity and disk space, then try again.",
      ),
    ),
  );

  const ensureInstalled: Effect.Effect<ManagedNodeInstallation, ManagedNodeRuntimeError> =
    gate.withPermit(
      Effect.gen(function* () {
        const existing = yield* resolveInstalled;
        if (existing !== null) return existing;
        if (archiveSpec === undefined) {
          return yield* makeNodeError(
            "start",
            `Managed Node.js is not available for ${platform}-${arch}.`,
          );
        }
        const operationId = yield* random.uuidV4();
        return yield* installNode(archiveSpec, operationId).pipe(
          Effect.tapError((error) =>
            SubscriptionRef.update(stateRef, (current): ProviderInstallState => ({
              ...current,
              operationId,
              phase: "failed",
              step: "node",
              stepIndex: 1,
              stepTotal: 2,
              message: error.detail,
            })),
          ),
        );
      }),
    );

  const hasAnyNodeDependentAgent = Effect.fn("ManagedNodeRuntime.hasAnyNodeDependentAgent")(
    function* (settings: ServerSettings) {
      if (yield* fs.exists(packageReceiptsDirectory).pipe(Effect.orElseSucceed(() => false))) {
        const entries = yield* fs
          .readDirectory(packageReceiptsDirectory)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
        for (const entry of entries) {
          if (!entry.endsWith(".json")) continue;
          const text = yield* fs
            .readFileString(path.join(packageReceiptsDirectory, entry))
            .pipe(Effect.option);
          if (Option.isNone(text)) continue;
          const decoded = yield* decodePackageReceiptDistribution(text.value).pipe(Effect.option);
          if (Option.isSome(decoded) && decoded.value.distribution === "npx") {
            return true;
          }
        }
      }

      for (const instance of Object.values(settings.providerInstances)) {
        if (
          instance.driver !== NODE_INSTALL_DRIVER ||
          instance.config === null ||
          typeof instance.config !== "object"
        ) {
          continue;
        }
        const cfg = instance.config as Record<string, unknown>;
        if (cfg.source === "local") continue;
        const agentId = typeof cfg.agentId === "string" ? cfg.agentId.trim() : "";
        if (!agentId) continue;
        const agentRoot = path.join(toolsDirectory, agentId);
        const versions = yield* fs
          .readDirectory(agentRoot)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
        for (const version of versions) {
          const npmDir = path.join(agentRoot, version, "npm");
          if (yield* fs.exists(npmDir).pipe(Effect.orElseSucceed(() => false))) {
            return true;
          }
        }
      }
      return false;
    },
  );

  const removeIfUnused = Effect.fn("ManagedNodeRuntime.removeIfUnused")(function* (
    settings: ServerSettings,
  ) {
    return yield* gate.withPermit(
      Effect.gen(function* () {
        if (yield* hasAnyNodeDependentAgent(settings)) {
          return { removed: false };
        }
        const existed = yield* fs.exists(managedDirectory).pipe(Effect.orElseSucceed(() => false));
        if (!existed) {
          return { removed: false };
        }
        yield* fs.remove(managedDirectory, { recursive: true, force: true }).pipe(Effect.ignore);
        yield* SubscriptionRef.update(stateRef, (current): ProviderInstallState => ({
          ...current,
          operationId: null,
          phase: "idle",
          downloadedBytes: 0,
          totalBytes: null,
          installedVersion: null,
          executablePath: null,
          source: null,
          step: null,
          stepIndex: null,
          stepTotal: null,
          managedRuntimeBytes: null,
          canRemove: false,
          message: null,
        }));
        return { removed: true };
      }),
    );
  });

  // Boot-time hydration: clean stale staging dirs and load active managed Node if installed.
  yield* Effect.gen(function* () {
    if (yield* fs.exists(managedDirectory)) {
      const now = yield* Clock.currentTimeMillis;
      for (const entry of yield* fs.readDirectory(managedDirectory)) {
        if (!entry.startsWith(".install-") && !entry.startsWith(".active-")) continue;
        const entryPath = path.join(managedDirectory, entry);
        const info = yield* fs.stat(entryPath).pipe(Effect.option);
        const mtimeMs = Option.isSome(info)
          ? Option.match(info.value.mtime, { onNone: () => 0, onSome: (d) => d.getTime() })
          : 0;
        if (now - mtimeMs >= STAGING_STALE_AFTER_MS) {
          yield* fs.remove(entryPath, { recursive: true, force: true }).pipe(Effect.ignore);
        }
      }
    }
    const active = yield* resolveInstalled;
    if (active !== null) {
      const bytes = yield* computeDirectoryBytes(managedDirectory).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      yield* SubscriptionRef.update(stateRef, (current): ProviderInstallState => ({
        ...current,
        phase: "succeeded",
        source: "managed",
        version: active.version,
        installedVersion: active.version,
        executablePath: active.nodeExecutablePath,
        managedRuntimeBytes: bytes,
        canRemove: true,
      }));
    }
  }).pipe(Effect.ignore);

  return {
    isSupported,
    managedDirectory,
    resolveInstalled,
    resolveBinDirectory: resolveInstalled.pipe(
      Effect.map((installed) => installed?.binDirectory ?? null),
    ),
    ensureInstalled,
    ensureBinDirectory: ensureInstalled.pipe(Effect.map((installed) => installed.binDirectory)),
    state: SubscriptionRef.get(stateRef),
    changes: SubscriptionRef.changes(stateRef),
    removeIfUnused,
  } satisfies ManagedNodeRuntimeShape;
});
