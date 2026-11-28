import {
  defaultInstanceIdForDriver,
  executionEnvironmentPlatformFromNode,
  isProviderDriverSupportedOnPlatform,
  isProviderInstanceDismissed,
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
  type ProviderDiscoveryNotice,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";

const DEFAULT_SCAN_COOLDOWN_MS = 30_000;
const ALWAYS_ACTIVE_DEFAULT_INSTANCE_IDS: ReadonlySet<string> = new Set(["codex", "claudeAgent"]);

interface CliDriverProbeSpec {
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
  readonly posixExecutables: ReadonlyArray<string>;
  readonly windowsExecutables: ReadonlyArray<string>;
  readonly extraDirs: (input: {
    readonly homeDir: string;
    readonly env: NodeJS.ProcessEnv;
    readonly platform: NodeJS.Platform;
    readonly path: Path.Path;
  }) => ReadonlyArray<string>;
}

const joinIfNonEmpty = (
  path: Path.Path,
  base: string | undefined,
  ...segments: ReadonlyArray<string>
) => (base && base.trim().length > 0 ? [path.join(base.trim(), ...segments)] : []);

const displayNameForDriver = (driver: ProviderDriverKind, fallback: string): string =>
  PROVIDER_DISPLAY_NAMES[driver] ?? fallback;

const CLI_DRIVER_PROBE_SPECS: ReadonlyArray<CliDriverProbeSpec> = [
  {
    driver: ProviderDriverKind.make("codex"),
    displayName: displayNameForDriver(ProviderDriverKind.make("codex"), "Codex"),
    posixExecutables: ["codex"],
    windowsExecutables: ["codex.exe", "codex.cmd"],
    extraDirs: ({ homeDir, env, platform, path }) =>
      platform === "win32"
        ? [
            ...joinIfNonEmpty(path, env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin"),
            ...joinIfNonEmpty(path, homeDir, ".codex", "packages", "standalone"),
          ]
        : [
            ...joinIfNonEmpty(path, homeDir, ".local", "bin"),
            ...joinIfNonEmpty(path, homeDir, ".codex", "packages", "standalone"),
          ],
  },
  {
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: displayNameForDriver(ProviderDriverKind.make("claudeAgent"), "Claude Code"),
    posixExecutables: ["claude"],
    windowsExecutables: ["claude.exe", "claude.cmd"],
    extraDirs: ({ homeDir, platform, path }) =>
      platform === "win32"
        ? [...joinIfNonEmpty(path, homeDir, ".local", "bin")]
        : [
            ...joinIfNonEmpty(path, homeDir, ".local", "bin"),
            ...joinIfNonEmpty(path, homeDir, ".claude", "local"),
          ],
  },
  {
    driver: ProviderDriverKind.make("opencode"),
    displayName: displayNameForDriver(ProviderDriverKind.make("opencode"), "OpenCode"),
    posixExecutables: ["opencode"],
    windowsExecutables: ["opencode.exe", "opencode.cmd"],
    extraDirs: ({ homeDir, env, platform, path }) =>
      platform === "win32"
        ? [
            ...joinIfNonEmpty(path, env.LOCALAPPDATA, "Programs", "opencode"),
            ...joinIfNonEmpty(path, homeDir, ".opencode", "bin"),
          ]
        : [...joinIfNonEmpty(path, homeDir, ".opencode", "bin")],
  },
  {
    driver: ProviderDriverKind.make("pi"),
    displayName: displayNameForDriver(ProviderDriverKind.make("pi"), "Pi"),
    posixExecutables: ["pi"],
    windowsExecutables: ["pi.exe", "pi.cmd"],
    extraDirs: ({ homeDir, path }) => [...joinIfNonEmpty(path, homeDir, ".pi", "agent", "bin")],
  },
  {
    driver: ProviderDriverKind.make("grok"),
    displayName: displayNameForDriver(ProviderDriverKind.make("grok"), "Grok"),
    posixExecutables: ["grok"],
    windowsExecutables: ["grok.exe", "grok.cmd"],
    extraDirs: ({ homeDir, path }) => [...joinIfNonEmpty(path, homeDir, ".grok", "bin")],
  },
  {
    driver: ProviderDriverKind.make("kiro"),
    displayName: displayNameForDriver(ProviderDriverKind.make("kiro"), "Kiro"),
    posixExecutables: ["kiro-cli"],
    windowsExecutables: ["kiro-cli.exe", "kiro-cli.cmd"],
    extraDirs: ({ env, platform, path }) =>
      platform === "win32"
        ? [...joinIfNonEmpty(path, env.LOCALAPPDATA, "Programs", "Kiro CLI", "bin")]
        : [],
  },
  {
    driver: ProviderDriverKind.make("muse"),
    displayName: displayNameForDriver(ProviderDriverKind.make("muse"), "Muse Code"),
    posixExecutables: ["muse"],
    windowsExecutables: ["muse.exe", "muse.cmd"],
    extraDirs: ({ env, platform, path }) =>
      platform === "win32" ? [...joinIfNonEmpty(path, env.LOCALAPPDATA, "Programs", "muse")] : [],
  },
  {
    driver: ProviderDriverKind.make("fx"),
    displayName: displayNameForDriver(ProviderDriverKind.make("fx"), "fx"),
    posixExecutables: ["fx"],
    windowsExecutables: [],
    extraDirs: () => [],
  },
  {
    driver: ProviderDriverKind.make("antigravity"),
    displayName: displayNameForDriver(ProviderDriverKind.make("antigravity"), "Antigravity"),
    posixExecutables: ["agy"],
    windowsExecutables: ["agy.exe", "agy.cmd"],
    extraDirs: ({ env, platform, path }) =>
      platform === "win32"
        ? [...joinIfNonEmpty(path, env.LOCALAPPDATA, "Programs", "Antigravity")]
        : [],
  },
];

interface SharedSearchDirectories {
  readonly fromPath: ReadonlyArray<string>;
  readonly userWellKnown: ReadonlyArray<string>;
  readonly systemWellKnown: ReadonlyArray<string>;
}

function commonSearchDirectories(input: {
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly path: Path.Path;
  readonly includeSystemDirs: boolean;
}): SharedSearchDirectories {
  const { homeDir, env, platform, path, includeSystemDirs } = input;
  const pathValue =
    platform === "win32"
      ? (Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "")
      : (env.PATH ?? "");
  const delimiter = platform === "win32" ? ";" : ":";
  const fromPath = pathValue
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/u, "$1"))
    .filter((entry) => entry.length > 0);

  const userWellKnown =
    platform === "win32"
      ? [
          ...joinIfNonEmpty(path, homeDir, ".local", "bin"),
          ...joinIfNonEmpty(path, env.LOCALAPPDATA, "Microsoft", "WinGet", "Links"),
          ...joinIfNonEmpty(path, env.APPDATA, "npm"),
          ...joinIfNonEmpty(path, homeDir, "scoop", "shims"),
        ]
      : [
          ...joinIfNonEmpty(path, homeDir, ".local", "bin"),
          ...joinIfNonEmpty(path, homeDir, ".npm-global", "bin"),
          ...joinIfNonEmpty(path, homeDir, ".bun", "bin"),
        ];

  const systemWellKnown = !includeSystemDirs
    ? []
    : platform === "win32"
      ? []
      : platform === "darwin"
        ? ["/opt/homebrew/bin", "/usr/local/bin"]
        : ["/usr/local/bin", "/usr/bin", "/home/linuxbrew/.linuxbrew/bin"];

  return { fromPath, userWellKnown, systemWellKnown };
}

