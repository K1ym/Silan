import { ThreadId, ProviderInstanceId } from "@t3tools/contracts";
import { AliceExperienceId, AliceRevision, AliceRunId } from "@t3tools/contracts/alice/domain";
import type { AliceWork } from "@t3tools/contracts/alice/work";
import { describe, expect, it } from "vite-plus/test";

import { workApprovalState } from "./WorkApproval.logic";

const work = {
  status: "approved",
  delegation: {
    attempt: 1,
    threadId: ThreadId.make("work-thread"),
    sourceRunId: AliceRunId.make("alice-run"),
    requestedAt: "2026-11-18T00:00:00.000Z",
    events: [],
    instanceId: ProviderInstanceId.make("codex"),
    model: "test-model",
    status: "clarification",
  },
} satisfies Pick<AliceWork, "status" | "delegation">;

describe("Work card", () => {
  it.each([false, true])(
    "shows why an uncertain attempt stopped even if expired (%s)",
    (expired) => {
      expect(
        workApprovalState(
          { ...work, delegation: { ...work.delegation, status: "needsVerification" } },
          expired,
        ),
      ).toMatchObject({
        label: "needsVerification",
        running: false,
        canAccept: false,
        canReject: false,
      });
    },
  );

  it("keeps cancellation available while a clarification or an expired turn is in flight", () => {
    expect(workApprovalState(work, false)).toEqual({
      approval: "approved",
      label: "clarification",
      running: true,
      canAccept: false,
      canReject: false,
    });
    expect(workApprovalState(work, true)).toEqual({
      approval: "expired",
      label: "expired",
      running: true,
      canAccept: false,
      canReject: false,
    });
  });

  it("shows execution awaiting review after the grant is consumed", () => {
    expect(
      workApprovalState(
        {
          status: "completed",
          delegation: { ...work.delegation, status: "executed" },
        },
        false,
      ),
    ).toEqual({
      approval: "completed",
      label: "executed",
      running: false,
      canAccept: false,
      canReject: false,
    });
  });
  it.each([
    ["awaitingVerification", "executed", false, false],
    ["executed", "executed", false, false],
    ["verificationFailed", "verificationFailed", true, true],
    ["verified", "verified", true, true],
    ["userAccepted", "userAccepted", false, false],
    ["userRejected", "userRejected", false, false],
  ] as const)(
    "shows %s with the appropriate user decisions",
    (status, label, canAccept, canReject) => {
      const result = {
        status,
        files: [],
        filesTruncated: false,
        finalMessage: "",
        checkpoint: null,
        experience: {
          experienceId: AliceExperienceId.make("experience"),
          experienceRevision: AliceRevision.make(1),
        },
      };
      expect(
        workApprovalState(
          { ...work, delegation: { ...work.delegation, status: "executed", result } },
          false,
        ),
      ).toMatchObject({
        label,
        canAccept,
        canReject,
        running: false,
      });
    },
  );

  it("keeps verified evidence and user decisions available after expiry", () => {
    const result = {
      status: "verified" as const,
      files: [],
      filesTruncated: false,
      finalMessage: "",
      checkpoint: null,
      experience: {
        experienceId: AliceExperienceId.make("experience"),
        experienceRevision: AliceRevision.make(1),
      },
    };
    expect(
      workApprovalState(
        { ...work, delegation: { ...work.delegation, status: "executed", result } },
        true,
      ),
    ).toMatchObject({
      approval: "expired",
      label: "verified",
      canAccept: true,
      canReject: true,
    });
    expect(
      workApprovalState(
        {
          ...work,
          status: "revoked",
          delegation: { ...work.delegation, status: "executed", result },
        },
        false,
      ),
    ).toMatchObject({
      approval: "revoked",
      label: "revoked",
      canAccept: false,
      canReject: false,
    });
  });
  it("keeps rejection available when a recorded result file changed", () => {
    const experience = {
      experienceId: AliceExperienceId.make("experience"),
      experienceRevision: AliceRevision.make(1),
    };
    const result = {
      status: "verificationFailed",
      files: [],
      filesTruncated: false,
      finalMessage: "",
      checkpoint: null,
      experience,
      verification: {
        status: "verificationFailed",
        at: "2026-11-18T00:00:00.000Z",
        criteria: [
          {
            criterion: 0,
            description: "A summary exists",
            status: "fail",
            path: "summary.txt",
            reason: "resultChanged",
          },
        ],
        experience,
      },
    } satisfies NonNullable<AliceWork["delegation"]>["result"];
    expect(
      workApprovalState(
        { ...work, delegation: { ...work.delegation, status: "executed", result } },
        false,
      ),
    ).toMatchObject({
      label: "verificationFailed",
      canAccept: false,
      canReject: true,
    });
  });
});
