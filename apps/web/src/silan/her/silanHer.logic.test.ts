import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanMemoryId,
  SilanMessageId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanUnderstandingId,
  type SilanInferenceCategory,
  type SilanMemory,
  type SilanWorkingRuleKey,
  type SilanWorkingRuleValue,
} from "@t3tools/contracts/silan/domain";
import type { SilanListUnderstandingResult } from "@t3tools/contracts/silan/protocol";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSilanHerUnblockChange,
  filterSilanHerWorks,
  parseSilanHerSpaceFilter,
  projectSilanHerAboutView,
  validateSilanHerSearch,
} from "./silanHer.logic";

const ENV_ID = EnvironmentId.make("env-local");
const OWNER_SCOPE = SilanScopeId.make("s".repeat(32));
const PRINCIPAL_ID = SilanPrincipalId.make("p".repeat(32));
const CONV_A = SilanConversationId.make("c".repeat(32));
const SPACE_RELEASE = SilanSpaceId.make("a".repeat(32));
const SPACE_ESP = SilanSpaceId.make("b".repeat(32));

function makeMemory(
  overrides: Omit<Partial<SilanMemory>, "id"> & { id: string; text: string },
): SilanMemory {
  return {
    environmentId: ENV_ID,
    ownerScope: OWNER_SCOPE,
    conversationId: CONV_A,
    authorPrincipalId: PRINCIPAL_ID,
    revision: SilanRevision.make(1),
    kind: "practical",
    origin: "userStated",
    status: "active",
    source: null,
    reference: null,
    supersededBy: null,
    createdAt: "2026-11-18T10:00:00.000Z",
    updatedAt: "2026-11-18T10:00:00.000Z",
    ...overrides,
    id: SilanMemoryId.make(overrides.id.padEnd(32, "0").slice(0, 32)),
  };
}

function makeUnderstandingEntry(input: {
  id: string;
  text: string;
  status?: "active" | "candidate" | "paused" | "retracted";
  origin?: "userStated" | "silanInferred" | "thirdPartyClaim";
  confirmed?: boolean;
  spaceId?: SilanSpaceId;
  revision?: number;
  inferenceCategory?: SilanInferenceCategory;
  ruleKey?: SilanWorkingRuleKey;
  ruleValue?: SilanWorkingRuleValue;
  blocked?: boolean;
  updatedAt?: string;
}): SilanListUnderstandingResult["entries"][number] {
  const expId = SilanExperienceId.make("e".repeat(32));
  return {
    understanding: {
      id: SilanUnderstandingId.make(input.id.padEnd(32, "1").slice(0, 32)),
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      conversationId: CONV_A,
      authorPrincipalId: PRINCIPAL_ID,
      revision: SilanRevision.make(input.revision ?? 2),
      text: input.text,
      scope: "owner",
      origin: input.origin ?? "silanInferred",
      status: input.status ?? "active",
      confirmed: input.confirmed ?? false,
      ...(input.spaceId ? { spaceId: input.spaceId } : {}),
      ...(input.inferenceCategory ? { inferenceCategory: input.inferenceCategory } : {}),
      ...(input.ruleKey ? { ruleKey: input.ruleKey } : {}),
      ...(input.ruleValue ? { ruleValue: input.ruleValue } : {}),
      source: { experienceId: expId, experienceRevision: SilanRevision.make(1) },
      supersededBy: null,
      createdAt: "2026-11-20T12:00:00.000Z",
      updatedAt: input.updatedAt ?? "2026-11-20T12:00:00.000Z",
    },
    experience: {
      id: expId,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      revision: SilanRevision.make(1),
      lifecycle: "active",
      kind: "userMessage",
      conversationId: CONV_A,
      messageId: SilanMessageId.make("m".repeat(32)),
      messageRevision: SilanRevision.make(1),
      authorPrincipalId: PRINCIPAL_ID,
      occurredAt: "2026-11-20T11:59:00.000Z",
      excerpt: input.text,
      createdAt: "2026-11-20T11:59:00.000Z",
      updatedAt: "2026-11-20T11:59:00.000Z",
    },
    blocked: input.blocked ?? false,
    expired: false,
  };
}

