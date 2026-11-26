import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CLOUDFLARED_MIRROR_BASE_URL,
  CLOUDFLARED_RELEASE_ASSETS,
  CLOUDFLARED_VERSION,
  cloudflaredMirrorObjectKey,
  type CloudflaredReleaseAsset,
} from "@t3tools/shared/relayClient";
import * as Config from "effect/Config";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const DEFAULT_BUCKET = "silan-downloads";
const DEFAULT_VERIFY_DOMAIN = new URL(CLOUDFLARED_MIRROR_BASE_URL).host;

class MirrorSyncError extends Schema.TaggedError<MirrorSyncError>()("MirrorSyncError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export interface MirrorBinaryEntry {
  readonly kind: "binary";
  readonly filename: string;
  readonly objectKey: string;
  readonly upstreamUrl: string;
  readonly sha256: string;
  readonly contentType: string;
}

export interface MirrorLicenseEntry {
  readonly kind: "license";
  readonly filename: "LICENSE";
  readonly objectKey: string;
  readonly upstreamUrl: string;
  readonly contentType: "text/plain; charset=utf-8";
}

export type MirrorUploadEntry = MirrorBinaryEntry | MirrorLicenseEntry;

export function buildCloudflaredMirrorPlan(
  version: string = CLOUDFLARED_VERSION,
  assets: Readonly<Partial<Record<string, CloudflaredReleaseAsset>>> = CLOUDFLARED_RELEASE_ASSETS,
): ReadonlyArray<MirrorUploadEntry> {
  const seenKeys = new Set<string>();
  const entries: Array<MirrorUploadEntry> = [];
  for (const asset of Object.values(assets)) {
    if (!asset) continue;
    const objectKey = cloudflaredMirrorObjectKey(version, asset.url);
    if (!objectKey || seenKeys.has(objectKey)) continue;
    seenKeys.add(objectKey);
    const filename = objectKey.split("/").at(-1)!;
    entries.push({
      kind: "binary",
      filename,
      objectKey,
      upstreamUrl: asset.url,
      sha256: asset.sha256,
      contentType: filename.endsWith(".tgz") ? "application/gzip" : "application/octet-stream",
    });
  }
  entries.sort((left, right) => left.filename.localeCompare(right.filename));
  entries.push({
    kind: "license",
    filename: "LICENSE",
    objectKey: `cloudflared/${version}/LICENSE`,
    upstreamUrl: `https://raw.githubusercontent.com/cloudflare/cloudflared/${version}/LICENSE`,
    contentType: "text/plain; charset=utf-8",
  });
  return entries;
}

export const verifyBytesSha256 = Effect.fn("mirror.verifyBytesSha256")(function* (
  bytes: Uint8Array,
  expectedSha256: string,
  label: string,
) {
  const digest = yield* Digest.Digest;
  const actual = Hex.encode(yield* digest.digest(Digest.sha256, bytes));
  if (actual !== expectedSha256) {
    return yield* new MirrorSyncError({
      message: `SHA256 mismatch for ${label}: expected ${expectedSha256}, got ${actual}.`,
    });
  }
  return actual;
});

interface CliOptions {
  readonly bucket: string;
  readonly dryRun: boolean;
  readonly verifyDomain: string | null;
}

function parseCliArgs(argv: ReadonlyArray<string>): CliOptions {
  let bucket = DEFAULT_BUCKET;
  let dryRun = false;
  let verifyDomain: string | null = DEFAULT_VERIFY_DOMAIN;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--no-verify") {
      verifyDomain = null;
    } else if (arg === "--bucket" && argv[index + 1]) {
      bucket = argv[++index]!;
    } else if (arg === "--verify-domain" && argv[index + 1]) {
      verifyDomain = argv[++index]!;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { bucket, dryRun, verifyDomain };
}

const fetchBytes = Effect.fn("mirror.fetchBytes")(function* (url: string) {
  const httpClient = yield* HttpClient.HttpClient;
  const response = yield* httpClient.execute(HttpClientRequest.get(url)).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.mapError(
      (cause) =>
        new MirrorSyncError({
          message: `Failed to download ${url}.`,
          cause,
        }),
    ),
  );
  const buffer = yield* response.arrayBuffer.pipe(
    Effect.mapError(
      (cause) =>
        new MirrorSyncError({
          message: `Failed to read response body from ${url}.`,
          cause,
        }),
    ),
  );
  return new Uint8Array(buffer);
});