function dedupeDirectories(
  dirs: ReadonlyArray<string>,
  platform: NodeJS.Platform,
): ReadonlyArray<string> {
  const seen = new Set<string>();
  const out: Array<string> = [];
  for (const dir of dirs) {
    const key = platform === "win32" ? dir.toLowerCase() : dir;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(dir);
  }
  return out;
}

interface ProviderAutoDiscoveryShape {
  readonly scan: (input?: {
    readonly force?: boolean | undefined;
  }) => Effect.Effect<ReadonlyArray<ProviderDiscoveryNotice>>;
  readonly acknowledge: (
    ids?: ReadonlyArray<string> | undefined,
  ) => Effect.Effect<ReadonlyArray<ProviderDiscoveryNotice>>;
  readonly currentDiscoveries: Effect.Effect<ReadonlyArray<ProviderDiscoveryNotice>>;
  readonly changes: Stream.Stream<ReadonlyArray<ProviderDiscoveryNotice>>;
  readonly getDetectedLocalExecutablePath: (
    driver: ProviderDriverKind,
  ) => Effect.Effect<string | null>;
  readonly resolveLocalExecutablePath: (driver: ProviderDriverKind) => Effect.Effect<string | null>;
}

export class ProviderAutoDiscovery extends Context.Service<
  ProviderAutoDiscovery,
  ProviderAutoDiscoveryShape
