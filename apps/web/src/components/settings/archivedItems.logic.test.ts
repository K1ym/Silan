import { EnvironmentId, IsoDateTime, ProviderInstanceId } from "@t3tools/contracts";
import {
  SilanBotGroupId,
  SilanBotId,
  type SilanBotGroup,
  type SilanBotRosterEntry,
} from "@t3tools/contracts/silan/bots";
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
  archivedBotKey,
  archivedGroupKey,
  archivedSpaceKey,
  countVisibleArchivedItems,
  selectArchivedCompanions,
  selectSetAsideSpaces,
  summarizeQuietArchivedCompanions,
  summarizeQuietSetAsideSpaces,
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

function makeBotEntry(
  overrides: Omit<Partial<SilanBotRosterEntry>, "id" | "name"> & {
    readonly id: string;
    readonly name: string;
  },
): SilanBotRosterEntry {
  return {
    id: SilanBotId.make(overrides.id),
    environmentId: overrides.environmentId ?? ENV_A,
    ownerScope: SilanScopeId.make("owner"),
    revision: overrides.revision ?? SilanRevision.make(1),
    name: overrides.name,
    avatar: { seed: "eng" },
    summary: "Helps ship releases",
    instructions: "",
    source: "ownerCreated",
    tenancy: overrides.tenancy ?? "permanent",
    originText: null,
    leaveAt: null,
    lifecycle: overrides.lifecycle ?? "archived",
    holds: [],
    reportsTo: { kind: "silan" },
    defaultRunner: {
      kind: "codingCli",
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    },
    budgetPolicy: { maxConsecutiveFailures: 3 },
    skillNoteId: null,
    categoryId: null,
    pinnedAt: null,
    sortOrder: 0,
    proposal: overrides.proposal ?? null,
    createdAt: IsoDateTime.make("2026-11-20T00:00:00.000Z"),
    updatedAt: overrides.updatedAt ?? IsoDateTime.make("2026-11-21T00:00:00.000Z"),
    activity: { state: "idle" },
    memberships: [],
  };
}