const uploadToR2 = Effect.fn("mirror.uploadToR2")(function* (input: {
  readonly accountId: string;
  readonly apiToken: string;
  readonly bucket: string;
  readonly objectKey: string;
  readonly contentType: string;
  readonly body: Uint8Array;
}) {
  const httpClient = yield* HttpClient.HttpClient;
  const encodedKey = input.objectKey
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(input.accountId)}/r2/buckets/${encodeURIComponent(input.bucket)}/objects/${encodedKey}`;
  const request = HttpClientRequest.put(endpoint).pipe(
    HttpClientRequest.setHeader("Authorization", `Bearer ${input.apiToken}`),
    HttpClientRequest.setHeader("Content-Type", input.contentType),
    HttpClientRequest.setHeader("Cache-Control", "public, max-age=31536000, immutable"),
    HttpClientRequest.bodyUint8Array(input.body, input.contentType),
  );
  yield* httpClient.execute(request).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.mapError(
      (cause) =>
        new MirrorSyncError({
          message: `Failed to upload ${input.objectKey} to R2 bucket ${input.bucket}.`,
          cause,
        }),
    ),
  );
});

const runSync = Effect.fn("mirror.runSync")(function* (options: CliOptions) {
  const plan = buildCloudflaredMirrorPlan();
  const accountIdOpt = yield* Config.String("CLOUDFLARE_ACCOUNT_ID").pipe(Config.option);
  const apiTokenOpt = yield* Config.Redacted("CLOUDFLARE_API_TOKEN").pipe(Config.option);
  const accountId = Option.getOrElse(accountIdOpt, () => "").trim();
  const apiToken = Option.match(apiTokenOpt, {
    onNone: () => "",
    onSome: (token) => Redacted.value(token).trim(),
  });
  if (!options.dryRun && (!accountId || !apiToken)) {
    return yield* new MirrorSyncError({
      message: "CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must be set (or pass --dry-run).",
    });
  }

  for (const entry of plan) {
    yield* Effect.logInfo(`Fetching ${entry.upstreamUrl}`);
    const bytes = yield* fetchBytes(entry.upstreamUrl);
    if (entry.kind === "binary") {
      yield* verifyBytesSha256(bytes, entry.sha256, entry.filename);
    } else {
      const text = new TextDecoder().decode(bytes);
      if (!text.includes("Apache License") || !text.includes("Version 2.0")) {
        return yield* new MirrorSyncError({
          message: `Downloaded LICENSE from ${entry.upstreamUrl} does not look like Apache-2.0.`,
        });
      }
    }
    if (options.dryRun) {
      yield* Effect.logInfo(`[dry-run] Verified ${entry.objectKey} (${bytes.byteLength} bytes).`);
      continue;
    }
    yield* uploadToR2({
      accountId,
      apiToken,
      bucket: options.bucket,
      objectKey: entry.objectKey,
      contentType: entry.contentType,
      body: bytes,
    });
    yield* Effect.logInfo(
      `Uploaded ${entry.objectKey} (${bytes.byteLength} bytes) to R2 bucket ${options.bucket}.`,
    );
  }

  if (!options.dryRun && options.verifyDomain) {
    for (const entry of plan) {
      const mirrorUrl = `https://${options.verifyDomain}/${entry.objectKey}`;
      const bytes = yield* fetchBytes(mirrorUrl);
      if (entry.kind === "binary") {
        yield* verifyBytesSha256(bytes, entry.sha256, mirrorUrl);
      } else {
        const text = new TextDecoder().decode(bytes);
        if (!text.includes("Apache License")) {
          return yield* new MirrorSyncError({
            message: `Mirror LICENSE at ${mirrorUrl} failed verification.`,
          });
        }
      }
      yield* Effect.logInfo(`Verified mirror ${mirrorUrl} (${bytes.byteLength} bytes).`);
    }
  }
});

if (import.meta.main) {
  const options = parseCliArgs(process.argv.slice(2));
  runSync(options).pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
    NodeRuntime.runMain,
  );
}
