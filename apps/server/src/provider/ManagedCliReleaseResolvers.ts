import { ProviderDriverKind } from "@t3tools/contracts";
import { parseChecksums } from "@t3tools/shared/cliRelease";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import * as ServerConfig from "../config.ts";
import {
  makeManagedBinaryArchiveInstaller,
  ManagedCliInstallationError,
  missingChecksumErrorMessage,
  normalizeChecksumExpectedHex,
  type ManagedArchiveFormat,
  type ManagedAssetChecksum,
  type ManagedCliInstallation,
  type ManagedCliReleaseAsset,
} from "./ManagedBinaryArchiveInstaller.ts";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const OPENCODE_DRIVER = ProviderDriverKind.make("opencode");
const PI_DRIVER = ProviderDriverKind.make("pi");
const GROK_DRIVER = ProviderDriverKind.make("grok");
const MUSE_DRIVER = ProviderDriverKind.make("muse");
const FX_DRIVER = ProviderDriverKind.make("fx");
const KIRO_DRIVER = ProviderDriverKind.make("kiro");

const REQUEST_TIMEOUT = "20 seconds";

/** Default CLI command name per built-in driver (used to distinguish custom binary paths). */
export const DEFAULT_CLI_BINARY_NAME_BY_DRIVER: Readonly<Record<string, string>> = {
  codex: "codex",
  claudeAgent: "claude",
  opencode: "opencode",
  pi: "pi",
  grok: "grok",
  muse: "muse",
  fx: "fx",
  kiro: "kiro-cli",
  antigravity: "agy",
};

const ClaudeManifestSchema = Schema.Struct({
  version: Schema.optionalKey(Schema.String),
  platforms: Schema.Record(
    Schema.String,
    Schema.Struct({
      checksum: Schema.String,
      size: Schema.optionalKey(Schema.Number),
    }),
  ),
});

const GitHubReleaseSchema = Schema.Struct({
  tag_name: Schema.String,
  assets: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      browser_download_url: Schema.String,
      size: Schema.optionalKey(Schema.Number),
      digest: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});

const NpmPackageLatestSchema = Schema.Struct({
  version: Schema.String,
  dist: Schema.Struct({
    tarball: Schema.String,
    integrity: Schema.optionalKey(Schema.String),
    shasum: Schema.optionalKey(Schema.String),
  }),
});

const MuseChannelSchema = Schema.Struct({
  version: Schema.String,
  sha256: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  checksums: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

const KiroManifestSchema = Schema.Struct({
  version: Schema.optionalKey(Schema.String),
  packages: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        os: Schema.String,
        architecture: Schema.String,
        download: Schema.String,
        sha256: Schema.optionalKey(Schema.String),
        fileType: Schema.optionalKey(Schema.String),
        size: Schema.optionalKey(Schema.Number),
      }),
    ),
  ),
});

const resolverError = (driver: string, detail: string, cause?: unknown) =>
  new ManagedCliInstallationError({
    driver,
    operation: "resolve-release",
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

const requireChecksum = (
  driver: string,
  displayName: string,
  checksum: ManagedAssetChecksum | undefined,
): Effect.Effect<ManagedAssetChecksum, ManagedCliInstallationError> => {
  if (checksum === undefined || normalizeChecksumExpectedHex(checksum) === null) {
    return Effect.fail(resolverError(driver, missingChecksumErrorMessage(displayName)));
  }
  return Effect.succeed(checksum);
};

const parseNpmIntegrityChecksum = (
  integrity: string | undefined,
): ManagedAssetChecksum | undefined => {
  if (!integrity) return undefined;
  const tokens = integrity
    .trim()
    .split(/\s+/u)
    .filter((token) => token.length > 0);
  for (const algorithm of ["sha512", "sha256"] as const) {
    const token = tokens.find((entry) => entry.toLowerCase().startsWith(`${algorithm}-`));
    if (token === undefined) continue;
    const candidate: ManagedAssetChecksum = { algorithm, value: token };
    if (normalizeChecksumExpectedHex(candidate) !== null) {
      return candidate;
    }
  }
  return undefined;
};

const fetchText = Effect.fn("ManagedCliReleaseResolvers.fetchText")(function* (
  driver: string,
  url: string,
) {
  const http = yield* HttpClient.HttpClient;
  return yield* http
    .execute(
      HttpClientRequest.get(url).pipe(
        HttpClientRequest.setHeader("user-agent", "Silan-ProviderInstaller/1.0"),
      ),
    )
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.text),
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError((cause) =>
        resolverError(driver, `Could not fetch release metadata from ${url}.`, cause),
      ),
    );
});

