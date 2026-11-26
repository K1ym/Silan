import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { CLOUDFLARED_RELEASE_ASSETS, CLOUDFLARED_VERSION } from "@t3tools/shared/relayClient";
import * as Effect from "effect/Effect";

import { buildCloudflaredMirrorPlan, verifyBytesSha256 } from "./sync-cloudflared-mirror.ts";

describe("sync-cloudflared-mirror", () => {
  it("deduplicates platform assets and appends the official Apache-2.0 LICENSE", () => {
    const plan = buildCloudflaredMirrorPlan(CLOUDFLARED_VERSION, CLOUDFLARED_RELEASE_ASSETS);
    const keys = plan.map((entry) => entry.objectKey);
    assert.deepStrictEqual(keys, [
      `cloudflared/${CLOUDFLARED_VERSION}/cloudflared-darwin-amd64.tgz`,
      `cloudflared/${CLOUDFLARED_VERSION}/cloudflared-darwin-arm64.tgz`,
      `cloudflared/${CLOUDFLARED_VERSION}/cloudflared-linux-amd64`,
      `cloudflared/${CLOUDFLARED_VERSION}/cloudflared-linux-arm64`,
      `cloudflared/${CLOUDFLARED_VERSION}/cloudflared-windows-amd64.exe`,
      `cloudflared/${CLOUDFLARED_VERSION}/LICENSE`,
    ]);
    const license = plan.at(-1)!;
    assert.strictEqual(license.kind, "license");
    assert.strictEqual(
      license.upstreamUrl,
      `https://raw.githubusercontent.com/cloudflare/cloudflared/${CLOUDFLARED_VERSION}/LICENSE`,
    );
  });

  it.effect("verifies matching SHA256 and rejects mismatched payloads", () =>
    Effect.gen(function* () {
      const payload = new TextEncoder().encode("cloudflared-test-bytes");
      const sha = yield* verifyBytesSha256(
        payload,
        "092306014eb95f276636f8f76de167629a95fd92bb96182f93dac2f1e1991f17",
        "test-binary",
      );
      assert.strictEqual(sha, "092306014eb95f276636f8f76de167629a95fd92bb96182f93dac2f1e1991f17");

      const error = yield* verifyBytesSha256(payload, "0".repeat(64), "test-binary").pipe(
        Effect.flip,
      );
      assert.include(error.message, "SHA256 mismatch");
    }).pipe(Effect.provide(NodeCrypto.layer)),
  );
});
