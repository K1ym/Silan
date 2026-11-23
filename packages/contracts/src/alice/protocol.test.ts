import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { EnvironmentId, isUnknownUnionMember } from "../baseSchemas.ts";
import { AliceConversationId, AliceMessageId, AliceRunId, AliceScopeId } from "./domain.ts";
import {
  isAliceRunRetryable,
  AliceRunEvent,
  AliceRunFailure,
  AliceRunProjection,
  AliceRunSummary,
} from "./protocol.ts";

const fromWire = <S extends Schema.Top>(schema: S) =>
  Schema.decodeUnknownSync(Schema.toCodecJson(schema) as never) as (value: unknown) => S["Type"];

const run = (failure: unknown) => ({
  id: "run-1",
  inputMessageId: "msg-1",
  status: "failed",
  failure,
  materialNames: [],
});

describe("AliceRunFailure", () => {
  it("decodes an unknown failure literal from a newer server as modelFailed", () => {
    const decode = fromWire(AliceRunFailure);
    expect(decode("someFutureFailure")).toBe("modelFailed");
    expect(decode("modelTimeout")).toBe("modelTimeout");
    expect(decode("budgetExceeded")).toBe("budgetExceeded");
    expect(decode("rateLimited")).toBe("rateLimited");
  });

  it("keeps encoding strict: only known literals can be written", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(AliceRunFailure) as never) as unknown as (
      value: AliceRunFailure,
    ) => string;
    expect(encode("modelTimeout")).toBe("modelTimeout");
  });

  it("still rejects non-string failure values", () => {
    expect(() => fromWire(AliceRunFailure)(42)).toThrow();
  });
});

describe("AliceRunSummary wire compatibility", () => {
  it("decodes a page whose entries mix known and unknown failure literals", () => {
    const page = fromWire(Schema.Struct({ runs: Schema.Array(AliceRunSummary) }))({
      runs: [run("modelTimeout"), run("someFutureFailure"), run(null)],
    });
    expect(page.runs.map((entry) => entry.failure)).toEqual(["modelTimeout", "modelFailed", null]);
  });

  it("decodes a run projection carrying an unknown failure literal", () => {
    const projection = fromWire(AliceRunProjection)({
      ...run("someFutureFailure"),
      text: "partial",
      sequence: 3,
    });
    expect(projection.failure).toBe("modelFailed");
  });
});

describe("AliceRunEvent wire compatibility", () => {
  const decodeEvent = fromWire(AliceRunEvent);
  const position = {
    environmentId: EnvironmentId.make("env-1"),
    ownerScope: AliceScopeId.make("scope-1"),
    conversationId: AliceConversationId.make("conv-1"),
  };

  it("decodes an event type from a newer server as ignored but keeps its position", () => {
    expect(decodeEvent({ ...position, sequence: 7, type: "runHibernated", payload: {} })).toEqual({
      ...position,
      sequence: 7,
      type: "ignored",
    });
  });

  it("still fails an event of a known type whose payload is broken", () => {
    expect(() => decodeEvent({ ...position, sequence: 7, type: "runUpdated" })).toThrow();
    expect(() => decodeEvent({ ...position, sequence: 7, type: "activityAppended" })).toThrow();
  });

  it("encodes known events strictly and can never emit an ignored marker", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(AliceRunEvent) as never) as unknown as (
      value: AliceRunEvent,
    ) => { readonly type: string };
    const updated = encode({
      ...position,
      sequence: 1,
      type: "runUpdated",
      run: {
        id: AliceRunId.make("run-1"),
        inputMessageId: AliceMessageId.make("msg-1"),
        status: "running",
        failure: null,
        materialNames: [],
      },
    });
    expect(updated.type).toBe("runUpdated");
    expect(() => encode({ ...position, sequence: 1, type: "ignored" })).toThrow();
  });

  it("decodes a workProgress event with its delta fields", () => {
    const event = decodeEvent({
      ...position,
      sequence: 4,
      type: "workProgress",
      workId: "f".repeat(32),
      attempt: 1,
      revision: 2,
      steps: [{ text: "draft", status: "completed" }],
      tests: { passed: 3, failed: 1, total: 4 },
      filesAdded: { from: 0, paths: ["src/a.ts"] },
      filesOutside: 1,
    });
    expect(event).toMatchObject({
      type: "workProgress",
      attempt: 1,
      revision: 2,
      tests: { passed: 3, failed: 1, total: 4 },
      filesAdded: { from: 0, paths: ["src/a.ts"] },
      filesOutside: 1,
    });
    expect(() =>
      decodeEvent({ ...position, sequence: 4, type: "workProgress", workId: "x" }),
    ).toThrow();
  });

  it("decodes an appended activity of an unknown kind to a droppable marker", () => {
    const event = decodeEvent({
      ...position,
      sequence: 3,
      type: "activityAppended",
      runId: "run-1",
      index: 0,
      activity: { kind: "futureKind", payload: 1 },
    });
    expect(event.type).toBe("activityAppended");
    if (event.type !== "activityAppended") return;
    expect(event.index).toBe(0);
    expect(isUnknownUnionMember(event.activity)).toBe(true);
  });
});

describe("AliceRunSummary activity wire compatibility", () => {
  it("drops entries of a kind a newer server added and keeps the rest", () => {
    const decoded = fromWire(AliceRunSummary)({
      ...run(null),
      activity: [
        { kind: "tool", tool: "findNotes" },
        { kind: "futureKind", payload: 1 },
        { kind: "title", title: "Hi" },
      ],
    });
    expect(decoded.activity?.map((entry) => entry.kind)).toEqual(["tool", "title"]);
  });

  it("still fails a known activity kind with a malformed payload", () => {
    expect(() =>
      fromWire(AliceRunSummary)({ ...run(null), activity: [{ kind: "plan" }] }),
    ).toThrow();
  });
});

describe("isAliceRunRetryable", () => {
  it.each([
    { name: "a retryable failure", input: run("modelTimeout"), expected: true },
    { name: "a rate limit", input: run("rateLimited"), expected: true },
    {
      name: "retry-safe activity",
      input: {
        ...run("invalidResponse"),
        activity: [{ kind: "plan", steps: [{ step: "Check work", status: "done" }] }],
      },
      expected: true,
    },
    {
      name: "a committed write activity",
      input: {
        ...run("invalidResponse"),
        activity: [{ kind: "note", tool: "createNote", objectId: "note-1", revision: 1 }],
      },
      expected: false,
    },
    { name: "a non-retryable failure", input: run("budgetExceeded"), expected: false },
    {
      name: "an interrupted run (continued elsewhere)",
      input: { ...run(null), status: "interrupted" },
      expected: false,
    },
  ])("returns $expected for $name", ({ input, expected }) => {
    expect(isAliceRunRetryable(fromWire(AliceRunSummary)(input))).toBe(expected);
  });
});
