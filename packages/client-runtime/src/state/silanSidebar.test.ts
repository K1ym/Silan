// @effect-diagnostics globalDate:off -- Test fixtures pass fixed local Date timestamps into pure sidebar selectors.
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import {
  SilanBotCategoryId,
  SilanBotDecisionId,
  SilanBotGroupId,
  SilanBotId,
  type SilanBotCategory,
  type SilanBotDecision,
  type SilanBotGroup,
  type SilanBotRosterEntry,
  type SilanBotThreadAssignment,
  type SilanProjectGovernanceSummary,
} from "@t3tools/contracts/silan/bots";
import { SilanRevision, SilanScopeId } from "@t3tools/contracts/silan/domain";
import { describe, expect, it } from "vite-plus/test";

import { summarizeSilanEnvironmentFacts, resolveSilanHeaderState } from "./silanHeader.ts";
import {
  extractSilanProjectMonogram,
  resolveSilanSidebarBots,
  resolveSilanSidebarProjects,
  type SilanSidebarProjectInput,
  type SilanSidebarThreadInput,
} from "./silanSidebar.ts";

const ENV_ID = EnvironmentId.make("env-1");
const SCOPE_ID = SilanScopeId.make("owner:local");
const REV_1 = SilanRevision.make(1);
const NOW = new Date("2026-11-24T14:30:00.000Z");

function makeBot(id: string, overrides: Partial<SilanBotRosterEntry> = {}): SilanBotRosterEntry {
  return {
    id: SilanBotId.make(id),
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    revision: REV_1,
    name: id,
    avatar: { seed: "eng" },
    summary: "Handles backend tasks",
    instructions: "",
    source: "ownerCreated",
    tenancy: "permanent",
    originText: null,
    leaveAt: null,
    lifecycle: "active",
    holds: [],
    reportsTo: { kind: "silan" },
    defaultRunner: {
      kind: "codingCli",
      instanceId: ProviderInstanceId.make("claude"),
      model: "claude-sonnet-4-6",
    },
    budgetPolicy: { maxConsecutiveFailures: 3 },
    skillNoteId: null,
    categoryId: null,
    pinnedAt: null,
    sortOrder: 0,
    proposal: null,
    createdAt: "2026-11-24T08:00:00.000Z",
    updatedAt: "2026-11-24T08:00:00.000Z",
    activity: { state: "idle" },
    memberships: [],
    ...overrides,
  };
}

function makeProject(
  id: string,
  title: string,
  overrides: Partial<SilanSidebarProjectInput> = {},
): SilanSidebarProjectInput {
  return {
    id: ProjectId.make(id),
    environmentId: ENV_ID,
    title,
    workspaceRoot: `/workspace/${id}`,
    createdAt: "2026-11-20T00:00:00.000Z",
    updatedAt: "2026-11-20T00:00:00.000Z",
    ...overrides,
  };
}

function makeThread(
  id: string,
  projectId: string,
  title: string,
  overrides: Partial<SilanSidebarThreadInput> = {},
): SilanSidebarThreadInput {
  return {
    id: ThreadId.make(id),
    environmentId: ENV_ID,
    projectId: ProjectId.make(projectId),
    title,
    providerInstanceId: ProviderInstanceId.make("codex"),
    deletedAt: null,
    archivedAt: null,
    settledAt: null,
    settledOverride: null,
    snoozedAt: null,
    snoozedUntil: null,
    lineage: {
      parentThreadId: null,
      rootThreadId: ThreadId.make(id),
      relationshipToParent: null,
    },
    interactionMode: "default",
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    latestRun: null,
    runtime: null,
    updatedAt: "2026-11-24T14:00:00.000Z",
    ...overrides,
  };
}

