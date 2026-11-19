import { ThreadId, ProviderInstanceId } from "@t3tools/contracts";
import { AliceRunId } from "@t3tools/contracts/alice/domain";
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
  it("keeps cancellation available while a clarification or an expired turn is in flight", () => {
    expect(workApprovalState(work, false)).toEqual({
      approval: "approved",
      label: "clarification",
      running: true,
    });
    expect(workApprovalState(work, true)).toEqual({
      approval: "expired",
      label: "expired",
      running: true,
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
    ).toEqual({ approval: "completed", label: "executed", running: false });
  });
});
