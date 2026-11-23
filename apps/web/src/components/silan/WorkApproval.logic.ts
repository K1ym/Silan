import type { SilanWork } from "@t3tools/contracts/silan/work";

export function workApprovalState(
  work: Pick<SilanWork, "status" | "delegation">,
  expired: boolean,
) {
  const approval = expired ? "expired" : work.status;
  const execution = work.delegation?.status;
  const result = work.delegation?.result;
  const resultLabel = result?.status === "awaitingVerification" ? "executed" : result?.status;
  const reviewable =
    (approval === "approved" || approval === "expired") &&
    (resultLabel === "verified" || resultLabel === "verificationFailed");
  const resultChanged = result?.verification?.criteria.some(
    (criterion) => criterion.status === "fail" && criterion.reason === "resultChanged",
  );
  return {
    approval,
    label:
      execution === "needsVerification"
        ? execution
        : approval === "revoked"
          ? approval
          : (resultLabel ?? (approval === "expired" ? approval : (execution ?? approval))),
    canAccept: reviewable && !resultChanged,
    canReject: reviewable,
    running: execution === "starting" || execution === "running" || execution === "clarification",
  };
}