describe("silanSidebar", () => {
  it("extracts Unicode first grapheme for project monogram tiles", () => {
    expect(extractSilanProjectMonogram("eremion")).toBe("e");
    expect(extractSilanProjectMonogram("  官网 ")).toBe("官");
    expect(extractSilanProjectMonogram("")).toBe("?");
  });

  it("computes project most-urgent-wins status, Bot lead badge, and active children", () => {
    const projects = [makeProject("p-eremion", "eremion"), makeProject("p-web", "官网")];
    const bots = [
      makeBot("bot-eng", { name: "工程师", avatar: { seed: "eng" } }),
      makeBot("bot-qa", { name: "测试", avatar: { seed: "qa" } }),
    ];
    const governance: SilanProjectGovernanceSummary[] = [
      {
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        projectId: ProjectId.make("p-eremion"),
        revision: REV_1,
        lead: { kind: "bot", botId: SilanBotId.make("bot-eng") },
        rulesNoteId: null,
        updatedAt: "2026-11-24T12:00:00.000Z",
        memberships: [],
      },
    ];
    const threads = [
      makeThread("t-wait", "p-eremion", "跑回归测试", {
        hasPendingApprovals: true,
        updatedAt: "2026-11-24T14:10:00.000Z",
      }),
      makeThread("t-you", "p-eremion", "修输入框粘贴", {
        runtime: {
          status: "running",
          activeRunId: "run-1" as never,
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerName: null,
          lastError: null,
          updatedAt: "2026-11-24T14:05:00.000Z",
        },
        updatedAt: "2026-11-24T14:05:00.000Z",
      }),
      makeThread("t-done", "p-eremion", "已完成的历史线程", {
        settledAt: "2026-11-23T10:00:00.000Z",
        updatedAt: "2026-11-23T10:00:00.000Z",
      }),
    ];
    const assignments: SilanBotThreadAssignment[] = [
      {
        threadId: ThreadId.make("t-wait"),
        botId: SilanBotId.make("bot-qa"),
        projectId: ProjectId.make("p-eremion"),
        roleInTask: "lead",
        parentThreadId: null,
        delegationDepth: 1,
        effectiveAccess: "workspaceWrite",
        workId: null,
        groupId: null,
        conversationId: null,
        headline: "跑回归测试",
        createdAt: "2026-11-24T14:00:00.000Z",
        updatedAt: "2026-11-24T14:10:00.000Z",
      },
    ];

    const resolved = resolveSilanSidebarProjects({
      now: NOW,
      projects,
      threads,
      bots,
      projectGovernance: governance,
      threadAssignments: assignments,
    });

    expect(resolved).toHaveLength(2);
    const eremion = resolved[0]!;
    expect(eremion.ringState).toBe("wait");
    expect(eremion.leadBot?.name).toBe("工程师");
    expect(eremion.waitingCount).toBe(1);
    expect(eremion.workingCount).toBe(1);
    expect(eremion.totalCount).toBe(3);
    expect(eremion.activeChildren).toHaveLength(2);
    expect(eremion.activeChildren[0]).toMatchObject({
      title: "跑回归测试",
      ringState: "wait",
      actor: { kind: "bot", name: "测试" },
    });
    expect(eremion.activeChildren[1]).toMatchObject({
      title: "修输入框粘贴",
      ringState: "work",
      actor: { kind: "you", runnerLabel: "Codex" },
    });

    const offlineResolved = resolveSilanSidebarProjects({
      now: NOW,
      offline: true,
      projects,
      threads,
      bots,
      projectGovernance: governance,
      threadAssignments: assignments,
    });
    expect(offlineResolved[0]!.ringState).toBe("idle");
    expect(offlineResolved[0]!.activeChildren[0]!.ringState).toBe("idle");
  });

  it("organizes Helping out, permanent categories, holds, search filter, and rail busy bots", () => {
    const catDevId = SilanBotCategoryId.make("cat-dev");
    const catDocId = SilanBotCategoryId.make("cat-doc");
    const categories: SilanBotCategory[] = [
      {
        id: catDevId,
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        revision: REV_1,
        name: "研发",
        sortOrder: 1,
        collapsed: false,
        createdAt: "2026-11-24T00:00:00.000Z",
        updatedAt: "2026-11-24T00:00:00.000Z",
      },
      {
        id: catDocId,
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        revision: REV_1,
        name: "文书",
        sortOrder: 2,
        collapsed: true,
        createdAt: "2026-11-24T00:00:00.000Z",
        updatedAt: "2026-11-24T00:00:00.000Z",
      },
    ];

    const bots: SilanBotRosterEntry[] = [
      makeBot("bot-tmp", {
        name: "校对员",
        avatar: { seed: "doc" },
        tenancy: "temporary",
        source: "silanRecruited",
        originText: "她为迁移顺序找来的",
        leaveAt: "2026-11-25T08:00:00.000Z",
      }),
      makeBot("bot-eng", {
        name: "工程师",
        avatar: { seed: "eng" },
        categoryId: catDevId,
        sortOrder: 2,
        activity: {
          state: "working",
          projectId: ProjectId.make("p-eremion"),
          headline: "改迁移顺序",
        },
      }),
      makeBot("bot-qa", {
        name: "测试",
        avatar: { seed: "qa" },
        categoryId: catDevId,
        pinnedAt: "2026-11-24T09:00:00.000Z",
        sortOrder: 5,
      }),
      makeBot("bot-paused", {
        name: "运维",
        avatar: { seed: "ops" },
        categoryId: catDevId,
        lifecycle: "paused",
        holds: [{ reason: "consecutiveFailures", at: "2026-11-24T10:00:00.000Z" }],
      }),
      makeBot("bot-sec", {
        name: "秘书",
        avatar: { seed: "sec" },
        categoryId: catDocId,
      }),
    ];

    const groups: SilanBotGroup[] = [
      {
        id: SilanBotGroupId.make("grp-1"),
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        revision: REV_1,
        title: "迁移小组",
        goal: "核对迁移顺序",
        projectId: ProjectId.make("p-eremion"),
        conversationId: null,
        lead: { kind: "silan" },
        members: [
          { botId: SilanBotId.make("bot-eng"), role: "helper" },
          { botId: SilanBotId.make("bot-qa"), role: "reviewer" },
        ],
        lifecycle: "active",
        createdAt: "2026-11-24T11:00:00.000Z",
        updatedAt: "2026-11-24T11:00:00.000Z",
      },
    ];

    const pendingDecisions: SilanBotDecision[] = [
      {
        id: SilanBotDecisionId.make("dec-1"),
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        botId: SilanBotId.make("bot-qa"),
        projectId: ProjectId.make("p-eremion"),
        threadId: ThreadId.make("t-1"),
        workId: null,
        runtimeRequestId: null,
        kind: "clarification",
        prompt: "等你重新登录 Devin",
        verdict: "pendingUser",
        reason: null,
        canUndo: false,
        createdAt: "2026-11-24T14:20:00.000Z",
        decidedAt: null,
      },
    ];

    const sections = resolveSilanSidebarBots({
      bots,
      categories,
      groups,
      pendingDecisions,
      projects: [{ id: ProjectId.make("p-eremion"), title: "eremion" }],
    });

    expect(sections.hasAnyRosterItems).toBe(true);
    expect(sections.showSearchToggle).toBe(true); // 5 bots + 1 group = 6
    expect(sections.helpingOut?.items).toHaveLength(2);
    expect(sections.helpingOut?.items[0]).toMatchObject({
      kind: "temporaryBot",
      bot: {
        name: "校对员",
        subtitle: { kind: "temporaryOrigin", text: "她为迁移顺序找来的", retiringSoon: true },
      },
    });
    expect(sections.helpingOut?.items[1]).toMatchObject({
      kind: "group",
      group: {
        title: "迁移小组",
        frontAvatar: { kind: "silan" },
        backAvatar: { kind: "bot", name: "工程师" },
        ringState: "wait",
      },
    });

    const devCat = sections.categories[0]!;
    expect(devCat.name).toBe("研发");
    // Pinned 测试 comes first, with ochre waiting subtitle from pendingDecision!
    expect(devCat.bots.map((b) => b.name)).toEqual(["测试", "运维", "工程师"]);
    expect(devCat.bots[0]?.subtitle).toEqual({
      kind: "activity",
      tone: "ochre",
      headline: "等你重新登录 Devin",
      projectTitle: null,
    });
    expect(devCat.bots[1]?.subtitle).toEqual({
      kind: "hold",
      reason: "consecutiveFailures",
      detail: null,
    });
    expect(devCat.bots[2]?.subtitle).toEqual({
      kind: "activity",
      tone: "muted",
      headline: "改迁移顺序",
      projectTitle: "eremion",
    });

    expect(sections.categories[1]).toMatchObject({
      name: "文书",
      collapsed: true,
    });
    expect(sections.categories[1]?.bots).toHaveLength(1);

    // Collapsed rail busy bots: wait > work
    expect(sections.railBusyBots.map((b) => b.name)).toEqual(["测试", "工程师"]);

    // Search filtering
    const searched = resolveSilanSidebarBots({
      bots,
      categories,
      groups,
      pendingDecisions,
      searchQuery: "不存在的名字",
    });
    expect(searched.searchActive).toBe(true);
    expect(searched.searchEmpty).toBe(true);
  });

  it("marks header idle sentence with noBots when bot roster has no live bots", () => {
    const facts = summarizeSilanEnvironmentFacts({
      now: new Date("2026-11-24T09:00:00"),
      threads: [],
      bots: [],
    });
    expect(facts.noBots).toBe(true);
    const header = resolveSilanHeaderState(facts);
    expect(header.sentence).toEqual({ kind: "idle", morning: true, noBots: true });
  });
});
