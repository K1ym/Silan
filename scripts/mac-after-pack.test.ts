import { describe, expect, it } from "vite-plus/test";

import afterPack, { adHocSignMacApp, isUniversalTempOutDir } from "./mac-after-pack.ts";

describe("mac-after-pack", () => {
  it("skips ad-hoc signing off macOS", () => {
    const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
    const signed = adHocSignMacApp("/tmp/Silan.app", {
      platform: "linux",
      runCommand: (command, args) => {
        calls.push({ command, args });
        return { status: 0 };
      },
    });
    expect(signed).toBe(false);
    expect(calls).toEqual([]);
  });

  it("ad-hoc signs and verifies the app bundle on macOS", () => {
    const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
    const signed = adHocSignMacApp("/tmp/Silan.app", {
      platform: "darwin",
      runCommand: (command, args) => {
        calls.push({ command, args });
        return { status: 0 };
      },
    });
    expect(signed).toBe(true);
    expect(calls).toEqual([
      { command: "codesign", args: ["--force", "--deep", "--sign", "-", "/tmp/Silan.app"] },
      { command: "codesign", args: ["--verify", "--deep", "--strict", "/tmp/Silan.app"] },
    ]);
  });

  it("throws when codesign fails", () => {
    expect(() =>
      adHocSignMacApp("/tmp/Silan.app", {
        platform: "darwin",
        runCommand: () => ({ status: 1, stderr: "code object is not signed at all" }),
      }),
    ).toThrow(/Ad-hoc codesign failed/);
  });

  it("skips intermediate universal temp directories before merging", async () => {
    expect(isUniversalTempOutDir("/tmp/dist/mac-universal-x64-temp")).toBe(true);
    expect(isUniversalTempOutDir("/tmp/dist/mac-universal-arm64-temp")).toBe(true);
    expect(isUniversalTempOutDir("/tmp/dist/mac-universal")).toBe(false);
    expect(isUniversalTempOutDir("/tmp/dist/mac-arm64")).toBe(false);

    // Must return without touching the filesystem or invoking codesign.
    await expect(
      afterPack({
        appOutDir: "/nonexistent/dist/mac-universal-x64-temp",
        electronPlatformName: "darwin",
        arch: 1,
        packager: { appInfo: { productFilename: "Silan" } },
      }),
    ).resolves.toBeUndefined();
  });
});
