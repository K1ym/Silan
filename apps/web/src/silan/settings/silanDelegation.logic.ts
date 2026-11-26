import {
  DEFAULT_SILAN_DELEGATION_SETTINGS,
  type ProviderInstanceId,
  type SilanDelegationSettings,
  type SilanDelegationSettingsWrite,
} from "@t3tools/contracts";
import {
  SILAN_DELEGATION_MAX_ASK_RULES,
  SILAN_DELEGATION_MAX_EXECUTORS,
  type SilanDelegationAskRule,
  type SilanWorkAction,
} from "@t3tools/contracts/silan/delegation";

export type SilanAutonomyLevel = "askAll" | "normal" | "autonomous";

const STANDARD_ASK_ACTIONS: readonly SilanWorkAction[] = ["send", "pay", "deleteOutsideWorkdir"];
const AUTONOMOUS_MIN_CONCURRENT = 4;
const AUTONOMOUS_MIN_ATTEMPTS = 5;

export function resolveSilanAutonomyLevel(
  delegation: SilanDelegationSettings | undefined,
): SilanAutonomyLevel {
  const effective = delegation ?? DEFAULT_SILAN_DELEGATION_SETTINGS;
  if (effective.approval === "user") return "askAll";
  const hasStandardGuard = STANDARD_ASK_ACTIONS.some((action) =>
    hasActionAskRule(effective.askBefore, action),
  );
  if (hasStandardGuard) return "normal";
  if (
    effective.maxConcurrent >= AUTONOMOUS_MIN_CONCURRENT ||
    effective.maxAttempts >= AUTONOMOUS_MIN_ATTEMPTS
  ) {
    return "autonomous";
  }
  return "normal";
}

export function buildSilanAutonomySettingsPatch(
  current: SilanDelegationSettings | undefined,
  level: SilanAutonomyLevel,
): SilanDelegationSettingsWrite {
  const effective = current ?? DEFAULT_SILAN_DELEGATION_SETTINGS;
  const customRules = effective.askBefore.filter((rule) => rule.kind !== "action");
  if (level === "askAll") {
    return { approval: "user" };
  }
  if (level === "autonomous") {
    return {
      approval: "silan",
      askBefore: customRules,
      maxConcurrent: Math.max(effective.maxConcurrent, AUTONOMOUS_MIN_CONCURRENT),
      maxAttempts: Math.max(effective.maxAttempts, AUTONOMOUS_MIN_ATTEMPTS),
    };
  }
  const standardRules: SilanDelegationAskRule[] = STANDARD_ASK_ACTIONS.map((action) => ({
    kind: "action",
    action,
  }));
  const askBefore = [...standardRules, ...customRules].slice(0, SILAN_DELEGATION_MAX_ASK_RULES);
  return {
    approval: "silan",
    askBefore,
    maxConcurrent: DEFAULT_SILAN_DELEGATION_SETTINGS.maxConcurrent,
    maxAttempts: DEFAULT_SILAN_DELEGATION_SETTINGS.maxAttempts,
  };
}

type CustomDelegationAskRule = Exclude<SilanDelegationAskRule, { readonly kind: "action" }>;

export function isDelegationExecutorAllowed(
  configuredExecutors: ReadonlyArray<ProviderInstanceId> | undefined,
  instanceId: ProviderInstanceId,
): boolean {
  if (configuredExecutors === undefined) return true;
  return configuredExecutors.includes(instanceId);
}

/**
 * Computes the `executors` write payload when toggling one provider chip.
 * - `undefined` in stored settings means all enabled instances are allowed.
 * - Returning `null` clears an explicit allow-list back to "all enabled".
 */
