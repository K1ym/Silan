import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import type { SilanNoteChange, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type {
  SilanGetNoteInput,
  SilanListNoteBacklinksInput,
  SilanListNotesInput,
  SilanNoteReadError,
} from "@t3tools/contracts/silan/notes";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  EnvironmentRpcUnavailableError,
  currentSession,
  requestInSession,
  type SilanUnaryRpcTag,
  type EnvironmentRpcInput,
} from "../rpc/client.ts";
import {
  silanNoteAtom,
  silanNoteRefreshInput,
  mergeSilanNotePage,
  observeSilanNoteChange,
  observeSilanNoteConflict,
} from "../state/silanNotes.ts";
import { SilanNotesEditor } from "../state/silanNotesEditor.ts";
import {
  type AtomCommand,
  runAtomCommand,
  squashAtomCommandFailure,
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  withEnvironmentRpcPermissions,
} from "../state/runtime.ts";

const requestNotes = Effect.fn("SilanNotesClient.request")(function* <T extends SilanUnaryRpcTag>(
  environmentId: EnvironmentId,
  tag: T,
  input: EnvironmentRpcInput<T>,
) {
  const session = yield* currentSession();
  const config = yield* session.initialConfig.pipe(Effect.orElseSucceed(() => null));
  if (config?.silanNotes !== true) {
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
  error: SilanNoteReadError,
) {
  if (error._tag === "SilanRevisionConflictError" && error.objectId !== undefined) {
    const atom = silanNoteAtom(environmentId, error.objectId);
    registry.set(atom, observeSilanNoteConflict(registry.get(atom), error));
  } else if (error._tag === "SilanNoteError" && error.deletedRevision !== undefined) {
    const atom = silanNoteAtom(environmentId, error.objectId);
    registry.set(
      atom,
      observeSilanNoteChange(registry.get(atom), {
        objectId: error.objectId,
        revision: error.deletedRevision,
        lifecycle: null,
      }),
    );
  }
}

export function createSilanNotesOperations<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const backlinksRefreshAtom = Atom.family((_environmentId: EnvironmentId) => Atom.make(0));
  const backlinksTrigger = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    backlinksRefreshAtom(environmentId);
  const bumpBacklinks = (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) => {
    const atom = backlinksRefreshAtom(environmentId);
    registry.set(atom, registry.get(atom) + 1);
  };
  const readBacklinks = Effect.fn("SilanNotesClient.listBacklinks")(function* (
    input: SilanListNoteBacklinksInput,
  ) {
    const registry = yield* AtomRegistry.AtomRegistry;
    const session = yield* currentSession();
    const config = yield* session.initialConfig.pipe(Effect.orElseSucceed(() => null));
    if (config?.silanNotes !== true) {
      return { backlinks: [] };
    }
    return yield* requestInSession(session, WS_METHODS.silanListNoteBacklinks, input).pipe(
      withEnvironmentRpcPermissions(runtime, registry),
    );
  });

  const loadPage = createEnvironmentCommand(runtime, {
    label: "silan-load-note",
    execute: Effect.fn("SilanNotesClient.loadPage")(function* (
      input: Pick<SilanGetNoteInput, "objectId" | "limit" | "cursor">,
      registry,
      environmentId,
    ) {
      const atom = silanNoteAtom(environmentId, input.objectId);
      const query = input.cursor
        ? input
        : { ...silanNoteRefreshInput(input.objectId, registry.get(atom)), ...input };
      const page = yield* requestNotes(environmentId, WS_METHODS.silanGetNote, query).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (error._tag === "SilanRevisionConflictError" || error._tag === "SilanNoteError") {
              recordFailure(registry, environmentId, error);
            }
          }),
        ),
      );
      const state = registry.get(atom);
      registry.set(atom, mergeSilanNotePage(state, query, page));
    }),
  });

  const mutate = createEnvironmentRpcCommand(runtime, {
    label: "silan-mutate-notes",
    tag: WS_METHODS.silanMutateNotes,
    execute: Effect.fn("SilanNotesClient.mutate")(function* (
      input: EnvironmentRpcInput<typeof WS_METHODS.silanMutateNotes>,
      registry,
      environmentId,
    ) {
      return yield* requestNotes(environmentId, WS_METHODS.silanMutateNotes, input).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (error._tag === "SilanRevisionConflictError" || error._tag === "SilanNoteError") {
              recordFailure(registry, environmentId, error);
            }
          }),
        ),
      );
    }),
    onSuccess: ({ environmentId }, registry, result) =>
      Effect.sync(() => {
        for (const change of result.changes) {
          const atom = silanNoteAtom(environmentId, change.objectId);
          registry.set(atom, observeSilanNoteChange(registry.get(atom), change));
        }
        if (result.changes.length > 0) bumpBacklinks(registry, environmentId);
        const workspace = editors.get(registry)?.get(environmentId);
        if (workspace) void workspace.observeChanges(result.changes);
      }),
  });

  const rewriteSelection = createEnvironmentRpcCommand(runtime, {
    label: "silan-rewrite-note-selection",
    tag: WS_METHODS.silanRewriteNoteSelection,
    execute: Effect.fn("SilanNotesClient.rewriteSelection")(function* (
      input: EnvironmentRpcInput<typeof WS_METHODS.silanRewriteNoteSelection>,
      _registry,
      environmentId,
    ) {
      return yield* requestNotes(environmentId, WS_METHODS.silanRewriteNoteSelection, input);
    }),
  });

  const rememberSelection = createEnvironmentRpcCommand(runtime, {
    label: "silan-remember-note-selection",
    tag: WS_METHODS.silanRememberNoteSelection,
    execute: Effect.fn("SilanNotesClient.rememberSelection")(function* (
      input: EnvironmentRpcInput<typeof WS_METHODS.silanRememberNoteSelection>,
      _registry,
      environmentId,
    ) {
      return yield* requestNotes(environmentId, WS_METHODS.silanRememberNoteSelection, input);
    }),
  });

  const applyRewrite = createEnvironmentRpcCommand(runtime, {
    label: "silan-apply-note-rewrite",
    tag: WS_METHODS.silanApplyNoteRewrite,
    execute: Effect.fn("SilanNotesClient.applyRewrite")(function* (
      input: EnvironmentRpcInput<typeof WS_METHODS.silanApplyNoteRewrite>,
      registry,
      environmentId,
    ) {
      return yield* requestNotes(environmentId, WS_METHODS.silanApplyNoteRewrite, input).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (error._tag === "SilanRevisionConflictError" || error._tag === "SilanNoteError") {
              recordFailure(registry, environmentId, error);
            }
          }),
        ),
      );
    }),
    onSuccess: ({ environmentId }, registry, result) =>
      Effect.sync(() => {
        for (const change of result.changes) {
          const atom = silanNoteAtom(environmentId, change.objectId);
          registry.set(atom, observeSilanNoteChange(registry.get(atom), change));
        }
        if (result.changes.length > 0) bumpBacklinks(registry, environmentId);
        const workspace = editors.get(registry)?.get(environmentId);
        if (workspace) void workspace.observeChanges(result.changes);
      }),
  });

  const readDocument = createEnvironmentCommand(runtime, {
    label: "silan-read-note-document",
    execute: Effect.fn("SilanNotesClient.readDocument")(function* (
      objectId: SilanWorkObjectId,
      registry,
      environmentId,
    ) {
      const atom = silanNoteAtom(environmentId, objectId);
      let input: SilanGetNoteInput = silanNoteRefreshInput(objectId, registry.get(atom));
      for (;;) {
        const result = yield* requestNotes(environmentId, WS_METHODS.silanGetNote, input).pipe(
          Effect.tapError((error) =>
            Effect.sync(() => {
              if (error._tag === "SilanRevisionConflictError" || error._tag === "SilanNoteError") {
                recordFailure(registry, environmentId, error);
              }
            }),
          ),
        );
        const state = mergeSilanNotePage(registry.get(atom), input, result);
        registry.set(atom, state);
        if (
          state.page?.revision === result.page.revision &&
          state.completeRevision === result.page.revision
        ) {
          const history = yield* requestNotes(environmentId, WS_METHODS.silanListNoteHistory, {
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
    label: "silan-read-note-list",
    execute: Effect.fn("SilanNotesClient.readList")(function* (
      input: SilanListNotesInput,
      _registry,
      environmentId,
    ) {
      return yield* requestNotes(environmentId, WS_METHODS.silanListNotes, input);
    }),
  });

  const findPages = createEnvironmentRpcCommand(runtime, {
    label: "silan-find-note-pages",
    tag: WS_METHODS.silanFindNotePages,
    execute: Effect.fn("SilanNotesClient.findPages")(function* (
      input: EnvironmentRpcInput<typeof WS_METHODS.silanFindNotePages>,
      _registry,
      environmentId,
    ) {
      return yield* requestNotes(environmentId, WS_METHODS.silanFindNotePages, input);
    }),
  });

  const editors = new WeakMap<AtomRegistry.AtomRegistry, Map<EnvironmentId, SilanNotesEditor>>();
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
      workspace = new SilanNotesEditor({
        read: (id) => run(readDocument, id),
        list: (after, lifecycle) =>
          run(listDocuments, {
            ...(after ? { after } : {}),
            ...(lifecycle ? { lifecycle } : {}),
            limit: 32,
          }),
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
      changes: readonly SilanNoteChange[],
    ) {
      if (changes.length > 0) bumpBacklinks(registry, environmentId);
      const workspace = editors.get(registry)?.get(environmentId);
      if (!workspace) return;
      for (const change of changes) {
        const atom = silanNoteAtom(environmentId, change.objectId);
        const state = registry.get(atom);
        const next = observeSilanNoteChange(state, change);
        if (next !== state) registry.set(atom, next);
      }
      void workspace.observeChanges(changes);
    },
    pageAtom: silanNoteAtom,
    loadPage,
    findPages,
    mutate,
    rewriteSelection,
    rememberSelection,
    applyRewrite,
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "silan-list-notes",
      tag: WS_METHODS.silanListNotes,
    }),
    listBacklinks: createEnvironmentQueryAtomFamily(runtime, {
      label: "silan-list-note-backlinks",
      execute: readBacklinks,
      refreshTrigger: backlinksTrigger,
    }),
    listHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "silan-list-note-history",
      tag: WS_METHODS.silanListNoteHistory,
    }),
    getHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "silan-get-note-history",
      tag: WS_METHODS.silanGetNoteHistory,
    }),
  };
}
