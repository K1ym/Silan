import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import type { AliceGetNoteInput, AliceNoteReadError } from "@t3tools/contracts/alice/notes";
import * as Effect from "effect/Effect";
import type { Atom, AtomRegistry } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  EnvironmentRpcUnavailableError,
  currentSession,
  requestInSession,
  type AliceUnaryRpcTag,
  type EnvironmentRpcInput,
} from "../rpc/client.ts";
import {
  aliceNoteAtom,
  aliceNoteRefreshInput,
  mergeAliceNotePage,
  observeAliceNoteChange,
  observeAliceNoteConflict,
} from "../state/aliceNotes.ts";
import {
  createEnvironmentCommand,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "../state/runtime.ts";

const requestNotes = Effect.fn("AliceNotesClient.request")(function* <T extends AliceUnaryRpcTag>(
  environmentId: EnvironmentId,
  tag: T,
  input: EnvironmentRpcInput<T>,
) {
  const session = yield* currentSession();
  const config = yield* session.initialConfig.pipe(Effect.orElseSucceed(() => null));
  if (config?.aliceNotes !== true) {
    return yield* new EnvironmentRpcUnavailableError({
      environmentId,
      message: "Alice Notes is unavailable on this connection.",
    });
  }
  return yield* requestInSession(session, tag, input);
});

function recordFailure(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  error: AliceNoteReadError,
) {
  if (error._tag === "AliceRevisionConflictError" && error.objectId !== undefined) {
    const atom = aliceNoteAtom(environmentId, error.objectId);
    registry.set(atom, observeAliceNoteConflict(registry.get(atom), error));
  } else if (error._tag === "AliceNoteError" && error.deletedRevision !== undefined) {
    const atom = aliceNoteAtom(environmentId, error.objectId);
    registry.set(
      atom,
      observeAliceNoteChange(registry.get(atom), {
        objectId: error.objectId,
        revision: error.deletedRevision,
        lifecycle: null,
      }),
    );
  }
}

export function createAliceNotesOperations<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const loadPage = createEnvironmentCommand(runtime, {
    label: "alice-load-note",
    execute: Effect.fn("AliceNotesClient.loadPage")(function* (
      input: Pick<AliceGetNoteInput, "objectId" | "limit" | "cursor">,
      registry,
      environmentId,
    ) {
      const atom = aliceNoteAtom(environmentId, input.objectId);
      const query = input.cursor
        ? input
        : { ...aliceNoteRefreshInput(input.objectId, registry.get(atom)), ...input };
      const page = yield* requestNotes(environmentId, WS_METHODS.aliceGetNote, query).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (error._tag === "AliceRevisionConflictError" || error._tag === "AliceNoteError") {
              recordFailure(registry, environmentId, error);
            }
          }),
        ),
      );
      const state = registry.get(atom);
      registry.set(atom, mergeAliceNotePage(state, query, page));
    }),
  });

  const mutate = createEnvironmentRpcCommand(runtime, {
    label: "alice-mutate-notes",
    tag: WS_METHODS.aliceMutateNotes,
    execute: Effect.fn("AliceNotesClient.mutate")(function* (
      input: EnvironmentRpcInput<typeof WS_METHODS.aliceMutateNotes>,
      registry,
      environmentId,
    ) {
      return yield* requestNotes(environmentId, WS_METHODS.aliceMutateNotes, input).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (error._tag === "AliceRevisionConflictError" || error._tag === "AliceNoteError") {
              recordFailure(registry, environmentId, error);
            }
          }),
        ),
      );
    }),
    onSuccess: ({ environmentId }, registry, result) =>
      Effect.sync(() => {
        for (const change of result.changes) {
          const atom = aliceNoteAtom(environmentId, change.objectId);
          registry.set(atom, observeAliceNoteChange(registry.get(atom), change));
        }
      }),
  });

  return {
    pageAtom: aliceNoteAtom,
    loadPage,
    mutate,
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "alice-list-notes",
      tag: WS_METHODS.aliceListNotes,
    }),
    listHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "alice-list-note-history",
      tag: WS_METHODS.aliceListNoteHistory,
    }),
    getHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "alice-get-note-history",
      tag: WS_METHODS.aliceGetNoteHistory,
    }),
  };
}
