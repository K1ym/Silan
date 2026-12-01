import type {
  SilanSidebarBotRow,
  SilanSidebarGroupRow,
  SilanSidebarHelpingItem,
} from "@t3tools/client-runtime/state/silan";
import { SilanBotGroupId, SilanBotId } from "@t3tools/contracts/silan/bots";
import { SilanRevision } from "@t3tools/contracts/silan/domain";
import { describe, expect, it } from "vite-plus/test";

import {
  partitionSilanSidebarCompanions,
  resolveFirstCompanionSection,
} from "./silanSidebarSections.logic";

function makeTempBot(id: string, name: string): SilanSidebarBotRow {
  return {
    id: SilanBotId.make(id),
    revision: SilanRevision.make(1),
    name,
    summary: "",
    avatar: { seed: id },
    tenancy: "temporary",
    lifecycle: "active",
    pinned: false,
    categoryId: null,
    sortOrder: 0,
    runnerLabel: "Codex",
    ringState: "idle",
    isBusy: false,
    subtitle: null,
  };
}

function makeGroupRow(id: string, title: string): SilanSidebarGroupRow {
  return {
    id: SilanBotGroupId.make(id),
    revision: SilanRevision.make(1),
    title,
    goal: null,
    conversationId: null,
    frontAvatar: { kind: "silan" },
    backAvatar: { kind: "silan" },
    ringState: "idle",
    runningBotIds: [],
    subtitle: {
      kind: "leadSummary",
      leadKind: "silan",
      leadBotName: null,
      memberCount: 2,
      goal: null,
    },
  };
}

describe("silanSidebarSections.logic", () => {
  it("separates space-bound groups, permanent standalone groups, and temporary helpers", () => {
    const tmpBot = makeTempBot("bot-tmp", "Proofreader");
    const spaceGroup = makeGroupRow("grp-space", "Release crew");
    const standaloneGroup = makeGroupRow("grp-perm", "Migration crew");
    const orphanedSpaceGroup = makeGroupRow("grp-hidden-space", "Archived space crew");

    const helpingItems: ReadonlyArray<SilanSidebarHelpingItem> = [
      { kind: "temporaryBot", bot: tmpBot },
      { kind: "group", group: spaceGroup },
      { kind: "group", group: standaloneGroup },
      { kind: "group", group: orphanedSpaceGroup },
    ];

    const result = partitionSilanSidebarCompanions({
      helpingItems,
      groupSpaceIdById: new Map([
        [spaceGroup.id, "space-1"],
        [standaloneGroup.id, null],
        [orphanedSpaceGroup.id, "space-hidden"],
      ]),
      visibleSpaceIds: new Set(["space-1"]),
    });

    expect(result.spaceGroupsBySpaceId.get("space-1")).toEqual([spaceGroup]);
    expect(result.standaloneGroups).toEqual([standaloneGroup, orphanedSpaceGroup]);
    expect(result.temporaryBots).toEqual([tmpBot]);
  });

  it("picks the single first companion section that hosts the header actions", () => {
    expect(
      resolveFirstCompanionSection({
        hasStandaloneGroups: true,
        hasTemporaryBots: true,
        hasCategories: true,
      }),
    ).toBe("groups");
    expect(
      resolveFirstCompanionSection({
        hasStandaloneGroups: false,
        hasTemporaryBots: true,
        hasCategories: true,
      }),
    ).toBe("helpingOut");
    expect(
      resolveFirstCompanionSection({
        hasStandaloneGroups: false,
        hasTemporaryBots: false,
        hasCategories: true,
      }),
    ).toBe("categories");
    expect(
      resolveFirstCompanionSection({
        hasStandaloneGroups: false,
        hasTemporaryBots: false,
        hasCategories: false,
      }),
    ).toBe("empty");
  });
});