export function toggleDelegationExecutor(input: {
  readonly configuredExecutors: ReadonlyArray<ProviderInstanceId> | undefined;
  readonly candidateInstanceIds: ReadonlyArray<ProviderInstanceId>;
  readonly toggledInstanceId: ProviderInstanceId;
}): ReadonlyArray<ProviderInstanceId> | null {
  const { configuredExecutors, candidateInstanceIds, toggledInstanceId } = input;
  const currentSet = new Set<ProviderInstanceId>(
    configuredExecutors === undefined ? candidateInstanceIds : configuredExecutors,
  );

  if (currentSet.has(toggledInstanceId)) {
    currentSet.delete(toggledInstanceId);
  } else {
    currentSet.add(toggledInstanceId);
  }

  const allCandidatesSelected =
    candidateInstanceIds.length > 0 &&
    candidateInstanceIds.every((id) => currentSet.has(id)) &&
    currentSet.size === candidateInstanceIds.length;
  if (allCandidatesSelected) {
    return null;
  }

  return [...currentSet].slice(0, SILAN_DELEGATION_MAX_EXECUTORS);
}

export function hasActionAskRule(
  rules: ReadonlyArray<SilanDelegationAskRule>,
  action: SilanWorkAction,
): boolean {
  return rules.some((rule) => rule.kind === "action" && rule.action === action);
}

export function toggleActionAskRule(
  rules: ReadonlyArray<SilanDelegationAskRule>,
  action: SilanWorkAction,
  enabled: boolean,
): ReadonlyArray<SilanDelegationAskRule> {
  const withoutAction = rules.filter((rule) => !(rule.kind === "action" && rule.action === action));
  if (!enabled) {
    return withoutAction;
  }
  if (withoutAction.length >= SILAN_DELEGATION_MAX_ASK_RULES) {
    return rules;
  }
  return [...withoutAction, { kind: "action", action }];
}

export function listCustomAskRules(
  rules: ReadonlyArray<SilanDelegationAskRule>,
): ReadonlyArray<{ readonly key: string; readonly rule: CustomDelegationAskRule }> {
  const entries: Array<{ readonly key: string; readonly rule: CustomDelegationAskRule }> = [];
  for (const rule of rules) {
    if (rule.kind === "action") continue;
    entries.push({ key: askRuleKey(rule), rule });
  }
  return entries;
}

function askRuleKey(rule: SilanDelegationAskRule): string {
  switch (rule.kind) {
    case "action":
      return `action:${rule.action}`;
    case "path":
      return `path:${rule.glob}`;
    case "mcp":
      return `mcp:${rule.server}:${rule.tool ?? "*"}`;
    case "executor":
      return `executor:${rule.instanceId}`;
    case "unknown":
      return `unknown:${rule.rawKind}`;
  }
}

export function appendCustomAskRule(
  rules: ReadonlyArray<SilanDelegationAskRule>,
  draft:
    | { readonly kind: "path"; readonly glob: string }
    | { readonly kind: "mcp"; readonly server: string; readonly tool?: string }
    | { readonly kind: "executor"; readonly instanceId: string },
):
  | { readonly ok: true; readonly next: ReadonlyArray<SilanDelegationAskRule> }
  | { readonly ok: false; readonly reason: "empty" | "duplicate" | "limit" } {
  if (rules.length >= SILAN_DELEGATION_MAX_ASK_RULES) {
    return { ok: false, reason: "limit" };
  }

  let candidate: CustomDelegationAskRule;
  if (draft.kind === "path") {
    const glob = draft.glob.trim();
    if (!glob || glob.length > 512) return { ok: false, reason: "empty" };
    candidate = { kind: "path", glob };
  } else if (draft.kind === "mcp") {
    const server = draft.server.trim();
    const tool = draft.tool?.trim() ?? "";
    if (!server || server.length > 256 || tool.length > 256) {
      return { ok: false, reason: "empty" };
    }
    candidate = tool ? { kind: "mcp", server, tool } : { kind: "mcp", server };
  } else {
    const instanceId = draft.instanceId.trim();
    if (!instanceId) return { ok: false, reason: "empty" };
    candidate = { kind: "executor", instanceId };
  }

  const targetKey = askRuleKey(candidate);
  if (rules.some((existing) => askRuleKey(existing) === targetKey)) {
    return { ok: false, reason: "duplicate" };
  }

  return { ok: true, next: [...rules, candidate] };
}

export function removeAskRuleByKey(
  rules: ReadonlyArray<SilanDelegationAskRule>,
  keyToRemove: string,
): ReadonlyArray<SilanDelegationAskRule> {
  return rules.filter((rule) => askRuleKey(rule) !== keyToRemove);
}
