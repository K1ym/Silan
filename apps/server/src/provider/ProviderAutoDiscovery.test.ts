import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ManagedPolicyDocument,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeProviderAutoDiscovery } from "./ProviderAutoDiscovery.ts";

const makeExecutable = Effect.fn("ProviderAutoDiscovery.test.makeExecutable")(function* (
  filePath: string,
  platform: NodeJS.Platform,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
  yield* fs.writeFileString(filePath, "#!/bin/sh\necho ok\n");
  if (platform !== "win32") {
    yield* fs.chmod(filePath, 0o755);
  }
});

describe("ProviderAutoDiscovery", () => {
  it.effect(
    "discovers local CLIs from PATH and common dirs, skips managed tools/unsupported OS/policy-disallowed drivers, honors dismissals, and emits acknowledgeable notices",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-auto-discovery-" });
        const homeDir = path.join(root, "home");
        const pathBinDir = path.join(root, "path-bin");
        const managedToolsDir = path.join(root, "silan-base", "tools");

        // Install opencode on PATH, pi in ~/.pi/agent/bin, claude in ~/.local/bin,
        // grok ONLY inside managed tools (must NOT count as local!), and muse (disallowed by policy).
        const opencodeBin = path.join(pathBinDir, "opencode");
        const piBin = path.join(homeDir, ".pi", "agent", "bin", "pi");
        const claudeBin = path.join(homeDir, ".local", "bin", "claude");
        const managedGrokBin = path.join(managedToolsDir, "grok", "1.0.0", "grok");
        const museBin = path.join(pathBinDir, "muse");
        const kiroBin = path.join(pathBinDir, "kiro-cli");

        yield* makeExecutable(opencodeBin, "linux");
        yield* makeExecutable(piBin, "linux");
        yield* makeExecutable(claudeBin, "linux");
        yield* makeExecutable(managedGrokBin, "linux");
        yield* makeExecutable(museBin, "linux");

        // Pre-configure kiro as explicitly disabled -> auto-discovery must NOT re-enable it.
        const kiroId = ProviderInstanceId.make("kiro");
        const opencodeId = ProviderInstanceId.make("opencode");
        const piId = ProviderInstanceId.make("pi");
        const policyDoc: ManagedPolicyDocument = {
          schemaVersion: 1,
          organization: "TestOrg",
          limits: {
            providers: {
              allowedDrivers: [
                ProviderDriverKind.make("codex"),
                ProviderDriverKind.make("claudeAgent"),
                ProviderDriverKind.make("opencode"),
                ProviderDriverKind.make("pi"),
                ProviderDriverKind.make("kiro"),
                ProviderDriverKind.make("fx"),
              ],
            },
          },
        };
        const policyLayer = Layer.effect(
          ManagedPolicy.ManagedPolicy,
          ManagedPolicy.fromDocument("/test/policy.json", policyDoc),
        );
        const settingsLayer = ServerSettings.layerTest({
          providerInstances: {
            [kiroId]: {
              driver: ProviderDriverKind.make("kiro"),
              enabled: false,
            },
          },
        });
        const envLayer = Layer.mergeAll(
          settingsLayer,
          policyLayer,
          Layer.succeed(HostProcess.Platform, "linux"),
          Layer.succeed(HostProcess.Architecture, "x64"),
          Layer.succeed(HostProcess.HomeDirectory, homeDir),
          Layer.succeed(HostProcess.Environment, {
            PATH: `${pathBinDir}:${path.dirname(managedGrokBin)}`,
          }),
        );

        yield* Effect.gen(function* () {
          const settings = yield* ServerSettings.ServerSettingsService;
          const discovery = yield* makeProviderAutoDiscovery({
            managedToolsDir,
            cooldownMs: 30_000,
            includeSystemDirs: false,
          });

          // On-demand local lookup finds non-PATH common-dir CLIs even before the first scan.
          expect(yield* discovery.resolveLocalExecutablePath(ProviderDriverKind.make("pi"))).toBe(
            piBin,
          );

          const first = yield* discovery.scan({ force: true });
          expect(first.map((entry) => entry.instanceId).toSorted()).toEqual([opencodeId, piId]);
          expect(first.find((entry) => entry.instanceId === opencodeId)?.executablePath).toBe(
            opencodeBin,
          );
          expect(first.find((entry) => entry.instanceId === piId)?.executablePath).toBe(piBin);

          // Built-in claude path is recorded for setup.executablePath without emitting a noisy discovery notice.
          expect(
            yield* discovery.getDetectedLocalExecutablePath(ProviderDriverKind.make("claudeAgent")),
          ).toBe(claudeBin);
          // Managed-tools grok is ignored as non-local.
          expect(
            yield* discovery.getDetectedLocalExecutablePath(ProviderDriverKind.make("grok")),
          ).toBeNull();

          const afterFirst = yield* settings.getSettings;
          expect(afterFirst.providerInstances[opencodeId]).toEqual({
            driver: ProviderDriverKind.make("opencode"),
            enabled: true,
          });
          expect(afterFirst.providerInstances[piId]).toEqual({
            driver: ProviderDriverKind.make("pi"),
            enabled: true,
          });
          // Policy-disallowed muse is skipped.
          expect(afterFirst.providerInstances[ProviderInstanceId.make("muse")]).toBeUndefined();
          // Explicitly disabled kiro stays disabled.
          expect(afterFirst.providerInstances[kiroId]?.enabled).toBe(false);

          // Acknowledge one notice by ID, then all remaining notices.
          const afterPartialAck = yield* discovery.acknowledge([first[0]!.id]);
          expect(afterPartialAck.length).toBe(1);
          const afterFullAck = yield* discovery.acknowledge();
          expect(afterFullAck).toEqual([]);

          // User deletes auto-discovered opencode -> tombstone prevents re-adding on future scans!
          yield* settings.updateProviderInstance({
            operation: "remove",
            instanceId: opencodeId,
          });
          expect((yield* settings.getSettings).dismissedProviderInstances).toContain(opencodeId);

          // Simulate user installing fx later, and advance past cooldown.
          const fxBin = path.join(pathBinDir, "fx");
          yield* makeExecutable(fxBin, "linux");
          yield* makeExecutable(kiroBin, "linux");
          yield* TestClock.adjust("31 seconds");

          const second = yield* discovery.scan();
          expect(second.map((entry) => entry.instanceId)).toEqual([ProviderInstanceId.make("fx")]);
          const afterSecond = yield* settings.getSettings;
          expect(afterSecond.providerInstances[opencodeId]).toBeUndefined();
          expect(afterSecond.providerInstances[ProviderInstanceId.make("fx")]?.enabled).toBe(true);
          expect(afterSecond.providerInstances[kiroId]?.enabled).toBe(false);

          const latestFromStream = yield* discovery.changes.pipe(Stream.runHead);
          expect(latestFromStream._tag === "Some" ? latestFromStream.value.length : 0).toBe(1);

          // Manually re-adding opencode clears the dismissal tombstone.
          yield* settings.updateProviderInstance({
            operation: "create",
            instanceId: opencodeId,
            instance: { driver: ProviderDriverKind.make("opencode"), enabled: true },
          });
          expect((yield* settings.getSettings).dismissedProviderInstances).not.toContain(
            opencodeId,
          );
        }).pipe(Effect.provide(envLayer));
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("skips fx on Windows even if an fx file exists in PATH", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-auto-discovery-win-" });
      const binDir = path.join(root, "bin");
      yield* makeExecutable(path.join(binDir, "fx"), "win32");
      yield* makeExecutable(path.join(binDir, "opencode.exe"), "win32");

      const envLayer = Layer.mergeAll(
        ServerSettings.layerTest(),
        Layer.succeed(HostProcess.Platform, "win32"),
        Layer.succeed(HostProcess.Architecture, "x64"),
        Layer.succeed(HostProcess.HomeDirectory, path.join(root, "home")),
        Layer.succeed(HostProcess.Environment, { Path: binDir }),
      );

      yield* Effect.gen(function* () {
        const discovery = yield* makeProviderAutoDiscovery({
          managedToolsDir: path.join(root, "tools"),
          includeSystemDirs: false,
        });
        const notices = yield* discovery.scan({ force: true });
        expect(notices.map((entry) => entry.instanceId)).toEqual([
          ProviderInstanceId.make("opencode"),
        ]);
      }).pipe(Effect.provide(envLayer));
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
