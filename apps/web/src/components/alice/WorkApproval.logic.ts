import type { AliceWork } from "@t3tools/contracts/alice/work";

export function workApprovalState(
  work: Pick<AliceWork, "status" | "delegation">,
  expired: boolean,
) {
  const approval = expired ? "expired" : work.status;
  const execution = work.delegation?.status;
  return {
    approval,
    label: approval === "revoked" || approval === "expired" ? approval : (execution ?? approval),
    running: execution === "starting" || execution === "running" || execution === "clarification",
  };
}