const fetchJson = Effect.fn("ManagedCliReleaseResolvers.fetchJson")(function* <A>(
  driver: string,
  url: string,
  schema: Schema.Top & { readonly Type: A },
) {
  const http = yield* HttpClient.HttpClient;
  const decode = Schema.decodeUnknownEffect(schema as unknown as Schema.Codec<A>);
  return yield* http
    .execute(
      HttpClientRequest.get(url).pipe(
        HttpClientRequest.setHeader("user-agent", "Silan-ProviderInstaller/1.0"),
        HttpClientRequest.setHeader("accept", "application/json"),
      ),
    )
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.flatMap(decode),
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError((cause) =>
        resolverError(driver, `Could not read release metadata from ${url}.`, cause),
      ),
    );
});

const stripLeadingV = (version: string) => version.trim().replace(/^v/u, "");

const extractGitHubSha256 = (digest: string | null | undefined): string | undefined => {
  if (!digest) return undefined;
  const match = /^sha256:([0-9a-fA-F]{64})$/u.exec(digest.trim());
  return match?.[1]?.toLowerCase();
};

const formatFromAssetName = (name: string): ManagedArchiveFormat => {
  const lower = name.toLowerCase();
  if (lower.endsWith(".zip")) return "zip";
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tar.gz";
  return "raw";
};

const lookupChecksumFromAssets = Effect.fn("ManagedCliReleaseResolvers.lookupChecksumFromAssets")(
  function* (
    driver: string,
    assets: ReadonlyArray<{
      readonly name: string;
      readonly browser_download_url: string;
      readonly digest?: string | null | undefined;
    }>,
    targetAsset: {
      readonly name: string;
      readonly digest?: string | null | undefined;
    },
  ) {
    const inlineDigest = extractGitHubSha256(targetAsset.digest);
    if (inlineDigest !== undefined) return inlineDigest;

    const checksumAsset = assets.find((asset) =>
      /^(?:sha256sums(?:\.txt)?|checksums(?:\.txt)?)$/iu.test(asset.name),
    );
    if (checksumAsset === undefined) return undefined;
    const body = yield* fetchText(driver, checksumAsset.browser_download_url).pipe(
      Effect.orElseSucceed(() => ""),
    );
    const map = parseChecksums(body);
    return map.get(targetAsset.name) ?? map.get(`./${targetAsset.name}`);
  },
);

/** Resolves Claude Code official bare-binary release from downloads.claude.ai. */
export const resolveClaudeReleaseAsset = Effect.fn(
  "ManagedCliReleaseResolvers.resolveClaudeReleaseAsset",
)(function* (input: { readonly platform: NodeJS.Platform; readonly arch: string }) {
  const baseUrl = "https://downloads.claude.ai/claude-code-releases";
  const key = `${input.platform}-${input.arch}`;
  const validKeys = new Set([
    "darwin-arm64",
    "darwin-x64",
    "linux-x64",
    "linux-arm64",
    "win32-x64",
    "win32-arm64",
  ]);
  if (!validKeys.has(key)) {
    return yield* resolverError(
      "claudeAgent",
      `Claude Code does not publish a native binary for ${key}.`,
    );
  }
  const version = stripLeadingV(yield* fetchText("claudeAgent", `${baseUrl}/latest`));
  const manifest = yield* fetchJson(
    "claudeAgent",
    `${baseUrl}/${encodeURIComponent(version)}/manifest.json`,
    ClaudeManifestSchema,
  );
  const entry = manifest.platforms[key];
  if (entry === undefined) {
    return yield* resolverError(
      "claudeAgent",
      `Claude Code release ${version} does not include ${key}.`,
    );
  }
  const checksum = yield* requireChecksum("claudeAgent", "Claude Code", {
    algorithm: "sha256",
    value: entry.checksum,
  });
  const binaryName = input.platform === "win32" ? "claude.exe" : "claude";
  return {
    version,
    url: `${baseUrl}/${encodeURIComponent(version)}/${key}/${binaryName}`,
    format: "raw",
    executableNames: [binaryName],
    checksum,
    archiveBytes: entry.size ?? null,
  } satisfies ManagedCliReleaseAsset;
});

