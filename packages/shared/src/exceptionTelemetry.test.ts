import { describe, expect, it } from "@effect/vitest";

import {
  createExceptionRateLimiter,
  parseAndFilterSilanStackFrames,
  sanitizeExceptionReport,
  sanitizeTelemetryText,
} from "./exceptionTelemetry.ts";

describe("exceptionTelemetry", () => {
  describe("sanitizeTelemetryText", () => {
    it("replaces POSIX and Windows home directories with ~ and strips subpaths", () => {
      expect(sanitizeTelemetryText("Cannot access /Users/alice", { homeDir: "/Users/alice" })).toBe(
        "Cannot access ~",
      );
      expect(
        sanitizeTelemetryText("ENOENT: open '/Users/alice/projects/secret-client/src/billing.ts'", {
          homeDir: "/Users/alice",
        }),
      ).toBe("ENOENT: open '~/<path>'");
      expect(
        sanitizeTelemetryText("Failed in /home/ubuntu/.silan/worktrees/acme-repo/index.ts"),
      ).toBe("Failed in ~/<path>");
      expect(sanitizeTelemetryText("spawn C:\\Users\\Bob\\Work\\secret-app\\tool.exe ENOENT")).toBe(
        "spawn ~/<path> ENOENT",
      );
    });

    it("strips explicit project paths and arbitrary non-home absolute paths", () => {
      expect(
        sanitizeTelemetryText("Git failed in /srv/work/acme-secret/packages/api/main.ts", {
          projectPaths: ["/srv/work/acme-secret"],
        }),
      ).toBe("Git failed in <project>");
      expect(sanitizeTelemetryText("Cannot read /opt/private-repo/src/secrets.json")).toBe(
        "Cannot read <path>",
      );
      expect(sanitizeTelemetryText("Missing D:\\Clients\\TopSecret\\app.ts")).toBe(
        "Missing <path>",
      );
    });

    it("strips URL query strings, fragments, and userinfo", () => {
      expect(
        sanitizeTelemetryText(
          "Request failed: https://alice:supersecret@api.example.com/v1/items?api_key=abc123&q=prompt#section",
        ),
      ).toBe("Request failed: https://api.example.com/v1/items");
      expect(
        sanitizeTelemetryText("WebSocket closed on /ws?wsTicket=secret-ticket&dpop=proof-123"),
      ).toBe("WebSocket closed on /ws");
    });

    it("redacts token, key, JWT, and credential-like strings", () => {
      const input = [
        "Authorization: Bearer sk-ant-api03-abcdef1234567890",
        "key=phc_1234567890abcdef",
        "token: ghp_abcdef1234567890123456",
        "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
        "api_key=my-raw-secret-value",
        "digest deadbeef0123456789abcdef0123456789abcdef",
      ].join(" | ");
      const sanitized = sanitizeTelemetryText(input);
      expect(sanitized).not.toContain("sk-ant-api03");
      expect(sanitized).not.toContain("phc_1234567890");
      expect(sanitized).not.toContain("ghp_abcdef");
      expect(sanitized).not.toContain("eyJhbGciOiJIUzI1NiJ9");
      expect(sanitized).not.toContain("my-raw-secret-value");
      expect(sanitized).not.toContain("deadbeef0123456789");
      expect(sanitized).toContain("<redacted>");
    });
  });

  describe("parseAndFilterSilanStackFrames", () => {
    it("keeps only Silan frames and normalizes paths, stripping hostnames and queries", () => {
      const stack = [
        "TypeError: Cannot read properties of undefined",
        "    at handleRpc (/home/alice/dev/Silan/apps/server/src/ws.ts:421:13)",
        "    at runEffect (/home/alice/dev/Silan/node_modules/effect/dist/esm/Effect.js:88:4)",
        "    at processTicksAndRejections (node:internal/process/task_queues:95:5)",
        "    at SharedHelper (file:///Users/bob/Silan/packages/shared/src/url.ts:19:7)",
        "    at ElectronMain (/Applications/Silan.app/Contents/Resources/app.asar/dist-electron/main.cjs:120:4)",
        "    at CliEntry (binMain.mjs:900:12)",
        "    at UserScript (/Users/bob/secret-project/index.ts:10:1)",
        "    at ExtensionFn (chrome-extension://abcdef/content.js:1:1)",
        "    at WebView (https://my-macbook.tail12345.ts.net/assets/index-Ab12Cd34.js?token=xyz:55:21)",
        "    at ThirdParty (https://cdn.example.com/lib.js:1:2)",
      ].join("\n");

      const frames = parseAndFilterSilanStackFrames(stack, {
        homeDir: "/home/alice",
        webOrigin: "https://my-macbook.tail12345.ts.net",
      });

      expect(frames).toEqual([
        {
          function: "handleRpc",
          filename: "apps/server/src/ws.ts",
          lineno: 421,
          colno: 13,
          in_app: true,
        },
        {
          function: "SharedHelper",
          filename: "packages/shared/src/url.ts",
          lineno: 19,
          colno: 7,
          in_app: true,
        },
        {
          function: "ElectronMain",
          filename: "app.asar/dist-electron/main.cjs",
          lineno: 120,
          colno: 4,
          in_app: true,
        },
        { function: "CliEntry", filename: "binMain.mjs", lineno: 900, colno: 12, in_app: true },
        {
          function: "WebView",
          filename: "web/assets/index-Ab12Cd34.js",
          lineno: 55,
          colno: 21,
          in_app: true,
        },
      ]);
    });
  });

  describe("sanitizeExceptionReport", () => {
    it("infers known provider driver from Silan frames and rejects unknown provider strings", () => {
      const inferred = sanitizeExceptionReport({
        source: "server.defect",
        type: "Error",
        message: "Adapter failed at /Users/alice/my-secret-repo",
        stack:
          "Error: boom\n    at send (/home/dev/Silan/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts:12:3)",
        provider: "user-custom-instance-id",
      });
      expect(inferred.provider).toBe("codex");
      expect(inferred.message).toBe("Adapter failed at ~/<path>");

      const unknownOnly = sanitizeExceptionReport({
        source: "server.defect",
        type: "Error",
        message: "Generic failure",
        provider: "custom-secret-provider-name",
      });
      expect(unknownOnly.provider).toBeUndefined();
    });
  });

  describe("createExceptionRateLimiter", () => {
    it("allows up to maxPerFingerprint reports per fingerprint in a session and drops excess", () => {
      const limiter = createExceptionRateLimiter({ maxPerFingerprint: 5 });
      const results = Array.from({ length: 7 }, () =>
        limiter.shouldAllow("server.defect:Error:1234abcd"),
      );
      expect(results).toEqual([true, true, true, true, true, false, false]);
      expect(limiter.count("server.defect:Error:1234abcd")).toBe(5);

      // Distinct fingerprints keep their own budget.
      expect(limiter.shouldAllow("web.error:TypeError:deadbeef")).toBe(true);
    });
  });
});
