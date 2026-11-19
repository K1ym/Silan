import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { TrimmedNonEmptyString } from "../baseSchemas.ts";

// Kept import-free of alice/* modules: `alice/work.ts` imports this file and a
// back-edge into `domain.ts` would re-enter `protocol.ts` mid-initialization.
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;
const isWellFormedUnicode = (value: string): boolean => !LONE_SURROGATE.test(value);

export const ALICE_WORK_MAX_BUDGET = 8;
export const ALICE_WORK_MAX_MINUTES = 60;
const ALICE_WORK_MAX_ACTIONS = 8;
export const ALICE_DELEGATION_MAX_EXECUTORS = 32;
export const ALICE_DELEGATION_MAX_ASK_RULES = 32;
export const ALICE_DELEGATION_MAX_CONCURRENT = 8;

/**
 * Action labels Alice declares on a Work proposal; shared by `proposeWork`
 * (model-visible vocabulary) and the `askBefore` `{ kind: "action" }` rule:
 * `send` = outward send/publish/push/upload, `pay` = payments/purchases,
 * `deleteOutsideWorkdir` = deleting data outside the Work directory.
 */
export const AliceWorkAction = Schema.Literals(["send", "pay", "deleteOutsideWorkdir"]);
export type AliceWorkAction = typeof AliceWorkAction.Type;

export const AliceWorkActions = Schema.Array(AliceWorkAction).check(
  Schema.isMaxLength(ALICE_WORK_MAX_ACTIONS),
  Schema.makeFilter((values) => new Set(values).size === values.length),
);

/**
 * A user-written rule that forces a Work to wait for the user's approval.
 * `action` hits a declared label, `executor` the chosen instance, `path` a
 * directory matching `glob`; `mcp` is schema-only. Unknown kinds decode to
 * `unknown` and always match — an approval gate must fail closed.
 */
export const AliceDelegationAskRule = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("action"), action: AliceWorkAction }),
  Schema.Struct({ kind: Schema.Literal("executor"), instanceId: TrimmedNonEmptyString }),
  Schema.Struct({
    kind: Schema.Literal("path"),
    glob: TrimmedNonEmptyString.check(
      Schema.isMaxLength(512),
      Schema.makeFilter(isWellFormedUnicode),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("mcp"),
    server: TrimmedNonEmptyString.check(
      Schema.isMaxLength(256),
      Schema.makeFilter(isWellFormedUnicode),
    ),
    tool: Schema.optionalKey(
      TrimmedNonEmptyString.check(Schema.isMaxLength(256), Schema.makeFilter(isWellFormedUnicode)),
    ),
  }),
  Schema.Struct({ kind: TrimmedNonEmptyString }).pipe(
    Schema.decodeTo(
      Schema.Struct({ kind: Schema.Literal("unknown"), rawKind: TrimmedNonEmptyString }),
      SchemaTransformation.transform({
        decode: ({ kind }) => ({ kind: "unknown" as const, rawKind: kind }),
        encode: ({ rawKind }) => ({ kind: rawKind }),
      }),
    ),
  ),
]);
export type AliceDelegationAskRule = typeof AliceDelegationAskRule.Type;
