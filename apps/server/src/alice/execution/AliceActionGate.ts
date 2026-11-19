import type { AuthSessionId } from "@t3tools/contracts";
import type { AliceWorkObjectId } from "@t3tools/contracts/alice/domain";
import type { AliceFindNotePagesResult } from "@t3tools/contracts/alice/notes";
import { AliceAccessDeniedError } from "@t3tools/contracts/alice/protocol";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { AliceRunScope } from "../foundation/AliceRunStore.ts";
import * as AliceStore from "../foundation/AliceStore.ts";

export type AliceRunAuthority = AliceRunScope & {
  readonly sessionId: AuthSessionId;
  readonly epoch: number;
};

const make = Effect.gen(function* () {
  const store = yield* AliceStore.AliceStore;

  const authorizeRun = Effect.fn("AliceActionGate.authorizeRun")(function* (
    run: AliceRunAuthority,
  ) {
    const owner = yield* store.resolveRunOwner(run.sessionId);
    if (owner.environmentId !== run.environmentId || owner.ownerScope !== run.ownerScope) {
      return yield* new AliceAccessDeniedError({});
    }
    return owner;
  });

  const authorizeNoteAppend = Effect.fn("AliceActionGate.authorizeNoteAppend")(function* (
    authorize: Effect.Effect<AliceStore.AliceOwner, AliceAccessDeniedError>,
    run: AliceRunAuthority,
    objectId: AliceWorkObjectId,
    namedPage: boolean,
  ) {
    const owner = yield* authorize;
    if (
      !namedPage &&
      !(yield* store.hasNoteReference(run, objectId)) &&
      !(yield* store.hasNoteCreation(run, objectId))
    )
      return yield* new AliceAccessDeniedError({});
    return owner;
  });

  return {
    authorizeRun,
    authorizeNoteAppend,
    authorizeClient: Effect.fn("AliceActionGate.authorizeClient")(store.resolveOwnerPrincipal),
  };
});

export class AliceActionGate extends Context.Service<
  AliceActionGate,
  Effect.Success<typeof make>
>()("t3/alice/execution/AliceActionGate") {}

export const layer = Layer.effect(AliceActionGate, make);

export function resolveNamedNote(
  text: string,
  query: string | undefined,
  result: AliceFindNotePagesResult,
) {
  const title = query?.trim().toLowerCase();
  if (!title || result.nextCursor) return undefined;
  const matching = result.pages.filter((page) => page.title.trim().toLowerCase() === title);
  if (matching.length !== 1) return undefined;
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Han, kana and Hangul titles can be written directly against surrounding prose.
  const adjacent = "[\\p{Script=Latin}\\p{Script=Cyrillic}\\p{Script=Greek}\\p{Number}_]";
  const boundary = new RegExp(`(?<!${adjacent})${escaped}(?!${adjacent})`, "u");
  return boundary.test(text.toLowerCase()) ? matching[0]?.objectId : undefined;
}
