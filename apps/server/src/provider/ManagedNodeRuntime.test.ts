// @effect-diagnostics nodeBuiltinImport:off - NodeCrypto/zlib/child_process build local fixture archives.
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstallState,
  type ServerSettings,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";

import {
  makeManagedNodeRuntime,
  managedNodeArchiveSpec,
  withManagedNodePath,
} from "./ManagedNodeRuntime.ts";

function sha256Hex(data: Uint8Array): string {
  return NodeCrypto.createHash("sha256").update(data).digest("hex");
}

function buildMinimalZip(
  entries: ReadonlyArray<{ readonly name: string; readonly content: Uint8Array }>,
): Uint8Array {
  const localParts: Array<Buffer> = [];
  const centralParts: Array<Buffer> = [];
  let offset = 0;

  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Uint8Array): number => {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc = crcTable[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const data = Buffer.from(entry.content);
    const crc = crc32(data);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, nameBytes, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBytes);

    offset += localHeader.length + nameBytes.length + data.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDir.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return new Uint8Array(Buffer.concat([...localParts, centralDir, endRecord]));
}

describe("ManagedNodeRuntime", () => {
  it("resolves official portable archive specs for macOS, Linux, and Windows", () => {
    expect(managedNodeArchiveSpec("darwin", "arm64", "22.16.0")?.archiveName).toBe(
      "node-v22.16.0-darwin-arm64.tar.gz",
    );
    expect(managedNodeArchiveSpec("linux", "x64", "22.16.0")?.archiveName).toBe(
      "node-v22.16.0-linux-x64.tar.gz",
    );
    expect(managedNodeArchiveSpec("win32", "x64", "22.16.0")).toMatchObject({
      archiveName: "node-v22.16.0-win-x64.zip",
      format: "zip",
      nodeExecutableName: "node.exe",
      npmExecutableName: "npm.cmd",
    });
    expect(managedNodeArchiveSpec("freebsd" as NodeJS.Platform, "x64", "22.16.0")).toBeUndefined();
  });

  it("prepends managed Node to child env PATH without mutating process.env.PATH", () => {
    const beforePath = process.env.PATH;
    const childEnv = withManagedNodePath({ PATH: "/usr/bin" }, "/silan/tools/node/bin", "linux");
    expect(childEnv.PATH).toBe("/silan/tools/node/bin:/usr/bin");
    expect(process.env.PATH).toBe(beforePath);
  });

  it.live("downloads, verifies SHASUMS256, extracts tar.gz, and enforces ref-counted cleanup", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-managed-node-test-" });
      const baseDir = path.join(root, "base");
      const cacheDir = path.join(root, "cache");
      const fixtureDir = path.join(root, "fixture");
      const version = "22.16.0";
      const stem = `node-v${version}-linux-x64`;
      const binDir = path.join(fixtureDir, stem, "bin");
      yield* fs.makeDirectory(binDir, { recursive: true });
      yield* fs.writeFileString(path.join(binDir, "node"), "#!/bin/sh\necho v22.16.0\n");
      yield* fs.writeFileString(path.join(binDir, "npm"), "#!/bin/sh\necho 10.9.2\n");
      yield* fs.chmod(path.join(binDir, "node"), 0o755);
      yield* fs.chmod(path.join(binDir, "npm"), 0o755);

      const archivePath = path.join(root, `${stem}.tar.gz`);
      NodeChildProcess.execFileSync("tar", ["-czf", archivePath, "-C", fixtureDir, stem]);
      const archiveBytes = yield* fs.readFile(archivePath);
      const digest = sha256Hex(archiveBytes);

      const http = HttpClient.make((request) => {
        if (request.url.endsWith("/SHASUMS256.txt")) {
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(`${digest}  ${stem}.tar.gz\n`, { status: 200 }),
            ),
          );
        }
        if (request.url.endsWith(`/${stem}.tar.gz`)) {
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(new Uint8Array(archiveBytes), {
                status: 200,
                headers: { "content-length": String(archiveBytes.byteLength) },
              }),
            ),
          );
        }
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response("Not found", { status: 404 })),
        );
      });

      const runtime = yield* makeManagedNodeRuntime({
        baseDir,
        providerStatusCacheDir: cacheDir,
        version,
        distBaseUrl: "https://node.test/dist",
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Architecture, "x64"),
      );

      expect(runtime.isSupported).toBe(true);
      expect(yield* runtime.resolveInstalled).toBeNull();

      const installed = yield* runtime.ensureInstalled;
      expect(installed.version).toBe(version);
      expect(yield* fs.exists(installed.nodeExecutablePath)).toBe(true);
      expect(yield* fs.exists(installed.npmExecutablePath)).toBe(true);

      const state = yield* runtime.state;
      expect(state).toMatchObject({
        phase: "succeeded",
        source: "managed",
        installedVersion: version,
        step: "node",
        stepIndex: 1,
        stepTotal: 2,
      } satisfies Partial<ProviderInstallState>);

      // Ref-counting: keep managed Node while an npx ACP agent receipt exists.
      const receiptsDir = path.join(cacheDir, "acp-registry", "package-installs");
      yield* fs.makeDirectory(receiptsDir, { recursive: true });
      const receiptPath = path.join(receiptsDir, "agent-a-0123456789abcdef.json");
      yield* fs.writeFileString(
        receiptPath,
        JSON.stringify({ agentId: "agent-a", distribution: "npx" }),
      );
      const settingsWithAgent: ServerSettings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [ProviderInstanceId.make("acp_agent_a")]: {
            driver: ProviderDriverKind.make("acpRegistry"),
            config: { source: "registry", agentId: "agent-a" },
          },
        },
      };
      expect(yield* runtime.removeIfUnused(settingsWithAgent)).toEqual({ removed: false });
      expect(yield* fs.exists(runtime.managedDirectory)).toBe(true);

      // Once the last npx agent receipt is removed, managed Node is cleaned up.
      yield* fs.remove(receiptPath);
      expect(yield* runtime.removeIfUnused(DEFAULT_SERVER_SETTINGS)).toEqual({ removed: true });
      expect(yield* fs.exists(runtime.managedDirectory)).toBe(false);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
    ),
  );

  it.effect("extracts Windows zip fixtures and rejects SHA-256 checksum mismatches", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-managed-node-win-test-" });
      const version = "22.16.0";
      const stem = `node-v${version}-win-x64`;
      const zipBytes = buildMinimalZip([
        { name: `${stem}/node.exe`, content: Buffer.from("fake-node-exe") },
        { name: `${stem}/npm.cmd`, content: Buffer.from("@echo off\r\n") },
      ]);
      const validDigest = sha256Hex(zipBytes);

      const missingChecksumsHttp = HttpClient.make((request) => {
        if (request.url.endsWith("/SHASUMS256.txt")) {
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("Not found", { status: 404 })),
          );
        }
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(new Uint8Array(zipBytes), { status: 200 }),
          ),
        );
      });
      const missingRuntime = yield* makeManagedNodeRuntime({
        baseDir: path.join(root, "missing-checksum-base"),
        providerStatusCacheDir: path.join(root, "missing-checksum-cache"),
        version,
        distBaseUrl: "https://node.test/dist",
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, missingChecksumsHttp),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostProcess.Architecture, "x64"),
      );
      const missingFailure = yield* Effect.flip(missingRuntime.ensureInstalled);
      expect(missingFailure.detail).toContain("SHASUMS256.txt");
      expect(yield* fs.exists(missingRuntime.managedDirectory)).toBe(false);
      expect(yield* missingRuntime.resolveInstalled).toBeNull();

      const badHttp = HttpClient.make((request) => {
        if (request.url.endsWith("/SHASUMS256.txt")) {
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(`${"0".repeat(64)}  ${stem}.zip\n`, { status: 200 }),
            ),
          );
        }
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(new Uint8Array(zipBytes), { status: 200 }),
          ),
        );
      });

      const badRuntime = yield* makeManagedNodeRuntime({
        baseDir: path.join(root, "bad-base"),
        providerStatusCacheDir: path.join(root, "bad-cache"),
        version,
        distBaseUrl: "https://node.test/dist",
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, badHttp),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostProcess.Architecture, "x64"),
      );
      const failure = yield* Effect.flip(badRuntime.ensureInstalled);
      expect(failure.detail).toContain("SHA-256");
      expect(yield* badRuntime.resolveInstalled).toBeNull();

      const goodHttp = HttpClient.make((request) => {
        if (request.url.endsWith("/SHASUMS256.txt")) {
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(`${validDigest}  ${stem}.zip\n`, { status: 200 }),
            ),
          );
        }
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(new Uint8Array(zipBytes), { status: 200 }),
          ),
        );
      });

      const goodRuntime = yield* makeManagedNodeRuntime({
        baseDir: path.join(root, "good-base"),
        providerStatusCacheDir: path.join(root, "good-cache"),
        version,
        distBaseUrl: "https://node.test/dist",
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, goodHttp),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostProcess.Architecture, "x64"),
      );
      const installed = yield* goodRuntime.ensureInstalled;
      expect(installed.nodeExecutablePath.endsWith("node.exe")).toBe(true);
      expect(installed.npmExecutablePath.endsWith("npm.cmd")).toBe(true);
      const states = yield* Stream.runCollect(goodRuntime.changes.pipe(Stream.take(1)));
      expect(Array.from(states)[0]?.phase).toBe("succeeded");
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
    ),
  );
});
