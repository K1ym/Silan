import {
  type SilanAccessDeniedError,
  type SilanCommandConflictError,
  type SilanMatterError,
  type SilanMemoryError,
  type SilanMutateMatterInput,
  SilanMutateMatterResult,
  type SilanMutateMemoryInput,
  SilanMutateMemoryResult,
  type SilanMutateUnderstandingInput,
  SilanMutateUnderstandingResult,
  type SilanReadError,
  type SilanUnderstandingError,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlError from "effect/sql/SqlError";

import type { Committed, SilanOwner, SilanSharedStore } from "./shared.ts";

const understandingReceiptJson = Schema.fromJsonString(SilanMutateUnderstandingResult);
const matterReceiptJson = Schema.fromJsonString(SilanMutateMatterResult);
const memoryReceiptJson = Schema.fromJsonString(SilanMutateMemoryResult);

export interface SilanMemoryStore {
  readonly commitMatter: (
    authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
    input: SilanMutateMatterInput,
    actor: "client" | "silan",
    mutate: (
      owner: SilanOwner,
      now: string,
    ) => Effect.Effect<
      Omit<SilanMutateMatterResult, "receipt"> & { readonly unchanged?: true },
      SilanMatterError | SilanReadError
    >,
  ) => Effect.Effect<
    Committed<SilanMutateMatterResult>,
    SilanMatterError | SilanReadError | SilanCommandConflictError
  >;
  readonly commitMemory: (
    authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
    input: SilanMutateMemoryInput,
    actor: "client" | "silan",
    mutate: (
      owner: SilanOwner,
      now: string,
    ) => Effect.Effect<Omit<SilanMutateMemoryResult, "receipt">, SilanMemoryError | SilanReadError>,
  ) => Effect.Effect<
    Committed<SilanMutateMemoryResult>,
    SilanMemoryError | SilanReadError | SilanCommandConflictError
  >;
  readonly commitUnderstanding: (
    authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
    input: SilanMutateUnderstandingInput,
    actor: "client" | "silan",
    mutate: (
      owner: SilanOwner,
      now: string,
      eventSequence: Effect.Effect<number, SqlError.SqlError>,
    ) => Effect.Effect<
      Omit<SilanMutateUnderstandingResult, "receipt"> & { readonly unchanged?: true },
      SilanUnderstandingError | SilanReadError | SqlError.SqlError
    >,
  ) => Effect.Effect<
    Committed<SilanMutateUnderstandingResult>,
    SilanUnderstandingError | SilanReadError | SilanCommandConflictError
  >;
}

export function makeMemoryStore(shared: SilanSharedStore): SilanMemoryStore {
  const commitUnderstanding = Effect.fn("SilanStore.commitUnderstanding")(
    function* (
      authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
      input: SilanMutateUnderstandingInput,
      actor: "client" | "silan",
      mutate: (
        owner: SilanOwner,
        now: string,
        eventSequence: Effect.Effect<number, SqlError.SqlError>,
      ) => Effect.Effect<
        Omit<SilanMutateUnderstandingResult, "receipt"> & { readonly unchanged?: true },
        SilanUnderstandingError | SilanReadError | SqlError.SqlError
      >,
    ) {
      const owner = yield* authorize;
      const { change } = input;
      return yield* shared.withReceipt(
        owner,
        authorize,
        "mutateUnderstanding",
        input.commandId,
        [
          input.conversationId,
          actor,
          change.action,
          "understandingId" in change ? [change.understandingId, change.expectedRevision] : null,
          change.action === "proposeRule"
            ? [
                change.sourceMessageId,
                change.ruleKey,
                change.ruleValue,
                change.origin,
                change.quote,
              ]
            : "sourceMessageId" in change
              ? [change.sourceMessageId, change.text, change.scope, change.origin]
              : null,
          "confirm" in change,
          ...("spaceId" in change ? [["space", change.spaceId]] : []),
          ...("matterId" in change ? [change.matterId] : []),
          ...("inferenceCategory" in change ? [change.inferenceCategory] : []),
          ...(change.action !== "proposeRule" && "quote" in change ? [change.quote] : []),
        ],
        understandingReceiptJson,
        (result) => result.understanding.revision,
        undefined,
        (now, eventSequence) => mutate(owner, now, eventSequence),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const commitMatter = Effect.fn("SilanStore.commitMatter")(
    function* (
      authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
      { change, conversationId, commandId }: SilanMutateMatterInput,
      actor: "client" | "silan",
      mutate: (
        owner: SilanOwner,
        now: string,
      ) => Effect.Effect<
        Omit<SilanMutateMatterResult, "receipt"> & { readonly unchanged?: true },
        SilanMatterError | SilanReadError
      >,
    ) {
      const owner = yield* authorize;
      return yield* shared.withReceipt(
        owner,
        authorize,
        "mutateMatter",
        commandId,
        [
          conversationId,
          actor,
          change.action,
          "matterId" in change ? [change.matterId, change.expectedRevision] : null,
          "title" in change ? [change.title, change.summary, change.openQuestion] : null,
          "sourceMessageId" in change ? change.sourceMessageId : null,
          change.action === "create" ? [change.origin, change.linkConversation ?? true] : null,
        ],
        matterReceiptJson,
        (result) => result.matter.revision,
        undefined,
        (now) => mutate(owner, now),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const commitMemory = Effect.fn("SilanStore.commitMemory")(
    function* (
      authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
      input: SilanMutateMemoryInput,
      actor: "client" | "silan",
      mutate: (
        owner: SilanOwner,
        now: string,
      ) => Effect.Effect<
        Omit<SilanMutateMemoryResult, "receipt">,
        SilanMemoryError | SilanReadError
      >,
    ) {
      const owner = yield* authorize;
      const { change } = input;
      const reference = "reference" in change ? change.reference : undefined;
      const spaceId = "spaceId" in change ? change.spaceId : undefined;
      return yield* shared.withReceipt(
        owner,
        authorize,
        "mutateMemory",
        input.commandId,
        [
          input.conversationId,
          actor,
          change.action,
          "memoryId" in change ? [change.memoryId, change.expectedRevision] : null,
          "text" in change ? [change.text, change.kind, change.sourceMessageId] : null,
          "origin" in change ? change.origin : null,
          reference ? [reference.kind, reference.id, reference.revision] : null,
          ...(reference === null ? [["clearReference"]] : []),
          ...(spaceId !== undefined ? [["space", spaceId]] : []),
        ],
        memoryReceiptJson,
        (result) => result.revision,
        undefined,
        (now) => mutate(owner, now),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  return {
    commitMatter,
    commitMemory,
    commitUnderstanding,
  };
}
