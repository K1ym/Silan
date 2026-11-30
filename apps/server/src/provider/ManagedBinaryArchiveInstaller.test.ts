// @effect-diagnostics nodeBuiltinImport:off - Tests create local archives and digests without network access.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Cause from "effect/Cause";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as NodeCryptoPlatform from "@effect/platform-node/NodeCrypto";

import {
  makeManagedBinaryArchiveInstaller,
  normalizeChecksumExpectedHex,
  type ManagedCliInstallation,
  type ManagedCliReleaseAsset,
} from "./ManagedBinaryArchiveInstaller.ts";
import {
  resolveClaudeReleaseAsset,
  resolveFxReleaseAsset,
  resolveGrokReleaseAsset,
  resolveKiroReleaseAsset,
  resolveMuseReleaseAsset,
  resolveOpenCodeReleaseAsset,
  resolvePiReleaseAsset,
} from "./ManagedCliReleaseResolvers.ts";

const sha256Hex = (bytes: Uint8Array) =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const sha512Sri = (bytes: Uint8Array) =>
  `sha512-${NodeCrypto.createHash("sha512").update(bytes).digest("base64")}`;

/** Minimal uncompressed ZIP writer (STORE method 0) so tests stay pure JS with no external `zip` binary. */
function makeStoredZip(
  entries: ReadonlyArray<{
    readonly name: string;
    readonly bytes: Uint8Array;
    readonly mode?: number;
  }>,
): Uint8Array {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (data: Uint8Array) => {
    let c = 0xffffffff;
    for (const b of data) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = new TextEncoder().encode(entry.name);
    const crc = crc32(entry.bytes);
    const size = entry.bytes.byteLength;

    const localHeader = Buffer.alloc(30 + nameBytes.byteLength);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBytes.byteLength, 26);
    localHeader.writeUInt16LE(0, 28);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, entry.bytes);

    const centralHeader = Buffer.alloc(46 + nameBytes.byteLength);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE((3 << 8) | 20, 4); // Unix creator for POSIX permissions
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBytes.byteLength, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    const unixMode = (0o100000 | (entry.mode ?? 0o755)) << 16;
    centralHeader.writeUInt32LE(unixMode >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralHeader.set(nameBytes, 46);
    centralParts.push(centralHeader);

    offset += localHeader.byteLength + size;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.byteLength, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

const awaitTerminal = (installer: ManagedCliInstallation, operationId: string) =>
  installer.changes.pipe(
    Stream.filter(
      (state) =>
        state.operationId !== operationId ||
        state.phase === "succeeded" ||
        state.phase === "failed" ||
        state.phase === "cancelled",
    ),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

describe("ManagedBinaryArchiveInstaller", () => {
  it("normalizes hex and SRI checksum formats", () => {
    const bytes = new TextEncoder().encode("hello-silan");
    const hex256 = sha256Hex(bytes);
    const sri512 = sha512Sri(bytes);
    const hex512 = NodeCrypto.createHash("sha512").update(bytes).digest("hex");

    assert.equal(
      normalizeChecksumExpectedHex({ algorithm: "sha256", value: hex256.toUpperCase() }),
      hex256,
    );
    assert.equal(normalizeChecksumExpectedHex({ algorithm: "sha512", value: sri512 }), hex512);
    assert.equal(
      normalizeChecksumExpectedHex({
        algorithm: "sha512",
        value: `SHA512-${sri512.slice("sha512-".length)}`,
      }),
      hex512,
    );
    assert.isNull(normalizeChecksumExpectedHex({ algorithm: "sha256", value: "not-hex" }));
    assert.isNull(normalizeChecksumExpectedHex({ algorithm: "sha512", value: "sha512-!!!bad!!!" }));
    assert.isNull(
      normalizeChecksumExpectedHex({
        algorithm: "sha512",
        value: `sha512-!${sri512.slice("sha512-".length)}!`,
      }),
    );
  });

  it.effect(
    "installs, updates (pruning old version), reports size, and uninstalls a raw binary without touching auth dirs",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "silan-managed-raw-" });
        const baseDir = path.join(tempRoot, "silan-data");
        const fakeClaudeAuthDir = path.join(tempRoot, ".claude");
        yield* fs.makeDirectory(fakeClaudeAuthDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(fakeClaudeAuthDir, "credentials.json"),
          '{"token":"keep"}',
        );

        const v1Bytes = new TextEncoder().encode("#!/bin/sh\necho claude 1.0.0\n");
        const v2Bytes = new TextEncoder().encode("#!/bin/sh\necho claude 2.0.0\n# extra bytes");
        let currentRelease: ManagedCliReleaseAsset = {
          version: "1.0.0",
          url: "https://downloads.test/claude-1.0.0",
          format: "raw",
          executableNames: ["claude"],
          checksum: { algorithm: "sha256", value: sha256Hex(v1Bytes) },
          archiveBytes: v1Bytes.byteLength,
        };

        const httpLayer = Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  (request.url.endsWith("2.0.0") ? v2Bytes : v1Bytes).buffer as ArrayBuffer,
                ),
              ),
            ),
          ),
        );

        const installer = yield* makeManagedBinaryArchiveInstaller({
          driver: ProviderDriverKind.make("claudeAgent"),
          displayName: "Claude Code",
          baseDir,
          isSupportedOnHost: () => true,
          resolveLatestRelease: () => Effect.succeed(currentRelease),
        }).pipe(Effect.provide(httpLayer));

        const started = yield* installer.start;
        assert.equal(started.phase, "downloading");
        assert.equal(started.step, "provider");
        assert.equal(started.stepIndex, 1);
        assert.equal(started.stepTotal, 1);

        const done = yield* awaitTerminal(installer, started.operationId!);
        assert.equal(done.phase, "succeeded");
        assert.equal(done.source, "managed");
        assert.equal(done.installedVersion, "1.0.0");
        assert.isTrue(done.canRemove);
        assert.isTrue((done.managedRuntimeBytes ?? 0) >= v1Bytes.byteLength);

        const resolved = yield* installer.resolve;
        assert.isNotNull(resolved);
        assert.equal(resolved!.version, "1.0.0");

        // Update to 2.0.0 and verify old 1.0.0 directory is pruned.
        currentRelease = {
          version: "2.0.0",
          url: "https://downloads.test/claude-2.0.0",
          format: "raw",
          executableNames: ["claude"],
          checksum: { algorithm: "sha256", value: sha256Hex(v2Bytes) },
          archiveBytes: v2Bytes.byteLength,
        };
        const updateStart = yield* installer.start;
        const updated = yield* awaitTerminal(installer, updateStart.operationId!);
        assert.equal(updated.phase, "succeeded");
        assert.equal(updated.installedVersion, "2.0.0");
        assert.isFalse(yield* fs.exists(path.join(installer.managedDirectory, "1.0.0")));
        assert.isTrue(yield* fs.exists(path.join(installer.managedDirectory, "2.0.0")));

        // Uninstall removes only Silan's tools dir and leaves auth dir completely intact.
        yield* installer.remove();
        const afterRemove = yield* installer.state;
        assert.equal(afterRemove.phase, "idle");
        assert.isFalse(afterRemove.canRemove);
        assert.isNull(afterRemove.managedRuntimeBytes);
        assert.isFalse(yield* fs.exists(installer.managedDirectory));
        assert.equal(
          yield* fs.readFileString(path.join(fakeClaudeAuthDir, "credentials.json")),
          '{"token":"keep"}',
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCryptoPlatform.layer)),
      ),
  );

  it.effect(
    "extracts zip archives via yauzl with SHA-256 verification and rejects missing or mismatched checksums",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "silan-managed-zip-" });
        const binBytes = new TextEncoder().encode("#!/bin/sh\necho opencode 2.1.0\n");
        const zipBytes = makeStoredZip([{ name: "bin/opencode", bytes: binBytes, mode: 0o755 }]);

        let expectedHash: string | undefined = undefined;
        let downloadRequests = 0;
        const httpLayer = Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            downloadRequests += 1;
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response(new Uint8Array(zipBytes))),
            );
          }),
        );

        const installer = yield* makeManagedBinaryArchiveInstaller({
          driver: ProviderDriverKind.make("opencode"),
          displayName: "OpenCode",
          baseDir,
          isSupportedOnHost: () => true,
          resolveLatestRelease: () =>
            Effect.succeed({
              version: "2.1.0",
              url: "https://downloads.test/opencode.zip",
              format: "zip",
              executableNames: ["opencode"],
              ...(expectedHash === undefined
                ? {}
                : { checksum: { algorithm: "sha256" as const, value: expectedHash } }),
            }),
        }).pipe(Effect.provide(httpLayer));

        // Missing checksum must be refused before downloading or writing anything to disk,
        // while persisting the failure state so inline recovery guidance stays visible.
        const missingExit = yield* Effect.exit(installer.start);
        assert.isTrue(Exit.isFailure(missingExit));
        if (Exit.isFailure(missingExit)) {
          const error = Cause.findErrorOption(missingExit.cause);
          assert.isTrue(Option.isSome(error));
          if (Option.isSome(error)) {
            assert.include(error.value.detail, "checksum");
            assert.include(error.value.detail, "custom");
          }
        }
        const missingState = yield* installer.state;
        assert.equal(missingState.phase, "failed");
        assert.isFalse(missingState.canRemove);
        assert.include(missingState.message ?? "", "checksum");
        assert.equal(downloadRequests, 0);
        assert.isFalse(yield* fs.exists(installer.managedDirectory));
        assert.isNull(yield* installer.resolve);

        // Wrong checksum must fail, install nothing, clean up empty dir, and keep canRemove false.
        expectedHash = "0".repeat(64);
        const badStart = yield* installer.start;
        const badDone = yield* awaitTerminal(installer, badStart.operationId!);
        assert.equal(badDone.phase, "failed");
        assert.isFalse(badDone.canRemove);
        assert.include(badDone.message ?? "", "checksum");
        assert.isFalse(yield* fs.exists(installer.managedDirectory));
        assert.isNull(yield* installer.resolve);

        // Matching checksum succeeds via pure-JS yauzl extraction.
        expectedHash = sha256Hex(zipBytes);
        const okStart = yield* installer.start;
        const okDone = yield* awaitTerminal(installer, okStart.operationId!);
        assert.equal(okDone.phase, "succeeded", okDone.message ?? undefined);
        const resolved = yield* installer.resolve;
        assert.isNotNull(resolved);
        assert.equal(path.basename(resolved!.executablePath), "opencode");
      }).pipe(
        Effect.scoped,
        Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCryptoPlatform.layer)),
      ),
  );

  it.effect("verifies SHA-512 SRI integrity and extracts tar.gz archives", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "silan-managed-tgz-" });
      const srcDir = path.join(tempRoot, "src");
      const baseDir = path.join(tempRoot, "base");
      yield* fs.makeDirectory(path.join(srcDir, "package", "bin"), { recursive: true });
      const grokBin = path.join(srcDir, "package", "bin", "grok");
      yield* fs.writeFileString(grokBin, "#!/bin/sh\necho grok 1.4.0\n");
      yield* fs.chmod(grokBin, 0o755);
      const tgzPath = path.join(tempRoot, "grok.tgz");
      yield* spawner.string(
        ChildProcess.make("tar", ["-czf", tgzPath, "-C", srcDir, "package"], { stdin: "ignore" }),
      );
      const tgzBytes = yield* fs.readFile(tgzPath);

      const httpLayer = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response(tgzBytes.buffer as ArrayBuffer)),
          ),
        ),
      );

      const installer = yield* makeManagedBinaryArchiveInstaller({
        driver: ProviderDriverKind.make("grok"),
        displayName: "Grok",
        baseDir,
        isSupportedOnHost: () => true,
        resolveLatestRelease: () =>
          Effect.succeed({
            version: "1.4.0",
            url: "https://registry.test/grok-1.4.0.tgz",
            format: "tar.gz",
            executableNames: ["grok"],
            checksum: { algorithm: "sha512", value: sha512Sri(tgzBytes) },
          }),
      }).pipe(Effect.provide(httpLayer));

      const started = yield* installer.start;
      const done = yield* awaitTerminal(installer, started.operationId!);
      assert.equal(done.phase, "succeeded");
      const resolved = yield* installer.resolve;
      assert.isNotNull(resolved);
      assert.equal(path.basename(resolved!.executablePath), "grok");
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCryptoPlatform.layer)),
    ),
  );
});

