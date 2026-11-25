import { EnvironmentId, ProjectId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import {
  SilanBotDecisionId,
  SilanBotGroupId,
  SilanBotId,
  type SilanBotRosterEntry,
  type SilanBotThreadAssignment,
  type SilanGetBotRosterResult,
} from "@t3tools/contracts/silan/bots";
import {
  SilanConversationTitle,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
} from "@t3tools/contracts/silan/domain";
import { SilanSpaceGoal, type SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { describe, expect, it } from "vite-plus/test";

import {
  INITIAL_BOT_STREAM_OVERLAY,
  applyBotStreamOverlayToRoster,
  deriveBotAvatarRingState,
  isTemporaryBotSpaceLocked,
  reduceBotStreamOverlay,
  resolveBotJoinedSpaces,
  resolveBotLaunchTarget,
  stripBotGuidancePrefix,
  summarizeGroupActiveWork,
  validateBotDetailSearch,
  validateBotGroupSearch,
  validateBotsIndexSearch,
  validateCreateBotDraft,
} from "./botState.logic";

const ENV_ID = EnvironmentId.make("env-local");
const SCOPE_ID = SilanScopeId.make("owner");
const PROJECT_ID = ProjectId.make("proj-1");
const GROUP_ID = SilanBotGroupId.make("grp-1");
const BOT_A = SilanBotId.make("bot-a");
const BOT_B = SilanBotId.make("bot-b");
const THREAD_1 = ThreadId.make("thread-1");
const THREAD_2 = ThreadId.make("thread-2");

function makeBot(
  id: SilanBotId,
  name: string,
  overrides: Partial<SilanBotRosterEntry> = {},
): SilanBotRosterEntry {
  return {
    id,
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    revision: SilanRevision.make(1),
    name,
    avatar: { seed: "eng" },
    summary: "Backend and release checks",
    instructions: "",
    source: "ownerCreated",
    tenancy: "permanent",
    originText: null,
    leaveAt: null,
    lifecycle: "active",
    holds: [],
    reportsTo: { kind: "silan" },
    defaultRunner: { instanceId: "codex" as never, model: "gpt-5.4" },
    budgetPolicy: { maxConsecutiveFailures: 3 },
    skillNoteId: null,
    categoryId: null,
    pinnedAt: null,
    sortOrder: 0,
    proposal: null,
    createdAt: "2026-11-24T00:00:00.000Z" as never,
    updatedAt: "2026-11-24T00:00:00.000Z" as never,
    activity: {
      state: "idle",
    },
    memberships: [],
    ...overrides,
  };
}

function makeAssignment(
  threadId: ThreadId,
  botId: SilanBotId,
  groupId: SilanBotGroupId | null = GROUP_ID,
): SilanBotThreadAssignment {
  return {
    threadId,
    botId,
    projectId: PROJECT_ID,
    roleInTask: "helper",
    parentThreadId: null,
    delegationDepth: 0,
    effectiveAccess: "workspaceWrite",
    workId: null,
    groupId,
    conversationId: null,
    headline: "Check migration safety",
    createdAt: "2026-11-24T00:00:00.000Z" as never,
    updatedAt: "2026-11-24T00:00:00.000Z" as never,
  };
}

describe("botState.logic", () => {
  it("counts active group tasks across Bot live activity and running T3 thread shells", () => {
    const botA = makeBot(BOT_A, "阿匠", {
      activity: {
        state: "working",
        threadId: THREAD_1,
        headline: "Refactoring migrations",
      },
    });
    const botB = makeBot(BOT_B, "审校", {
      activity: {
        state: "idle",
      },
    });
    const botsById = new Map([
      [BOT_A, botA],
      [BOT_B, botB],
    ]);

    const summary = summarizeGroupActiveWork({
      groupId: GROUP_ID,
      threadAssignments: [
        makeAssignment(THREAD_1, BOT_A, GROUP_ID),
        makeAssignment(THREAD_2, BOT_B, GROUP_ID),
      ],
      botsById,
      runningThreadIds: new Set([THREAD_2]),
    });

    expect(summary.activeCount).toBe(2);
    expect(summary.primaryBotName).toBe("阿匠");
    expect(summary.activeBotIds).toEqual([BOT_A, BOT_B]);
  });

  it("maps manual vs failure holds onto distinct avatar ring states", () => {
    expect(
      deriveBotAvatarRingState(
        makeBot(BOT_A, "阿匠", {
          lifecycle: "paused",
          holds: [{ reason: "manual", at: "2026-11-24T00:00:00.000Z" as never }],
        }),
      ),
    ).toBe("paused");
    expect(
      deriveBotAvatarRingState(
        makeBot(BOT_A, "阿匠", {
          lifecycle: "paused",
          holds: [{ reason: "consecutiveFailures", at: "2026-11-24T00:00:00.000Z" as never }],
        }),
      ),
    ).toBe("failed");
  });

  it("overlays botActivityChanged and pendingDecisions onto roster in memory", () => {
    const roster: SilanGetBotRosterResult = {
      bots: [makeBot(BOT_A, "阿匠")],
      categories: [],
      groups: [],
      projectGovernance: [],
      threadAssignments: [],
      pendingDecisions: [],
      sequence: 5,
    };

    const decisionId = SilanBotDecisionId.make("dec-1");
    const overlay = reduceBotStreamOverlay(INITIAL_BOT_STREAM_OVERLAY, {
      type: "botActivityChanged",
      environmentId: ENV_ID,
      ownerScope: SCOPE_ID,
      sequence: 6,
      botId: BOT_A,
      activity: {
        state: "needsYou",
        threadId: THREAD_1,
        pendingDecisionId: decisionId,
        headline: "Needs git push confirmation",
      },
      pendingDecision: {
        id: decisionId,
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        botId: BOT_A,
        projectId: PROJECT_ID,
        threadId: THREAD_1,
        workId: null,
        runtimeRequestId: RuntimeRequestId.make("req-1"),
        kind: "boundary",
        prompt: "Push release tag",
        verdict: "pendingUser",
        reason: null,
        canUndo: false,
        createdAt: "2026-11-24T00:02:00.000Z" as never,
        decidedAt: null,
      },
    });

    const merged = applyBotStreamOverlayToRoster(roster, overlay);
    expect(merged.bots[0]?.activity.state).toBe("needsYou");
    expect(merged.pendingDecisions).toHaveLength(1);
    expect(merged.pendingDecisions[0]?.id).toBe(decisionId);
  });

  it("validates route search objects and create-bot drafts cleanly", () => {
    expect(validateBotsIndexSearch({ flow: "create", withBotId: "bot-1", bogus: 123 })).toEqual({
      flow: "create",
      withBotId: "bot-1",
    });
    expect(validateBotDetailSearch({ tab: "skills", dialog: "keep" })).toEqual({
      tab: "skills",
      dialog: "keep",
    });
    expect(validateBotGroupSearch({ panel: "manage", dialog: "dissolve" })).toEqual({
      panel: "manage",
      dialog: "dissolve",
    });
    expect(
      validateCreateBotDraft({
        name: "阿匠",
        summary: "专门盯迁移",
        instanceId: "t3code_no_provider",
        model: "",
      }),
    ).toBe("missingRunner");
    expect(
      stripBotGuidancePrefix(
        "[Silan Bot Context: 临时排查员 (helper)]\n\nSpecialty: 核查迁移\n\nTask / message:\n核查 118_SilanBots 迁移向下兼容",
      ),
    ).toBe("核查 118_SilanBots 迁移向下兼容");
    expect(stripBotGuidancePrefix("普通用户跟进补充说明")).toBe("普通用户跟进补充说明");
  });

  it("resolves Space memberships (mounted + 0-mount research spaces), launch targets, and temporary space lock", () => {
    const spaceMountedId = SilanSpaceId.make("space-silan");
    const spaceResearchId = SilanSpaceId.make("space-research");
    const mountId = SilanSpaceMountId.make("mount-eremion");
    const now = "2026-11-25T00:00:00.000Z";

    const spaces: ReadonlyArray<SilanSpaceEntry> = [
      {
        id: spaceMountedId,
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        authorPrincipalId: SilanPrincipalId.make("owner"),
        revision: SilanRevision.make(1),
        title: SilanConversationTitle.make("Silan 1 公开发布"),
        goal: SilanSpaceGoal.make("Ship Silan 1"),
        progressSummary: null,
        blocker: null,
        nextStep: null,
        origin: "userStated",
        status: "active",
        adopted: true,
        originConversationId: null,
        source: null,
        createdAt: now,
        updatedAt: now,
        mounts: [
          {
            id: mountId,
            environmentId: ENV_ID,
            ownerScope: SCOPE_ID,
            spaceId: spaceMountedId,
            revision: SilanRevision.make(1),
            kind: "project",
            projectId: PROJECT_ID,
            label: null,
            isDefault: true,
            sortOrder: 0,
            repoTitle: "eremion",
            workspaceRoot: "/workspace/eremion",
            status: "ready",
            missing: false,
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
      {
        id: spaceResearchId,
        environmentId: ENV_ID,
        ownerScope: SCOPE_ID,
        authorPrincipalId: SilanPrincipalId.make("owner"),
        revision: SilanRevision.make(1),
        title: SilanConversationTitle.make("AI 硬件周报与竞品研究"),
        goal: SilanSpaceGoal.make("Weekly hardware teardown"),
        progressSummary: null,
        blocker: null,
        nextStep: null,
        origin: "userStated",
        status: "active",
        adopted: true,
        originConversationId: null,
        source: null,
        createdAt: now,
        updatedAt: now,
        mounts: [],
      },
    ];

    const bot = makeBot(BOT_A, "工程师", {
      spaceMemberships: [
        {
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          spaceId: spaceResearchId,
          botId: BOT_A,
          revision: SilanRevision.make(1),
          role: "member",
          access: "workspaceWrite",
          whoCanAssign: "silanOnly",
          maxHelpers: 0,
          allowedActions: [],
          grantedBy: "user",
          createdAt: now,
          updatedAt: now,
        },
        {
          environmentId: ENV_ID,
          ownerScope: SCOPE_ID,
          spaceId: spaceMountedId,
          botId: BOT_A,
          revision: SilanRevision.make(1),
          role: "reviewer",
          access: "readOnly",
          whoCanAssign: "spaceLead",
          maxHelpers: 0,
          allowedActions: [],
          grantedBy: "user",
          createdAt: now,
          updatedAt: now,
        },
      ],
    });

    const joined = resolveBotJoinedSpaces(bot, spaces);
    expect(joined).toHaveLength(2);
    expect(joined[0]).toMatchObject({
      spaceId: spaceResearchId,
      monogram: "A",
      isPureResearch: true,
      primaryMountTitle: null,
      role: "member",
      whoCanAssign: "silanOnly",
    });
    expect(joined[1]).toMatchObject({
      spaceId: spaceMountedId,
      monogram: "S",
      isPureResearch: false,
      primaryMountTitle: "eremion",
      role: "reviewer",
      access: "readOnly",
      whoCanAssign: "spaceLead",
    });

    // Launch target skips 0-mount research space by default and picks the mounted joined space,
    // while explicitly selecting the 0-mount space reports `pureResearchOnly`.
    expect(resolveBotLaunchTarget({ bot, spaces })).toEqual({
      kind: "spaceMount",
      spaceId: spaceMountedId,
      mountId,
      projectId: PROJECT_ID,
      spaceTitle: "Silan 1 公开发布",
      mountTitle: "eremion",
      alreadyMember: true,
    });
    expect(resolveBotLaunchTarget({ bot, spaces, preferredSpaceId: spaceResearchId })).toEqual({
      kind: "pureResearchOnly",
      spaceId: spaceResearchId,
      spaceTitle: "AI 硬件周报与竞品研究",
    });

    const tempBound = makeBot(BOT_B, "临时帮手", {
      tenancy: "temporary",
      spaceId: spaceResearchId,
      spaceMemberships: [joined[0]! as never],
    });
    expect(isTemporaryBotSpaceLocked(tempBound)).toBe(true);
    expect(isTemporaryBotSpaceLocked(bot)).toBe(false);
  });
});
