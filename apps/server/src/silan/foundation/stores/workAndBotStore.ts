import type { CommandId } from "@t3tools/contracts";
import type { SilanRevision } from "@t3tools/contracts/silan/domain";
import type {
  SilanAccessDeniedError,
  SilanCommandConflictError,
  SilanCreateConversationResult,
  SilanOperation,
} from "@t3tools/contracts/silan/protocol";
import {
  SilanDecideWorkResult,
  SilanWorkError,
  type SilanWorkRpcError,
} from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlError from "effect/sql/SqlError";

import type { Committed, SilanOwner, SilanSharedStore } from "./shared.ts";

const workReceiptJson = Schema.fromJsonString(SilanDecideWorkResult);

type CommitWork = <P>(
  authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
  operation:
    | "proposeWork"
    | "approveWork"
    | "revokeWork"
    | "startWork"
    | "cancelWork"
    | "verifyWork"
    | "recordJudgement"
    | "acceptWork"
    | "rejectWork",
  commandId: CommandId,
  fingerprint: ReadonlyArray<unknown>,
  mutate: (
    owner: SilanOwner,
    now: string,
    prepared: Effect.Effect<P | undefined, SilanWorkRpcError | SqlError.SqlError>,
  ) => Effect.Effect<Omit<SilanDecideWorkResult, "receipt">, SilanWorkRpcError | SqlError.SqlError>,
  prepare?: Effect.Effect<P, SilanWorkRpcError | SqlError.SqlError>,
) => Effect.Effect<Committed<SilanDecideWorkResult>, SilanWorkRpcError>;

export interface SilanWorkAndBotStore {
  readonly commitWork: CommitWork;
  readonly commitBotCommand: <
    A extends Pick<SilanCreateConversationResult, "receipt">,
    E,
    P = undefined,
    PE = never,
  >(options: {
    readonly authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>;
    readonly operation: SilanOperation;
    readonly commandId: CommandId;
    readonly fingerprint: ReadonlyArray<unknown>;
    readonly codec: Schema.Codec<A, string>;
    readonly revisionOf: (result: Omit<A, "receipt">) => SilanRevision;
    readonly prepare?: Effect.Effect<P, PE>;
    readonly mutate: (
      owner: SilanOwner,
      now: string,
      prepared: Effect.Effect<P | undefined, PE>,
    ) => Effect.Effect<Omit<A, "receipt"> & { readonly unchanged?: true }, E>;
  }) => Effect.Effect<
    Committed<A>,
    E | PE | SilanAccessDeniedError | SilanCommandConflictError | SqlError.SqlError
  >;
}

export function makeWorkAndBotStore(shared: SilanSharedStore): SilanWorkAndBotStore {
  const commitWork: CommitWork = Effect.fn("SilanStore.commitWork")(
    function* (authorize, operation, commandId, fingerprint, mutate, prepare) {
      const owner = yield* authorize;
      return yield* shared.withReceipt(
        owner,
        authorize,
        operation,
        commandId,
        fingerprint,
        workReceiptJson,
        ({ work }) => work.revision,
        prepare,
        (now, _sequence, prepared) => mutate(owner, now, prepared),
      );
    },
    Effect.catchTags({ SqlError: () => Effect.fail(new SilanWorkError({ reason: "failed" })) }),
  );

  const commitBotCommand: SilanWorkAndBotStore["commitBotCommand"] = Effect.fn(
    "SilanStore.commitBotCommand",
  )(function* (options) {
    const owner = yield* options.authorize;
    return yield* shared.withReceipt(
      owner,
      options.authorize,
      options.operation,
      options.commandId,
      options.fingerprint,
      options.codec,
      options.revisionOf,
      options.prepare,
      (now, _sequence, prepared) => options.mutate(owner, now, prepared),
    );
  });

  return {
    commitWork,
    commitBotCommand,
  };
}
