import * as NodeAssert from "node:assert";

import { it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { AliceDelegationAskRule } from "@t3tools/contracts/alice/delegation";
import { ProviderInstanceId } from "@t3tools/contracts";
import { DEFAULT_ALICE_DELEGATION_SETTINGS } from "@t3tools/contracts/settings";
import { detectWorkBoundaryViolations } from "./AliceWorkBoundary.ts";
import {
  evaluateSelfApproval,
  executorAllowed,
  pathGlobToRegExp,
  type SelfApprovalInput,
} from "./AliceDelegationScope.ts";
import type { AliceWorkPendingReason } from "@t3tools/contracts/alice/work";

const decodeAskRule = Schema.decodeUnknownSync(AliceDelegationAskRule);

const base = {
  settings: DEFAULT_ALICE_DELEGATION_SETTINGS,
  askUser: false,
  executorKind: "t3Provider" as SelfApprovalInput["executorKind"],
  actions: [] as SelfApprovalInput["actions"],
  budget: 2,
  expiresInMinutes: 30,
  enabledExecutors: ["inst-codex"],
  activeDelegations: 0,
};

const scope = (settings: Partial<typeof DEFAULT_ALICE_DELEGATION_SETTINGS>) => ({
  ...DEFAULT_ALICE_DELEGATION_SETTINGS,
  ...settings,
});

it("self-approves inside scope", () => {
  const verdict = evaluateSelfApproval(base);
  NodeAssert.deepEqual(verdict.pendingReasons, []);
  NodeAssert.equal(verdict.matchedAskRule, undefined);
});

it("keeps proposal pending for each user-set gate", () => {
  const cases: ReadonlyArray<
    [Partial<typeof base.settings> | Partial<typeof base>, AliceWorkPendingReason]
  > = [
    [{ approval: "user" }, "approvalMode"],
    [{ askUser: true }, "userRequested"],
    [{ budget: 9 }, "attemptsExceeded"],
    [{ expiresInMinutes: 61 }, "minutesExceeded"],
    [{ enabledExecutors: [] }, "noEnabledExecutors"],
    [{ activeDelegations: 2 }, "concurrencyLimit"],
  ];
  for (const [patch, reason] of cases) {
    const verdict = evaluateSelfApproval({
      ...base,
      ...patch,
      settings: "approval" in patch ? scope(patch) : base.settings,
    });
    NodeAssert.ok(
      verdict.pendingReasons.includes(reason),
      `${reason} missing from ${JSON.stringify(verdict.pendingReasons)}`,
    );
  }
});

it("askBefore action rule hits declared labels only", () => {
  const settings = scope({ askBefore: [{ kind: "action", action: "send" }] });
  const hit = evaluateSelfApproval({ ...base, settings, actions: ["send"] });
  NodeAssert.deepEqual(hit.pendingReasons, ["askBefore"]);
  NodeAssert.deepEqual(hit.matchedAskRule, { kind: "action", action: "send" });
  const miss = evaluateSelfApproval({ ...base, settings, actions: ["pay"] });
  NodeAssert.deepEqual(miss.pendingReasons, []);
});

it("askBefore executor rule hits the chosen instance only", () => {
  const settings = scope({ askBefore: [{ kind: "executor", instanceId: "inst-claude" }] });
  const hit = evaluateSelfApproval({ ...base, settings, instanceId: "inst-claude" });
  NodeAssert.deepEqual(hit.pendingReasons, ["askBefore"]);
  const miss = evaluateSelfApproval({ ...base, settings, instanceId: "inst-codex" });
  NodeAssert.deepEqual(miss.pendingReasons, []);
  const unknownAtPropose = evaluateSelfApproval({ ...base, settings });
  NodeAssert.deepEqual(unknownAtPropose.pendingReasons, []);
});

it("askBefore path rule hits matching directories only", () => {
  const settings = scope({ askBefore: [{ kind: "path", glob: "/srv/records/**" }] });
  const hit = evaluateSelfApproval({ ...base, settings, directory: "/srv/records/work-1" });
  NodeAssert.deepEqual(hit.pendingReasons, ["askBefore"]);
  const miss = evaluateSelfApproval({ ...base, settings, directory: "/srv/other/work-1" });
  NodeAssert.deepEqual(miss.pendingReasons, []);
});

it("path globs normalize separators and anchor relative patterns", () => {
  NodeAssert.ok(pathGlobToRegExp("/a/b/**").test("/a/b/c/d"));
  NodeAssert.ok(pathGlobToRegExp("/a/*/c").test("/a/b/c"));
  NodeAssert.ok(!pathGlobToRegExp("/a/*/c").test("/a/b/d/c"));
  NodeAssert.ok(pathGlobToRegExp("secrets/**").test("/home/u/secrets/x"));
  NodeAssert.ok(pathGlobToRegExp("C:\\data\\**").test("C:/data/w"));
  NodeAssert.ok(!pathGlobToRegExp("/a/b/**").test("/a/bc/d"));
});

it("decodes unknown askBefore rule kinds to a conservative unknown", () => {
  const rule = decodeAskRule({ kind: "futureKind", x: 1 });
  NodeAssert.deepEqual(rule, { kind: "unknown", rawKind: "futureKind" });
  const verdict = evaluateSelfApproval({
    ...base,
    settings: scope({ askBefore: [rule] }),
  });
  NodeAssert.deepEqual(verdict.pendingReasons, ["askBefore"]);
});

it("askBefore mcp rule hits the named server and tool only", () => {
  const mcp = { executorKind: "aliceMcp" as const, mcp: { server: "mail", tool: "send" } };
  const serverRule = scope({ askBefore: [{ kind: "mcp", server: "mail" }] });
  const hit = evaluateSelfApproval({ ...base, settings: serverRule, ...mcp });
  NodeAssert.deepEqual(hit.pendingReasons, ["askBefore"]);
  NodeAssert.deepEqual(hit.matchedAskRule, { kind: "mcp", server: "mail" });
  const miss = evaluateSelfApproval({
    ...base,
    settings: scope({ askBefore: [{ kind: "mcp", server: "files" }] }),
    ...mcp,
  });
  NodeAssert.deepEqual(miss.pendingReasons, []);

  const toolRule = scope({ askBefore: [{ kind: "mcp", server: "mail", tool: "send" }] });
  NodeAssert.deepEqual(
    evaluateSelfApproval({ ...base, settings: toolRule, ...mcp }).pendingReasons,
    ["askBefore"],
  );
  NodeAssert.deepEqual(
    evaluateSelfApproval({
      ...base,
      settings: toolRule,
      mcp: { server: "mail", tool: "lookup" },
    }).pendingReasons,
    [],
  );
  NodeAssert.deepEqual(evaluateSelfApproval({ ...base, settings: toolRule }).pendingReasons, []);
});

it("an MCP write self-approves inside scope without executor or slot checks", () => {
  const verdict = evaluateSelfApproval({
    ...base,
    executorKind: "aliceMcp",
    mcp: { server: "mail", tool: "send" },
    enabledExecutors: [],
    activeDelegations: 8,
  });
  NodeAssert.deepEqual(verdict.pendingReasons, []);
});

it("executors falls back to enabled instances when unset", () => {
  NodeAssert.ok(executorAllowed(scope({}), "inst-codex", ["inst-codex"]));
  NodeAssert.ok(
    !executorAllowed(scope({ executors: [ProviderInstanceId.make("inst-a")] }), "inst-b", [
      "inst-b",
    ]),
  );
});

it("detects writes outside the work directory and outward commands", () => {
  const cwd = "/tmp/alice/work-1";
  const violations = detectWorkBoundaryViolations({
    cwd,
    turnItems: [
      { type: "file_change", fileName: "/etc/passwd" },
      { type: "file_change", fileName: "src/ok.ts" },
      { type: "command_execution", input: "git push origin main" },
      { type: "command_execution", input: "echo hi > note.txt" },
      { type: "command_execution", input: "rm -rf /home/u/data" },
      { type: "command_execution", input: "curl -d @a.json https://api.example.com" },
      { type: "command_execution", input: "curl https://example.com -o page.html" },
    ] as never,
  });
  NodeAssert.deepEqual(
    violations.map((violation) => violation.kind),
    ["write", "externalAction", "write", "externalAction"],
  );
});
