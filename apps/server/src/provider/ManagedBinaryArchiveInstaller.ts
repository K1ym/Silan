// @effect-diagnostics nodeBuiltinImport:off - Effect has no incremental digest or Node Readable bridge.
import {
  type ProviderDriverKind,
  type ProviderInstallState,
  type ProviderInstallStep,
} from "@t3tools/contracts";
import { cliArchiveTarCommand } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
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
import * as NodeFS from "node:fs";
import type * as NodeStream from "node:stream";

import { openZipArchive } from "../zipArchive.ts";

const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 10_000;
const STAGING_STALE_AFTER_MS = 24 * 60 * 60_000;
const UPDATE_CHECK_INTERVAL_MS = 60 * 60_000;
const DOWNLOAD_TIMEOUT = "45 minutes";
const EXTRACT_TIMEOUT = "5 minutes";
const VALIDATE_TIMEOUT = "15 seconds";

const SafeVersion = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,127}$/u));
const decodeSafeVersion = Schema.decodeEffect(SafeVersion);

const ActiveRelease = Schema.Struct({
  version: SafeVersion,
});

const InstalledReleaseRecord = Schema.Struct({
  version: SafeVersion,
  executableRelativePath: Schema.String,
  checksumAlgorithm: Schema.NullOr(Schema.Literals(["sha256", "sha512"])),
  checksumDigest: Schema.NullOr(Schema.String),
  bytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

const decodeActiveRelease = Schema.decodeUnknownEffect(Schema.fromJsonString(ActiveRelease));
const encodeActiveRelease = Schema.encodeEffect(Schema.fromJsonString(ActiveRelease));
const decodeInstalledRelease = Schema.decodeUnknownEffect(
  Schema.fromJsonString(InstalledReleaseRecord),
);
const encodeInstalledRelease = Schema.encodeEffect(Schema.fromJsonString(InstalledReleaseRecord));

export type ManagedArchiveFormat = "raw" | "tar.gz" | "zip";

export interface ManagedAssetChecksum {
  readonly algorithm: "sha256" | "sha512";
  /** Lowercase hex digest, or npm SRI form `sha512-<base64>` / `sha256-<base64>`. */
  readonly value: string;
}

export interface ManagedCliReleaseAsset {
  readonly version: string;
  readonly url: string;
  readonly format: ManagedArchiveFormat;
  readonly executableNames: ReadonlyArray<string>;
  readonly executableRelativePath?: string | undefined;
  readonly checksum?: ManagedAssetChecksum | undefined;
  readonly archiveBytes?: number | null | undefined;
}

export interface ManagedCliExecutable {
  readonly executablePath: string;
  readonly version: string;
  readonly managedVersionDirectory: string;
  readonly bytes: number;
}

export class ManagedCliInstallationError extends Schema.TaggedError<ManagedCliInstallationError>()(
  "ManagedCliInstallationError",
  {
    driver: Schema.String,
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

const isManagedInstallError = Schema.is(ManagedCliInstallationError);

const makeInstallError = (driver: string, operation: string, detail: string, cause?: unknown) =>
  new ManagedCliInstallationError({
    driver,
    operation,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

const wrapInstallError = (driver: string, operation: string, detail: string) => (cause: unknown) =>
  isManagedInstallError(cause) ? cause : makeInstallError(driver, operation, detail, cause);

export const missingChecksumErrorMessage = (displayName: string): string =>
  `Cannot verify the download checksum for ${displayName}, so managed installation is unavailable. Use an existing local installation or configure a custom executable path instead.`;

export function normalizeChecksumExpectedHex(checksum: ManagedAssetChecksum): string | null {
  const trimmed = checksum.value.trim();
  const sriPrefix = `${checksum.algorithm}-`;
  if (trimmed.toLowerCase().startsWith(sriPrefix)) {
    const base64 = trimmed.slice(sriPrefix.length).trim();
    if (base64.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(base64)) return null;
    const decoded = Buffer.from(base64, "base64");
    const expectedBytes = checksum.algorithm === "sha256" ? 32 : 64;
    if (decoded.byteLength !== expectedBytes) return null;
    if (decoded.toString("base64").replace(/=+$/u, "") !== base64.replace(/=+$/u, "")) {
      return null;
    }
    return decoded.toString("hex");
  }
  const hexLength = checksum.algorithm === "sha256" ? 64 : 128;
  const pattern = new RegExp(`^[0-9a-fA-F]{${hexLength}}$`, "u");
  return pattern.test(trimmed) ? trimmed.toLowerCase() : null;
}

function isSafeArchiveEntryPath(entry: string): boolean {
  if (!entry || entry.includes("\\") || entry.startsWith("/") || entry.includes("\0")) {
    return false;
  }
  const trimmed = entry.replace(/\/+$/u, "");
  if (!trimmed) return false;
  const parts = trimmed.split("/");
  return !parts.some((part) => part === ".." || part === "." || part === "" || part.includes(":"));
}

/** Sums regular file byte sizes inside a directory tree without following symlinks. */
export const computeDirectoryBytes = Effect.fn(
  "ManagedBinaryArchiveInstaller.computeDirectoryBytes",
)(function* (
  directory: string,
): Effect.fn.Return<number, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(directory).pipe(Effect.orElseSucceed(() => false)))) {
    return 0;
  }
  const queue = [directory];
  let total = 0;
  while (queue.length > 0) {
    const current = queue.pop()!;
    const entries = yield* fs
      .readDirectory(current)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    for (const entry of entries) {
      const entryPath = path.join(current, entry);
      const info = yield* fs.stat(entryPath).pipe(Effect.option);
      if (Option.isNone(info)) continue;
      if (info.value.type === "Directory") {
        queue.push(entryPath);
      } else if (info.value.type === "File") {
        total += Number(info.value.size);
      }
    }
  }
  return total;
});

const pipeReadableToFile = (
  readable: NodeStream.Readable,
  targetPath: string,
  driver: string,
): Effect.Effect<void, ManagedCliInstallationError> =>
  Effect.callback<void, ManagedCliInstallationError>((resume) => {
    const writable = NodeFS.createWriteStream(targetPath, { flags: "wx", mode: 0o600 });
    let settled = false;
    const finish = (effect: Effect.Effect<void, ManagedCliInstallationError>) => {
      if (settled) return;
      settled = true;
      resume(effect);
    };
    const onError = (cause: unknown) => {
      readable.destroy();
      writable.destroy();
      finish(makeInstallError(driver, "extract", "Could not extract a zip entry.", cause));
    };
    readable.once("error", onError);
    writable.once("error", onError);
    writable.once("close", () => finish(Effect.void));
    readable.pipe(writable);
    return Effect.sync(() => {
      settled = true;
      readable.destroy();
      writable.destroy();
    });
  });

/** Extracts a `.zip` archive using pure-JS `yauzl` with strict path traversal & symlink checks. */
export const extractZipArchive = Effect.fn("ManagedBinaryArchiveInstaller.extractZipArchive")(
  function* (input: {
    readonly driver: string;
    readonly archivePath: string;
    readonly destination: string;
    readonly platform: NodeJS.Platform;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const resolvedDestination = path.resolve(input.destination);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const zip = yield* openZipArchive(input.archivePath, (detail, cause) =>
          makeInstallError(input.driver, "extract", detail, cause),
        );
        if (zip.entryCount > MAX_ARCHIVE_ENTRIES) {
          return yield* makeInstallError(
            input.driver,
            "extract",
            "The downloaded archive contains too many entries.",
          );
        }
        let processed = 0;
        while (true) {
          const entry = yield* zip.next;
          if (entry === null) break;
          processed++;
          if (processed > MAX_ARCHIVE_ENTRIES) {
            return yield* makeInstallError(
              input.driver,
              "extract",
              "The downloaded archive contains too many entries.",
            );
          }
          const rawName = entry.fileName;
          const isDirectory = rawName.endsWith("/");
          const normalized = rawName.replace(/^\.\//u, "");
          if (!normalized || normalized === "/") continue;
          if (!isSafeArchiveEntryPath(normalized)) {
            return yield* makeInstallError(
              input.driver,
              "extract",
              "The downloaded archive contains an unsafe path.",
            );
          }
          // Reject POSIX symlinks encoded in zip external attributes (S_IFLNK = 0o120000).
          const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000;
          if (unixMode === 0o120000) {
            return yield* makeInstallError(
              input.driver,
              "extract",
              "The downloaded archive contains an unsupported symlink entry.",
            );
          }
          const targetPath = path.resolve(resolvedDestination, normalized);
          if (
            targetPath !== resolvedDestination &&
            !targetPath.startsWith(`${resolvedDestination}${path.sep}`)
          ) {
            return yield* makeInstallError(
              input.driver,
              "extract",
              "The downloaded archive entry escapes the installation directory.",
            );
          }
          if (isDirectory) {
            yield* fs.makeDirectory(targetPath, { recursive: true });
            continue;
          }
          yield* fs.makeDirectory(path.dirname(targetPath), { recursive: true });
          yield* Effect.scoped(
            zip
              .streamEntry(entry)
              .pipe(
                Effect.flatMap((readable) =>
                  pipeReadableToFile(readable, targetPath, input.driver),
                ),
              ),
          );
          if (input.platform !== "win32") {
            const perms = (entry.externalFileAttributes >>> 16) & 0o777;
            if ((perms & 0o111) !== 0) {
              yield* fs.chmod(targetPath, perms | 0o700);
            }
          }
        }
      }),
    ).pipe(
      Effect.mapError(
        wrapInstallError(input.driver, "extract", "Could not extract the downloaded zip archive."),
      ),
    );
  },
);

const runExtractTar = Effect.fn("ManagedBinaryArchiveInstaller.extractTarGzArchive")(
  function* (input: {
    readonly driver: string;
    readonly archivePath: string;
    readonly destination: string;
    readonly platform: NodeJS.Platform;
    readonly environment: NodeJS.ProcessEnv;
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const tarCommand = cliArchiveTarCommand(input.platform, input.environment);
    const runTar = (args: ReadonlyArray<string>) =>
      spawner
        .string(
          ChildProcess.make(tarCommand, args, {
            env: input.environment,
            stdin: "ignore",
            stderr: "pipe",
          }),
        )
        .pipe(
          Effect.timeout(EXTRACT_TIMEOUT),
          Effect.mapError(
            wrapInstallError(input.driver, "extract", "Could not inspect or extract tar archive."),
          ),
        );
    const listRaw = yield* runTar(["-tzf", input.archivePath]);
    const verboseRaw = yield* runTar(["-tvzf", input.archivePath]);
    const entries = listRaw
      .trim()
      .split(/\r?\n/u)
      .filter((line) => line.length > 0);
    const verboseLines = verboseRaw
      .trim()
      .split(/\r?\n/u)
      .filter((line) => line.length > 0);
    if (
      entries.length === 0 ||
      entries.length > MAX_ARCHIVE_ENTRIES ||
      entries.length !== verboseLines.length ||
      verboseLines.some((line) => !["-", "d"].includes(line[0] ?? "")) ||
      entries.some((entry) => {
        const normalized = entry.replace(/^\.\//u, "");
        return normalized !== "" && normalized !== "." && !isSafeArchiveEntryPath(normalized);
      })
    ) {
      return yield* makeInstallError(
        input.driver,
        "extract",
        "The downloaded tar archive contains unsafe entries.",
      );
    }
    yield* runTar(["-xzf", input.archivePath, "-C", input.destination]);
  },
);

const locateExtractedExecutable = Effect.fn("ManagedBinaryArchiveInstaller.locateExecutable")(
  function* (input: {
    readonly driver: string;
    readonly root: string;
    readonly executableRelativePath?: string | undefined;
    readonly executableNames: ReadonlyArray<string>;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const realRoot = yield* fs.realPath(input.root);
    const verifyContainedFile = Effect.fn("ManagedBinaryArchiveInstaller.verifyContainedFile")(
      function* (candidate: string) {
        const info = yield* fs.stat(candidate).pipe(Effect.option);
        if (Option.isNone(info) || info.value.type !== "File" || Number(info.value.size) === 0) {
          return null;
        }
        const realCandidate = yield* fs.realPath(candidate).pipe(Effect.option);
        if (
          Option.isNone(realCandidate) ||
          !realCandidate.value.startsWith(`${realRoot}${path.sep}`)
        ) {
          return null;
        }
        return realCandidate.value;
      },
    );

    if (input.executableRelativePath) {
      const direct = path.join(input.root, ...input.executableRelativePath.split("/"));
      const verified = yield* verifyContainedFile(direct);
      if (verified !== null) {
        return {
          executablePath: verified,
          relativePath: path.relative(realRoot, verified).replaceAll("\\", "/"),
        };
      }
    }

    const wantedNames = new Set(input.executableNames.map((name) => name.toLowerCase()));
    const queue = [input.root];
    const matches: Array<{ readonly executablePath: string; readonly relativePath: string }> = [];
    while (queue.length > 0) {
      const current = queue.shift()!;
      const entries = (yield* fs.readDirectory(current)).toSorted();
      for (const entry of entries) {
        const full = path.join(current, entry);
        const info = yield* fs.stat(full).pipe(Effect.option);
        if (Option.isNone(info)) continue;
        if (info.value.type === "Directory") {
          queue.push(full);
          continue;
        }
        if (info.value.type === "File" && wantedNames.has(entry.toLowerCase())) {
          const verified = yield* verifyContainedFile(full);
          if (verified !== null) {
            matches.push({
              executablePath: verified,
              relativePath: path.relative(realRoot, verified).replaceAll("\\", "/"),
            });
          }
        }
      }
    }

    const chosen = matches[0];
    if (chosen === undefined) {
      return yield* makeInstallError(
        input.driver,
        "verify",
        `The downloaded ${input.driver} archive did not contain an executable (${input.executableNames.join(", ")}).`,
      );
    }
    return chosen;
  },
);

export interface ManagedCliInstallation {
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
  readonly managedDirectory: string;
  readonly isSupportedOnHost: boolean;
  readonly resolve: Effect.Effect<ManagedCliExecutable | null>;
  readonly managedRuntimeBytes: Effect.Effect<number | null>;
  readonly start: Effect.Effect<ProviderInstallState, ManagedCliInstallationError>;
  readonly cancel: (
    operationId: string,
  ) => Effect.Effect<ProviderInstallState, ManagedCliInstallationError>;
  readonly state: Effect.Effect<ProviderInstallState>;
  readonly changes: Stream.Stream<ProviderInstallState>;
  readonly checkForUpdate: Effect.Effect<void>;
  readonly remove: (
    protectedBinaryPaths?: ReadonlyArray<string>,
  ) => Effect.Effect<void, ManagedCliInstallationError>;
}

export interface ManagedCliInstallationSpec {
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
  readonly baseDir: string;
  readonly isSupportedOnHost: (platform: NodeJS.Platform, arch: string) => boolean;
  readonly resolveLatestRelease: (input: {
    readonly platform: NodeJS.Platform;
    readonly arch: string;
  }) => Effect.Effect<ManagedCliReleaseAsset, ManagedCliInstallationError, HttpClient.HttpClient>;
  readonly validate?: (
    executable: ManagedCliExecutable,
  ) => Effect.Effect<void, ManagedCliInstallationError>;
  readonly step?: ProviderInstallStep | undefined;
}

const isRunningPhase = (phase: ProviderInstallState["phase"]) =>
  phase === "downloading" || phase === "extracting" || phase === "verifying";

export const makeManagedBinaryArchiveInstaller = Effect.fn("makeManagedBinaryArchiveInstaller")(
  function* (spec: ManagedCliInstallationSpec) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const random = yield* SecureRandom.SecureRandom;
    const http = yield* HttpClient.HttpClient;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const serviceScope = yield* Effect.scope;
    const platform = yield* HostProcess.Platform;
    const arch = yield* HostProcess.Architecture;
    const environment = yield* HostProcess.Environment;

    const driverName = String(spec.driver);
    const supported = spec.isSupportedOnHost(platform, arch);
    const managedDirectory = path.join(spec.baseDir, "tools", driverName);
    const activePath = path.join(managedDirectory, "active.json");
    const gate = yield* Semaphore.make(1);
    const updateCheckGate = yield* Semaphore.make(1);
    let running: { readonly operationId: string; readonly fiber: Fiber.Fiber<void> } | undefined;
    let latestOffered: ManagedCliReleaseAsset | null = null;
    let latestCheckedAt: number | null = null;

    const stateRef = yield* SubscriptionRef.make<ProviderInstallState>({
      driver: spec.driver,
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

    const readCompletedRelease = Effect.fn("ManagedBinaryArchiveInstaller.readCompletedRelease")(
      function* (version: string) {
        const versionDir = path.join(managedDirectory, version);
        const recordPath = path.join(versionDir, ".install-complete.json");
        const raw = yield* fs.readFileString(recordPath);
        const record = yield* decodeInstalledRelease(raw);
        if (record.version !== version) {
          return yield* makeInstallError(
            driverName,
            "resolve",
            `The managed ${spec.displayName} installation record has the wrong version.`,
          );
        }
        const executablePath = path.join(versionDir, ...record.executableRelativePath.split("/"));
        const info = yield* fs.stat(executablePath);
        if (
          info.type !== "File" ||
          Number(info.size) === 0 ||
          (platform !== "win32" && (info.mode & 0o111) === 0)
        ) {
          return yield* makeInstallError(
            driverName,
            "resolve",
            `The managed ${spec.displayName} binary is missing or not executable.`,
          );
        }
        return {
          executablePath,
          version: record.version,
          managedVersionDirectory: versionDir,
          bytes: record.bytes,
        } satisfies ManagedCliExecutable;
      },
    );

    const resolveActive = Effect.gen(function* () {
      const raw = yield* fs.readFileString(activePath);
      const active = yield* decodeActiveRelease(raw);
      return yield* readCompletedRelease(active.version);
    }).pipe(Effect.orElseSucceed(() => null));

    const pruneInactiveVersions = Effect.gen(function* () {
      const active = yield* fs
        .readFileString(activePath)
        .pipe(Effect.flatMap(decodeActiveRelease), Effect.option);
      const activeVersion = Option.isSome(active) ? active.value.version : null;
      const entries = yield* fs
        .readDirectory(managedDirectory)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      for (const entry of entries) {
        if (entry === activeVersion || entry === "active.json" || entry.startsWith(".")) continue;
        yield* fs
          .remove(path.join(managedDirectory, entry), { recursive: true, force: true })
          .pipe(Effect.ignore);
      }
    }).pipe(Effect.ignore);

    const refreshLatestRelease = Effect.fn("ManagedBinaryArchiveInstaller.refreshLatestRelease")(
      function* (force: boolean) {
        if (!supported) {
          return yield* makeInstallError(
            driverName,
            "start",
            `${spec.displayName} is not supported on ${platform}-${arch}.`,
          );
        }
        const now = yield* Clock.currentTimeMillis;
        if (
          !force &&
          latestOffered !== null &&
          latestCheckedAt !== null &&
          now - latestCheckedAt < UPDATE_CHECK_INTERVAL_MS
        ) {
          return latestOffered;
        }
        const resolved = yield* spec
          .resolveLatestRelease({ platform, arch })
          .pipe(Effect.provideService(HttpClient.HttpClient, http));
        latestOffered = resolved;
        latestCheckedAt = now;
        yield* SubscriptionRef.update(stateRef, (current) => ({
          ...current,
          version: resolved.version,
          totalBytes: resolved.archiveBytes ?? current.totalBytes,
        }));
        return resolved;
      },
    );

    const checkForUpdate = updateCheckGate
      .withPermitsIfAvailable(1)(refreshLatestRelease(false).pipe(Effect.asVoid, Effect.ignore))
      .pipe(Effect.asVoid);

    const requireValidChecksum = (asset: ManagedCliReleaseAsset) => {
      if (asset.checksum === undefined) {
        return Effect.fail(
          makeInstallError(driverName, "verify", missingChecksumErrorMessage(spec.displayName)),
        );
      }
      const expectedHex = normalizeChecksumExpectedHex(asset.checksum);
      if (expectedHex === null) {
        return Effect.fail(
          makeInstallError(driverName, "verify", missingChecksumErrorMessage(spec.displayName)),
        );
      }
      return Effect.succeed({
        algorithm: asset.checksum.algorithm,
        expectedHex,
      });
    };

    const installAsset = Effect.fn("ManagedBinaryArchiveInstaller.installAsset")(
      function* (asset: ManagedCliReleaseAsset) {
        yield* decodeSafeVersion(asset.version).pipe(
          Effect.mapError(
            wrapInstallError(driverName, "verify", "The release version format is unsafe."),
          ),
        );
        const { algorithm: hashAlgorithm, expectedHex: expectedChecksumHex } =
          yield* requireValidChecksum(asset);

        yield* fs.makeDirectory(managedDirectory, { recursive: true });

        const destination = path.join(managedDirectory, asset.version);
        const activate = Effect.fn("ManagedBinaryArchiveInstaller.activate")(
          function* (executable: ManagedCliExecutable) {
            const tempDir = yield* fs.makeTempDirectoryScoped({
              directory: managedDirectory,
              prefix: ".active-",
            });
            const tempPointer = path.join(tempDir, "active.json");
            yield* fs.writeFileString(
              tempPointer,
              yield* encodeActiveRelease({ version: asset.version }),
              { flag: "wx", mode: 0o600 },
            );
            yield* fs.rename(tempPointer, activePath);
            yield* pruneInactiveVersions;
            const totalManagedBytes = yield* computeDirectoryBytes(managedDirectory).pipe(
              Effect.provideService(FileSystem.FileSystem, fs),
              Effect.provideService(Path.Path, path),
            );
            yield* SubscriptionRef.update(stateRef, (current): ProviderInstallState => ({
              ...current,
              phase: "succeeded",
              source: "managed",
              version: asset.version,
              installedVersion: asset.version,
              executablePath: executable.executablePath,
              managedRuntimeBytes: totalManagedBytes,
              canRemove: true,
              step: null,
              stepIndex: null,
              stepTotal: null,
              message: null,
            }));
          },
          Effect.scoped,
          Effect.uninterruptible,
        );

        if (yield* fs.exists(destination)) {
          const existing = yield* readCompletedRelease(asset.version).pipe(Effect.option);
          if (Option.isSome(existing)) {
            if (spec.validate) {
              yield* spec.validate(existing.value).pipe(Effect.timeout(VALIDATE_TIMEOUT));
            }
            yield* activate(existing.value);
            return;
          }
          yield* fs.remove(destination, { recursive: true, force: true });
        }

        const staging = yield* fs.makeTempDirectoryScoped({
          directory: managedDirectory,
          prefix: ".install-",
        });
        const downloadExt =
          asset.format === "zip" ? ".zip" : asset.format === "tar.gz" ? ".tar.gz" : ".bin";
        const downloadPath = path.join(staging, `download${downloadExt}`);
        const runtimeDir = path.join(staging, "runtime");
        yield* fs.makeDirectory(runtimeDir, { recursive: true });

        const hash = NodeCrypto.createHash(hashAlgorithm);
        const maxBytes = asset.archiveBytes ?? MAX_ARCHIVE_BYTES;
        let downloadedBytes = 0;
        let lastProgressAt = yield* Clock.currentTimeMillis;

        const response = yield* http
          .execute(HttpClientRequest.get(asset.url))
          .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
        const contentLengthHeader = response.headers["content-length"];
        const parsedHeaderBytes =
          contentLengthHeader !== undefined && /^\d+$/u.test(contentLengthHeader.trim())
            ? Number.parseInt(contentLengthHeader.trim(), 10)
            : null;
        const totalBytes = asset.archiveBytes ?? parsedHeaderBytes;
        if (totalBytes !== null) {
          yield* SubscriptionRef.update(stateRef, (current) => ({ ...current, totalBytes }));
        }

        yield* response.stream.pipe(
          Stream.tap((chunk) =>
            Effect.gen(function* () {
              downloadedBytes += chunk.byteLength;
              if (downloadedBytes > maxBytes) {
                return yield* makeInstallError(
                  driverName,
                  "download",
                  `The ${spec.displayName} download exceeded the maximum allowed size.`,
                );
              }
              hash.update(chunk);
              const now = yield* Clock.currentTimeMillis;
              if (now - lastProgressAt >= 250 || downloadedBytes === totalBytes) {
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

        if (
          asset.archiveBytes !== undefined &&
          asset.archiveBytes !== null &&
          downloadedBytes !== asset.archiveBytes
        ) {
          return yield* makeInstallError(
            driverName,
            "download",
            `The ${spec.displayName} download size did not match the expected release.`,
          );
        }

        const actualDigest = hash.digest("hex");
        if (actualDigest !== expectedChecksumHex) {
          return yield* makeInstallError(
            driverName,
            "verify",
            `The ${spec.displayName} download failed its ${hashAlgorithm.toUpperCase()} checksum verification. Nothing was installed.`,
          );
        }

        yield* SubscriptionRef.update(stateRef, (current): ProviderInstallState => ({
          ...current,
          downloadedBytes,
          phase: "extracting",
          message: `Extracting ${spec.displayName}.`,
        }));

        if (asset.format === "raw") {
          const targetName = asset.executableNames[0] ?? driverName;
          const targetPath = path.join(runtimeDir, targetName);
          yield* fs.rename(downloadPath, targetPath);
          if (platform !== "win32") {
            yield* fs.chmod(targetPath, 0o755);
          }
        } else if (asset.format === "zip") {
          yield* extractZipArchive({
            driver: driverName,
            archivePath: downloadPath,
            destination: runtimeDir,
            platform,
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          );
        } else {
          yield* runExtractTar({
            driver: driverName,
            archivePath: downloadPath,
            destination: runtimeDir,
            platform,
            environment,
          }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
        }

        yield* SubscriptionRef.update(stateRef, (current): ProviderInstallState => ({
          ...current,
          phase: "verifying",
          message: `Verifying ${spec.displayName}.`,
        }));

        const located = yield* locateExtractedExecutable({
          driver: driverName,
          root: runtimeDir,
          executableRelativePath: asset.executableRelativePath,
          executableNames: asset.executableNames,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        );

        if (platform !== "win32") {
          yield* fs.chmod(located.executablePath, 0o755);
        }

        const versionBytes = yield* computeDirectoryBytes(runtimeDir).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        );

        const stagedExecutable: ManagedCliExecutable = {
          executablePath: located.executablePath,
          version: asset.version,
          managedVersionDirectory: runtimeDir,
          bytes: versionBytes,
        };
        if (spec.validate) {
          yield* spec.validate(stagedExecutable).pipe(Effect.timeout(VALIDATE_TIMEOUT));
        }

        yield* fs.writeFileString(
          path.join(runtimeDir, ".install-complete.json"),
          yield* encodeInstalledRelease({
            version: asset.version,
            executableRelativePath: located.relativePath,
            checksumAlgorithm: hashAlgorithm,
            checksumDigest: actualDigest,
            bytes: versionBytes,
          }),
          { flag: "wx", mode: 0o600 },
        );

        const renameRuntime = fs.rename(runtimeDir, destination);
        yield* platform === "win32"
          ? renameRuntime.pipe(Effect.retry({ times: 10, schedule: Schedule.spaced("100 millis") }))
          : renameRuntime;

        const activatedExecutable = yield* readCompletedRelease(asset.version);
        yield* activate(activatedExecutable);
      },
      Effect.scoped,
      Effect.mapError(
        wrapInstallError(
          driverName,
          "install",
          `Could not install ${spec.displayName}. Check network connectivity and disk access, then try again.`,
        ),
      ),
    );

    const start = gate
      .withPermit(
        Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(stateRef);
          if (isRunningPhase(current.phase)) return current;
          if (!supported) {
            return yield* makeInstallError(
              driverName,
              "start",
              `${spec.displayName} is not supported on ${platform}-${arch}.`,
            );
          }
          const failBeforeStart = (error: ManagedCliInstallationError) =>
            SubscriptionRef.update(stateRef, (value): ProviderInstallState => ({
              ...value,
              phase: "failed",
              step: null,
              stepIndex: null,
              stepTotal: null,
              canRemove: value.installedVersion !== null,
              message: error.detail,
            })).pipe(Effect.andThen(Effect.fail(error)));

          const asset = yield* refreshLatestRelease(true).pipe(Effect.catch(failBeforeStart));
          yield* requireValidChecksum(asset).pipe(Effect.catch(failBeforeStart));
          const operationId = yield* random.uuidV4();
          const next: ProviderInstallState = {
            ...current,
            operationId,
            phase: "downloading",
            downloadedBytes: 0,
            totalBytes: asset.archiveBytes ?? null,
            version: asset.version,
            step: spec.step ?? "provider",
            stepIndex: 1,
            stepTotal: 1,
            message: `Downloading ${spec.displayName}.`,
          };
          yield* SubscriptionRef.set(stateRef, next);
          const work = installAsset(asset).pipe(
            Effect.onExit((exit) =>
              Exit.isFailure(exit)
                ? Effect.gen(function* () {
                    const remainingEntries = yield* fs
                      .readDirectory(managedDirectory)
                      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
                    if (remainingEntries.length === 0) {
                      yield* fs
                        .remove(managedDirectory, { recursive: true, force: true })
                        .pipe(Effect.ignore);
                    }
                    yield* SubscriptionRef.update(stateRef, (value) => {
                      if (value.operationId !== operationId || value.phase === "succeeded") {
                        return value;
                      }
                      const error = Cause.findErrorOption(exit.cause);
                      const cancelled = Cause.hasInterruptsOnly(exit.cause);
                      return {
                        ...value,
                        phase: cancelled ? "cancelled" : "failed",
                        step: null,
                        stepIndex: null,
                        stepTotal: null,
                        canRemove: value.installedVersion !== null || remainingEntries.length > 0,
                        message: cancelled
                          ? "Installation cancelled. The previous runtime is unchanged."
                          : Option.isSome(error)
                            ? error.value.detail
                            : `Could not finish installing ${spec.displayName}.`,
                      } satisfies ProviderInstallState;
                    });
                  })
                : Effect.void,
            ),
            Effect.ignoreCause,
            Effect.ensuring(
              Effect.sync(() => {
                if (running?.operationId === operationId) running = undefined;
              }),
            ),
          );
          const fiber = yield* Effect.forkIn(Effect.interruptible(work), serviceScope);
          running = { operationId, fiber };
          return next;
        }).pipe(Effect.uninterruptible),
      )
      .pipe(
        Effect.mapError(
          wrapInstallError(driverName, "start", `Could not start installing ${spec.displayName}.`),
        ),
      );

    const cancel = Effect.fn("ManagedBinaryArchiveInstaller.cancel")(function* (
      operationId: string,
    ) {
      return yield* gate.withPermit(
        Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(stateRef);
          if (current.operationId !== operationId) {
            return yield* makeInstallError(
              driverName,
              "cancel",
              "This installation is no longer current. Refresh its status before cancelling.",
            );
          }
          if (running?.operationId === operationId && isRunningPhase(current.phase)) {
            yield* Fiber.interrupt(running.fiber);
          }
          return yield* SubscriptionRef.get(stateRef);
        }),
      );
    });

    const remove = Effect.fn("ManagedBinaryArchiveInstaller.remove")(
      function* (protectedBinaryPaths: ReadonlyArray<string> = []) {
        yield* gate.withPermit(
          Effect.gen(function* () {
            if (isRunningPhase((yield* SubscriptionRef.get(stateRef)).phase)) {
              return yield* makeInstallError(
                driverName,
                "remove",
                `Wait for the running ${spec.displayName} installation to finish before removing it.`,
              );
            }
            const realManaged = yield* fs.realPath(managedDirectory).pipe(Effect.option);
            if (Option.isSome(realManaged)) {
              for (const binary of protectedBinaryPaths) {
                const resolved = yield* fs.realPath(binary).pipe(Effect.option);
                const candidate = Option.getOrElse(resolved, () => path.resolve(binary));
                if (candidate.startsWith(`${realManaged.value}${path.sep}`)) {
                  return yield* makeInstallError(
                    driverName,
                    "remove",
                    `A provider instance uses a custom path inside managed ${spec.displayName}. Clear that path before removing it.`,
                  );
                }
              }
            }
            yield* fs.remove(managedDirectory, { recursive: true, force: true });
            yield* SubscriptionRef.update(stateRef, (current): ProviderInstallState => ({
              ...current,
              operationId: null,
              phase: "idle",
              downloadedBytes: 0,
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
          }).pipe(Effect.uninterruptible),
        );
      },
      Effect.mapError(
        wrapInstallError(
          driverName,
          "remove",
          `Could not remove the managed ${spec.displayName} runtime.`,
        ),
      ),
    );

    // Boot-time hydration: clean stale staging dirs and load active release if already installed.
    yield* Effect.gen(function* () {
      let hasManagedDir = false;
      if (yield* fs.exists(managedDirectory)) {
        const now = yield* Clock.currentTimeMillis;
        for (const entry of yield* fs.readDirectory(managedDirectory)) {
          if (entry.startsWith(".install-") || entry.startsWith(".active-")) {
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
        hasManagedDir = (yield* fs.readDirectory(managedDirectory)).length > 0;
      }
      const active = yield* resolveActive;
      const totalBytes = hasManagedDir
        ? yield* computeDirectoryBytes(managedDirectory).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          )
        : null;
      if (active !== null) {
        yield* SubscriptionRef.update(stateRef, (current): ProviderInstallState => ({
          ...current,
          phase: "succeeded",
          source: "managed",
          version: active.version,
          installedVersion: active.version,
          executablePath: active.executablePath,
          managedRuntimeBytes: totalBytes,
          canRemove: true,
        }));
      } else if (hasManagedDir) {
        yield* SubscriptionRef.update(stateRef, (current) => ({
          ...current,
          managedRuntimeBytes: totalBytes,
          canRemove: true,
        }));
      }
    }).pipe(Effect.ignore);

    return {
      driver: spec.driver,
      displayName: spec.displayName,
      managedDirectory,
      isSupportedOnHost: supported,
      resolve: resolveActive,
      managedRuntimeBytes: SubscriptionRef.get(stateRef).pipe(
        Effect.map((current) => current.managedRuntimeBytes ?? null),
      ),
      start,
      cancel,
      state: SubscriptionRef.get(stateRef),
      changes: SubscriptionRef.changes(stateRef),
      checkForUpdate,
      remove,
    } satisfies ManagedCliInstallation;
  },
);