/** Resolves OpenCode official native binary archive from GitHub Releases (anomalyco/opencode). */
export const resolveOpenCodeReleaseAsset = Effect.fn(
  "ManagedCliReleaseResolvers.resolveOpenCodeReleaseAsset",
)(function* (input: { readonly platform: NodeJS.Platform; readonly arch: string }) {
  const osToken =
    input.platform === "win32"
      ? "windows"
      : input.platform === "darwin"
        ? "darwin"
        : input.platform === "linux"
          ? "linux"
          : null;
  const archToken = input.arch === "arm64" ? "arm64" : input.arch === "x64" ? "x64" : null;
  if (!osToken || !archToken) {
    return yield* resolverError(
      "opencode",
      `OpenCode does not publish a native binary for ${input.platform}-${input.arch}.`,
    );
  }
  const release = yield* fetchJson(
    "opencode",
    "https://api.github.com/repos/anomalyco/opencode/releases/latest",
    GitHubReleaseSchema,
  );
  const version = stripLeadingV(release.tag_name);
  const preferredNames = [
    `opencode-${osToken}-${archToken}.tar.gz`,
    `opencode-${osToken}-${archToken}.zip`,
  ];
  const asset =
    preferredNames
      .map((name) => release.assets.find((candidate) => candidate.name === name))
      .find((candidate) => candidate !== undefined) ??
    release.assets.find(
      (candidate) =>
        candidate.name.toLowerCase().includes(`opencode-${osToken}-${archToken}`) &&
        (candidate.name.endsWith(".tar.gz") || candidate.name.endsWith(".zip")),
    );
  if (asset === undefined) {
    return yield* resolverError(
      "opencode",
      `OpenCode release ${version} does not include an archive for ${osToken}-${archToken}.`,
    );
  }
  const sha256 = yield* lookupChecksumFromAssets("opencode", release.assets, asset);
  const checksum = yield* requireChecksum(
    "opencode",
    "OpenCode",
    sha256 === undefined ? undefined : { algorithm: "sha256", value: sha256 },
  );
  return {
    version,
    url: asset.browser_download_url,
    format: formatFromAssetName(asset.name),
    executableNames: input.platform === "win32" ? ["opencode.exe"] : ["opencode"],
    checksum,
    archiveBytes: asset.size ?? null,
  } satisfies ManagedCliReleaseAsset;
});

