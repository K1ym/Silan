import { type AliceDelegationSettings } from "@t3tools/contracts/settings";
import type { AliceDelegationAskRule, AliceWorkAction } from "@t3tools/contracts/alice/delegation";
import type { AliceWorkPendingReason } from "@t3tools/contracts/alice/work";

const escapeRegExp = (value: string) => value.replace(/[.+^${}()|[\]\\]/g, "\\$&");

const normalizeSlashes = (value: string) =>
  value
    .replaceAll("\\", "/")
    .replace(/\/{2,}/g, "/")
    .replace(/\/+$/u, "");

/**
 * Minimal glob for `askBefore` path rules (no glob dependency). `**` crosses
 * segments (zero or more), `*` stays inside one, `?` is one character. Pattern
 * and path are normalized to `/`; relative patterns anchor at any boundary.
 * Matching is case-insensitive: an approval gate may over-ask, never under-ask.
 */
export function pathGlobToRegExp(glob: string): RegExp {
  let pattern = normalizeSlashes(glob.trim());
  if (!pattern.startsWith("/") && !/^[A-Za-z]:\//u.test(pattern)) {
    pattern = "**/" + pattern;
  }
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        if (pattern[index + 2] === "/") {
          source += "(?:.*/)?";
          index += 2;
        } else {
          source += ".*";
          index += 1;
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += escapeRegExp(char);
    }
  }
  return new RegExp(source + "$", "i");
}

/** The only place `askBefore` rules are evaluated. */
export function askRuleMatches(
  rule: AliceDelegationAskRule,
  work: {
    readonly actions: ReadonlyArray<AliceWorkAction>;
    readonly instanceId?: string;
    readonly directory?: string;
    /** Configured server name and original tool name of an MCP write. */
    readonly mcp?: { readonly server: string; readonly tool: string };
  },
): boolean {
  switch (rule.kind) {
    case "action":
      return work.actions.includes(rule.action);
    case "executor":
      return work.instanceId !== undefined && rule.instanceId === work.instanceId;
    case "path":
      return (
        work.directory !== undefined &&
        pathGlobToRegExp(rule.glob).test(normalizeSlashes(work.directory))
      );
    case "mcp":
      return (
        work.mcp !== undefined &&
        rule.server === work.mcp.server &&
        (rule.tool === undefined || rule.tool === work.mcp.tool)
      );
    case "unknown":
      return true;
  }
}

export interface SelfApprovalInput {
  readonly settings: AliceDelegationSettings;
  readonly askUser: boolean;
  readonly executorKind: "t3Provider" | "aliceMcp";
  readonly actions: ReadonlyArray<AliceWorkAction>;
  readonly budget: number;
  readonly expiresInMinutes: number;
  /** Enabled instance ids, or `undefined` when the registry cannot list them. */
  readonly enabledExecutors: ReadonlyArray<string> | undefined;
  /** Delegations already occupying slots (this Work excluded). */
  readonly activeDelegations: number;
  /** Chosen instance at start; absent at proposal time. */
  readonly instanceId?: string;
  /** Resolved directory to test path rules against, when one exists. */
  readonly directory?: string;
  /** Configured server name and original tool name of an MCP write. */
  readonly mcp?: { readonly server: string; readonly tool: string };
}

export interface SelfApprovalVerdict {
  readonly pendingReasons: ReadonlyArray<AliceWorkPendingReason>;
  readonly matchedAskRule: AliceDelegationAskRule | undefined;
}

/**
 * Deterministic delegation-scope evaluation. Only user-configured boundaries
 * gate self-approval; Alice's own judgment rides on `askUser`.
 */
export function evaluateSelfApproval(input: SelfApprovalInput): SelfApprovalVerdict {
  const { settings } = input;
  const pendingReasons: AliceWorkPendingReason[] = [];
  if (settings.approval === "user") pendingReasons.push("approvalMode");
  if (input.askUser) pendingReasons.push("userRequested");
  const matchedAskRule = settings.askBefore.find((rule) =>
    askRuleMatches(rule, {
      actions: input.actions,
      ...(input.instanceId === undefined ? {} : { instanceId: input.instanceId }),
      ...(input.directory === undefined ? {} : { directory: input.directory }),
      ...(input.mcp === undefined ? {} : { mcp: input.mcp }),
    }),
  );
  if (matchedAskRule !== undefined) pendingReasons.push("askBefore");
  if (input.budget > settings.maxAttempts) pendingReasons.push("attemptsExceeded");
  if (input.expiresInMinutes > settings.maxMinutes) pendingReasons.push("minutesExceeded");
  // An MCP write runs inside the grant it carries; it needs no executor and
  // occupies no delegation slot, so executor and concurrency bounds apply only
  // to provider Work.
  if (input.executorKind === "t3Provider") {
    const allowedExecutors =
      settings.executors !== undefined && settings.executors.length > 0
        ? settings.executors
        : input.enabledExecutors;
    if (allowedExecutors !== undefined && allowedExecutors.length === 0) {
      pendingReasons.push("noEnabledExecutors");
    }
    if (input.activeDelegations >= settings.maxConcurrent) {
      pendingReasons.push("concurrencyLimit");
    }
  }
  return { pendingReasons, matchedAskRule };
}

/** `executors` unset or empty means every enabled instance may run Work. */
export function executorAllowed(
  settings: AliceDelegationSettings,
  instanceId: string,
  enabledExecutors: ReadonlyArray<string>,
): boolean {
  return (
    settings.executors !== undefined && settings.executors.length > 0
      ? settings.executors
      : enabledExecutors
  ).includes(instanceId);
}