>()("t3/provider/ProviderAutoDiscovery") {
  static readonly layer = Layer.effect(
    ProviderAutoDiscovery,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return yield* makeProviderAutoDiscovery({
        managedToolsDir: (yield* Path.Path).join(config.baseDir, "tools"),
      });
    }),
  );
}

export const makeProviderAutoDiscovery = Effect.fn("ProviderAutoDiscovery.make")(
  function* (options: {
    readonly managedToolsDir: string;
    readonly cooldownMs?: number;
    readonly includeSystemDirs?: boolean;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const managedPolicy = yield* Effect.serviceOption(ManagedPolicy.ManagedPolicy);
    const platform = yield* HostProcess.Platform;
    const arch = yield* HostProcess.Architecture;
    const env = yield* HostProcess.Environment;
    const homeDir = yield* HostProcess.HomeDirectory;

    const hostPlatform = executionEnvironmentPlatformFromNode(platform, arch);
    const managedToolsPrefix = `${path.resolve(options.managedToolsDir)}${path.sep}`;
    const cooldownMs = options.cooldownMs ?? DEFAULT_SCAN_COOLDOWN_MS;
    const includeSystemDirs = options.includeSystemDirs ?? true;

    const scanGate = yield* Semaphore.make(1);
    const lastScanAtRef = yield* Ref.make<number | null>(null);
    const discoveriesRef = yield* SubscriptionRef.make<ReadonlyArray<ProviderDiscoveryNotice>>([]);
    const detectedPathsRef = yield* Ref.make<ReadonlyMap<ProviderDriverKind, string>>(new Map());

    const isDriverAllowedByPolicy = (driver: ProviderDriverKind): boolean =>
      Option.match(managedPolicy, {
        onNone: () => true,
        onSome: (policy) => policy.providers.isDriverAllowed(driver),
      });

    const isInsideManagedTools = (candidatePath: string): boolean => {
      const resolved = path.resolve(candidatePath);
      if (platform === "win32") {
        return resolved.toLowerCase().startsWith(managedToolsPrefix.toLowerCase());
      }
      return resolved.startsWith(managedToolsPrefix);
    };

    // Pure stat check so opening Settings never spawns 9 provider CLIs.
    const probeExecutable = Effect.fn("ProviderAutoDiscovery.probeExecutable")(function* (
      spec: CliDriverProbeSpec,
      sharedDirs: SharedSearchDirectories,
    ) {
      const names = platform === "win32" ? spec.windowsExecutables : spec.posixExecutables;
      if (names.length === 0) return null;
      const dirs = dedupeDirectories(
        [
          ...sharedDirs.fromPath,
          ...spec.extraDirs({ homeDir, env, platform, path }),
          ...sharedDirs.userWellKnown,
          ...sharedDirs.systemWellKnown,
        ],
        platform,
      );
      for (const dir of dirs) {
        if (isInsideManagedTools(dir)) continue;
        for (const name of names) {
          const candidate = path.join(dir, name);
          if (isInsideManagedTools(candidate)) continue;
          const info = yield* fs.stat(candidate).pipe(Effect.option);
          if (Option.isNone(info) || info.value.type !== "File") continue;
          if (platform !== "win32" && (info.value.mode & 0o111) === 0) continue;
          return candidate;
        }
      }
      return null;
    });

    const scan = Effect.fn("ProviderAutoDiscovery.scan")(function* (input?: {
      readonly force?: boolean | undefined;
    }) {
      return yield* scanGate.withPermit(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const lastScanAt = yield* Ref.get(lastScanAtRef);
          if (input?.force !== true && lastScanAt !== null && now - lastScanAt < cooldownMs) {
            return yield* SubscriptionRef.get(discoveriesRef);
          }
          yield* Ref.set(lastScanAtRef, now);

          const currentSettings = yield* serverSettings.getSettings.pipe(Effect.option);
          if (Option.isNone(currentSettings)) {
            return yield* SubscriptionRef.get(discoveriesRef);
          }
          let settings = currentSettings.value;
          const sharedDirs = commonSearchDirectories({
            homeDir,
            env,
            platform,
            path,
            includeSystemDirs,
          });

          const nextDetected = new Map<ProviderDriverKind, string>();
          const detectedSpecs: Array<{
            readonly spec: CliDriverProbeSpec;
            readonly executablePath: string;
          }> = [];
          const newlyDiscovered: Array<ProviderDiscoveryNotice> = [];
          const detectedAt = DateTime.formatIso(yield* DateTime.now);

          for (const spec of CLI_DRIVER_PROBE_SPECS) {
            if (!isProviderDriverSupportedOnPlatform(spec.driver, hostPlatform)) continue;
            if (!isDriverAllowedByPolicy(spec.driver)) continue;

            const executablePath = yield* probeExecutable(spec, sharedDirs);
            if (executablePath === null) continue;
            nextDetected.set(spec.driver, executablePath);
            detectedSpecs.push({ spec, executablePath });
          }

          // Publish detected local paths BEFORE creating instances so immediate hydration sees them.
          yield* Ref.set(detectedPathsRef, nextDetected);

          for (const { spec, executablePath } of detectedSpecs) {
            const instanceId: ProviderInstanceId = defaultInstanceIdForDriver(spec.driver);
            // Codex and Claude Code are already enabled by default unless dismissed.
            if (ALWAYS_ACTIVE_DEFAULT_INSTANCE_IDS.has(instanceId)) continue;
            if (isProviderInstanceDismissed(settings, instanceId)) continue;
            if (Object.hasOwn(settings.providerInstances, instanceId)) continue;
            const alreadyHasDriverInstance = Object.values(settings.providerInstances).some(
              (entry) => entry.driver === spec.driver,
            );
            if (alreadyHasDriverInstance) continue;

            const updated = yield* serverSettings
              .updateProviderInstance({
                operation: "create",
                instanceId,
                instance: {
                  driver: spec.driver,
                  enabled: true,
                },
              })
              .pipe(Effect.option);
            if (Option.isNone(updated)) continue;
            settings = updated.value;
            newlyDiscovered.push({
              id: `${instanceId}:${detectedAt}`,
              instanceId,
              driver: spec.driver,
              displayName: spec.displayName,
              executablePath,
              detectedAt,
            });
          }

          // Drop notices for instances that no longer exist in settings (e.g. deleted before ack).
          const activeIds = new Set(Object.keys(settings.providerInstances));
          const nextNotices = yield* SubscriptionRef.modify(discoveriesRef, (existing) => {
            const retained = existing.filter((notice) => activeIds.has(notice.instanceId));
            const existingInstanceIds = new Set(retained.map((notice) => notice.instanceId));
            const merged = [
              ...retained,
              ...newlyDiscovered.filter((notice) => !existingInstanceIds.has(notice.instanceId)),
            ];
            return [merged, merged] as const;
          });
          return nextNotices;
        }),
      );
    });

    const acknowledge = Effect.fn("ProviderAutoDiscovery.acknowledge")(function* (
      ids?: ReadonlyArray<string> | undefined,
    ) {
      return yield* SubscriptionRef.modify(
        discoveriesRef,
        (
          existing,
        ): readonly [
          ReadonlyArray<ProviderDiscoveryNotice>,
          ReadonlyArray<ProviderDiscoveryNotice>,
        ] => {
          if (ids === undefined) {
            return [[], []];
          }
          const acknowledgedIds = new Set(ids);
          const remaining = existing.filter((notice) => !acknowledgedIds.has(notice.id));
          return [remaining, remaining];
        },
      );
    });

    const resolveLocalExecutablePath = Effect.fn(
      "ProviderAutoDiscovery.resolveLocalExecutablePath",
    )(function* (driver: ProviderDriverKind) {
      const cached = (yield* Ref.get(detectedPathsRef)).get(driver);
      if (cached !== undefined) return cached;
      if ((yield* Ref.get(lastScanAtRef)) !== null) return null;
      const spec = CLI_DRIVER_PROBE_SPECS.find((entry) => entry.driver === driver);
      if (spec === undefined) return null;
      if (!isProviderDriverSupportedOnPlatform(spec.driver, hostPlatform)) return null;
      if (!isDriverAllowedByPolicy(spec.driver)) return null;
      const sharedDirs = commonSearchDirectories({
        homeDir,
        env,
        platform,
        path,
        includeSystemDirs,
      });
      const detected = yield* probeExecutable(spec, sharedDirs);
      if (detected !== null) {
        yield* Ref.update(detectedPathsRef, (current) => {
          const next = new Map(current);
          next.set(driver, detected);
          return next;
        });
      }
      return detected;
    });

    return {
      scan,
      acknowledge,
      currentDiscoveries: SubscriptionRef.get(discoveriesRef),
      changes: SubscriptionRef.changes(discoveriesRef),
      getDetectedLocalExecutablePath: (driver) =>
        Ref.get(detectedPathsRef).pipe(Effect.map((map) => map.get(driver) ?? null)),
      resolveLocalExecutablePath,
    } satisfies ProviderAutoDiscoveryShape;
  },
);
