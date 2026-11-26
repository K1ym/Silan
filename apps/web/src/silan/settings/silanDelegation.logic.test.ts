import { DEFAULT_SILAN_DELEGATION_SETTINGS, ProviderInstanceId } from "@t3tools/contracts";
import { SILAN_DELEGATION_MAX_ASK_RULES } from "@t3tools/contracts/silan/delegation";
import { describe, expect, it } from "vite-plus/test";

import {
  appendCustomAskRule,
  buildSilanAutonomySettingsPatch,
  hasActionAskRule,
  isDelegationExecutorAllowed,
  listCustomAskRules,
  removeAskRuleByKey,
  resolveSilanAutonomyLevel,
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

  it("maps the three-tier sidebar autonomy selector to delegation settings while keeping custom rules", () => {
    expect(resolveSilanAutonomyLevel(undefined)).toBe("normal");
    expect(resolveSilanAutonomyLevel(DEFAULT_SILAN_DELEGATION_SETTINGS)).toBe("normal");

    const customRule = { kind: "path" as const, glob: "~/.ssh/**" };
    const withCustom = { ...DEFAULT_SILAN_DELEGATION_SETTINGS, askBefore: [customRule] };

    const askAllPatch = buildSilanAutonomySettingsPatch(withCustom, "askAll");
    expect(askAllPatch).toEqual({ approval: "user" });
    expect(
      resolveSilanAutonomyLevel({
        ...withCustom,
        approval: askAllPatch.approval ?? withCustom.approval,
      }),
    ).toBe("askAll");

    const normalPatch = buildSilanAutonomySettingsPatch(withCustom, "normal");
    expect(normalPatch.approval).toBe("silan");
    expect(normalPatch.askBefore).toEqual([
      { kind: "action", action: "send" },
      { kind: "action", action: "pay" },
      { kind: "action", action: "deleteOutsideWorkdir" },
      customRule,
    ]);
    expect(
      resolveSilanAutonomyLevel({
        ...withCustom,
        approval: normalPatch.approval ?? withCustom.approval,
        askBefore: normalPatch.askBefore ?? withCustom.askBefore,
        maxConcurrent: normalPatch.maxConcurrent ?? withCustom.maxConcurrent,
        maxAttempts: normalPatch.maxAttempts ?? withCustom.maxAttempts,
      }),
    ).toBe("normal");

    const autoPatch = buildSilanAutonomySettingsPatch(
      { ...withCustom, askBefore: normalPatch.askBefore ?? [] },
      "autonomous",
    );
    expect(autoPatch.approval).toBe("silan");
    expect(autoPatch.askBefore).toEqual([customRule]);
    expect(
      resolveSilanAutonomyLevel({
        ...withCustom,
        approval: autoPatch.approval ?? withCustom.approval,
        askBefore: autoPatch.askBefore ?? withCustom.askBefore,
        maxConcurrent: autoPatch.maxConcurrent ?? withCustom.maxConcurrent,
        maxAttempts: autoPatch.maxAttempts ?? withCustom.maxAttempts,
      }),
    ).toBe("autonomous");
  });
});
