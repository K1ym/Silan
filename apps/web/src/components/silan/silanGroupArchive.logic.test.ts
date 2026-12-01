import { EnvironmentId } from "@t3tools/contracts";
import { SilanBotGroupId } from "@t3tools/contracts/silan/bots";
import { describe, expect, it } from "vite-plus/test";

import { createDeferredGroupArchiveRegistry } from "./silanGroupArchive.logic";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const GRP_1 = SilanBotGroupId.make("grp-1");

describe("silanGroupArchive.logic", () => {
  it("tracks pending group archive claims per environment and prevents duplicate scheduling", () => {
    const registry = createDeferredGroupArchiveRegistry();

    expect(registry.isPending(ENV_A, GRP_1)).toBe(false);
    expect(registry.begin(ENV_A, GRP_1)).toBe(true);
    expect(registry.isPending(ENV_A, GRP_1)).toBe(true);
    expect(registry.begin(ENV_A, GRP_1)).toBe(false);
    expect(registry.isPending(ENV_B, GRP_1)).toBe(false);

    registry.finish(ENV_A, GRP_1);
    expect(registry.isPending(ENV_A, GRP_1)).toBe(false);
    expect(registry.begin(ENV_A, GRP_1)).toBe(true);
  });
});