describe("silanHer.logic", () => {
  it("projects Space counts, hero stats, candidate cards, and focus highlight", () => {
    const mGlobal = makeMemory({
      id: "mem1",
      text: "Weekly digest bullets only, max 5 items",
      reference: null,
    });
    const mRelease = makeMemory({
      id: "mem2",
      text: "Check rollback script before schema migration",
      reference: {
        kind: "space",
        id: SPACE_RELEASE,
        revision: SilanRevision.make(1),
      },
      updatedAt: "2026-11-19T10:00:00.000Z",
    });
    const mPaused = makeMemory({
      id: "mem3",
      text: "Skip hardware news in morning brief",
      status: "paused",
      reference: {
        kind: "space",
        id: SPACE_ESP,
        revision: SilanRevision.make(1),
      },
    });
    const uInferred = makeUnderstandingEntry({
      id: "und1",
      text: "Prefers dark mode screenshots side-by-side",
      status: "active",
      origin: "silanInferred",
      confirmed: false,
      spaceId: SPACE_RELEASE,
    });
    const uCandidate = makeUnderstandingEntry({
      id: "und2",
      text: "Prioritize low-power standby in ESP32 display selection",
      status: "candidate",
      origin: "silanInferred",
      spaceId: SPACE_ESP,
    });

    const view = projectSilanHerAboutView({
      memories: [mGlobal, mRelease, mPaused],
      understandings: [uInferred, uCandidate],
      matters: [],
      works: [],
      spaces: [
        { id: SPACE_RELEASE, title: "Silan 1 Release" },
        { id: SPACE_ESP, title: "ESP32 Display" },
      ],
      conversationTitles: new Map([[CONV_A, "Release Retro"]]),
      spaceFilter: parseSilanHerSpaceFilter("all"),
      searchQuery: "",
      focus: `memory:${mGlobal.id}`,
    });

    expect(view.isEmptyAll).toBe(false);
    expect(view.stats).toEqual({
      rememberedCount: 3,
      noticedCount: 1,
      waitingCount: 1,
    });
    expect(view.spaceChips.map((chip) => [chip.id, chip.count])).toEqual([
      ["all", 4],
      ["global", 1],
      [SPACE_RELEASE, 2],
      [SPACE_ESP, 1],
    ]);
    expect(view.waitingItems).toHaveLength(1);
    expect(view.waitingItems[0]?.spaceTitle).toBe("ESP32 Display");
    expect(view.listItems[0]?.key).toBe(`memory:${mGlobal.id}`);
    expect(view.listItems[0]?.isFocused).toBe(true);
    expect(view.listItems.at(-1)?.status).toBe("paused");

    const releaseOnly = projectSilanHerAboutView({
      memories: [mGlobal, mRelease, mPaused],
      understandings: [uInferred, uCandidate],
      matters: [],
      works: [],
      spaces: [
        { id: SPACE_RELEASE, title: "Silan 1 Release" },
        { id: SPACE_ESP, title: "ESP32 Display" },
      ],
      conversationTitles: new Map([[CONV_A, "Release Retro"]]),
      spaceFilter: parseSilanHerSpaceFilter(SPACE_RELEASE),
      searchQuery: "rollback",
    });
    expect(releaseOnly.waitingItems).toHaveLength(0);
    expect(releaseOnly.listItems).toHaveLength(1);
    expect(releaseOnly.listItems[0]?.text).toContain("rollback");
  });

  it("validates search params and filters self-approved vs completed works by Space", () => {
    expect(
      validateSilanHerSearch({
        environmentId: "env-local",
        tab: "decided",
        space: SPACE_RELEASE,
        focus: "memory:123",
      }),
    ).toEqual({
      environmentId: ENV_ID,
      tab: "decided",
      space: SPACE_RELEASE,
      focus: "memory:123",
    });

    const selfApprovedWork = {
      id: "w".repeat(32) as SilanWorkId,
      title: "Run unit tests on migration",
      goal: "Verify rollback",
      status: "completed" as const,
      spaceId: SPACE_RELEASE,
      expiresAt: "2026-11-26T00:00:00.000Z",
      approval: {
        by: "silan" as const,
        decision: "selfApproved" as const,
        at: "2026-11-25T09:00:00.000Z",
        reason: "Matched your test rule",
      },
    } as unknown as SilanWork;

    expect(
      filterSilanHerWorks({
        works: [selfApprovedWork],
        tab: "decided",
        spaceFilter: parseSilanHerSpaceFilter(SPACE_RELEASE),
        searchQuery: "migration",
      }),
    ).toHaveLength(1);

    expect(
      filterSilanHerWorks({
        works: [selfApprovedWork],
        tab: "decided",
        spaceFilter: parseSilanHerSpaceFilter("global"),
        searchQuery: "",
      }),
    ).toHaveLength(0);
  });

  it("projects blocked understanding categories for listing and builds unblock changes", () => {
    const blockedHealth = makeUnderstandingEntry({
      id: "blk-health",
      text: "Avoids caffeine after 2 PM for sleep quality",
      status: "retracted",
      revision: 3,
      inferenceCategory: "health",
      blocked: true,
      updatedAt: "2026-11-21T08:00:00.000Z",
    });
    const blockedRule = makeUnderstandingEntry({
      id: "blk-rule",
      text: "Use bullets for replies",
      status: "retracted",
      revision: 4,
      ruleKey: "reply.format",
      ruleValue: "bullets",
      blocked: true,
      updatedAt: "2026-11-22T09:00:00.000Z",
    });

    const view = projectSilanHerAboutView({
      memories: [],
      understandings: [blockedHealth, blockedRule],
      matters: [],
      works: [],
      spaces: [],
      conversationTitles: new Map([[CONV_A, "Release Retro"]]),
      spaceFilter: parseSilanHerSpaceFilter("all"),
      searchQuery: "",
    });

    expect(view.waitingItems).toHaveLength(0);
    expect(view.listItems).toHaveLength(0);
    expect(view.stats).toEqual({ rememberedCount: 0, noticedCount: 0, waitingCount: 0 });
    expect(view.blockedItems.map((item) => item.understandingId)).toEqual([
      blockedRule.understanding.id,
      blockedHealth.understanding.id,
    ]);
    expect(view.blockedItems[0]?.ruleKey).toBe("reply.format");
    expect(view.blockedItems[1]?.inferenceCategory).toBe("health");
    expect(buildSilanHerUnblockChange(view.blockedItems[1]!)).toEqual({
      action: "unblock",
      understandingId: blockedHealth.understanding.id,
      expectedRevision: SilanRevision.make(3),
    });
  });
});