describe("ManagedCliReleaseResolvers", () => {
  const withMockHttp = (handler: (url: string) => Response) =>
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, handler(request.url))),
      ),
    );

  it.effect(
    "resolves official release metadata for Claude, OpenCode, Pi, Grok, Muse, fx, and Kiro",
    () =>
      Effect.gen(function* () {
        const dummyHash = "a".repeat(64);
        const dummySri = `sha512-${Buffer.alloc(64, 1).toString("base64")}`;
        const mockHttp = withMockHttp((url) => {
          if (url.endsWith("/claude-code-releases/latest")) return new Response("2.3.4\n");
          if (url.endsWith("/claude-code-releases/2.3.4/manifest.json")) {
            return Response.json({
              platforms: { "linux-x64": { checksum: dummyHash, size: 12345 } },
            });
          }
          if (url.includes("anomalyco/opencode")) {
            return Response.json({
              tag_name: "v2.5.0",
              assets: [
                {
                  name: "opencode-linux-x64.tar.gz",
                  browser_download_url: "https://github.test/opencode-linux-x64.tar.gz",
                  size: 555,
                  digest: `sha256:${dummyHash}`,
                },
              ],
            });
          }
          if (url.includes("earendil-works/pi")) {
            return Response.json({
              tag_name: "v0.9.1",
              assets: [
                {
                  name: "pi-windows-x64.zip",
                  browser_download_url: "https://github.test/pi-windows-x64.zip",
                  size: 999,
                },
                {
                  name: "SHA256SUMS",
                  browser_download_url: "https://github.test/SHA256SUMS",
                },
              ],
            });
          }
          if (url === "https://github.test/SHA256SUMS") {
            return new Response(`${dummyHash}  pi-windows-x64.zip\n`);
          }
          if (url.includes("registry.npmjs.org")) {
            return Response.json({
              version: "1.2.0",
              dist: { tarball: "https://registry.test/grok.tgz", integrity: dummySri },
            });
          }
          if (url.includes("api.meta.ai/muse-code")) {
            return Response.json({
              version: "1.4.6-R1",
              sha256: { "muse-x86-linux": dummyHash },
            });
          }
          if (url === "https://releases.fx.sh/latest.txt") return new Response("0.18.0\n");
          if (url.endsWith(".sha256"))
            return new Response(`${dummyHash}  fx-linux-x86_64.tar.gz\n`);
          if (url.includes("kiro.dev")) {
            return Response.json({
              version: "1.9.0",
              packages: [
                {
                  os: "linux",
                  architecture: "x86_64",
                  download: "kiro-cli-linux-x86_64.tar.gz",
                  sha256: dummyHash,
                  size: 777,
                },
              ],
            });
          }
          return new Response("not found", { status: 404 });
        });

        const claude = yield* resolveClaudeReleaseAsset({ platform: "linux", arch: "x64" }).pipe(
          Effect.provide(mockHttp),
        );
        assert.equal(claude.format, "raw");
        assert.equal(claude.checksum?.value, dummyHash);

        const opencode = yield* resolveOpenCodeReleaseAsset({
          platform: "linux",
          arch: "x64",
        }).pipe(Effect.provide(mockHttp));
        assert.equal(opencode.format, "tar.gz");
        assert.equal(opencode.checksum?.value, dummyHash);

        const pi = yield* resolvePiReleaseAsset({ platform: "win32", arch: "x64" }).pipe(
          Effect.provide(mockHttp),
        );
        assert.equal(pi.format, "zip");
        assert.equal(pi.checksum?.value, dummyHash);

        const grok = yield* resolveGrokReleaseAsset({ platform: "darwin", arch: "arm64" }).pipe(
          Effect.provide(mockHttp),
        );
        assert.equal(grok.format, "tar.gz");
        assert.equal(grok.checksum?.algorithm, "sha512");
        assert.equal(
          normalizeChecksumExpectedHex(grok.checksum!),
          Buffer.alloc(64, 1).toString("hex"),
        );

        const muse = yield* resolveMuseReleaseAsset({ platform: "linux", arch: "x64" }).pipe(
          Effect.provide(mockHttp),
        );
        assert.equal(muse.format, "raw");
        assert.equal(muse.checksum?.value, dummyHash);

        const fxLinux = yield* resolveFxReleaseAsset({ platform: "linux", arch: "x64" }).pipe(
          Effect.provide(mockHttp),
        );
        assert.equal(fxLinux.version, "0.18.0");
        assert.equal(fxLinux.checksum?.value, dummyHash);

        const fxWin = yield* resolveFxReleaseAsset({ platform: "win32", arch: "x64" }).pipe(
          Effect.provide(mockHttp),
          Effect.flip,
        );
        assert.include(fxWin.detail, "macOS and Linux");

        const kiro = yield* resolveKiroReleaseAsset({ platform: "linux", arch: "x64" }).pipe(
          Effect.provide(mockHttp),
        );
        assert.equal(kiro.version, "1.9.0");
        assert.equal(kiro.checksum?.value, dummyHash);

        // Missing upstream checksums must be rejected by every resolver instead of silently downgrading.
        const noChecksumHttp = withMockHttp((url) => {
          if (url.includes("registry.npmjs.org")) {
            return Response.json({
              version: "1.2.0",
              dist: { tarball: "https://registry.test/grok.tgz" },
            });
          }
          if (url.includes("api.meta.ai/muse-code")) {
            return Response.json({ version: "1.4.6-R1" });
          }
          if (url === "https://releases.fx.sh/latest.txt") return new Response("0.18.0\n");
          if (url.includes("kiro.dev")) {
            return Response.json({
              version: "1.9.0",
              packages: [
                {
                  os: "linux",
                  architecture: "x86_64",
                  download: "kiro-cli-linux-x86_64.tar.gz",
                },
              ],
            });
          }
          return new Response("not found", { status: 404 });
        });
        for (const err of [
          yield* resolveGrokReleaseAsset({ platform: "darwin", arch: "arm64" }).pipe(
            Effect.provide(noChecksumHttp),
            Effect.flip,
          ),
          yield* resolveMuseReleaseAsset({ platform: "linux", arch: "x64" }).pipe(
            Effect.provide(noChecksumHttp),
            Effect.flip,
          ),
          yield* resolveFxReleaseAsset({ platform: "linux", arch: "x64" }).pipe(
            Effect.provide(noChecksumHttp),
            Effect.flip,
          ),
          yield* resolveKiroReleaseAsset({ platform: "linux", arch: "x64" }).pipe(
            Effect.provide(noChecksumHttp),
            Effect.flip,
          ),
        ]) {
          assert.include(err.detail, "checksum");
        }
      }),
  );
});
