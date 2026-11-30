import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopSystemProxy from "./DesktopSystemProxy.ts";

describe("DesktopSystemProxy", () => {
  describe("parseElectronProxyResolution", () => {
    it("returns null for DIRECT", () => {
      assert.deepStrictEqual(DesktopSystemProxy.parseElectronProxyResolution("DIRECT"), {
        url: null,
      });
    });

    it("parses PROXY, HTTP, and HTTPS directives including PAC fallbacks and IPv6", () => {
      assert.deepStrictEqual(
        DesktopSystemProxy.parseElectronProxyResolution("PROXY 127.0.0.1:7890; DIRECT"),
        { url: "http://127.0.0.1:7890" },
      );
      assert.deepStrictEqual(
        DesktopSystemProxy.parseElectronProxyResolution("HTTPS proxy.corp.example:8443; DIRECT"),
        { url: "https://proxy.corp.example:8443" },
      );
      assert.deepStrictEqual(
        DesktopSystemProxy.parseElectronProxyResolution("http [::1]:7897; DIRECT"),
        { url: "http://[::1]:7897" },
      );
    });

    it("skips SOCKS5 when an HTTP/HTTPS proxy fallback is present in PAC results", () => {
      assert.deepStrictEqual(
        DesktopSystemProxy.parseElectronProxyResolution(
          "SOCKS5 127.0.0.1:7891; PROXY 127.0.0.1:7890; DIRECT",
        ),
        { url: "http://127.0.0.1:7890" },
      );
    });

    it("reports unsupported SOCKS-only results without returning an invalid proxy URL", () => {
      assert.deepStrictEqual(
        DesktopSystemProxy.parseElectronProxyResolution("SOCKS5 127.0.0.1:7891; DIRECT"),
        {
          url: null,
          unsupportedDirective: "SOCKS5 127.0.0.1:7891",
        },
      );
    });

    it("ignores malformed entries safely", () => {
      assert.deepStrictEqual(
        DesktopSystemProxy.parseElectronProxyResolution(
          "PROXY not a valid host; PROXY 127.0.0.1:8080",
        ),
        { url: "http://127.0.0.1:8080" },
      );
      assert.deepStrictEqual(DesktopSystemProxy.parseElectronProxyResolution(";;;"), {
        url: null,
      });
    });
  });

  describe("buildProxyEnvPatch", () => {
    it("injects upper/lower proxy vars, private/EasyTier/Tailscale NO_PROXY, and NODE_USE_ENV_PROXY", () => {
      const patch = DesktopSystemProxy.buildProxyEnvPatch({
        existingEnv: {},
        resolvedProxyUrl: "http://127.0.0.1:7890",
      });
      assert.strictEqual(patch.HTTP_PROXY, "http://127.0.0.1:7890");
      assert.strictEqual(patch.HTTPS_PROXY, "http://127.0.0.1:7890");
      assert.strictEqual(patch.http_proxy, "http://127.0.0.1:7890");
      assert.strictEqual(patch.https_proxy, "http://127.0.0.1:7890");
      assert.strictEqual(patch.NODE_USE_ENV_PROXY, "1");
      assert.include(patch.NO_PROXY, "localhost");
      assert.include(patch.NO_PROXY, "127.0.0.1");
      assert.include(patch.NO_PROXY, "10.0.0.0/8");
      assert.include(patch.NO_PROXY, "100.64.0.0/10");
      assert.strictEqual(patch.no_proxy, patch.NO_PROXY);
    });

    it("preserves explicit user proxy env vars and merges user NO_PROXY entries", () => {
      const patch = DesktopSystemProxy.buildProxyEnvPatch({
        existingEnv: {
          HTTPS_PROXY: "http://custom-proxy:3128",
          NO_PROXY: "internal.corp,localhost",
        },
        resolvedProxyUrl: "http://127.0.0.1:7890",
      });
      assert.strictEqual(patch.HTTPS_PROXY, undefined);
      assert.strictEqual(patch.HTTP_PROXY, undefined);
      assert.strictEqual(patch.NODE_USE_ENV_PROXY, "1");
      assert.isTrue(patch.NO_PROXY?.startsWith("internal.corp,localhost,"));
      assert.include(patch.NO_PROXY, "192.168.0.0/16");
    });

    it("returns an empty patch when no proxy is configured", () => {
      assert.deepStrictEqual(
        DesktopSystemProxy.buildProxyEnvPatch({
          existingEnv: {},
          resolvedProxyUrl: null,
        }),
        {},
      );
    });
  });

  describe("service", () => {
    it.effect(
      "falls through split-tunnel PAC probes until an external host resolves a proxy",
      () => {
        const seen: Array<string> = [];
        return Effect.gen(function* () {
          const service = yield* DesktopSystemProxy.DesktopSystemProxy;
          const patch = yield* service.resolveEnvPatch({});
          assert.deepStrictEqual(seen, ["https://github.com", "https://api.openai.com"]);
          assert.strictEqual(patch.HTTPS_PROXY, "http://127.0.0.1:7897");
        }).pipe(
          Effect.provide(
            DesktopSystemProxy.layerTest(async (url) => {
              seen.push(url);
              if (url === "https://github.com") return "DIRECT";
              return "PROXY 127.0.0.1:7897; DIRECT";
            }),
          ),
        );
      },
    );

    it.effect("degrades cleanly to direct when resolveProxy hangs past its timeout", () =>
      Effect.gen(function* () {
        const service = yield* DesktopSystemProxy.DesktopSystemProxy;
        const fiber = yield* service.resolveEnvPatch({}).pipe(Effect.forkChild);
        yield* TestClock.adjust("10 seconds");
        const patch = yield* Fiber.join(fiber);
        assert.deepStrictEqual(patch, {});
      }).pipe(Effect.provide(DesktopSystemProxy.layerTest(() => new Promise<string>(() => {})))),
    );
  });
});
