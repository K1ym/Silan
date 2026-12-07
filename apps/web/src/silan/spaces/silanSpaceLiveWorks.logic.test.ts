import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { SilanBotId, type SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import {
  SilanCredentialRequestId,
  type SilanCredentialRequestRecord,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import { partitionSpaceLiveWorks, resolveSilanSpaceRingState } from "./silanSpaceLiveWorks.logic";

const ENV_ID = EnvironmentId.make("env-local");
const OWNER_SCOPE = SilanScopeId.make("01".repeat(16));
const PRINCIPAL_ID = SilanPrincipalId.make("02".repeat(16));
const SPACE_ID = SilanSpaceId.make("space-1");
const PROJ_ID = ProjectId.make("proj-1");
const CONV_ID = SilanConversationId.make("conv-1");

function makeWork(id: string, overrides: Partial<SilanWork> = {}): SilanWork {
  return {
    id: SilanWorkId.make(id),
    conversationId: CONV_ID,
    environmentId: ENV_ID,
    principalId: PRINCIPAL_ID,
    ownerScope: OWNER_SCOPE,
    spaceId: SPACE_ID,
    title: `Work ${id}`,
    goal: "Test work",
    categories: ["write"],
    budget: 3,
    inputs: [],
    executor: { kind: "t3Provider" },
    resource: { kind: "sandboxDirectory", directory: "/tmp/wt" },
    expiresAt: IsoDateTime.make("2026-12-07T00:00:00.000Z"),
    status: "approved",
    revision: SilanRevision.make(1),
    ...overrides,
  };
}

function makeBot(state: SilanBotRosterEntry["activity"]["state"]): SilanBotRosterEntry {
  return {
    id: SilanBotId.make("bot-1"),
    environmentId: ENV_ID,
    ownerScope: OWNER_SCOPE,
    revision: SilanRevision.make(1),
    name: "Engineer",
    avatar: { seed: "eng" },
    summary: "Builds features",
    instructions: "",
    source: "ownerCreated",
    tenancy: "permanent",
    spaceId: SPACE_ID,
    originText: null,
    leaveAt: null,
    lifecycle: "active",
    holds: [],
    reportsTo: { kind: "silan" },
    defaultRunner: {
      kind: "codingCli",
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.5",
    },
    budgetPolicy: { maxConsecutiveFailures: 3 },
    skillNoteId: null,
    categoryId: null,
    pinnedAt: null,
    sortOrder: 0,
    proposal: null,
    createdAt: IsoDateTime.make("2026-12-01T00:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-12-06T00:00:00.000Z"),
    activity: { state },
    memberships: [],
    spaceMemberships: [],
  };
}

describe("silanSpaceLiveWorks.logic", () => {
  it("partitions space works into running, awaiting review, and recently merged/completed", () => {
    const nowMs = Date.parse("2026-12-06T12:00:00.000Z");
    const runningWork = makeWork("11".repeat(16), {
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("th-run"),
        sourceRunId: SilanRunId.make("a1".repeat(16)),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.5",
        status: "running",
        requestedAt: IsoDateTime.make("2026-12-06T11:50:00.000Z"),
        startedAt: IsoDateTime.make("2026-12-06T11:51:00.000Z"),
        events: [],
      },
    });
    const acceptanceWork = makeWork("22".repeat(16), {
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("th-acc"),
        sourceRunId: SilanRunId.make("a2".repeat(16)),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.5",
        status: "executed",
        requestedAt: IsoDateTime.make("2026-12-06T11:00:00.000Z"),
        finishedAt: IsoDateTime.make("2026-12-06T11:30:00.000Z"),
        events: [],
        result: {
          status: "verified",
          files: [],
          filesTruncated: false,
          finalMessage: "Ready",
          checkpoint: null,
          experience: {
            experienceId: SilanExperienceId.make("e1".repeat(16)),
            experienceRevision: SilanRevision.make(1),
          },
        },
      },
    });
    const mergedWork = makeWork("33".repeat(16), {
      status: "completed",
      delegation: {
        attempt: 1,
        threadId: ThreadId.make("th-merged"),
        sourceRunId: SilanRunId.make("a3".repeat(16)),
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.5",
        status: "executed",
        requestedAt: IsoDateTime.make("2026-12-06T10:00:00.000Z"),
        finishedAt: IsoDateTime.make("2026-12-06T10:20:00.000Z"),
        events: [],
        result: {
          status: "userAccepted",
          files: [],
          filesTruncated: false,
          finalMessage: "Merged",
          checkpoint: null,
          mergeReceipt: {
            mergedCommit: "a".repeat(40),
            targetBranch: "main",
            mergedAt: IsoDateTime.make("2026-12-06T10:25:00.000Z"),
          },
          experience: {
            experienceId: SilanExperienceId.make("e2".repeat(16)),
            experienceRevision: SilanRevision.make(1),
          },
        },
      },
    });

    const partition = partitionSpaceLiveWorks([mergedWork, acceptanceWork, runningWork], nowMs);
    expect(partition.running.map((w) => w.id)).toEqual([runningWork.id]);
    expect(partition.attention.map((w) => w.id)).toEqual([acceptanceWork.id]);
    expect(partition.recentlyMergedOrDone.map((w) => w.id)).toEqual([mergedWork.id]);
  });

  it("derives space ring state purely from Silan works, bots, and pending credential requests", () => {
    const emptyWorks = { running: [], attention: [], recentlyMergedOrDone: [] };
    const pendingCred: SilanCredentialRequestRecord = {
      id: SilanCredentialRequestId.make("req_space_1"),
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      conversationId: CONV_ID,
      runId: null,
      spaceId: SPACE_ID,
      status: "pending",
      label: "Deploy Token",
      reason: "Needed for deploy",
      serviceKind: "github",
      suggestedName: "Deploy Token",
      suggestedEnvVar: "GITHUB_TOKEN",
      suggestedScope: "space",
      saveMode: "vault",
      url: null,
      credentialId: null,
      autoContinue: true,
      expiresAt: null,
      createdAt: IsoDateTime.make("2026-12-06T12:00:00.000Z"),
      resolvedAt: null,
    };

    expect(
      resolveSilanSpaceRingState({
        status: "active",
        spaceId: SPACE_ID,
        mountProjectIds: [PROJ_ID],
        spaceBots: [makeBot("idle")],
        pendingDecisions: [],
        liveWorks: emptyWorks,
        pendingCredentialRequests: [pendingCred],
      }),
    ).toBe("wait");

    expect(
      resolveSilanSpaceRingState({
        status: "active",
        spaceId: SPACE_ID,
        mountProjectIds: [PROJ_ID],
        spaceBots: [makeBot("working")],
        pendingDecisions: [],
        liveWorks: emptyWorks,
        pendingCredentialRequests: [],
      }),
    ).toBe("work");

    expect(
      resolveSilanSpaceRingState({
        status: "completed",
        spaceId: SPACE_ID,
        mountProjectIds: [PROJ_ID],
        spaceBots: [makeBot("working")],
        pendingDecisions: [],
        liveWorks: emptyWorks,
        pendingCredentialRequests: [pendingCred],
      }),
    ).toBe("idle");
  });
});
