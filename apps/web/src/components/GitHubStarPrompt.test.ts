import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import type { toastManager } from "./ui/toast";

const { add, openExternal, checkStarred } = vi.hoisted(() => ({
  add: vi.fn<typeof toastManager.add>(),
  openExternal: vi.fn(async (_url: string) => {}),
  checkStarred: vi.fn(),
}));
vi.mock("./ui/toast", () => ({ toastManager: { add, update: vi.fn(), close: vi.fn() } }));
vi.mock("../localApi", () => ({ readLocalApi: () => ({ shell: { openExternal } }) }));
vi.mock("../rpc/atomRegistry", () => ({ appAtomRegistry: {} }));
vi.mock("../state/sourceControl", () => ({
  sourceControlEnvironment: { checkStarred, star: {} },
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  runAtomCommand: checkStarred,
}));

const environmentId = EnvironmentId.make("environment-1");

describe("recordPromptSent", () => {
  it("is disabled in Silan 1 and never prompts for a GitHub star", async () => {
    const { recordPromptSent } = await import("./GitHubStarPrompt");
    for (let sent = 0; sent < 10; sent++) {
      await recordPromptSent(environmentId);
    }
    expect(add).not.toHaveBeenCalled();
    expect(checkStarred).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
  });
});
