import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import {
  DEFAULT_SILAN_DELEGATION_SETTINGS,
  SilanDelegationSettingsWrite,
} from "@t3tools/contracts/settings";
import {
  SILAN_BOT_AVATAR_IDS,
  SilanBotChange,
  SilanBotDecisionId,
  SilanBotId,
  SilanLaunchBotThreadInput,
  type SilanBot,
  type SilanBotDecision,
  type SilanBotProjectMembership,
  type SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import * as Schema from "effect/Schema";

import {
  deriveBotLiveActivity,
  evaluateBotLaunch,
  evaluateOrgChain,
  evaluateRunBrake,
  evaluateRuntimeRequest,
  normalizeMembershipPatch,
  pickDefaultBotAvatarSeed,
} from "./SilanBotGovernance.ts";

const envId = EnvironmentId.make("env-test");
const ownerScope = SilanScopeId.make("owner");
const projectId = ProjectId.make("proj-1");
const runnerInstance = ProviderInstanceId.make("codex-main");
const now = "2026-11-24T04:00:00.000Z";

function makeBot(overrides: Partial<SilanBot> & { readonly id: SilanBotId }): SilanBot {
  return {
    environmentId: envId,
    ownerScope,
    revision: SilanRevision.make(1),
    name: "后端助手",
    avatar: { seed: "eng" },
    summary: "负责服务端架构与测试",
    instructions: "保持纯净架构",
    source: "ownerCreated",
    tenancy: "permanent",
    originText: null,
    leaveAt: null,
    lifecycle: "active",
    holds: [],
    reportsTo: { kind: "silan" },
    defaultRunner: { kind: "codingCli", instanceId: runnerInstance, model: "gpt-5" },
    budgetPolicy: { maxConsecutiveFailures: 3 },
    skillNoteId: null,
    categoryId: null,
    pinnedAt: null,
    sortOrder: 100,
    proposal: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeMembership(
  botId: SilanBotId,
  overrides: Partial<SilanBotProjectMembership> = {},
): SilanBotProjectMembership {
  return {
    environmentId: envId,
    ownerScope,
    projectId,
    botId,
    revision: SilanRevision.make(1),
    role: "member",
    access: "workspaceWrite",
    whoCanAssign: "projectLead",
    maxHelpers: 2,
    allowedActions: [],
    grantedBy: "user",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("SilanBotGovernance", () => {
  it("allocates brand role avatars first, then falls back to unused pool-01..16 IDs", () => {
    const firstSeed = pickDefaultBotAvatarSeed({
      name: "代码审查官",
      summary: "独立检视 PR 与回归测试",
    });
    expect(firstSeed).toBe("qa");
    expect(SILAN_BOT_AVATAR_IDS).toContain(firstSeed);

    const occupiedQa = makeBot({ id: SilanBotId.make("bot_qa"), avatar: { seed: "qa" } });
    const archivedEng = makeBot({
      id: SilanBotId.make("bot_old"),
      avatar: { seed: "eng" },
      lifecycle: "archived",
    });

    // Occupied qa falls back to pool-01; archived eng is reusable.
    expect(
      pickDefaultBotAvatarSeed({
        name: "二号测试员",
        summary: "QA regression",
        existingBots: [occupiedQa, archivedEng],
      }),
    ).toBe("pool-01");
    expect(
      pickDefaultBotAvatarSeed({
        name: "重构工程师",
        summary: "TypeScript refactor",
        existingBots: [occupiedQa, archivedEng],
      }),
    ).toBe("eng");
  });

  it("clamps reviewer memberships to read-only with zero helpers and no outward actions", () => {
    const normalized = normalizeMembershipPatch({
      role: "reviewer",
      access: "full",
      maxHelpers: 6,
      allowedActions: ["send", "pay"],
    });
    expect(normalized).toEqual({
      role: "reviewer",
      access: "readOnly",
      whoCanAssign: "projectLead",
      maxHelpers: 0,
      allowedActions: [],
    });
  });

  it("detects org-chain cycles and falls back to Silan when an intermediate lead is paused", () => {
    const leadId = SilanBotId.make("bot_lead");
    const childId = SilanBotId.make("bot_child");

    const cycleLead = makeBot({ id: leadId, reportsTo: { kind: "bot", botId: childId } });
    const cycleChild = makeBot({ id: childId, reportsTo: { kind: "bot", botId: leadId } });
    const cycleMap = new Map([
      [leadId, cycleLead],
      [childId, cycleChild],
    ]);
    expect(evaluateOrgChain(cycleChild, cycleMap).healthy).toBe(false);

    const pausedLead = makeBot({
      id: leadId,
      name: "架构主程",
      lifecycle: "paused",
      reportsTo: { kind: "silan" },
    });
    const healthyChild = makeBot({ id: childId, reportsTo: { kind: "bot", botId: leadId } });
    const pausedMap = new Map([
      [leadId, pausedLead],
      [childId, healthyChild],
    ]);
    const org = evaluateOrgChain(healthyChild, pausedMap);
    expect(org.healthy).toBe(true);
    expect(org.escalationTarget).toEqual({ kind: "silan" });
    expect(org.escalationWarning).toContain("架构主程");
  });

  it("enforces reviewer sandbox, monotonic privilege intersection, helper limits, and depth caps on launch", () => {
    const reviewerId = SilanBotId.make("bot_rev");
    const helperId = SilanBotId.make("bot_help");
    const reviewer = makeBot({ id: reviewerId });
    const helper = makeBot({ id: helperId });
    const botsById = new Map([
      [reviewerId, reviewer],
      [helperId, helper],
    ]);

    const reviewerMembership = makeMembership(reviewerId, {
      role: "reviewer",
      access: "readOnly",
      maxHelpers: 0,
    });

    // Reviewer cannot be launched as lead/helper.
    const escalatedRole = evaluateBotLaunch({
      bot: reviewer,
      botsById,
      membership: reviewerMembership,
      requestedRole: "lead",
      caller: { kind: "owner" },
      driver: "claude",
      isGitRepository: true,
      delegationSettings: { ...DEFAULT_SILAN_DELEGATION_SETTINGS, approval: "silan" },
    });
    expect(escalatedRole.ok).toBe(false);
    if (!escalatedRole.ok) expect(escalatedRole.error.reason).toBe("roleForbidden");

    // Valid reviewer launch locks interactionMode="plan" and runtimeMode="approval-required".
    const validReviewer = evaluateBotLaunch({
      bot: reviewer,
      botsById,
      membership: reviewerMembership,
      caller: { kind: "owner" },
      driver: "claude",
      isGitRepository: true,
      delegationSettings: { ...DEFAULT_SILAN_DELEGATION_SETTINGS, approval: "silan" },
    });
    expect(validReviewer.ok).toBe(true);
    if (validReviewer.ok) {
      expect(validReviewer.plan.interactionMode).toBe("plan");
      expect(validReviewer.plan.runtimeMode).toBe("approval-required");
      expect(validReviewer.plan.effectiveAccess).toBe("readOnly");
      expect(validReviewer.plan.requiresIsolatedWorktree).toBe(false);
    }

    // Sub-delegation narrows helper's full/[send,pay] membership down to parent's workspaceWrite/[send].
    const wideHelperMembership = makeMembership(helperId, {
      role: "member",
      access: "full",
      whoCanAssign: "projectLead",
      allowedActions: ["send", "pay"],
    });
    const delegated = evaluateBotLaunch({
      bot: helper,
      botsById,
      membership: wideHelperMembership,
      caller: {
        kind: "parentBot",
        parentBotId: SilanBotId.make("bot_lead"),
        parentRoleInProject: "lead",
        parentDepth: 0,
        parentEffectiveAccess: "workspaceWrite",
        parentAllowedActions: ["send"],
        activeHelpersCount: 1,
        parentMaxHelpers: 2,
      },
      driver: "codex",
      isGitRepository: true,
      delegationSettings: { ...DEFAULT_SILAN_DELEGATION_SETTINGS, approval: "silan" },
    });
    expect(delegated.ok).toBe(true);
    if (delegated.ok) {
      expect(delegated.plan.delegationDepth).toBe(1);
      expect(delegated.plan.effectiveAccess).toBe("workspaceWrite");
      expect(delegated.plan.effectiveActions).toEqual(["send"]);
      expect(delegated.plan.requiresIsolatedWorktree).toBe(true);
    }

    // Depth cap (> 2) and helper count cap block runaway fan-out.
    const tooDeep = evaluateBotLaunch({
      bot: helper,
      botsById,
      membership: wideHelperMembership,
      caller: {
        kind: "parentBot",
        parentBotId: SilanBotId.make("bot_lead"),
        parentRoleInProject: "lead",
        parentDepth: 2,
        parentEffectiveAccess: "workspaceWrite",
        parentAllowedActions: [],
        activeHelpersCount: 0,
        parentMaxHelpers: 2,
      },
      driver: "codex",
      isGitRepository: true,
      delegationSettings: { ...DEFAULT_SILAN_DELEGATION_SETTINGS, approval: "silan" },
    });
    expect(tooDeep.ok).toBe(false);
    if (!tooDeep.ok) expect(tooDeep.error.reason).toBe("delegationDepthExceeded");

    const overHelpers = evaluateBotLaunch({
      bot: helper,
      botsById,
      membership: wideHelperMembership,
      caller: {
        kind: "parentBot",
        parentBotId: SilanBotId.make("bot_lead"),
        parentRoleInProject: "lead",
        parentDepth: 0,
        parentEffectiveAccess: "workspaceWrite",
        parentAllowedActions: [],
        activeHelpersCount: 2,
        parentMaxHelpers: 2,
      },
      driver: "codex",
      isGitRepository: true,
      delegationSettings: { ...DEFAULT_SILAN_DELEGATION_SETTINGS, approval: "silan" },
    });
    expect(overHelpers.ok).toBe(false);
    if (!overHelpers.ok) expect(overHelpers.error.reason).toBe("helperLimitExceeded");

    // Fail-closed negative cases: malformed/ambiguous depth, helper counts, role authority, or access.
    const baseParentCaller = {
      kind: "parentBot" as const,
      parentBotId: SilanBotId.make("bot_lead"),
      parentRoleInProject: "lead" as const,
      parentDepth: 0,
      parentEffectiveAccess: "workspaceWrite" as const,
      parentAllowedActions: [] as const,
      activeHelpersCount: 0,
      parentMaxHelpers: 2,
    };
    const failClosedLaunchCases = [
      {
        label: "NaN parentDepth",
        caller: { ...baseParentCaller, parentDepth: Number.NaN },
        membership: wideHelperMembership,
        expectedReason: "delegationDepthExceeded",
      },
      {
        label: "negative parentDepth",
        caller: { ...baseParentCaller, parentDepth: -1 },
        membership: wideHelperMembership,
        expectedReason: "delegationDepthExceeded",
      },
      {
        label: "fractional parentDepth",
        caller: { ...baseParentCaller, parentDepth: 0.5 },
        membership: wideHelperMembership,
        expectedReason: "delegationDepthExceeded",
      },
      {
        label: "infinite parentDepth",
        caller: { ...baseParentCaller, parentDepth: Number.POSITIVE_INFINITY },
        membership: wideHelperMembership,
        expectedReason: "delegationDepthExceeded",
      },
      {
        label: "NaN activeHelpersCount",
        caller: { ...baseParentCaller, activeHelpersCount: Number.NaN },
        membership: wideHelperMembership,
        expectedReason: "helperLimitExceeded",
      },
      {
        label: "NaN parentMaxHelpers",
        caller: { ...baseParentCaller, parentMaxHelpers: Number.NaN },
        membership: wideHelperMembership,
        expectedReason: "helperLimitExceeded",
      },
      {
        label: "negative helper limits",
        caller: { ...baseParentCaller, activeHelpersCount: -2, parentMaxHelpers: -1 },
        membership: wideHelperMembership,
        expectedReason: "helperLimitExceeded",
      },
      {
        label: "non-lead member parent assigning projectLead-only bot",
        caller: { ...baseParentCaller, parentRoleInProject: "member" as const },
        membership: wideHelperMembership,
        expectedReason: "roleForbidden",
      },
      {
        label: "non-lead member parent assigning spaceLead-only bot",
        caller: { ...baseParentCaller, parentRoleInProject: "member" as const },
        membership: { ...wideHelperMembership, whoCanAssign: "spaceLead" as const },
        expectedReason: "roleForbidden",
      },
      {
        label: "reviewer parent cannot sub-delegate",
        caller: { ...baseParentCaller, parentRoleInProject: "reviewer" as const },
        membership: wideHelperMembership,
        expectedReason: "roleForbidden",
      },
      {
        label: "parentBot cannot promote child to lead role",
        caller: baseParentCaller,
        membership: wideHelperMembership,
        requestedRole: "lead" as const,
        expectedReason: "roleForbidden",
      },
      {
        label: "unknown whoCanAssign fails closed",
        caller: baseParentCaller,
        membership: {
          ...wideHelperMembership,
          whoCanAssign: "anyone" as unknown as SilanBotProjectMembership["whoCanAssign"],
        },
        expectedReason: "roleForbidden",
      },
      {
        label: "unknown parentEffectiveAccess fails closed",
        caller: {
          ...baseParentCaller,
          parentEffectiveAccess: "superadmin" as unknown as SilanBotProjectMembership["access"],
        },
        membership: wideHelperMembership,
        expectedReason: "roleForbidden",
      },
      {
        label: "unknown membership access fails closed",
        caller: { kind: "owner" as const },
        membership: {
          ...wideHelperMembership,
          access: "superadmin" as unknown as SilanBotProjectMembership["access"],
        },
        expectedReason: "roleForbidden",
      },
    ];
    for (const row of failClosedLaunchCases) {
      const verdict = evaluateBotLaunch({
        bot: helper,
        botsById,
        membership: row.membership,
        ...(row.requestedRole === undefined ? {} : { requestedRole: row.requestedRole }),
        caller: row.caller,
        driver: "codex",
        isGitRepository: true,
        delegationSettings: { ...DEFAULT_SILAN_DELEGATION_SETTINGS, approval: "silan" },
      });
      expect(verdict.ok, row.label).toBe(false);
      if (!verdict.ok) expect(verdict.error.reason, row.label).toBe(row.expectedReason);
    }
  });

  it("rejects caller-supplied governance/depth fields at the RPC contract schema boundary", () => {
    const strictLaunch = Schema.decodeUnknownSync(SilanLaunchBotThreadInput, {
      onExcessProperty: "error",
    });
    expect(() =>
      strictLaunch({
        commandId: "cmd-1",
        botId: "bot_1",
        delegationDepth: 0,
      }),
    ).toThrow();
    expect(() =>
      strictLaunch({
        commandId: "cmd-1",
        botId: "bot_1",
        effectiveAccess: "full",
      }),
    ).toThrow();

    const strictSettingsWrite = Schema.decodeUnknownSync(SilanDelegationSettingsWrite, {
      onExcessProperty: "error",
    });
    expect(() =>
      strictSettingsWrite({
        approval: "silan",
        maxDelegationDepth: 99,
      }),
    ).toThrow();

    const strictBotChange = Schema.decodeUnknownSync(SilanBotChange, {
      onExcessProperty: "error",
    });
    expect(() =>
      strictBotChange({
        action: "update",
        botId: "bot_1",
        expectedRevision: 1,
        holds: [],
      }),
    ).toThrow();
  });

  it("evaluates runtime requests deterministically across deny, allow, and stepUp boundaries", () => {
    const activeBot = makeBot({ id: SilanBotId.make("bot_1") });
    const silanScope = { ...DEFAULT_SILAN_DELEGATION_SETTINGS, approval: "silan" as const };

    // Reviewer denies file-change and command, allows file-read.
    expect(
      evaluateRuntimeRequest({
        bot: activeBot,
        roleInTask: "reviewer",
        effectiveAccess: "readOnly",
        requestKind: "file-change",
        prompt: "Edit src/index.ts",
        delegationSettings: silanScope,
      }).verdict,
    ).toBe("deny");

    expect(
      evaluateRuntimeRequest({
        bot: activeBot,
        roleInTask: "reviewer",
        effectiveAccess: "readOnly",
        requestKind: "file-read",
        prompt: "Read package.json",
        delegationSettings: silanScope,
      }).verdict,
    ).toBe("allow");

    // Workspace member allows local tests, steps up on git push without send grant.
    expect(
      evaluateRuntimeRequest({
        bot: activeBot,
        roleInTask: "lead",
        effectiveAccess: "workspaceWrite",
        allowedActions: [],
        requestKind: "command",
        prompt: "pnpm test",
        delegationSettings: silanScope,
      }).verdict,
    ).toBe("allow");

    expect(
      evaluateRuntimeRequest({
        bot: activeBot,
        roleInTask: "lead",
        effectiveAccess: "workspaceWrite",
        allowedActions: [],
        requestKind: "command",
        prompt: "git push origin feature/x",
        delegationSettings: silanScope,
      }).verdict,
    ).toBe("stepUp");

    // Ambiguous/corrupted governance inputs fail closed with deny.
    const failClosedRequestCases = [
      {
        label: "unknown effectiveAccess",
        input: {
          bot: activeBot,
          roleInTask: "lead" as const,
          effectiveAccess: "root" as unknown as SilanBotProjectMembership["access"],
          requestKind: "command" as const,
          prompt: "pnpm test",
          delegationSettings: silanScope,
        },
      },
      {
        label: "unknown roleInTask",
        input: {
          bot: activeBot,
          roleInTask: "admin" as unknown as SilanBotThreadAssignment["roleInTask"],
          effectiveAccess: "workspaceWrite" as const,
          requestKind: "command" as const,
          prompt: "pnpm test",
          delegationSettings: silanScope,
        },
      },
      {
        label: "unknown approval mode",
        input: {
          bot: activeBot,
          roleInTask: "lead" as const,
          effectiveAccess: "workspaceWrite" as const,
          requestKind: "command" as const,
          prompt: "pnpm test",
          delegationSettings: {
            ...silanScope,
            approval: "auto-everything" as unknown as "silan" | "user",
          },
        },
      },
      {
        label: "corrupted askBefore array",
        input: {
          bot: activeBot,
          roleInTask: "lead" as const,
          effectiveAccess: "workspaceWrite" as const,
          requestKind: "command" as const,
          prompt: "pnpm test",
          delegationSettings: {
            ...silanScope,
            askBefore: null as unknown as typeof silanScope.askBefore,
          },
        },
      },
      {
        label: "corrupted bot holds",
        input: {
          bot: { ...activeBot, holds: null as unknown as SilanBot["holds"] },
          roleInTask: "lead" as const,
          effectiveAccess: "workspaceWrite" as const,
          requestKind: "command" as const,
          prompt: "pnpm test",
          delegationSettings: silanScope,
        },
      },
      {
        label: "unknown requestKind",
        input: {
          bot: activeBot,
          roleInTask: "lead" as const,
          effectiveAccess: "workspaceWrite" as const,
          requestKind: "shell-escape" as unknown as "command",
          prompt: "pnpm test",
          delegationSettings: silanScope,
        },
      },
    ];
    for (const row of failClosedRequestCases) {
      expect(evaluateRuntimeRequest(row.input).verdict, row.label).toBe("deny");
    }
  });

  it("triggers circuit-breaker holds and prioritizes live activity urgency", () => {
    const botId = SilanBotId.make("bot_live");
    const bot = makeBot({ id: botId, budgetPolicy: { maxConsecutiveFailures: 2 } });

    expect(
      evaluateRunBrake({
        bot,
        consecutiveFailures: 2,
        at: now,
        threadId: ThreadId.make("t-1"),
      })?.reason,
    ).toBe("consecutiveFailures");

    expect(
      evaluateRunBrake({
        bot,
        consecutiveFailures: 1,
        boundaryViolated: true,
        at: now,
      })?.reason,
    ).toBe("boundaryViolation");

    // NaN / non-positive budget limits or counters fail closed by tripping a brake hold.
    expect(
      evaluateRunBrake({
        bot,
        consecutiveFailures: Number.NaN,
        at: now,
      })?.reason,
    ).toBe("consecutiveFailures");
    expect(
      evaluateRunBrake({
        bot: makeBot({
          id: botId,
          budgetPolicy: { maxConsecutiveFailures: 3, dailyRunLimit: 5 },
        }),
        consecutiveFailures: 0,
        dailyRuns: Number.NaN,
        at: now,
      })?.reason,
    ).toBe("budgetExceeded");
    expect(
      evaluateRunBrake({
        bot: makeBot({
          id: botId,
          budgetPolicy: { maxConsecutiveFailures: 3, dailyCostUsdLimit: 10 },
        }),
        consecutiveFailures: 0,
        dailyCostUsd: Number.NaN,
        at: now,
      })?.reason,
    ).toBe("budgetExceeded");

    const assignment: SilanBotThreadAssignment = {
      threadId: ThreadId.make("t-run"),
      botId,
      projectId,
      roleInTask: "lead",
      parentThreadId: null,
      delegationDepth: 0,
      effectiveAccess: "workspaceWrite",
      workId: null,
      groupId: null,
      conversationId: null,
      headline: "重构认证模块",
      createdAt: now,
      updatedAt: now,
    };
    const decision: SilanBotDecision = {
      id: SilanBotDecisionId.make("bdec_1"),
      environmentId: envId,
      ownerScope,
      botId,
      projectId,
      threadId: assignment.threadId,
      workId: null,
      runtimeRequestId: RuntimeRequestId.make("req-1"),
      kind: "command",
      prompt: "git push origin main",
      verdict: "pendingUser",
      reason: "需确认外发操作",
      canUndo: false,
      createdAt: now,
      decidedAt: null,
    };
    const pendingWork: SilanWork = {
      id: SilanWorkId.make("0123456789abcdef0123456789abcdef"),
      environmentId: envId,
      ownerScope,
      principalId: SilanPrincipalId.make("p-1"),
      conversationId: SilanConversationId.make("c-1"),
      botId,
      projectId,
      title: "修复队列竞态",
      goal: "Fix race",
      categories: ["read", "write"],
      budget: 1,
      inputs: [],
      executor: { kind: "t3Provider" },
      resource: {
        kind: "projectWorktree",
        projectId,
        directory: "/tmp/wt",
        branch: null,
        baseCommit: "HEAD",
      },
      expiresAt: "2026-11-24T05:00:00.000Z",
      status: "proposed",
      revision: SilanRevision.make(1),
    };

    const needsYou = deriveBotLiveActivity({
      bot,
      threads: [{ assignment, status: "running" }],
      pendingDecisions: [decision],
      works: [pendingWork],
      projectTitles: new Map([[projectId, "T3 Repo"]]),
    });
    expect(needsYou.state).toBe("needsYou");
    expect(needsYou.pendingDecisionId).toBe(decision.id);
    expect(needsYou.projectTitle).toBe("T3 Repo");
  });
});
