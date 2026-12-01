import { EnvironmentId, IsoDateTime } from "@t3tools/contracts";
import {
  SilanConversationTitle,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { SilanSpaceGoal, type SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { describe, expect, it } from "vite-plus/test";

import {
  archivedSpaceKey,
  countVisibleArchivedItems,
  selectSetAsideSpaces,
} from "./archivedItems.logic";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");

function makeSpaceEntry(
  overrides: Omit<Partial<SilanSpaceEntry>, "id" | "title"> & {
    readonly id: string;
    readonly title: string;
  },
): SilanSpaceEntry {
  return {
    id: SilanSpaceId.make(overrides.id),
    environmentId: overrides.environmentId ?? ENV_A,
    ownerScope: SilanScopeId.make("owner"),
    authorPrincipalId: SilanPrincipalId.make("u-1"),
    revision: overrides.revision ?? SilanRevision.make(1),
    title: SilanConversationTitle.make(overrides.title),
    goal: SilanSpaceGoal.make("Ship cleanly"),
    progressSummary: null,
    blocker: null,
    nextStep: null,
    origin: "userStated",
    status: overrides.status ?? "abandoned",
    adopted: overrides.adopted ?? true,
    originConversationId: null,
    source: null,
    mounts: [],
    createdAt: IsoDateTime.make("2026-11-20T00:00:00.000Z"),
    updatedAt: overrides.updatedAt ?? IsoDateTime.make("2026-11-21T00:00:00.000Z"),
  };
}

describe("archivedItems.logic", () => {
  it("keeps only adopted set-aside spaces and sorts newest first across environments", () => {
    const older = makeSpaceEntry({
      id: "sp-old",
      title: "Older set-aside",
      status: "abandoned",
      adopted: true,
      updatedAt: IsoDateTime.make("2026-11-21T10:00:00.000Z"),
    });
    const newer = makeSpaceEntry({
      id: "sp-new",
      title: "Newer set-aside",
      environmentId: ENV_B,
      status: "abandoned",
      adopted: true,
      updatedAt: IsoDateTime.make("2026-11-23T10:00:00.000Z"),
    });
    const dismissedProposal = makeSpaceEntry({
      id: "sp-proposal",
      title: "Dismissed proposal",
      status: "abandoned",
      adopted: false,
      updatedAt: IsoDateTime.make("2026-11-24T10:00:00.000Z"),
    });
    const active = makeSpaceEntry({
      id: "sp-active",
      title: "Active space",
      status: "active",
      adopted: true,
    });
    const completed = makeSpaceEntry({
      id: "sp-done",
      title: "Completed space",
      status: "completed",
      adopted: true,
    });
    const paused = makeSpaceEntry({
      id: "sp-paused",
      title: "Paused space",
      status: "paused",
      adopted: true,
    });

    const rows = selectSetAsideSpaces([
      {
        environmentId: ENV_A,
        environmentLabel: "Local",
        entries: [older, dismissedProposal, active, completed, paused],
      },
      {
        environmentId: ENV_B,
        environmentLabel: "Remote",
        entries: [newer],
      },
    ]);

    expect(rows.map((row) => [row.key, row.environmentLabel, row.space.title])).toEqual([
      [archivedSpaceKey(ENV_B, "sp-new"), "Remote", "Newer set-aside"],
      [archivedSpaceKey(ENV_A, "sp-old"), "Local", "Older set-aside"],
    ]);
  });

  it("counts only non-collapsed spaces and legacy threads", () => {
    const counts = countVisibleArchivedItems({
      spaceKeys: ["env-a:sp-1", "env-a:sp-2"],
      threadKeys: ["env-a:thr-1"],
      collapsedKeys: new Set(["env-a:sp-1"]),
    });

    expect(counts).toEqual({
      visibleSpaceCount: 1,
      visibleThreadCount: 1,
      totalVisibleCount: 2,
    });
  });
});
