import {
  type SilanAccessDeniedError,
  type SilanCommandConflictError,
  type SilanMatterError,
  type SilanMutateMatterInput,
  SilanMutateMatterResult,
  type SilanReadError,
} from "@t3tools/contracts/silan/protocol";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { Committed, SilanOwner, SilanSharedStore } from "./shared.ts";

const matterReceiptJson = Schema.fromJsonString(SilanMutateMatterResult);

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
}

export function makeMemoryStore(shared: SilanSharedStore): SilanMemoryStore {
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

  return {
    commitMatter,
  };
}