function makeGroupEntry(
  overrides: Omit<Partial<SilanBotGroup>, "id" | "title"> & {
    readonly id: string;
    readonly title: string;
  },
): SilanBotGroup {
  return {
    id: SilanBotGroupId.make(overrides.id),
    environmentId: overrides.environmentId ?? ENV_A,
    ownerScope: SilanScopeId.make("owner"),
    revision: overrides.revision ?? SilanRevision.make(1),
    title: overrides.title,
    goal: "Align release notes",
    spaceId: null,
    projectId: null,
    conversationId: null,
    lead: { kind: "silan" },
    members: [{ botId: SilanBotId.make("bot-member"), role: "helper" }],
    lifecycle: overrides.lifecycle ?? "archived",
    createdAt: IsoDateTime.make("2026-11-20T00:00:00.000Z"),
    updatedAt: overrides.updatedAt ?? IsoDateTime.make("2026-11-22T00:00:00.000Z"),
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

  it("counts only non-collapsed spaces, companions, and legacy threads", () => {
    const counts = countVisibleArchivedItems({
      spaceKeys: ["env-a:sp-1", "env-a:sp-2"],
      companionKeys: ["env-a:bot:b-1", "env-a:group:g-1"],
      threadKeys: ["env-a:thr-1"],
      collapsedKeys: new Set(["env-a:sp-1", "env-a:bot:b-1"]),
    });

    expect(counts).toEqual({
      visibleSpaceCount: 1,
      visibleCompanionCount: 1,
      visibleThreadCount: 1,
      totalVisibleCount: 3,
    });
  });

  it("selects archived Bots and Groups, skips rejected proposals, and sorts newest first", () => {
    const activeBot = makeBotEntry({
      id: "bot-active",
      name: "Active Bot",
      lifecycle: "active",
    });
    const archivedPermanent = makeBotEntry({
      id: "bot-arch",
      name: "Release Auditor",
      lifecycle: "archived",
      updatedAt: IsoDateTime.make("2026-11-22T09:00:00.000Z"),
    });
    const archivedAcceptedProposal = makeBotEntry({
      id: "bot-accepted-arch",
      name: "Accepted Then Archived",
      lifecycle: "archived",
      proposal: {
        rationale: "Proposed for release",
        decidedAt: IsoDateTime.make("2026-11-20T00:00:00.000Z"),
        decision: "accepted",
        suggestedMemberships: [],
      },
      updatedAt: IsoDateTime.make("2026-11-21T09:00:00.000Z"),
    });
    const rejectedProposal = makeBotEntry({
      id: "bot-rejected",
      name: "Rejected Proposal",
      lifecycle: "archived",
      proposal: {
        rationale: "Not needed",
        decidedAt: IsoDateTime.make("2026-11-20T00:00:00.000Z"),
        decision: "rejected",
        suggestedMemberships: [],
      },
      updatedAt: IsoDateTime.make("2026-11-25T09:00:00.000Z"),
    });
    const archivedGroup = makeGroupEntry({
      id: "grp-arch",
      title: "Pricing Sync",
      environmentId: ENV_B,
      lifecycle: "archived",
      updatedAt: IsoDateTime.make("2026-11-24T12:00:00.000Z"),
    });
    const activeGroup = makeGroupEntry({
      id: "grp-active",
      title: "Active Crew",
      environmentId: ENV_B,
      lifecycle: "active",
    });

    const rows = selectArchivedCompanions([
      {
        environmentId: ENV_A,
        environmentLabel: "Local",
        bots: [activeBot, archivedPermanent, archivedAcceptedProposal, rejectedProposal],
        groups: [],
      },
      {
        environmentId: ENV_B,
        environmentLabel: "Remote",
        bots: [],
        groups: [archivedGroup, activeGroup],
      },
    ]);

    expect(
      rows.map((row) => [
        row.kind,
        row.key,
        row.environmentLabel,
        row.kind === "bot" ? row.bot.name : row.group.title,
      ]),
    ).toEqual([
      ["group", archivedGroupKey(ENV_B, "grp-arch"), "Remote", "Pricing Sync"],
      ["bot", archivedBotKey(ENV_A, "bot-arch"), "Local", "Release Auditor"],
      ["bot", archivedBotKey(ENV_A, "bot-accepted-arch"), "Local", "Accepted Then Archived"],
    ]);
  });

  it("hides quiet archive rows at zero and tracks visible Bot/Group/Space counts separately", () => {
    expect(
      summarizeQuietSetAsideSpaces({
        spaceKeys: [],
        collapsedKeys: new Set(),
        retainedCount: 0,
      }),
    ).toEqual({ visibleCount: 0, showRow: false });

    expect(
      summarizeQuietSetAsideSpaces({
        spaceKeys: ["env-a:sp-1"],
        collapsedKeys: new Set(["env-a:sp-1"]),
        retainedCount: 1,
      }),
    ).toEqual({ visibleCount: 0, showRow: true });

    const botRow = selectArchivedCompanions([
      {
        environmentId: ENV_A,
        environmentLabel: "Local",
        bots: [makeBotEntry({ id: "bot-1", name: "Bot One" })],
        groups: [makeGroupEntry({ id: "grp-1", title: "Group One" })],
      },
    ]);

    expect(
      summarizeQuietArchivedCompanions({
        rows: [],
        collapsedKeys: new Set(),
        retainedCount: 0,
      }),
    ).toEqual({
      visibleBotCount: 0,
      visibleGroupCount: 0,
      totalVisibleCount: 0,
      showRow: false,
    });

    expect(
      summarizeQuietArchivedCompanions({
        rows: botRow,
        collapsedKeys: new Set([archivedBotKey(ENV_A, "bot-1")]),
        retainedCount: 1,
      }),
    ).toEqual({
      visibleBotCount: 0,
      visibleGroupCount: 1,
      totalVisibleCount: 1,
      showRow: true,
    });
  });
});