/** Resolves Pi official standalone native binary archive from GitHub Releases (earendil-works/pi). */
export const resolvePiReleaseAsset = Effect.fn("ManagedCliReleaseResolvers.resolvePiReleaseAsset")(
  function* (input: { readonly platform: NodeJS.Platform; readonly arch: string }) {
    const osToken =
      input.platform === "win32"
        ? "windows"
        : input.platform === "darwin"
          ? "darwin"
          : input.platform === "linux"
            ? "linux"
            : null;
    const archToken = input.arch === "arm64" ? "arm64" : input.arch === "x64" ? "x64" : null;
    if (!osToken || !archToken) {
      return yield* resolverError(
        "pi",
        `Pi does not publish a native binary for ${input.platform}-${input.arch}.`,
      );
    }
    const release = yield* fetchJson(
      "pi",
      "https://api.github.com/repos/earendil-works/pi/releases/latest",
      GitHubReleaseSchema,
    );
    const version = stripLeadingV(release.tag_name);
    const preferredNames = [`pi-${osToken}-${archToken}.tar.gz`, `pi-${osToken}-${archToken}.zip`];
    const asset = preferredNames
      .map((name) => release.assets.find((candidate) => candidate.name === name))
      .find((candidate) => candidate !== undefined);
    if (asset === undefined) {
      return yield* resolverError(
        "pi",
        `Pi release ${version} does not include an archive for ${osToken}-${archToken}.`,
      );
    }
    const sha256 = yield* lookupChecksumFromAssets("pi", release.assets, asset);
    const checksum = yield* requireChecksum(
      "pi",
      "Pi",
      sha256 === undefined ? undefined : { algorithm: "sha256", value: sha256 },
    );
    return {
      version,
      url: asset.browser_download_url,
      format: formatFromAssetName(asset.name),
      executableNames: input.platform === "win32" ? ["pi.exe"] : ["pi"],
      checksum,
      archiveBytes: asset.size ?? null,
    } satisfies ManagedCliReleaseAsset;
  },
);

/** Resolves Grok pure native binary tarball directly from npm registry (no Node/npm needed). */
export const resolveGrokReleaseAsset = Effect.fn(
  "ManagedCliReleaseResolvers.resolveGrokReleaseAsset",
)(function* (input: { readonly platform: NodeJS.Platform; readonly arch: string }) {
  const key = `${input.platform}-${input.arch}`;
  const validKeys = new Set([
    "darwin-arm64",
    "darwin-x64",
    "linux-arm64",
    "linux-x64",
    "win32-x64",
    "win32-arm64",
  ]);
  if (!validKeys.has(key)) {
    return yield* resolverError("grok", `Grok does not publish a native binary for ${key}.`);
  }
  const pkgName = `@xai-official/grok-${key}`;
  const meta = yield* fetchJson(
    "grok",
    `https://registry.npmjs.org/${encodeURIComponent(pkgName)}/latest`,
    NpmPackageLatestSchema,
  );
  const checksum = yield* requireChecksum(
    "grok",
    "Grok",
    parseNpmIntegrityChecksum(meta.dist.integrity),
  );
  return {
    version: stripLeadingV(meta.version),
    url: meta.dist.tarball,
    format: "tar.gz",
    executableNames: input.platform === "win32" ? ["grok.exe"] : ["grok"],
    checksum,
  } satisfies ManagedCliReleaseAsset;
});

/** Resolves Muse Code official native binary from Meta's release channel. */
export const resolveMuseReleaseAsset = Effect.fn(
  "ManagedCliReleaseResolvers.resolveMuseReleaseAsset",
)(function* (input: { readonly platform: NodeJS.Platform; readonly arch: string }) {
  const archToken = input.arch === "arm64" ? "aarch64" : input.arch === "x64" ? "x86" : null;
  const osSuffix =
    input.platform === "win32"
      ? "windows.exe"
      : input.platform === "darwin"
        ? "macos"
        : input.platform === "linux"
          ? "linux"
          : null;
  if (!archToken || !osSuffix) {
    return yield* resolverError(
      "muse",
      `Muse Code does not publish a native binary for ${input.platform}-${input.arch}.`,
    );
  }
  const channel = yield* fetchJson(
    "muse",
    "https://api.meta.ai/muse-code/channels/muse-stable",
    MuseChannelSchema,
  );
  const version = channel.version.trim();
  const fileName = `muse-${archToken}-${osSuffix}`;
  const checksumValue = channel.sha256?.[fileName] ?? channel.checksums?.[fileName];
  const checksum = yield* requireChecksum(
    "muse",
    "Muse Code",
    checksumValue === undefined ? undefined : { algorithm: "sha256", value: checksumValue },
  );
  return {
    version,
    url: `https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=${encodeURIComponent(version)}&file=${encodeURIComponent(fileName)}`,
    format: "raw",
    executableNames: input.platform === "win32" ? ["muse.exe"] : ["muse"],
    checksum,
  } satisfies ManagedCliReleaseAsset;
});

