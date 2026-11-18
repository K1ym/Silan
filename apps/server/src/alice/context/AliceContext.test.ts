import { AliceMessageId } from "@t3tools/contracts/alice/domain";
import { expect, it } from "vite-plus/test";

import {
  ALICE_INPUT_BUDGET,
  ALICE_SYSTEM_PREFIX,
  compileAliceContext,
  estimateAliceInput,
  planAliceSummary,
} from "./AliceContext.ts";

it("keeps a stable prefix, compacts at 75% toward 50%, and protects the current exchange", () => {
  const turn = (ordinal: number, length: number) => ({
    messageId: AliceMessageId.make(String(ordinal)),
    revision: 1,
    ordinal,
    input: "x".repeat(length),
    text: "reply",
  });
  const older = turn(1, 3_000);
  const recent = turn(2, 2_800);
  const first = compileAliceContext({
    input: "What did we decide?",
    materials: [],
    tools: [],
    checkpoint: undefined,
    recent: [recent, older],
    exchange: [],
  });
  expect(first?.compact).toBe(true);
  expect(first?.messages[0]).toBe(ALICE_SYSTEM_PREFIX);
  expect(first?.estimatedInput).toBeGreaterThan(ALICE_INPUT_BUDGET * 0.75);
  const summary = planAliceSummary(undefined, [older]);
  const anchors = summary?.anchors(
    '{"anchors":[{"kind":"decision","text":"Use the main hall","messageIds":["1"]}]}',
  );
  expect(anchors).toEqual([
    {
      kind: "decision",
      text: "Use the main hall",
      sources: [{ messageId: older.messageId, revision: 1 }],
    },
  ]);
  const exchange = [
    {
      role: "assistant",
      content: null,
      toolCalls: [{ index: 0, toolName: "inspectMaterial", toolCallId: "a", arguments: {} }],
    },
    { role: "tool", toolCallId: "a", content: "material result" },
  ] as const;
  const next = compileAliceContext({
    input: "What about the material?",
    materials: [{ name: "plan.md", materialId: "123", revision: 1, digest: "abc", sizeBytes: 1 }],
    tools: [],
    checkpoint: { through: 1, anchors: anchors ?? [] },
    recent: [recent, older],
    exchange,
  });
  expect(next?.messages[0]).toBe(first?.messages[0]);
  expect(next?.messages.at(1)).not.toEqual(first?.messages.at(1));
  expect(next?.messages.slice(-2)).toEqual(exchange);
  expect(estimateAliceInput(next?.messages ?? [])).toBeLessThanOrEqual(ALICE_INPUT_BUDGET * 0.5);
  expect(
    compileAliceContext({
      input: "中".repeat(ALICE_INPUT_BUDGET),
      materials: [],
      tools: [],
      checkpoint: undefined,
      recent: [],
      exchange,
    }),
  ).toBeUndefined();
});
