import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import type { AliceNoteChange, AliceWorkObjectId } from "@t3tools/contracts/alice/domain";
import type {
  AliceGetNoteInput,
  AliceListNotesInput,
  AliceNoteReadError,
} from "@t3tools/contracts/alice/notes";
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
import { AliceNotesEditor } from "../state/aliceNotesEditor.ts";
import {
  type AtomCommand,
  runAtomCommand,
  squashAtomCommandFailure,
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
      message: "Silan Notes is unavailable on this connection.",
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

  const readDocument = createEnvironmentCommand(runtime, {
    label: "alice-read-note-document",
    execute: Effect.fn("AliceNotesClient.readDocument")(function* (
      objectId: AliceWorkObjectId,
      registry,
      environmentId,
    ) {
      const atom = aliceNoteAtom(environmentId, objectId);
      let input: AliceGetNoteInput = aliceNoteRefreshInput(objectId, registry.get(atom));
      for (;;) {
        const result = yield* requestNotes(environmentId, WS_METHODS.aliceGetNote, input).pipe(
          Effect.tapError((error) =>
            Effect.sync(() => {
              if (error._tag === "AliceRevisionConflictError" || error._tag === "AliceNoteError") {
                recordFailure(registry, environmentId, error);
              }
            }),
          ),
        );
        const state = mergeAliceNotePage(registry.get(atom), input, result);
        registry.set(atom, state);
        if (
          state.page?.revision === result.page.revision &&
          state.completeRevision === result.page.revision
        ) {
          const history = yield* requestNotes(environmentId, WS_METHODS.aliceListNoteHistory, {
            objectId,
          });
          return { page: state.page, blocks: state.blocks, history: history.entries };
        }
        if (!state.nextCursor) {
          return yield* new EnvironmentRpcUnavailableError({
            environmentId,
            message: "This note changed while loading. Try again.",
          });
        }
        input = { objectId, cursor: state.nextCursor };
      }
    }),
  });

  const listDocuments = createEnvironmentCommand(runtime, {
    label: "alice-read-note-list",
    execute: Effect.fn("AliceNotesClient.readList")(function* (
      input: AliceListNotesInput,
      _registry,
      environmentId,
    ) {
      return yield* requestNotes(environmentId, WS_METHODS.aliceListNotes, input);
    }),
  });

  const editors = new WeakMap<AtomRegistry.AtomRegistry, Map<EnvironmentId, AliceNotesEditor>>();
  function editor(registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) {
    let environments = editors.get(registry);
    if (!environments) {
      environments = new Map();
      editors.set(registry, environments);
    }
    let workspace = environments.get(environmentId);
    if (!workspace) {
      const run = async <I, A, F>(
        command: AtomCommand<{ environmentId: EnvironmentId; input: I }, A, F>,
        input: I,
      ) => {
        const result = await runAtomCommand(
          registry,
          command,
          { environmentId, input },
          {
            reportFailure: false,
          },
        );
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
        return result.value;
      };
      workspace = new AliceNotesEditor({
        read: (id) => run(readDocument, id),
        list: (after) => run(listDocuments, after ? { after } : {}),
        mutate: (input) => run(mutate, input),
      });
      environments.set(environmentId, workspace);
    }
    return workspace;
  }

  return {
    editor,
    observeChanges(
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
      changes: readonly AliceNoteChange[],
    ) {
      const workspace = editors.get(registry)?.get(environmentId);
      if (!workspace) return;
      for (const change of changes) {
        const atom = aliceNoteAtom(environmentId, change.objectId);
        const state = registry.get(atom);
        const next = observeAliceNoteChange(state, change);
        if (next !== state) registry.set(atom, next);
      }
      void workspace.observeChanges(changes);
    },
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
