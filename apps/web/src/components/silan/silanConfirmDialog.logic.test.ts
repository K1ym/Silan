import { describe, expect, it } from "vite-plus/test";

import { runConfirmDialogAction } from "./silanConfirmDialog.logic";

describe("silanConfirmDialog.logic", () => {
  it("succeeds when action resolves to void or true", async () => {
    await expect(
      runConfirmDialogAction({
        action: async () => undefined,
        fallbackError: "Fallback",
      }),
    ).resolves.toEqual({ ok: true, error: null });

    await expect(
      runConfirmDialogAction({
        action: () => true,
        fallbackError: "Fallback",
      }),
    ).resolves.toEqual({ ok: true, error: null });
  });

  it("returns fallbackError when action resolves to false", async () => {
    await expect(
      runConfirmDialogAction({
        action: async () => false,
        fallbackError: "Could not remove server.",
      }),
    ).resolves.toEqual({ ok: false, error: "Could not remove server." });
  });

  it("surfaces Error messages and custom formatted errors when action rejects", async () => {
    await expect(
      runConfirmDialogAction({
        action: async () => {
          throw new Error("Connection lost");
        },
        fallbackError: "Fallback",
      }),
    ).resolves.toEqual({ ok: false, error: "Connection lost" });

    await expect(
      runConfirmDialogAction({
        action: async () => {
          throw { code: "E_OFFLINE" };
        },
        fallbackError: "Fallback",
        formatError: () => "Server is offline.",
      }),
    ).resolves.toEqual({ ok: false, error: "Server is offline." });

    await expect(
      runConfirmDialogAction({
        action: async () => {
          throw new Error("   ");
        },
        fallbackError: "Fallback",
      }),
    ).resolves.toEqual({ ok: false, error: "Fallback" });
  });
});
