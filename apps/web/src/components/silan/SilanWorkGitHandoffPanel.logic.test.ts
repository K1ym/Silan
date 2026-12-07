import { IsoDateTime } from "@t3tools/contracts";
import type { SilanWorkGateReceipt, SilanWorkGitHandoff } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import {
  classifyUnifiedDiffLine,
  evaluateWorkFastForwardMergeReadiness,
  parseGateTargetPaths,
  resolveWorkGateStatus,
  shortGitSha,
} from "./SilanWorkGitHandoffPanel.logic";

const BASE_SHA = "1111111111111111111111111111111111111111";
const HEAD_SHA = "2222222222222222222222222222222222222222";
const OLD_SHA = "3333333333333333333333333333333333333333";

function makeHandoff(overrides: Partial<SilanWorkGitHandoff> = {}): SilanWorkGitHandoff {
  return {
    branch: "silan/feature-x",
    baseCommit: BASE_SHA,
    headCommit: HEAD_SHA,
    collectionStatus: "complete",
    dirtyWorktree: false,
    uncommittedCount: 0,
    aheadCount: 2,
    diffStat: { filesChanged: 3, insertions: 42, deletions: 7 },
    changedEntries: [
      { path: "apps/web/src/App.tsx", status: "modified" },
      { path: "infra/relay/src/index.ts", status: "modified" },
    ],
    highRiskPaths: [],
    ...overrides,
  };
}

function makeReceipt(overrides: Partial<SilanWorkGateReceipt> = {}): SilanWorkGateReceipt {
  return {
    headCommit: HEAD_SHA,
    kind: "hostGate",
    targetPaths: ["apps/web/src/App.test.ts"],
    exitCode: 0,
    allPassed: true,
    summary: "[gate] ALL PASSED",
    at: IsoDateTime.make("2026-12-06T12:00:00.000Z"),
    ...overrides,
  };
}

describe("SilanWorkGitHandoffPanel.logic", () => {
  it("shortens git SHAs and classifies gate receipt status across missing, stale, failed, and passed states", () => {
    expect(shortGitSha(HEAD_SHA)).toBe("2222222");
    const handoff = makeHandoff();

    expect(resolveWorkGateStatus(handoff, [])).toEqual({ kind: "missing" });
    expect(resolveWorkGateStatus(handoff, [makeReceipt({ headCommit: OLD_SHA })]).kind).toBe(
      "stale",
    );
    expect(
      resolveWorkGateStatus(handoff, [
        makeReceipt({
          allPassed: false,
          exitCode: 1,
          at: IsoDateTime.make("2026-12-06T12:05:00Z"),
        }),
        makeReceipt({ allPassed: true, exitCode: 0, at: IsoDateTime.make("2026-12-06T12:00:00Z") }),
      ]).kind,
    ).toBe("failed");
    expect(
      resolveWorkGateStatus(handoff, [
        makeReceipt({
          allPassed: false,
          exitCode: 1,
          at: IsoDateTime.make("2026-12-06T12:00:00Z"),
        }),
        makeReceipt({ allPassed: true, exitCode: 0, at: IsoDateTime.make("2026-12-06T12:05:00Z") }),
      ]).kind,
    ).toBe("passed");
  });

  it("blocks fast-forward merge until current headCommit has a passing gate and every high-risk path is confirmed", () => {
    const handoff = makeHandoff({
      highRiskPaths: ["infra/relay/src/index.ts", ".github/workflows/ci.yml"],
    });
    const passedGate = resolveWorkGateStatus(handoff, [makeReceipt()]);

    const unconfirmed = evaluateWorkFastForwardMergeReadiness({
      gitHandoff: handoff,
      gateStatus: passedGate,
      acknowledgedHighRiskPaths: new Set(["infra/relay/src/index.ts"]),
      hasMergePermission: true,
      busy: false,
    });
    expect(unconfirmed.allowed).toBe(false);
    expect(unconfirmed.blockingReason).toBe("highRiskUnconfirmed");
    expect(unconfirmed.unconfirmedHighRiskPaths).toEqual([".github/workflows/ci.yml"]);

    const confirmed = evaluateWorkFastForwardMergeReadiness({
      gitHandoff: handoff,
      gateStatus: passedGate,
      acknowledgedHighRiskPaths: new Set(["infra/relay/src/index.ts", ".github/workflows/ci.yml"]),
      hasMergePermission: true,
      busy: false,
    });
    expect(confirmed).toEqual({
      allowed: true,
      blockingReason: null,
      unconfirmedHighRiskPaths: [],
    });

    const staleAfterRebase = evaluateWorkFastForwardMergeReadiness({
      gitHandoff: handoff,
      gateStatus: resolveWorkGateStatus(handoff, [makeReceipt({ headCommit: OLD_SHA })]),
      acknowledgedHighRiskPaths: new Set(handoff.highRiskPaths),
      hasMergePermission: true,
      busy: false,
    });
    expect(staleAfterRebase.allowed).toBe(false);
    expect(staleAfterRebase.blockingReason).toBe("gateStale");
  });

  it("parses gate target paths and classifies unified diff lines", () => {
    expect(parseGateTargetPaths("a.test.ts, b.test.ts\n a.test.ts  c.test.ts")).toEqual([
      "a.test.ts",
      "b.test.ts",
      "c.test.ts",
    ]);
    expect(classifyUnifiedDiffLine("diff --git a/x b/x")).toBe("header");
    expect(classifyUnifiedDiffLine("@@ -1,2 +1,3 @@")).toBe("hunk");
    expect(classifyUnifiedDiffLine("+added")).toBe("add");
    expect(classifyUnifiedDiffLine("-removed")).toBe("del");
    expect(classifyUnifiedDiffLine(" unchanged")).toBe("context");
  });
});