/** Resolves fx official release tarball (macOS & Linux only; unsupported on native Windows). */
export const resolveFxReleaseAsset = Effect.fn("ManagedCliReleaseResolvers.resolveFxReleaseAsset")(
  function* (input: { readonly platform: NodeJS.Platform; readonly arch: string }) {
    if (input.platform !== "darwin" && input.platform !== "linux") {
      return yield* resolverError(
        "fx",
        `fx is only supported on macOS and Linux (not ${input.platform}).`,
      );
    }
    const osToken = input.platform === "darwin" ? "macos" : "linux";
    const archToken = input.arch === "arm64" ? "aarch64" : input.arch === "x64" ? "x86_64" : null;
    if (!archToken) {
      return yield* resolverError("fx", `fx does not publish a binary for ${input.arch}.`);
    }
    const version = stripLeadingV(yield* fetchText("fx", "https://releases.fx.sh/latest.txt"));
    const archiveName = `fx-${osToken}-${archToken}.tar.gz`;
    const url = `https://releases.fx.sh/${encodeURIComponent(version)}/${archiveName}`;
    const checksumBody = yield* fetchText("fx", `${url}.sha256`).pipe(
      Effect.orElseSucceed(() => ""),
    );
    const parsedChecksums = parseChecksums(checksumBody);
    const bareHash = /^([0-9a-fA-F]{64})\b/u.exec(checksumBody.trim())?.[1]?.toLowerCase();
    const sha256 = parsedChecksums.get(archiveName) ?? bareHash;
    const checksum = yield* requireChecksum(
      "fx",
      "fx",
      sha256 === undefined ? undefined : { algorithm: "sha256", value: sha256 },
    );
    return {
      version,
      url,
      format: "tar.gz",
      executableNames: ["fx"],
      checksum,
    } satisfies ManagedCliReleaseAsset;
  },
);

/** Resolves Kiro CLI official release archive on macOS & Linux from AWS manifest. */
export const resolveKiroReleaseAsset = Effect.fn(
  "ManagedCliReleaseResolvers.resolveKiroReleaseAsset",
)(function* (input: { readonly platform: NodeJS.Platform; readonly arch: string }) {
  if (input.platform !== "darwin" && input.platform !== "linux") {
    return yield* resolverError(
      "kiro",
      `Managed archive installation for Kiro CLI is supported on macOS and Linux (not ${input.platform}).`,
    );
  }
  const osToken = input.platform === "darwin" ? "darwin" : "linux";
  const archToken = input.arch === "arm64" ? "aarch64" : input.arch === "x64" ? "x86_64" : null;
  if (!archToken) {
    return yield* resolverError(
      "kiro",
      `Kiro CLI does not publish a release for ${input.platform}-${input.arch}.`,
    );
  }
  const manifest = yield* fetchJson(
    "kiro",
    "https://prod.download.cli.kiro.dev/stable/latest/manifest.json",
    KiroManifestSchema,
  );
  const pkg = (manifest.packages ?? []).find(
    (entry) =>
      entry.os.toLowerCase() === osToken &&
      (entry.architecture.toLowerCase() === archToken ||
        entry.architecture.toLowerCase() === input.arch) &&
      (entry.download.endsWith(".tar.gz") || entry.download.endsWith(".zip")),
  );
  if (pkg === undefined) {
    return yield* resolverError(
      "kiro",
      `Kiro CLI manifest does not contain a ${osToken}-${archToken} archive.`,
    );
  }
  const version = stripLeadingV(manifest.version ?? "latest");
  const downloadUrl = /^https?:\/\//iu.test(pkg.download)
    ? pkg.download
    : `https://prod.download.cli.kiro.dev/stable/latest/${pkg.download.replace(/^\/+/u, "")}`;
  const checksum = yield* requireChecksum(
    "kiro",
    "Kiro CLI",
    pkg.sha256 === undefined ? undefined : { algorithm: "sha256", value: pkg.sha256 },
  );
  return {
    version,
    url: downloadUrl,
    format: formatFromAssetName(pkg.download),
    executableNames: ["kiro-cli"],
    checksum,
    archiveBytes: pkg.size ?? null,
  } satisfies ManagedCliReleaseAsset;
});

