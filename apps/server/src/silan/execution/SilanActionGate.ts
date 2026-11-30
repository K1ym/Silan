import type { AuthSessionId } from "@t3tools/contracts";
import type { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { SilanFindNotePagesResult } from "@t3tools/contracts/silan/notes";
import { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { SilanRunScope } from "../foundation/SilanRunStore.ts";
import * as SilanStore from "../foundation/SilanStore.ts";

export type SilanRunAuthority = SilanRunScope & {
  readonly sessionId: AuthSessionId;
  readonly epoch: number;
};

const make = Effect.gen(function* () {
  const store = yield* SilanStore.SilanStore;

  const authorizeRun = Effect.fn("SilanActionGate.authorizeRun")(function* (
    run: SilanRunAuthority,
  ) {
    const owner = yield* store.resolveRunOwner(run.sessionId);
    if (owner.environmentId !== run.environmentId || owner.ownerScope !== run.ownerScope) {
      return yield* new SilanAccessDeniedError({});
    }
    return owner;
  });

  const authorizeNoteAppend = Effect.fn("SilanActionGate.authorizeNoteAppend")(function* (
    authorize: Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>,
    run: SilanRunAuthority,
    objectId: SilanWorkObjectId,
    namedPage: boolean,
  ) {
    const owner = yield* authorize;
    if (
      !namedPage &&
      !(yield* store.hasNoteReference(run, objectId)) &&
      !(yield* store.hasNoteCreation(run, objectId))
    )
      return yield* new SilanAccessDeniedError({});
    return owner;
  });

  return {
    authorizeRun,
    authorizeNoteAppend,
    authorizeClient: Effect.fn("SilanActionGate.authorizeClient")(store.resolveOwnerPrincipal),
  };
});

export class SilanActionGate extends Context.Service<
  SilanActionGate,
  Effect.Success<typeof make>
>()("t3/silan/execution/SilanActionGate") {}

export const layer = Layer.effect(SilanActionGate, make);

export function resolveNamedNote(
  text: string,
  query: string | undefined,
  result: SilanFindNotePagesResult,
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
