import { ProviderInstanceId } from "@t3tools/contracts";
import { SILAN_DELEGATION_MAX_ASK_RULES } from "@t3tools/contracts/silan/delegation";
import { describe, expect, it } from "vite-plus/test";

import {
  appendCustomAskRule,
  hasActionAskRule,
  isDelegationExecutorAllowed,
  listCustomAskRules,
  removeAskRuleByKey,
  toggleActionAskRule,
  toggleDelegationExecutor,
} from "./silanDelegation.logic";

const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claudeAgent");
const cursor = ProviderInstanceId.make("cursor");

describe("silanDelegation.logic", () => {
  it("treats unset executors as allowing all candidates and collapses back to null when all are re-enabled", () => {
    expect(isDelegationExecutorAllowed(undefined, codex)).toBe(true);
    expect(isDelegationExecutorAllowed([codex], claude)).toBe(false);

    const narrowed = toggleDelegationExecutor({
      configuredExecutors: undefined,
      candidateInstanceIds: [codex, claude, cursor],
      toggledInstanceId: cursor,
    });
    expect(narrowed).toEqual([codex, claude]);

    const restored = toggleDelegationExecutor({
      configuredExecutors: narrowed ?? undefined,
      candidateInstanceIds: [codex, claude, cursor],
      toggledInstanceId: cursor,
    });
    expect(restored).toBeNull();
  });

  it("toggles built-in action rules while preserving custom and unknown askBefore entries", () => {
    const base = [
      { kind: "path" as const, glob: "~/.ssh/**" },
      { kind: "unknown" as const, rawKind: "futureGate" },
    ];
    const withSend = toggleActionAskRule(base, "send", true);
    expect(hasActionAskRule(withSend, "send")).toBe(true);
    expect(listCustomAskRules(withSend)).toHaveLength(2);

    const withoutSend = toggleActionAskRule(withSend, "send", false);
    expect(hasActionAskRule(withoutSend, "send")).toBe(false);
    expect(withoutSend).toEqual(base);
  });

  it("validates, deduplicates, bounds, and removes custom askBefore rules", () => {
    expect(appendCustomAskRule([], { kind: "path", glob: "   " })).toEqual({
      ok: false,
      reason: "empty",
    });

    const first = appendCustomAskRule([], { kind: "mcp", server: "github", tool: " merge_pr " });
    expect(first).toEqual({
      ok: true,
      next: [{ kind: "mcp", server: "github", tool: "merge_pr" }],
    });
    if (!first.ok) throw new Error("expected ok");

    expect(
      appendCustomAskRule(first.next, { kind: "mcp", server: "github", tool: "merge_pr" }),
    ).toEqual({ ok: false, reason: "duplicate" });

    const listed = listCustomAskRules(first.next);
    expect(removeAskRuleByKey(first.next, listed[0]!.key)).toEqual([]);

    const full = Array.from({ length: SILAN_DELEGATION_MAX_ASK_RULES }, (_, idx) => ({
      kind: "path" as const,
      glob: `dir-${idx}/**`,
    }));
    expect(appendCustomAskRule(full, { kind: "path", glob: "extra/**" })).toEqual({
      ok: false,
      reason: "limit",
    });
  });
});