export interface ManagedCliInstallRegistryShape {
  readonly get: (driver: ProviderDriverKind) => ManagedCliInstallation | undefined;
  readonly list: ReadonlyArray<ManagedCliInstallation>;
  readonly resolveExecutablePath: (driver: ProviderDriverKind) => Effect.Effect<string | null>;
}

export class ManagedCliInstallRegistry extends Context.Service<
  ManagedCliInstallRegistry,
  ManagedCliInstallRegistryShape
>()("t3/provider/ManagedCliReleaseResolvers/ManagedCliInstallRegistry") {
  static readonly layer = Layer.effect(
    ManagedCliInstallRegistry,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return yield* makeManagedCliInstallRegistry({ baseDir: config.baseDir });
    }),
  );
}

const makeManagedCliInstallRegistry = Effect.fn("makeManagedCliInstallRegistry")(function* (input: {
  readonly baseDir: string;
}) {
  const isCrossPlatformDesktop = (platform: NodeJS.Platform, arch: string) =>
    (platform === "darwin" || platform === "linux" || platform === "win32") &&
    (arch === "x64" || arch === "arm64");
  const isPosixDesktop = (platform: NodeJS.Platform, arch: string) =>
    (platform === "darwin" || platform === "linux") && (arch === "x64" || arch === "arm64");

  const specs = [
    {
      driver: CLAUDE_DRIVER,
      displayName: "Claude Code",
      baseDir: input.baseDir,
      isSupportedOnHost: isCrossPlatformDesktop,
      resolveLatestRelease: resolveClaudeReleaseAsset,
    },
    {
      driver: OPENCODE_DRIVER,
      displayName: "OpenCode",
      baseDir: input.baseDir,
      isSupportedOnHost: isCrossPlatformDesktop,
      resolveLatestRelease: resolveOpenCodeReleaseAsset,
    },
    {
      driver: PI_DRIVER,
      displayName: "Pi",
      baseDir: input.baseDir,
      isSupportedOnHost: isCrossPlatformDesktop,
      resolveLatestRelease: resolvePiReleaseAsset,
    },
    {
      driver: GROK_DRIVER,
      displayName: "Grok",
      baseDir: input.baseDir,
      isSupportedOnHost: isCrossPlatformDesktop,
      resolveLatestRelease: resolveGrokReleaseAsset,
    },
    {
      driver: MUSE_DRIVER,
      displayName: "Muse Code",
      baseDir: input.baseDir,
      isSupportedOnHost: isCrossPlatformDesktop,
      resolveLatestRelease: resolveMuseReleaseAsset,
    },
    {
      driver: FX_DRIVER,
      displayName: "fx",
      baseDir: input.baseDir,
      isSupportedOnHost: isPosixDesktop,
      resolveLatestRelease: resolveFxReleaseAsset,
    },
    {
      driver: KIRO_DRIVER,
      displayName: "Kiro CLI",
      baseDir: input.baseDir,
      isSupportedOnHost: isPosixDesktop,
      resolveLatestRelease: resolveKiroReleaseAsset,
    },
  ] as const;

  const installations = yield* Effect.forEach(specs, (spec) =>
    makeManagedBinaryArchiveInstaller(spec),
  );
  const byDriver = new Map<ProviderDriverKind, ManagedCliInstallation>(
    installations.map((installation) => [installation.driver, installation] as const),
  );

  return {
    get: (driver) => byDriver.get(driver),
    list: installations,
    resolveExecutablePath: (driver) => {
      const installation = byDriver.get(driver);
      if (installation === undefined) return Effect.succeed(null);
      return installation.resolve.pipe(
        Effect.map((executable) => executable?.executablePath ?? null),
      );
    },
  } satisfies ManagedCliInstallRegistryShape;
});
