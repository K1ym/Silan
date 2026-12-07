import { describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { assert, expect } from "vite-plus/test";

import {
  collectHighRiskWorkPaths,
  isHighRiskWorkPath,
  SilanMergeWorkFastForwardInput,
  SilanReadWorkDiffInput,
  SilanRebaseWorkInput,
  SilanRecordWorkGateReceiptInput,
  SilanStartWorkInput,
  SilanWork,
  SilanWorkExecutorOption,
  SilanWorkGitHandoff,
  SilanWorkProposal,
  SilanWorkResult,
} from "./work.ts";

const SHA_BASE = "1".repeat(40);
const SHA_HEAD = "2".repeat(40);
const SHA_MERGED = "3".repeat(40);
const WORK_ID = "a".repeat(32);

const decodeWorkJson = Schema.decodeSync(Schema.fromJsonString(SilanWork));
const decodeProposal = Schema.decodeSync(SilanWorkProposal);
const decodeStartInput = Schema.decodeSync(SilanStartWorkInput);
const decodeExecutorOption = Schema.decodeSync(SilanWorkExecutorOption);
const decodeGitHandoff = Schema.decodeSync(SilanWorkGitHandoff);
const decodeWorkResult = Schema.decodeSync(SilanWorkResult);
const decodeReadDiffInput = Schema.decodeSync(SilanReadWorkDiffInput);
const decodeGateReceiptInput = Schema.decodeSync(SilanRecordWorkGateReceiptInput);
const decodeRebaseInput = Schema.decodeSync(SilanRebaseWorkInput);
const decodeMergeInput = Schema.decodeSync(SilanMergeWorkFastForwardInput);

describe("silan/work contracts", () => {
  it("decodes historical SilanWork JSON without v1.2 optional fields", () => {
    const legacy = {
      id: WORK_ID,
      conversationId: "conv-1",
      environmentId: "env-1",
      principalId: "principal-1",
      ownerScope: "personal:local",
      title: "Legacy work",
      goal: "Inspect files",
      categories: ["read", "write"],
      budget: 2,
      inputs: [],
      executor: { kind: "t3Provider" },
      resource: {
        kind: "projectWorktree",
        projectId: "proj-1",
        directory: "/tmp/wt-legacy",
        branch: "silan/work/legacy",
        baseCommit: SHA_BASE,
      },
      expiresAt: "2026-12-07T02:00:00.000Z",
      status: "completed",
      revision: 2,
      delegation: {
        attempt: 1,
        threadId: "thread-1",
        sourceRunId: "run-1",
        instanceId: "codex",
        model: "gpt-6.2-astra",
        status: "executed",
        requestedAt: "2026-12-07T01:00:00.000Z",
        events: [{ type: "executed", at: "2026-12-07T01:05:00.000Z" }],
        result: {
          status: "executed",
          files: [],
          filesTruncated: false,
          finalMessage: "Done",
          checkpoint: null,
          experience: { experienceId: "exp-1", experienceRevision: 1 },
        },
      },
    };

    const decoded = decodeWorkJson(JSON.stringify(legacy));
    assert.strictEqual(decoded.correlationId, undefined);
    assert.strictEqual(decoded.options, undefined);
    assert.strictEqual(decoded.delegation?.options, undefined);
    assert.strictEqual(decoded.delegation?.result?.gitHandoff, undefined);
    assert.strictEqual(decoded.delegation?.result?.mergeReceipt, undefined);
  });

  it("decodes v1.2 proposal/start/executor options, correlationId, gitHandoff, gateReceipts, and mergeReceipt", () => {
    const proposal = decodeProposal({
      title: "Self-host wave 1c",
      goal: "Add git handoff",
      categories: ["read", "write"],
      budget: 2,
      expiresInMinutes: 30,
      correlationId: "req-v12-w1c",
      baseRef: "main",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
    assert.strictEqual(proposal.correlationId, "req-v12-w1c");
    expect(proposal.options).toEqual([{ id: "reasoningEffort", value: "high" }]);

    const startInput = decodeStartInput({
      conversationId: "conv-1",
      workId: WORK_ID,
      expectedRevision: 1,
      commandId: "cmd-start-1",
      instanceId: "antigravity",
      model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "high" }],
    });
    expect(startInput.options).toEqual([{ id: "thought_level", value: "high" }]);

    const executor = decodeExecutorOption({
      instanceId: "codex",
      driver: "codex",
      model: "gpt-6.2-astra",
      options: [{ id: "reasoningEffort", value: "high" }],
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Reasoning effort",
          type: "select",
          options: [
            { id: "low", label: "Low" },
            { id: "high", label: "High", isDefault: true },
          ],
        },
      ],
    });
    assert.strictEqual(executor.optionDescriptors?.length, 1);

    const handoff = decodeGitHandoff({
      branch: "silan/work/abc123",
      baseCommit: SHA_BASE,
      headCommit: SHA_HEAD,
      collectionStatus: "complete",
      dirtyWorktree: false,
      uncommittedCount: 0,
      aheadCount: 1,
      diffStat: { filesChanged: 2, insertions: 12, deletions: 3 },
      changedEntries: [
        { path: "apps/server/src/silan/execution/workGitHandoff.ts", status: "added" },
        { path: "infra/relay/foo.ts", status: "modified" },
      ],
      highRiskPaths: ["infra/relay/foo.ts"],
    });

    const result = decodeWorkResult({
      status: "userAccepted",
      files: [],
      filesTruncated: false,
      finalMessage: "Merged",
      checkpoint: null,
      confirmedSelection: {
        instanceId: "codex",
        model: "gpt-6.2-astra",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
      gitHandoff: handoff,
      verification: {
        status: "userAccepted",
        criteria: [],
        at: "2026-12-07T01:10:00.000Z",
        experience: { experienceId: "exp-1", experienceRevision: 1 },
        gateReceipts: [
          {
            headCommit: SHA_HEAD,
            kind: "gate-explicit",
            targetPaths: ["apps/server/src/silan/execution"],
            exitCode: 0,
            allPassed: true,
            summary: "[gate] ALL PASSED",
            at: "2026-12-07T01:09:00.000Z",
          },
        ],
      },
      mergeReceipt: {
        mergedCommit: SHA_MERGED,
        targetBranch: "main",
        mergedAt: "2026-12-07T01:10:00.000Z",
        acknowledgedHighRiskPaths: ["infra/relay/foo.ts"],
      },
    });
    assert.strictEqual(result.gitHandoff?.highRiskPaths[0], "infra/relay/foo.ts");
    assert.strictEqual(result.verification?.gateReceipts?.[0]?.headCommit, SHA_HEAD);
    assert.strictEqual(result.mergeReceipt?.mergedCommit, SHA_MERGED);

    // Ensure handoff operation schemas decode cleanly.
    decodeReadDiffInput({ workId: WORK_ID });
    decodeGateReceiptInput({
      workId: WORK_ID,
      headCommit: SHA_HEAD,
      kind: "gate-explicit",
      targetPaths: [],
      exitCode: 0,
      allPassed: true,
      summary: "ok",
    });
    decodeRebaseInput({ workId: WORK_ID, targetBranch: "main" });
    decodeMergeInput({
      workId: WORK_ID,
      expectedHeadCommit: SHA_HEAD,
      acknowledgeHighRiskPaths: true,
    });
  });

  it("identifies protected high-risk paths including renames and normalized separators", () => {
    assert.isTrue(isHighRiskWorkPath("infra/relay/foo.ts"));
    assert.isTrue(isHighRiskWorkPath("./infra/relay/nested/server.ts"));
    assert.isTrue(isHighRiskWorkPath(".github/workflows/deploy-relay.yml"));
    assert.isTrue(isHighRiskWorkPath("apps/server/src/persistence/Migrations/138_Test.ts"));
    assert.isTrue(isHighRiskWorkPath("apps/server/src/persistence/Migrations.ts"));
    assert.isTrue(isHighRiskWorkPath("infra\\relay\\win.ts"));

    assert.isFalse(isHighRiskWorkPath("apps/server/src/silan/execution/workGitHandoff.ts"));
    assert.isFalse(isHighRiskWorkPath("apps/server/src/persistence/Sqlite.ts"));
    assert.isFalse(isHighRiskWorkPath("infra/relay-docs/readme.md"));
    assert.isFalse(isHighRiskWorkPath(".github/ISSUE_TEMPLATE.md"));

    expect(
      collectHighRiskWorkPaths([
        { path: "src/normal.ts", status: "modified" },
        { path: "infra/relay/foo.ts", status: "added" },
        {
          path: "apps/server/src/safe.ts",
          oldPath: ".github/workflows/ci.yml",
          status: "renamed",
        },
        { path: "apps/server/src/persistence/Migrations.ts", status: "modified" },
      ]),
    ).toEqual([
      ".github/workflows/ci.yml",
      "apps/server/src/persistence/Migrations.ts",
      "infra/relay/foo.ts",
    ]);
  });
});
