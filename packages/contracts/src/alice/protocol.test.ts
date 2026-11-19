import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  isAliceRunRetryable,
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
