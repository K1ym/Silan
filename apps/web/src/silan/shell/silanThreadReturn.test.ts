import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import {
  SilanBotGroupId,
  SilanBotId,
  type SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import {
  SilanConversationId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveSilanThreadReturnOrigin,
  silanConversationScrollKey,
  type SilanThreadReturnOrigin,
} from "./silanThreadReturn";

const ENV_ID = EnvironmentId.make("env-s10");
const PROJECT_ID = ProjectId.make("proj-s10");
const THREAD_ID = ThreadId.make("thread-s10");
const CONV_ID = SilanConversationId.make("conv-s10");
const FALLBACK_CONV_ID = SilanConversationId.make("conv-fallback");
const GROUP_ID = SilanBotGroupId.make("grp-s10");
const BOT_ID = SilanBotId.make("bot-s10");

function makeWork(threadId: ThreadId, conversationId: SilanConversationId): SilanWork {
  return {
    id: SilanWorkId.make("a".repeat(32)),
    environmentId: ENV_ID,
    principalId: SilanPrincipalId.make("owner-s10"),
    ownerScope: SilanScopeId.make("scope-s10"),
    conversationId,
    title: "Verify release migration",
    goal: "Run migration checks in worktree",
    categories: ["read", "write"],
    budget: 2,
    inputs: [],
    executor: { kind: "t3Provider" },
    resource: {
      kind: "projectWorktree",
      projectId: PROJECT_ID,
      directory: "/tmp/silan-release-check",
      branch: "silan/release-check",
      baseCommit: "0e664098ee",
    },
    status: "approved",
    revision: SilanRevision.make(1),
    expiresAt: IsoDateTime.make("2026-11-25T00:00:00.000Z"),
    delegation: {
      attempt: 1,
      threadId,
      sourceRunId: SilanRunId.make("run-s10"),
      instanceId: ProviderInstanceId.make("codex-default"),
      model: TrimmedNonEmptyString.make("gpt-5.4"),
      status: "running",
      requestedAt: IsoDateTime.make("2026-11-24T12:00:00.000Z"),
      events: [],
    },
  };
}

function makeAssignment(overrides?: Partial<SilanBotThreadAssignment>): SilanBotThreadAssignment {
  return {
    threadId: THREAD_ID,
    botId: BOT_ID,
    projectId: PROJECT_ID,
    roleInTask: "lead",
    parentThreadId: null,
    delegationDepth: NonNegativeInt.make(0),
    effectiveAccess: "workspaceWrite",
    workId: null,
    groupId: null,
    conversationId: null,
    headline: "Checking migration",
    createdAt: IsoDateTime.make("2026-11-24T12:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-11-24T12:05:00.000Z"),
    ...overrides,
  };
}

describe("silanThreadReturn", () => {
  it("prioritizes remembered origin over inferred work or bot assignment", () => {
    const threadRef = scopeThreadRef(ENV_ID, THREAD_ID);
    const remembered = new Map<string, SilanThreadReturnOrigin>([
      [
        scopedThreadKey(threadRef),
        { kind: "group", explicitEnvironmentId: ENV_ID, groupId: GROUP_ID },
      ],
    ]);

    expect(
      resolveSilanThreadReturnOrigin({
        threadRef,
        rememberedByThreadKey: remembered,
        works: [makeWork(THREAD_ID, CONV_ID)],
        threadAssignments: [makeAssignment({ conversationId: CONV_ID })],
        fallbackConversationId: FALLBACK_CONV_ID,
      }),
    ).toEqual({
      kind: "group",
      explicitEnvironmentId: ENV_ID,
      groupId: GROUP_ID,
    });
  });

  it("infers originating conversation from delegated Silan work when unremembered", () => {
    const threadRef = scopeThreadRef(ENV_ID, THREAD_ID);

    expect(
      resolveSilanThreadReturnOrigin({
        threadRef,
        rememberedByThreadKey: new Map(),
        works: [makeWork(THREAD_ID, CONV_ID)],
        fallbackExplicitEnvironmentId: ENV_ID,
        fallbackConversationId: FALLBACK_CONV_ID,
      }),
    ).toEqual({
      kind: "topic",
      explicitEnvironmentId: ENV_ID,
      conversationId: CONV_ID,
    });
  });

  it("infers group, topic, or bot from bot thread assignments before falling back", () => {
    const threadRef = scopeThreadRef(ENV_ID, THREAD_ID);

    expect(
      resolveSilanThreadReturnOrigin({
        threadRef,
        rememberedByThreadKey: new Map(),
        works: [],
        threadAssignments: [makeAssignment({ groupId: GROUP_ID })],
      }),
    ).toEqual({ kind: "group", groupId: GROUP_ID });

    expect(
      resolveSilanThreadReturnOrigin({
        threadRef,
        rememberedByThreadKey: new Map(),
        works: [],
        threadAssignments: [makeAssignment({ conversationId: CONV_ID })],
      }),
    ).toEqual({ kind: "topic", conversationId: CONV_ID });

    expect(
      resolveSilanThreadReturnOrigin({
        threadRef,
        rememberedByThreadKey: new Map(),
        works: [],
        threadAssignments: [makeAssignment()],
      }),
    ).toEqual({ kind: "bot", botId: BOT_ID });

    expect(
      resolveSilanThreadReturnOrigin({
        threadRef,
        rememberedByThreadKey: new Map(),
        works: [],
        fallbackConversationId: FALLBACK_CONV_ID,
      }),
    ).toEqual({ kind: "topic", conversationId: FALLBACK_CONV_ID });
  });

  it("builds stable conversation scroll keys for draft and persisted conversations", () => {
    expect(silanConversationScrollKey(ENV_ID, null)).toBe("env-s10:__draft__");
    expect(silanConversationScrollKey(ENV_ID, CONV_ID)).toBe("env-s10:conv-s10");
  });
});
